'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { App, Bot, h } = require('koishi');
const plugin = require('..');

async function setup(t, config) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'koishi-draw-'));
  const app = new App();
  app.baseDir = root;
  const sent = [];
  class TestBot extends Bot {
    async start() { this.online(); }
    async stop() {}
    async sendMessage(_channel, content) { sent.push(h.normalize(content).join('')); return ['reply']; }
  }
  let bot;
  const botFork = app.plugin(ctx => { bot = new TestBot(ctx, {}, 'qq'); bot.user = { id: 'bot' }; });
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

test('standalone /anime retries interrupted requests and returns images only in allowed QQ chats', async t => {
  const { send, sent } = await setup(t, { allowedUsers: ['alice'], groupChat: true, animeExcludedTags: [] });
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
  await send('outsider', '/anime search 初音');
  await send('alice', '/anime snow', false);
  assert.deepEqual(sent, []);
  assert.equal(request.mock.callCount(), 0);

  await send('alice', '/ANIME');
  await send('alice', '<at id="bot"/> /anime', false);
  assert.equal(request.mock.callCount(), 6);
  assert.equal(sent.length, 4);
  for (const index of [0, 2]) {
    const [image] = h.parse(sent[index]);
    assert.equal(image.type, 'img');
    assert.equal(image.attrs.src, 'data:image/png;base64,' + png.toString('base64'));
    assert.equal(sent[index + 1], '画师 插画师 · Pixiv 作品 1234567 · Danbooru 图号 100');
  }
});

test('/anime searches tag aliases and draws from the selected tags', async t => {
  const { send, sent } = await setup(t, { allowedUsers: ['alice'], groupChat: true });
  const imageUrl = 'https://cdn.donmai.us/original/art.jpg';
  const image = Buffer.alloc(40);
  image.set([0xff, 0xd8, 0xff]);
  const urls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    urls.push(new URL(url));
    if (url === imageUrl) return new Response(image);
    if (urls.at(-1).pathname === '/autocomplete.json') return Response.json([
      { value: 'hatsune_miku' }, { value: 'hatsune_miku_(cosplay)' }, { value: 'hatsune_miku' }, { value: '<at/>' }, { value: '-snow' },
    ]);
    return Response.json({ id: 42, rating: 'g', file_url: imageUrl, tag_string: 'hatsune_miku hatsune_miku_(cosplay) snow' });
  });
  await send('alice', '<at id="bot"/> /anime SEARCH 初音', false);
  assert.equal(urls[0].searchParams.get('search[type]'), 'tag');
  assert.equal(urls[0].searchParams.get('search[query]'), '初音');
  assert.equal(sent.length, 1);
  const [prompt, first, second] = sent[0].split('\n');
  assert.ok(prompt);
  assert.deepEqual(sent[0].split('\n').slice(1), ['/anime hatsune_miku', '/anime hatsune_miku_(cosplay)']);
  await send('alice', first);
  await send('alice', second + ' SNOW');
  assert.deepEqual(urls.filter(url => url.pathname === '/posts/random.json').map(url => url.searchParams.get('tags')),
    ['-rating:e hatsune_miku -male_focus', '-rating:e hatsune_miku_(cosplay) snow']);
  for (const index of [1, 3]) {
    assert.equal(h.parse(sent[index])[0].type, 'img');
    assert.equal(sent[index + 1], 'Danbooru 图号 42');
  }
});

test('default anime draws exclude all five configured subjects and allow scenery and animal ears', async t => {
  const { send, sent } = await setup(t, { allowedUsers: ['alice'] });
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
  await send('alice', '/anime');
  assert.match(sent.at(-1), /没抽到符合这些标签/);
  await send('alice', '/anime');
  assert.equal(sent.at(-1), 'Danbooru 图号 6');
  await send('alice', '/anime');
  assert.equal(sent.at(-1), 'Danbooru 图号 7');
  assert.deepEqual(downloads, ['/original/6.jpg', '/original/7.jpg']);
});

test('/anime enforces command and configured exclusions before downloading media', async t => {
  const { send, sent } = await setup(t, { allowedUsers: ['alice'], animeExcludedTags: ['Comic', 'monochrome', 'watermark'] });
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
    await send('alice', '/anime ' + args);
    assert.match(sent.at(-1), /标签已被排除/);
  }
  assert.deepEqual(queries, []);

  candidates = [undefined, 'art watermark', 'comic_book male_focus'];
  await send('alice', '/anime');
  assert.equal(sent.at(-1), 'Danbooru 图号 42');
  assert.deepEqual(queries.splice(0), Array(3).fill('-rating:e -comic -monochrome'));
  assert.equal(downloads, 1);

  candidates = ['hatsune_miku snow', 'hatsune_miku comic', 'hatsune_miku snowman'];
  await send('alice', '/anime hatsune_miku -SNOW');
  assert.equal(sent.at(-1), 'Danbooru 图号 42');
  assert.deepEqual(queries.splice(0), Array(3).fill('-rating:e hatsune_miku -snow'));
  assert.equal(downloads, 2);

  candidates = ['snow', 'rain', 'watermark'];
  await send('alice', '/anime -snow -rain');
  assert.match(sent.at(-1), /没抽到符合这些标签/);
  assert.deepEqual(queries, Array(3).fill('-rating:e -snow -rain'));
  assert.equal(downloads, 2);
});

