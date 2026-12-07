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
  assert.match(sent.at(-1), /图库暂时不可用/);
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
  assert.deepEqual(sent, ['二次元图库暂时不可用，请稍后再抽。', '二次元图库暂时不可用，请稍后再抽。']);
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
