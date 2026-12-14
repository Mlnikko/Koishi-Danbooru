'use strict';
const media = require('./fixtures/media.json');
const jpeg = Buffer.from(media.jpeg, 'base64');
const png = Buffer.from(media.png, 'base64');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { App, Bot, h } = require('koishi');
const plugin = require('..');

async function setup(t, config = {}, { platform = 'onebot', prefix = ['', '/'], beforePlugin } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'koishi-danbooru-'));
  const app = new App({ prefix });
  app.baseDir = root;
  const sent = [];
  class TestBot extends Bot {
    async start() { this.online(); }
    async stop() {}
    async sendMessage(_channel, content) {
      // Koishi 4.18.0 also passes empty middleware results to the adapter.
      const message = h.normalize(content).join('');
      if (message) sent.push(message);
      return ['reply'];
    }
  }
  let bot;
  const botFork = app.plugin(ctx => { bot = new TestBot(ctx, {}, platform); bot.user = { id: 'bot' }; });
  if (beforePlugin) app.plugin(beforePlugin);
  const draw = app.plugin(plugin, config);
  t.after(async () => { await botFork.dispose(); await app.stop(); fs.rmSync(root, { recursive: true, force: true }); });
  await app.start();
  let sequence = 0;
  const send = async (user, text, direct = true, id = String(++sequence)) => {
    const session = bot.session({
      type: 'message', timestamp: Date.now(), user: { id: user },
      channel: { id: direct ? user : 'group', type: direct ? 1 : 0 },
      guild: direct ? undefined : { id: 'group' }, message: { id, elements: h.parse(text) },
    });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { dispose(); reject(Error('Koishi message middleware did not finish')); }, 2000);
      const dispose = app.on('middleware', received => {
        if (received.messageId !== id) return;
        clearTimeout(timer); dispose(); resolve(received);
      });
      bot.dispatch(session);
    });
  };
  return { app, root, draw, sent, send };
}

function attachTestUsers(ctx) {
  // Koishi only runs its command permission checks when a user record is attached.
  ctx.on('attach', session => {
    session.user = { authority: session.userId === 'admin' ? 3 : 1, permissions: [], locales: ['zh-CN'], $update() {} };
  });
}

test('dot, space and alias invocations honor the same Koishi subcommand permissions', async t => {
  // Without a slash prefix Koishi must resolve dotted names through the root alias.
  const { app, send, sent } = await setup(t, {}, { prefix: [''], beforePlugin: attachTestUsers });
  const requests = [];
  t.mock.method(globalThis, 'fetch', async input => {
    requests.push(new URL(input).pathname);
    return Response.json([]);
  });
  for (const [name, endpoint] of [['posts', '/posts.json'], ['search', '/autocomplete.json']]) {
    const sub = app.$commander.get('danbooru.' + name);
    assert.ok(!app.$commander.get('/danbooru.' + name));
    assert.ok(app.$commander.resolve('/danbooru.' + name) === sub);
    sub.config.permissions = ['authority:3'];
    for (const prefix of ['/danbooru.', '/danbooru ', '/anime.', '/anime ']) {
      const input = prefix + name + ' scenery';
      await send('alice', input);
      assert.deepEqual(sent.splice(0), ['权限不足。'], input);
      assert.deepEqual(requests, [], input);
    }
    await send('admin', '/danbooru ' + name + ' scenery');
    assert.deepEqual(requests.splice(0), [endpoint]);
    sent.length = 0;
  }
});

test('Koishi checks the page option before any lookup for each supported flag position', async t => {
  const { app, send, sent } = await setup(t, {}, { beforePlugin: attachTestUsers });
  app.$commander.get('danbooru.posts')._options.page.permissions = ['authority:3'];
  const pages = [];
  t.mock.method(globalThis, 'fetch', async input => {
    pages.push(new URL(input).searchParams.get('page'));
    return Response.json([]);
  });
  for (const command of ['/danbooru.posts', '/danbooru posts']) {
    for (const args of ['--page 2 scenery', 'scenery --page 2', '-p 2 scenery', 'scenery -p 2', 'scenery --page=2']) {
      const input = command + ' ' + args;
      await send('alice', input);
      assert.deepEqual(sent.splice(0), ['权限不足。'], input);
      assert.deepEqual(pages, [], input);
    }
  }
  // A quoted search string must not turn into a page option after the permission check.
  await send('alice', '/danbooru.posts "scenery --page 2"');
  assert.match(sent.pop(), /用法/);
  assert.deepEqual(pages, []);
  await send('alice', '/danbooru.posts scenery');
  await send('admin', '/danbooru posts scenery -p 2');
  assert.deepEqual(pages, ['1', '2']);
});

