'use strict';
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
    async sendMessage(_channel, content) { sent.push(h.normalize(content).join('')); return ['reply']; }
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
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { dispose(); reject(Error('Koishi message middleware did not finish')); }, 2000);
      const dispose = app.on('middleware', received => {
        if (received.messageId !== id) return;
        clearTimeout(timer); dispose(); resolve();
      });
      bot.dispatch(session);
    });
    return session;
  };
  return { app, root, draw, sent, send };
}

test('works across platforms via standard Koishi commands and honors user/group access controls', async t => {
  const { send, sent } = await setup(t, { allowedUsers: ['alice'], groupChat: true, excludedTags: [] }, { platform: 'discord' });
  const imageUrl = 'https://cdn.donmai.us/original/00/00/art.png';
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/1qoAAAAASUVORK5CYII=', 'base64');
  let metadataRequests = 0, imageRequests = 0;
  const request = t.mock.method(globalThis, 'fetch', async url => {
    if (url === imageUrl) {
      if (++imageRequests === 1) return new Response(null, { status: 503 });
      return new Response(png);
    }
    assert.equal(new URL(url).searchParams.get('tags'), '-rating:e');
    if (++metadataRequests === 1) throw new TypeError('fetch failed', { cause: Object.assign(Error('connection reset'), { code: 'ECONNRESET' }) });
    return Response.json({ id: 100, rating: 's', created_at: '2026-01-01T00:00:00Z',
      file_url: imageUrl, tag_string_artist: '插画师', pixiv_id: 1234567 });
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
  const image = Buffer.alloc(40);
  image.set([0xff, 0xd8, 0xff]);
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
  const image = Buffer.alloc(40);
  image.set([0xff, 0xd8, 0xff]);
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
  const image = Buffer.alloc(40);
  image.set([0xff, 0xd8, 0xff]);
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
  assert.match(sent.at(-1), /暂时不可用/);
  await send('alice', '/danbooru');
  assert.equal(sent.at(-1), 'Danbooru 图号 6');
  await send('alice', '/danbooru');
  assert.equal(sent.at(-1), 'Danbooru 图号 7');
  assert.deepEqual(downloads, ['/original/6.jpg', '/original/7.jpg']);
});

test('enforces command and configured exclusions before downloading media', async t => {
  const { send, sent } = await setup(t, { excludedTags: ['Comic', 'monochrome', 'watermark'] });
  const imageUrl = 'https://cdn.donmai.us/original/art.jpg';
  const image = Buffer.alloc(40);
  image.set([0xff, 0xd8, 0xff]);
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
  const art = { id: 100, rating: 'g', created_at: '2015-01-01T00:00:00Z', file_url: 'https://cdn.donmai.us/original/art.png' };
  request.mock.mockImplementationOnce(async () => Response.json({ ...art, rating: 'e' }), 0);
  request.mock.mockImplementationOnce(async () => Response.json({ ...art, tag_string: 'ai-assisted' }), 1);
  request.mock.mockImplementationOnce(async () => Response.json({ ...art, file_url: 'https://example.test/art.png' }), 2);
  await send('alice', '/danbooru');
  await send('alice', '/danbooru');
  assert.equal(request.mock.callCount(), 4);
  assert.ok(request.mock.calls.every(call => call.arguments[0].startsWith('https://danbooru.donmai.us/posts/random.json?')));
  assert.deepEqual(sent, ['二次元图库暂时不可用，请稍后再抽。', '图库查询过于频繁，请稍后再试。']);
});

test('plugin exposes danbooru Koishi service to consumers and disposes it cleanly', async t => {
  const { app, draw, send, sent } = await setup(t, { ratings: ['g'], excludedTags: ['furry'] });
  const file = 'https://cdn.donmai.us/original/art.jpg';
  const bytes = Buffer.alloc(40);
  bytes.set([0xff, 0xd8, 0xff]);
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
  const bytes = Buffer.alloc(40);
  bytes.set([0xff, 0xd8, 0xff]);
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
  await send('alice', '/danbooru.tags snow');
  assert.match(sent[1], /过于频繁/);
  await send('alice', '/danbooru.post 42');
  assert.equal(h.parse(sent[2])[0].type, 'img');
  assert.match(sent[3], /Danbooru 图号 42/);
  await send('alice', '/danbooru.posts -p 3 scenery');
  await send('alice', '/danbooru posts scenery --page 2');
  assert.deepEqual(pages, [
    { page: '3', tags: 'rating:e scenery' },
    { page: '2', tags: 'rating:e scenery' },
  ]);
});

test('rating selection filters rankings, direct post access and random draws before download', async t => {
  const { send, sent } = await setup(t, { ratings: ['e'] });
  const file = 'https://cdn.donmai.us/original/art.jpg';
  const image = Buffer.alloc(40);
  image.set([0xff, 0xd8, 0xff]);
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
  const image = Buffer.alloc(40);
  image.set([0xff, 0xd8, 0xff]);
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
  const image = Buffer.alloc(40);
  image.set([0xff, 0xd8, 0xff]);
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
  assert.deepEqual(sent, ['HELP danbooru', 'HELP danbooru.posts']);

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