test('/anime reports invalid input, empty searches, filtered draws and service failures separately', async t => {
  const { send, sent } = await setup(t, { allowedUsers: ['alice'] });
  const request = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 429 }));
  for (const args of ['search', 'snow sky night', 'snow -sky -night', 'rating:e', '-', '--snow', '-rating:e', '-*', '~snow', '*']) {
    await send('alice', '/anime ' + args);
    assert.match(sent.at(-1), /\/anime search 初音/);
  }
  assert.equal(request.mock.callCount(), 0);
  request.mock.mockImplementationOnce(async () => Response.json([]), 0);
  request.mock.mockImplementationOnce(async () => new Response(null, { status: 404 }), 1);
  for (let i = 2; i < 5; i++) {
    request.mock.mockImplementationOnce(async () => Response.json({ id: 42, rating: 'g', tag_string: 'snow ai_generated',
      file_url: 'https://cdn.donmai.us/original/art.jpg' }), i);
  }
  await send('alice', '/anime search missing');
  assert.match(sent.at(-1), /没有找到匹配的标签/);
  await send('alice', '/anime missing');
  assert.match(sent.at(-1), /没抽到符合这些标签/);
  await send('alice', '/anime snow');
  assert.match(sent.at(-1), /没抽到符合这些标签/);
  await send('alice', '/anime search snow');
  assert.match(sent.at(-1), /过于频繁/);
  assert.equal(request.mock.callCount(), 6);
});

test('/anime skips explicit, AI-tagged and foreign media before reporting an unavailable gallery', async t => {
  const { send, sent } = await setup(t, { allowedUsers: ['alice'], animeExcludedTags: [] });
  const request = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 429 }));
  const art = { id: 100, rating: 'g', created_at: '2015-01-01T00:00:00Z', file_url: 'https://cdn.donmai.us/original/art.png' };
  request.mock.mockImplementationOnce(async () => Response.json({ ...art, rating: 'e' }), 0);
  request.mock.mockImplementationOnce(async () => Response.json({ ...art, tag_string: 'ai-assisted' }), 1);
  request.mock.mockImplementationOnce(async () => Response.json({ ...art, file_url: 'https://example.test/art.png' }), 2);
  await send('alice', '/anime');
  await send('alice', '/anime');
  assert.equal(request.mock.callCount(), 4);
  assert.ok(request.mock.calls.every(call => call.arguments[0].startsWith('https://danbooru.donmai.us/posts/random.json?')));
  assert.deepEqual(sent, ['二次元图库暂时不可用，请稍后再抽。', '图库查询过于频繁，请稍后再试。']);
});

test('loading and removing the bridge switches command routing', async t => {
  const { app, root, draw, sent, send } = await setup(t, { allowedUsers: ['alice'] });
  const session = await send('alice', '/anime search');
  assert.equal(sent.length, 1);
  assert.match(sent[0], /\/anime search 初音/);
  const commands = new Map();
  const service = {
    dataDir: path.join(root, 'data', 'codex-image-local'),
    registerImageCommand(value) {
      assert.equal(commands.has(value.name), false);
      commands.set(value.name, value);
      return () => { commands.delete(value.name); };
    },
  };
  const bridge = app.plugin(ctx => { ctx.set('chatgptBridge', service); });
  await app.lifecycle.flush();
  assert.deepEqual([...commands.keys()], ['/anime']);
  const command = commands.get('/anime');
  assert.equal(command.buttonId, 'bridge_daily_anime');
  assert.equal(command.accepts(session), true);
  await send('alice', '/anime search'); // The bridge owns command routing while its service exists.
  assert.equal(sent.length, 1);
  await bridge.dispose();
  assert.equal(commands.size, 0);
  await send('alice', '/anime search');
  assert.deepEqual(sent, [sent[0], sent[0]]);
  await draw.dispose();
  await send('alice', '/anime search');
  assert.equal(sent.length, 2);
});

test('config can disable anime draws and the bridge button', async t => {
  const { app, root, send, sent } = await setup(t, { allowedUsers: ['alice'], enableAnime: false });
  const request = t.mock.method(globalThis, 'fetch', assert.fail);
  await send('alice', '/anime');
  assert.deepEqual(sent, []);
  assert.equal(request.mock.callCount(), 0);
  const names = [];
  app.plugin(ctx => {
    ctx.set('chatgptBridge', { dataDir: root, registerImageCommand: spec => {
      names.push(spec.name);
      return () => {};
    } });
  });
  await app.lifecycle.flush();
  assert.deepEqual(names, []);
});