test('chat and legacy browse accept only decimal page numbers from 1 to 1000', async t => {
  const { app, send, sent } = await setup(t);
  const pages = [];
  t.mock.method(globalThis, 'fetch', async input => {
    pages.push(new URL(input).searchParams.get('page'));
    return Response.json([]);
  });
  for (const flag of ['-p 1e2', '--page=0x10', '-p 02', '--page +2', '-p 2.0', '-p 1_000',
    '--page= 2', '-p', '-p 0', '--page 1001', '--page=2 -p 3']) {
    const query = 'posts sky ' + flag;
    await send('alice', '/danbooru ' + query);
    const usage = await app.danbooru.browse(query);
    assert.match(usage, /^用法/, flag);
    assert.equal(sent.pop(), usage, flag);
  }
  assert.deepEqual(pages, []);
  for (const query of ['posts -p 1 sky', 'posts sky --page=1000']) {
    await send('alice', '/danbooru ' + query);
    assert.equal(sent.pop(), await app.danbooru.browse(query));
  }
  assert.deepEqual(pages, ['1', '1', '1000', '1000']);
});

test('custom prefixes, negative tags and duplicate pagination use the same parser', async t => {
  const { send, sent } = await setup(t, {}, { prefix: ['!'] });
  const queries = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const params = new URL(url).searchParams;
    queries.push([params.get('tags'), params.get('page')]);
    return Response.json([]);
  });
  for (const command of ['!anime posts', '!danbooru.posts']) {
    await send('alice', command + ' -pink_hair --page=3');
    await send('alice', command + ' --page 2 --page 3');
    assert.match(sent.at(-1), /用法/);
  }
  assert.deepEqual(queries, [['-rating:e -pink_hair', '3'], ['-rating:e -pink_hair', '3']]);
});

test('an existing anime command keeps working alongside the Danbooru command and service', async t => {
  const { app, draw, send, sent } = await setup(t, {}, {
    beforePlugin(ctx) { ctx.command('anime').action(() => 'existing anime'); },
  });
  assert.ifError(draw.runtime.error);
  assert.ok(draw.isActive);
  assert.ok(app.danbooru);
  const request = t.mock.method(globalThis, 'fetch', assert.fail);
  await send('alice', '/anime');
  await send('alice', '/danbooru help');
  assert.equal(sent[0], 'existing anime');
  assert.match(sent[1], /图库命令/);
  assert.doesNotMatch(sent[1], /\/anime/);
  assert.equal(request.mock.callCount(), 0);
});

test('reloading with ratings disabled cancels the old download without sending an image, caption or error', async t => {
  const { app, draw, send, sent } = await setup(t);
  const file = 'https://cdn.donmai.us/original/late.jpg';
  let release, started;
  const downloading = new Promise(resolve => { started = resolve; });
  const network = t.mock.method(globalThis, 'fetch', async (url, { signal }) => {
    if (url !== file) return Response.json({ id: 42, rating: 'g', tag_string: 'sky', file_url: file });
    started(signal);
    // Simulate a transport which still completes after the caller aborts.
    return new Promise(resolve => { release = resolve; });
  });
  const command = send('alice', '/danbooru post 42');
  const signal = await Promise.race([downloading, command.then(() => assert.fail('download never started'))]);
  await draw.dispose();
  app.plugin(plugin, { ratings: [] });
  await app.lifecycle.flush();
  assert.deepEqual(app.danbooru.config.ratings, []);
  assert.equal(signal.aborted, true);
  release(new Response(jpeg));
  await command;
  assert.deepEqual(sent, []);
  assert.equal(network.mock.callCount(), 2);
  await send('alice', '/danbooru.post 42');
  assert.match(sent.at(-1), /暂停展示作品/);
});

test('autocomplete suggests executable tags and getPost honors the same visibility as info', async t => {
  const { app, send, sent } = await setup(t);
  const network = t.mock.method(globalThis, 'fetch', async url => {
    if (new URL(url).pathname === '/autocomplete.json') {
      return Response.json(['Help', 'POST', 'ai_generated', 'ai-assisted', 'sky', 'Sky'].map(value => ({ value })));
    }
    return Response.json({ id: 42, rating: 'g', tag_string: 'sky' });
  });
  assert.equal(await app.danbooru.searchTags('sky'), '发送任一命令即可按标签抽图\n/danbooru sky');
  assert.match(await app.danbooru.random(['ai_generated']), /已被排除/);
  assert.equal(network.mock.callCount(), 1);
  assert.equal(await app.danbooru.getPost(42), undefined);
  await send('alice', '/anime info 42');
  assert.match(sent[0], /匿名不可见/);
});

test('optional Koishi HTTP settings reach API and CDN requests without bypassing stream limits or status checks', async t => {
  const { app } = await setup(t, {}, {
    beforePlugin(ctx) {
      ctx.plugin(require('@koishijs/plugin-http').default, { headers: { 'X-Test-Transport': 'koishi' } });
    },
  });
  const requests = [];
  let cancelled = false;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push([new URL(url).hostname, options.headers.get('X-Test-Transport'), options.redirect]);
    if (new URL(url).hostname === 'cdn.donmai.us') {
      return new Response(new ReadableStream({ cancel() { cancelled = true; } }), {
        headers: { 'Content-Length': '5000001' },
      });
    }
    if (new URL(url).pathname === '/posts/42.json') {
      return Response.json({ id: 42, rating: 'g', tag_string: 'sky', file_url: 'https://cdn.donmai.us/original/art.jpg' });
    }
    return new Response(null, { status: 429 });
  });
  assert.match(await app.danbooru.browse('post 42'), /没有可发送/);
  assert.equal(cancelled, true);
  await assert.rejects(app.danbooru.getPost(43), err => err.cause?.status === 429);
  await assert.rejects(app.danbooru.searchTags('sky'), err => err.cause?.status === 429);
  assert.deepEqual(requests, [
    ['danbooru.donmai.us', 'koishi', 'error'],
    ['cdn.donmai.us', 'koishi', 'error'],
    ['danbooru.donmai.us', 'koishi', 'error'],
  ]);
});

test('works across platforms via standard Koishi commands and honors user/group access controls', async t => {
  const { send, sent } = await setup(t, { allowedUsers: ['alice'], groupChat: true, excludedTags: [] }, { platform: 'discord' });
  const imageUrl = 'https://cdn.donmai.us/original/00/00/art.png';
  let metadataRequests = 0, imageRequests = 0;
  const request = t.mock.method(globalThis, 'fetch', async url => {
    if (url === imageUrl) {
      if (++imageRequests === 1) return new Response(null, { status: 503 });
      return new Response(png);
    }
    assert.equal(new URL(url).searchParams.get('tags'), '-rating:e');
    if (++metadataRequests === 1) throw new TypeError('fetch failed', { cause: Object.assign(Error('connection reset'), { code: 'ECONNRESET' }) });
    return Response.json({ id: 100, rating: 's', created_at: '2026-01-01T00:00:00Z',
      file_url: imageUrl, tag_string: 'sky', tag_string_artist: '插画师', pixiv_id: 1234567 });
  });
  await send('outsider', '/danbooru search 初音');
  await send('outsider', '/danbooru.posts scenery');
  assert.deepEqual(sent, []);
  assert.equal(request.mock.callCount(), 0);

  await send('alice', '/ANIME');
  await send('alice', '<at id="bot"/> danbooru', false);
  assert.equal(request.mock.callCount(), 6);
  assert.equal(sent.length, 4);
  for (const index of [0, 2]) {
    const [image] = h.parse(sent[index]);
    assert.equal(image.type, 'img');
    assert.equal(image.attrs.src, 'data:image/png;base64,' + png.toString('base64'));
    assert.equal(sent[index + 1], '画师 插画师 · Pixiv 作品 1234567 · Danbooru 图号 100');
  }
});

test('default config works out of the box and groupChat: false restricts to direct messages', async t => {
  const { send, sent } = await setup(t, { groupChat: false }, { platform: 'qq', prefix: undefined });
  const imageUrl = 'https://cdn.donmai.us/original/art.jpg';
  const image = jpeg;
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === imageUrl) return new Response(image);
    return Response.json({ id: 55, rating: 'g', tag_string: 'scenery', file_url: imageUrl });
  });
  await send('anyone', '<at id="bot"/> /danbooru', false);
  assert.deepEqual(sent, []);
  await send('anyone', '/danbooru');
  assert.equal(sent.at(-1), 'Danbooru 图号 55');
});