test('gallery browsing shares standalone and bridge routing, escapes text and waits for the image receipt', async t => {
  const { app, send, sent } = await setup(t, { allowedUsers: ['alice'], animeAllowedRatings: ['e'] });
  const file = 'https://cdn.donmai.us/original/art.jpg';
  const bytes = Buffer.alloc(40);
  bytes.set([0xff, 0xd8, 0xff]);
  const post = { id: 42, file_url: file, rating: 'e', tag_string: 'scenery' };
  const requests = t.mock.method(globalThis, 'fetch', async url => {
    if (url === file) return new Response(bytes);
    const { pathname } = new URL(url);
    if (pathname === '/posts/42.json') return Response.json(post);
    if (pathname === '/comments.json') return Response.json([{ post_id: 42, body: '<at id="bot"/>' }]);
    assert.equal(pathname, '/tags.json');
    return new Response(null, { status: 429 });
  });
  await send('outsider', '/anime --post 42');
  await send('alice', '/anime --help', false);
  assert.equal(requests.mock.callCount(), 0);
  const session = await send('alice', '/anime --comments 42');
  assert.match(sent[0], /&lt;at/);
  await send('alice', '/anime --tags snow');
  assert.match(sent[1], /过于频繁/);

  let command, uploaded = false;
  app.plugin(ctx => ctx.set('chatgptBridge', {
    registerImageCommand(spec) { command = spec; return () => {}; },
    async sendCommandImage(s, data, mime) {
      assert.equal(s, session);
      assert.deepEqual(data, bytes);
      assert.equal(mime, 'image/jpeg');
      uploaded = true;
    },
  }));
  await app.lifecycle.flush();
  assert.equal(await command.run(session, '--post 42'), 'Danbooru 图号 42');
  assert.equal(uploaded, true);
  assert.equal(sent.length, 2);
});

test('rating selection filters QQ rankings, direct post access and random draws before download', async t => {
  const { send, sent } = await setup(t, { allowedUsers: ['alice'], animeAllowedRatings: ['e'] });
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
  await send('alice', '/anime --popular');
  assert.match(sent.at(-1), /3\. \/anime --post 3 · E/);
  assert.doesNotMatch(sent.at(-1), /--post [12]/);
  await send('alice', '/anime --post 1');
  assert.match(sent.at(-1), /已被过滤/);
  assert.equal(downloads, 0);
  await send('alice', '/anime --post 3');
  assert.equal(sent.at(-1), 'Danbooru 图号 3');
  await send('alice', '/anime snow');
  assert.equal(sent.at(-1), 'Danbooru 图号 3');
  assert.equal(draws, 3);
  assert.equal(downloads, 2);
});

test('rating selections translate to gallery filters and an empty selection pauses draws', async t => {
  const { drawAnime } = require('../anime.cjs');
  assert.deepEqual(plugin.Config({}).animeAllowedRatings, ['g', 's', 'q']);
  assert.throws(() => plugin.Config({ animeAllowedRatings: ['x'] }));
  const queries = [];
  t.mock.method(globalThis, 'fetch', async input => {
    queries.push(new URL(input).searchParams.get('tags'));
    return new Response(null, { status: 404 });
  });
  for (const ratings of [['g', 'e'], ['g', 's', 'q', 'e']]) {
    await drawAnime({}, console, 'sky snow', undefined, [], ratings);
  }
  const { send, sent } = await setup(t, { allowedUsers: ['alice'], animeAllowedRatings: [] });
  await send('alice', '/anime');
  assert.match(sent.at(-1), /未启用任何作品分级/);
  await send('alice', '/anime --help');
  assert.match(sent.at(-1), /当前作品分级 全部关闭/);
  assert.deepEqual(queries, ['-rating:s -rating:q sky snow', 'sky snow']);
});

test('search filters excluded tags, duplicate draw tags deduplicate and missing large_file_url falls back to file_url', async t => {
  const { send, sent } = await setup(t, { allowedUsers: ['alice'], animeExcludedTags: ['furry'] });
  const large = 'https://cdn.donmai.us/sample/sample-art.jpg';
  const original = 'https://cdn.donmai.us/original/art.jpg';
  const image = Buffer.alloc(40);
  image.set([0xff, 0xd8, 0xff]);
  const queries = [];
  t.mock.method(globalThis, 'fetch', async input => {
    if (input === large) return new Response(null, { status: 404 });
    if (input === original) return new Response(image);
    const url = new URL(input);
    if (url.pathname === '/autocomplete.json') {
      assert.equal(url.searchParams.get('limit'), '10');
      return Response.json([{ value: 'furry' }, { value: 'cat_ears' }]);
    }
    queries.push(url.searchParams.get('tags'));
    return Response.json({ id: 77, rating: 'g', tag_string: 'cat_ears', large_file_url: large, file_url: original });
  });
  await send('alice', '/anime search cat');
  assert.equal(sent.at(-1), '发送任一命令即可按标签抽图\n/anime cat_ears');
  await send('alice', '/anime cat_ears CAT_EARS');
  assert.deepEqual(queries, ['-rating:e cat_ears -furry']);
  assert.equal(sent.at(-1), 'Danbooru 图号 77');
});