test('tag search skips excluded tags, supports both dot and space subcommands, and escapes output only in command layer', async t => {
  const { app, send, sent } = await setup(t, {});
  const imageUrl = 'https://cdn.donmai.us/original/art.jpg';
  const image = jpeg;
  const urls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    urls.push(new URL(url));
    if (url === imageUrl) return new Response(image);
    if (urls.at(-1).pathname === '/autocomplete.json') {
      assert.equal(urls.at(-1).searchParams.get('limit'), '10');
      return Response.json([
        { value: 'hatsune_miku' }, { value: 'dungeons_&_dragons' }, { value: 'hatsune_miku' },
        { value: 'furry' }, { value: '<at/>' }, { value: '-snow' },
      ]);
    }
    return Response.json({ id: 42, rating: 'g', file_url: imageUrl, tag_string: 'hatsune_miku snow' });
  });
  // Service returns raw unescaped text.
  const serviceResult = await app.danbooru.searchTags('dungeons');
  assert.match(serviceResult, /dungeons_&_dragons/);
  assert.doesNotMatch(serviceResult, /&amp;/);

  await send('alice', '<at id="bot"/> /danbooru SEARCH 初音', false);
  assert.equal(urls.at(-1).searchParams.get('search[type]'), 'tag');
  assert.equal(urls.at(-1).searchParams.get('search[query]'), '初音');
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].split('\n').slice(1), ['/danbooru hatsune_miku', '/danbooru dungeons_&amp;_dragons']);

  await send('alice', '/danbooru.search 初音');
  assert.equal(sent.length, 2);

  await send('alice', '/danbooru hatsune_miku');
  await send('alice', '/danbooru hatsune_miku SNOW');
  assert.deepEqual(urls.filter(url => url.pathname === '/posts/random.json').map(url => url.searchParams.get('tags')),
    ['-rating:e hatsune_miku -male_focus', '-rating:e hatsune_miku snow']);
  for (const index of [2, 4]) {
    assert.equal(h.parse(sent[index])[0].type, 'img');
    assert.equal(sent[index + 1], 'Danbooru 图号 42');
  }
});

test('default draws exclude all five configured subjects and allow scenery and animal ears', async t => {
  const { send, sent } = await setup(t);
  const candidates = ['male_focus', 'yaoi', 'furry', 'monster_girl', 'monster_boy', '1girl animal_ears', 'scenery no_humans'];
  const downloads = [];
  const image = jpeg;
  let id = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    const { hostname, pathname, searchParams } = new URL(url);
    if (hostname === 'cdn.donmai.us') {
      downloads.push(pathname);
      return new Response(image);
    }
    assert.equal(searchParams.get('tags'), '-rating:e -male_focus -yaoi');
    const tag_string = candidates[id++];
    return Response.json({ id, rating: 'g', tag_string, file_url: 'https://cdn.donmai.us/original/' + id + '.jpg' });
  });
  await send('alice', '/danbooru');
  assert.match(sent.at(-1), /没抽到符合/);
  await send('alice', '/danbooru');
  assert.equal(sent.at(-1), 'Danbooru 图号 6');
  await send('alice', '/danbooru');
  assert.equal(sent.at(-1), 'Danbooru 图号 7');
  assert.deepEqual(downloads, ['/original/6.jpg', '/original/7.jpg']);
});

test('enforces command and configured exclusions before downloading media', async t => {
  const { send, sent } = await setup(t, { excludedTags: ['Comic', 'monochrome', 'watermark'] });
  const imageUrl = 'https://cdn.donmai.us/original/art.jpg';
  const image = jpeg;
  const queries = [];
  let downloads = 0;
  let candidates = [];
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === imageUrl) {
      downloads++;
      return new Response(image);
    }
    queries.push(new URL(url).searchParams.get('tags'));
    return Response.json({ id: 42, rating: 'g', file_url: imageUrl, tag_string: candidates.shift() });
  });

  for (const args of ['comic', '-snow SNOW']) {
    await send('alice', '/danbooru ' + args);
    assert.match(sent.at(-1), /标签已被排除/);
  }
  assert.deepEqual(queries, []);

  candidates = [undefined, 'art watermark', 'comic_book male_focus'];
  await send('alice', '/danbooru');
  assert.equal(sent.at(-1), 'Danbooru 图号 42');
  assert.deepEqual(queries.splice(0), Array(3).fill('-rating:e -comic -monochrome'));
  assert.equal(downloads, 1);

  candidates = ['hatsune_miku snow', 'hatsune_miku comic', 'hatsune_miku snowman'];
  await send('alice', '/danbooru hatsune_miku -SNOW');
  assert.equal(sent.at(-1), 'Danbooru 图号 42');
  assert.deepEqual(queries.splice(0), Array(3).fill('-rating:e hatsune_miku -snow'));
  assert.equal(downloads, 2);

  candidates = ['snow', 'rain', 'watermark'];
  await send('alice', '/danbooru -snow -rain');
  assert.match(sent.at(-1), /没抽到符合这些标签/);
  assert.deepEqual(queries, Array(3).fill('-rating:e -snow -rain'));
  assert.equal(downloads, 2);
});

test('reports invalid input, empty searches, filtered draws and rate limits separately', async t => {
  const { send, sent } = await setup(t);
  const request = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 429 }));
  for (const args of ['search', 'snow sky night', 'snow -sky -night', 'rating:e', '-', '--snow', '-rating:e', '-*', '~snow', '*']) {
    await send('alice', '/danbooru ' + args);
    assert.match(sent.at(-1), /\/danbooru search 初音/);
  }
  assert.equal(request.mock.callCount(), 0);
  request.mock.mockImplementationOnce(async () => Response.json([]), 0);
  request.mock.mockImplementationOnce(async () => new Response(null, { status: 404 }), 1);
  for (let i = 2; i < 5; i++) {
    request.mock.mockImplementationOnce(async () => Response.json({ id: 42, rating: 'g', tag_string: 'snow ai_generated',
      file_url: 'https://cdn.donmai.us/original/art.jpg' }), i);
  }
  await send('alice', '/danbooru search missing');
  assert.match(sent.at(-1), /没有找到匹配的标签/);
  await send('alice', '/danbooru missing');
  assert.match(sent.at(-1), /没抽到符合这些标签/);
  await send('alice', '/danbooru snow');
  assert.match(sent.at(-1), /没抽到符合这些标签/);
  await send('alice', '/danbooru search snow');
  assert.match(sent.at(-1), /过于频繁/);
  assert.equal(request.mock.callCount(), 6);
});

test('skips explicit, AI-tagged and foreign media before reporting failure', async t => {
  const { send, sent } = await setup(t, { excludedTags: [] });
  const request = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 429 }));
  const art = { id: 100, rating: 'g', tag_string: 'sky', created_at: '2015-01-01T00:00:00Z', file_url: 'https://cdn.donmai.us/original/art.png' };
  request.mock.mockImplementationOnce(async () => Response.json({ ...art, rating: 'e' }), 0);
  request.mock.mockImplementationOnce(async () => Response.json({ ...art, tag_string: 'ai-assisted' }), 1);
  request.mock.mockImplementationOnce(async () => Response.json({ ...art, file_url: 'https://example.test/art.png' }), 2);
  await send('alice', '/danbooru');
  await send('alice', '/danbooru');
  assert.equal(request.mock.callCount(), 4);
  assert.ok(request.mock.calls.every(call => call.arguments[0].startsWith('https://danbooru.donmai.us/posts/random.json?')));
  assert.deepEqual(sent, ['没抽到符合条件的可发送插画，请再试一次。', '图库查询过于频繁，请稍后再试。']);
});

test('plugin exposes danbooru Koishi service to consumers and disposes it cleanly', async t => {
  const { app, draw, send, sent } = await setup(t, { ratings: ['g'], excludedTags: ['furry'] });
  const file = 'https://cdn.donmai.us/original/art.jpg';
  const bytes = jpeg;
  const post = { id: 42, rating: 'g', tag_string: 'hatsune_miku', tag_string_artist: 'artist', file_url: file };
  t.mock.method(globalThis, 'fetch', async input => {
    if (input === file) return new Response(bytes);
    const { pathname } = new URL(input);
    if (pathname === '/autocomplete.json') return Response.json([{ value: 'hatsune_miku' }, { value: 'furry' }]);
    if (pathname === '/posts/random.json') return Response.json(post);
    if (pathname === '/posts/42.json') return Response.json(post);
    if (pathname === '/posts/99.json') return Response.json({ ...post, id: 99, tag_string: 'furry' });
    if (pathname === '/explore/posts/popular.json') return Response.json([post]);
    assert.fail(pathname);
  });

  let api, disposed = false;
  app.inject(['danbooru'], ctx => {
    api = ctx.danbooru;
    ctx.on('dispose', () => { disposed = true; });
  });
  await app.lifecycle.flush();
  const { Context } = require('koishi');
  const service = app.get('danbooru');
  const owner = Reflect.getOwnPropertyDescriptor(service, Context.current)?.value;
  assert.equal(owner?.scope?.uid, draw.runtime.uid);
  assert.equal(Object.prototype.propertyIsEnumerable.call(service, Context.current), false);
  assert.ok(api);
  assert.deepEqual(api.config, { ratings: ['g'], excludedTags: ['furry'], enableBrowse: true });
  assert.equal(Object.isFrozen(api.config), true);
  assert.equal(Object.isFrozen(api.config.ratings), true);
  assert.equal(api.isAllowed(post), true);
  assert.equal(api.isAllowed({ ...post, rating: 'e' }), false);
  assert.equal(await api.searchTags('miku'), '发送任一命令即可按标签抽图\n/danbooru hatsune_miku');
  const drawn = await api.random(['Hatsune_Miku', 'hatsune_miku', 'snow']);
  assert.deepEqual(drawn.bytes, bytes);
  assert.equal(drawn.id, 42);
  assert.match(await api.random(['not valid', 123]), /最多填写两个/);
  assert.match(await api.random(Array(1)), /最多填写两个/);
  assert.equal((await api.getPost(42)).id, 42);
  assert.equal(await api.getPost(99), undefined);
  assert.equal((await api.popular('2026-12-05', 'day', 1)).length, 1);
  assert.equal((await api.readArtwork(post)).id, 42);
  assert.equal((await api.browse('post 42')).id, 42);
  assert.equal(api.formatError(Error('x', { cause: { status: 429 } })), '图库查询过于频繁，请稍后再试。');

  await draw.dispose();
  assert.equal(disposed, true);
  assert.equal(app.danbooru, undefined);
  await send('alice', '/danbooru search');
  assert.deepEqual(sent, []);
});

test('enableBrowse: false omits browse subcommands while keeping random draws and draw help', async t => {
  const { app, send, sent } = await setup(t, { enableBrowse: false });
  assert.equal(app.$commander.get('danbooru.posts'), undefined);
  assert.ok(app.$commander.get('danbooru.search'));
  const request = t.mock.method(globalThis, 'fetch', assert.fail);
  await send('alice', '/danbooru help');
  assert.match(sent[0], /随机抽图/);
  assert.doesNotMatch(sent[0], /posts/);
  assert.equal(request.mock.callCount(), 0);
});

test('standard Koishi subcommands support both dot and space invocation, paging options, and escape output', async t => {
  const { app, send, sent } = await setup(t, { ratings: ['e'] });
  assert.ok(app.$commander.get('danbooru.posts'));
  assert.ok(app.$commander.get('danbooru.post'));
  const file = 'https://cdn.donmai.us/original/art.jpg';
  const bytes = jpeg;
  const post = { id: 42, file_url: file, rating: 'e', tag_string: 'scenery', tag_string_artist: '<at id="bot"/>' };
  const pages = [];
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === file) return new Response(bytes);
    const parsed = new URL(url);
    if (parsed.pathname === '/posts/42.json') return Response.json(post);
    if (parsed.pathname === '/posts.json') {
      pages.push({ page: parsed.searchParams.get('page'), tags: parsed.searchParams.get('tags') });
      return Response.json([post]);
    }
    assert.equal(parsed.pathname, '/tags.json');
    return new Response(null, { status: 429 });
  });
  await send('alice', '/danbooru info 42');
  assert.match(sent[0], /&lt;at/);
  await send('alice', '/danbooru.post 42');
  assert.equal(h.parse(sent[1])[0].type, 'img');
  assert.match(sent[2], /Danbooru 图号 42/);
  await send('alice', '/danbooru.posts -p 3 scenery');
  await send('alice', '/danbooru posts scenery --page 2');
  assert.deepEqual(pages, [
    { page: '3', tags: 'rating:e scenery' },
    { page: '2', tags: 'rating:e scenery' },
  ]);
  await send('alice', '/danbooru.tags snow');
  assert.match(sent.at(-1), /过于频繁/);
});

test('rating selection filters rankings, direct post access and random draws before download', async t => {
  const { send, sent } = await setup(t, { ratings: ['e'] });
  const file = 'https://cdn.donmai.us/original/art.jpg';
  const image = jpeg;
  const posts = ['g', 'e', 'e'].map((rating, i) => ({
    id: i + 1, rating, tag_string: i === 1 ? 'snow furry' : 'snow', file_url: file,
  }));
  let draws = 0, downloads = 0;
  t.mock.method(globalThis, 'fetch', async input => {
    if (input === file) { downloads++; return new Response(image); }
    const url = new URL(input);
    if (url.pathname === '/explore/posts/popular.json') return Response.json(posts);
    if (url.pathname === '/posts/random.json') {
      assert.equal(url.searchParams.get('tags'), 'rating:e snow -male_focus');
      return Response.json(posts[draws++]);
    }
    const match = /^\/posts\/([1-3])\.json$/.exec(url.pathname);
    assert.ok(match, url.pathname);
    return Response.json(posts[Number(match[1]) - 1]);
  });
  await send('alice', '/danbooru popular');
  assert.match(sent.at(-1), /3\. \/danbooru post 3 · E/);
  assert.doesNotMatch(sent.at(-1), /post [12]/);
  await send('alice', '/danbooru post 1');
  assert.match(sent.at(-1), /已被过滤/);
  assert.equal(downloads, 0);
  await send('alice', '/danbooru post 3');
  assert.equal(sent.at(-1), 'Danbooru 图号 3');
  await send('alice', '/danbooru snow');
  assert.equal(sent.at(-1), 'Danbooru 图号 3');
  assert.equal(draws, 3);
  assert.equal(downloads, 2);
});

test('rating selections translate to gallery filters and empty selection pauses draws', async t => {
  const { handleDraw } = require('../draw.cjs');
  assert.deepEqual(plugin.Config({}).ratings, ['g', 's', 'q']);
  assert.throws(() => plugin.Config({ ratings: ['x'] }));
  const queries = [];
  t.mock.method(globalThis, 'fetch', async input => {
    queries.push(new URL(input).searchParams.get('tags'));
    return new Response(null, { status: 404 });
  });
  for (const allowedRatings of [['g', 'e'], ['g', 's', 'q', 'e']]) {
    await handleDraw({}, console, 'sky snow', { excludedTags: [], allowedRatings });
  }
  const { send, sent } = await setup(t, { ratings: [] });
  await send('alice', '/danbooru');
  assert.match(sent.at(-1), /未启用任何作品分级/);
  await send('alice', '/danbooru help');
  assert.match(sent.at(-1), /当前作品分级 全部关闭/);
  assert.deepEqual(queries, ['-rating:s -rating:q sky snow', 'sky snow']);
});

test('duplicate draw tags deduplicate and missing large_file_url falls back to file_url', async t => {
  const { send, sent } = await setup(t, { excludedTags: ['furry'] });
  const large = 'https://cdn.donmai.us/sample/sample-art.jpg';
  const original = 'https://cdn.donmai.us/original/art.jpg';
  const image = jpeg;
  const queries = [];
  t.mock.method(globalThis, 'fetch', async input => {
    if (input === large) return new Response(null, { status: 404 });
    if (input === original) return new Response(image);
    queries.push(new URL(input).searchParams.get('tags'));
    return Response.json({ id: 77, rating: 'g', tag_string: 'cat_ears', large_file_url: large, file_url: original });
  });
  await send('alice', '/danbooru cat_ears CAT_EARS');
  assert.deepEqual(queries, ['-rating:e cat_ears -furry']);
  assert.equal(sent.at(-1), 'Danbooru 图号 77');
});

function installHelp(ctx) {
  const addHelp = cmd => ctx.command(cmd.name)
    .option('help', '-h, --help', { hidden: true })
    .before(({ options }) => { if (options.help) return 'HELP ' + cmd.name; }, true);
  for (const cmd of ctx.$commander._commandList) addHelp(cmd);
  ctx.on('command-added', addHelp);
}

async function checkCommandOptions(t, order) {
  const { app, send, sent } = await setup(t, { excludedTags: [] }, { beforePlugin: order === 'before' ? installHelp : undefined });
  const imageUrl = 'https://cdn.donmai.us/original/art.jpg';
  const image = jpeg;
  const calls = [];
  t.mock.method(globalThis, 'fetch', async input => {
    if (input === imageUrl) return new Response(image);
    const parsed = new URL(input);
    calls.push({ pathname: parsed.pathname, tags: parsed.searchParams.get('tags'), page: parsed.searchParams.get('page') });
    if (parsed.pathname === '/posts/random.json') return Response.json({ id: 88, rating: 'g', tag_string: 'scenery', file_url: imageUrl });
    return Response.json([{ id: 88, rating: 'g', tag_string: 'scenery', score: 5, file_url: imageUrl }]);
  });

  if (order === 'after') app.plugin(installHelp);
  await app.lifecycle.flush();
  await send('alice', '/danbooru --help');
  await send('alice', '/danbooru.posts -h');
  await send('alice', '/danbooru posts --help');
  await send('alice', '/anime search -h');
  assert.deepEqual(sent, ['HELP danbooru', 'HELP danbooru.posts', 'HELP danbooru.posts', 'HELP danbooru.search']);
  assert.deepEqual(calls, []);

  await send('alice', '/danbooru -hatsune_miku -pink_hair');
  await send('alice', '/danbooru.posts -pink_hair');
  await send('alice', '/danbooru.posts -highres');
  await send('alice', '/danbooru.posts -p 3 scenery');
  await send('alice', '/danbooru posts -p 3 scenery');
  await send('alice', '/danbooru.posts scenery -p 2');
  await send('alice', '/danbooru.posts -p 0 scenery');
  await send('alice', '/danbooru.posts scenery --page 2 -p 3');

  assert.deepEqual(calls, [
    { pathname: '/posts/random.json', tags: '-rating:e -hatsune_miku -pink_hair', page: null },
    { pathname: '/posts.json', tags: '-rating:e -pink_hair', page: '1' },
    { pathname: '/posts.json', tags: '-rating:e -highres', page: '1' },
    { pathname: '/posts.json', tags: '-rating:e scenery', page: '3' },
    { pathname: '/posts.json', tags: '-rating:e scenery', page: '3' },
    { pathname: '/posts.json', tags: '-rating:e scenery', page: '2' },
  ]);
  assert.match(sent.at(-2), /用法 \/danbooru posts/);
  assert.match(sent.at(-1), /用法 \/danbooru posts/);
}

for (const order of ['before', 'after']) {
  test('negative tags, help and page flags coexist with help loaded ' + order + ' Danbooru',
    t => checkCommandOptions(t, order));
}

test('group replies use the active prefix for follow-up commands without rewriting gallery text', async t => {
  const { app, send, sent } = await setup(t, {}, { prefix: ['!'] });
  const { post } = require('./fixtures/gallery.json');
  t.mock.method(globalThis, 'fetch', async url => {
    const { pathname } = new URL(url);
    if (pathname === '/autocomplete.json') return Response.json([{ value: 'sky' }]);
    if (pathname === '/posts.json') return Response.json(Array(8).fill(post));
    if (pathname === '/posts/42.json') return Response.json({ ...post, parent_id: 7, source: 'source /danbooru' });
    assert.fail(pathname);
  });
  await send('alice', '!anime search sky', false);
  assert.ok(sent.pop().endsWith('!danbooru sky'));
  assert.ok((await app.danbooru.searchTags('sky')).endsWith('/danbooru sky'));
  await send('alice', '!danbooru posts sky', false);
  const listing = sent.pop();
  assert.match(listing, /1\. !danbooru post 42/);
  const next = listing.split('继续浏览 ')[1];
  assert.equal(next, '!danbooru posts sky --page 2');
  await send('alice', next, false);
  assert.match(sent.pop(), /第 2 页/);
  await send('alice', '!danbooru info 42', false);
  assert.match(sent.pop(), /source \/danbooru\n父图 !danbooru info 7/);
  await send('alice', '!danbooru sky invalid tags', false);
  assert.match(sent.pop(), /!danbooru search 初音/);
});

test('mentions and Koishi help examples use the prefix configured for the current session', async t => {
  const { app, send, sent } = await setup(t, {}, {
    prefix: session => session.isDirect ? ['?'] : ['!', '#'],
  });
  const usage = app.$commander.get('danbooru')._usage;
  const group = await send('alice', '<at id="bot"/> anime help', false);
  assert.match(sent.pop(), /!danbooru posts scenery --page 2/);
  assert.match(await usage(group), /!danbooru search 初音/);
  const direct = await send('alice', 'danbooru search');
  assert.match(sent.pop(), /\?danbooru search 初音/);
  assert.match(await usage(direct), /\?danbooru hatsune_miku/);
  const explicit = await send('alice', '#danbooru help', false);
  assert.match(sent.pop(), /#danbooru search 关键词/);
  assert.match(await usage(explicit), /#danbooru posts scenery/);
});

test('Koishi-escaped prefixes appear exactly once in replies and command usage', async t => {
  const { app, send, sent } = await setup(t, { enableBrowse: false }, { prefix: ['&'] });
  const session = await send('alice', '&amp;danbooru help', false);
  assert.match(sent.pop(), /&amp;danbooru search 关键词/);
  const usage = await app.$commander.get('danbooru')._usage(session);
  assert.match(usage, /&amp;danbooru search 初音/);
  assert.doesNotMatch(usage, /posts scenery/);
  await send('alice', '<at id="bot"/> danbooru search', false);
  assert.match(sent.pop(), /&amp;danbooru search 初音/);
});

test('follow-up commands avoid an occupied slash alias when Koishi has no prefix', async t => {
  const { app, send, sent } = await setup(t, {}, {
    prefix: [''],
    beforePlugin(ctx) { ctx.command('foreign [args:text]').alias('/danbooru').action(() => 'foreign'); },
  });
  await send('alice', '/danbooru help', false);
  assert.equal(sent.pop(), 'foreign');
  const session = await send('alice', 'anime help', false);
  assert.match(sent.pop(), /\ndanbooru \[标签\]/);
  assert.ok(!app.$commander.available(session).some(name => name.startsWith('/danbooru.')));
  assert.doesNotMatch(await app.$commander.get('danbooru')._usage(session), /\/danbooru/);
  await send('alice', 'danbooru search', false);
  assert.match(sent.pop(), /例如 danbooru search 初音/);
});
