'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const plugin = require('..');

function setup(t, settings = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'danbooru-daily-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let now = Date.parse('2026-12-07T09:29:59+08:00');
  t.mock.method(Date, 'now', () => now);
  const posts = [], charts = [], messages = [], uploads = [], warnings = [], downloads = [];
  const image = Buffer.alloc(40);
  image.set([0xff, 0xd8, 0xff]);
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    if (url.hostname === 'cdn.donmai.us') {
      downloads.push(url.pathname);
      return new Response(image);
    }
    assert.equal(url.pathname, '/explore/posts/popular.json');
    assert.equal(url.searchParams.get('scale'), 'day');
    assert.equal(url.searchParams.get('limit'), '10');
    charts.push(url.searchParams.get('date'));
    return Response.json(posts);
  });
  const group = 'group-openid';
  const bot = { selfId: 'bot', platform: 'qq', status: 1, config: {},
    session: event => ({ event, bot, channelId: event.channel.id }),
    internal: {
      async sendFileGuild(id, data) {
        assert.equal(data.srv_send_msg, false);
        uploads.push([id, data.file_name]);
        return { file_info: 'stored' };
      },
      async sendMessage(id, data) {
        assert.equal(data.msg_type, 7);
        assert.deepEqual(data.media, { file_info: 'stored' });
        assert.ok(!('msg_id' in data) && !('event_id' in data));
        messages.push([id, data.content]);
        return { id: 'sent' };
      },
    },
  };
  function load(options = {}) {
    const events = {};
    const config = plugin.Config({ dailyPush: [{ groupId: group, time: '09:30', count: 3 }], ...settings, ...options });
    plugin.apply({ baseDir: root, bots: [bot], filter: () => true, set(name, service) { events[name] = service; },
      logger: () => ({ info() {}, warn: message => warnings.push(message) }),
      on: (event, fn) => { events[event] = fn; }, setTimeout: fn => { events.start = fn; }, setInterval: fn => { events.tick = fn; },
    }, config);
    events.ready?.();
    return events;
  }
  function add(id, extra = {}) {
    posts.push({ id, rating: 'g', tag_string: 'scenery', file_url: 'https://cdn.donmai.us/original/' + id + '.jpg', ...extra });
  }
  return { root, load, add, charts, uploads, downloads, messages, warnings, bot, group,
    at: time => { now = Date.parse(time); } };
}

test('Shanghai schedules deduplicate charts and image downloads across groups and prune expired day dirs', async t => {
  const s = setup(t, { dailyPush: [
    { groupId: 'first', time: '09:30', count: 2 }, { groupId: 'second', time: '09:30', count: 10 },
    { groupId: 'evening', time: '20:00', count: 1 },
  ] });
  const staleDir = path.join(s.root, 'data/danbooru/daily/first/2026-11-01');
  const recentDir = path.join(s.root, 'data/danbooru/daily/first/2026-12-06');
  fs.mkdirSync(staleDir, { recursive: true });
  fs.mkdirSync(recentDir, { recursive: true });
  s.add(1, { rating: 'e' }); s.add(2, { tag_string: 'furry' }); s.add(3, { tag_string: 'ai_assisted' });
  s.add(4, { is_pending: true }); s.add(5); s.add(6, { file_url: 'https://other.invalid/image.jpg' });
  s.add(7); s.add(7); s.add(9, { is_banned: true }); s.add(10); s.add(11);
  const app = s.load();
  await app.start();
  assert.equal(fs.existsSync(staleDir), false, 'stale daily directory older than 14 days should be pruned');
  assert.equal(fs.existsSync(recentDir), true, 'recent daily directory should be retained');
  assert.deepEqual(s.charts, []);
  s.at('2026-12-07T09:30:00+08:00');
  await Promise.all([app.tick(), app.tick()]);
  assert.deepEqual(s.charts, ['2026-12-05']);
  assert.deepEqual(s.downloads.sort(), ['/original/10.jpg', '/original/5.jpg', '/original/7.jpg'],
    'shared artwork images across groups in the same tick must only download once');
  function ranks(group) {
    return s.messages.filter(([id]) => id === group).map(([, content]) => Number(content.match(/第 (\d+) 名/)[1]));
  }
  assert.deepEqual(ranks('first'), [5, 7]);
  assert.deepEqual(ranks('second'), [5, 7, 10]);
  assert.deepEqual(ranks('evening'), []);
  app.dispose();
  s.at('2026-12-07T21:00:00+08:00');
  const restarted = s.load();
  await restarted.start();
  assert.deepEqual(s.charts, ['2026-12-05', '2026-12-06']);
  assert.deepEqual(ranks('first'), [5, 7]);
  assert.deepEqual(ranks('evening'), [5]);
  assert.deepEqual(s.warnings, []);
});

test('lost QQ receipts consume one slot and a restart resumes the remainder without resending', async t => {
  const s = setup(t);
  for (const id of [1, 2, 3, 4]) s.add(id);
  s.at('2026-06-08T10:00:00+08:00');
  const send = s.bot.internal.sendMessage;
  let submissions = 0;
  s.bot.internal.sendMessage = async (...args) => {
    if (++submissions === 2) throw Error('connection lost');
    return send(...args);
  };
  const app = s.load();
  await app.start();
  assert.match(s.warnings[0], /未确认送达/);
  app.dispose();
  const next = s.load();
  await next.start();
  assert.deepEqual(s.uploads.map(([, file]) => file), ['danbooru-1.jpg', 'danbooru-2.jpg', 'danbooru-3.jpg']);
  assert.equal(submissions, 3);
  assert.deepEqual(s.charts, ['2026-06-06', '2026-06-06']);
});

test('confirmed QQ rejection backs off exponentially, can be retried, and dispose prevents late message', async t => {
  const s = setup(t, { dailyPush: [{ groupId: 'group', time: '09:30', count: 1 }] });
  s.add(1);
  s.at('2026-12-07T09:30:00+08:00');
  const send = s.bot.internal.sendMessage;
  s.bot.internal.sendMessage = async () => { throw Object.assign(Error('denied'), { response: { status: 403, data: { code: 400001 } } }); };
  const app = s.load();
  await app.start();
  assert.match(s.warnings[0], /400001/);
  // Still inside initial 5m backoff.
  await app.tick();
  assert.equal(s.uploads.length, 1);
  // After 5m, second rejection triggers 15m backoff.
  s.at('2026-12-07T09:36:00+08:00');
  await app.tick();
  assert.equal(s.uploads.length, 2);
  // At +6m (09:42) still backed off (needs +15m until 09:51).
  s.bot.internal.sendMessage = send;
  s.at('2026-12-07T09:42:00+08:00');
  await app.tick();
  assert.equal(s.messages.length, 0);
  // After 15m backoff expires, delivery succeeds.
  s.at('2026-12-07T09:52:00+08:00');
  await app.tick();
  assert.equal(s.messages.length, 1);
  s.at('2026-12-08T09:30:00+08:00');
  s.bot.internal.sendFileGuild = async () => { app.dispose(); return { file_info: 'late' }; };
  await app.tick();
  assert.equal(s.messages.length, 1);
});

test('empty schedules stay idle and malformed times, counts and duplicate groups are rejected', t => {
  const s = setup(t);
  assert.equal(s.load({ dailyPush: [] }).tick, undefined);
  for (const args of [{ time: '24:00' }, { count: 0 }, { count: 11 }, { count: 1.5 }, { groupId: '*' }]) {
    assert.throws(() => plugin.Config({ dailyPush: [{ groupId: 'group', ...args }] }));
  }
  assert.throws(() => s.load({ dailyPush: [{ groupId: 'same' }, { groupId: 'same' }] }), /每个 QQ 群/);
  assert.throws(() => s.load({ ratings: [], dailyPush: [{ groupId: 'same' }, { groupId: 'same' }] }), /每个 QQ 群/);
});

test('hot-loading in an already running Koishi app sends the due chart to the selected group', async t => {
  const { App, Bot } = require('koishi');
  const app = new App();
  app.baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'danbooru-hotload-'));
  t.after(async () => { await app.stop(); fs.rmSync(app.baseDir, { recursive: true, force: true }); });
  class QQ extends Bot {
    async start() { this.online(); }
    async stop() {}
  }
  let received;
  const delivery = new Promise(resolve => { received = resolve; });
  const image = Buffer.alloc(40);
  image.set([0xff, 0xd8, 0xff]);
  const file = 'https://cdn.donmai.us/original/a.jpg';
  t.mock.method(globalThis, 'fetch', async url => url === file ? new Response(image) : Response.json([
    { id: 10, rating: 'g', tag_string: 'solo', file_url: file },
  ]));
  app.plugin(ctx => {
    const bot = new QQ(ctx, {}, 'qq');
    bot.user = { id: 'sample-bot' };
    bot.internal = { sendFileGuild: async () => ({ file_info: 'uploaded' }),
      sendMessage: async (id, body) => { received({ id, body }); return { id: 'sent' }; } };
  });
  await app.start();
  app.channel('target').plugin(plugin, { dailyPush: [{ groupId: 'target', time: '00:00' }] });
  await app.lifecycle.flush();
  let timer;
  try {
    const result = await Promise.race([delivery, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('Scheduled group message was not submitted')), 2500);
    })]);
    assert.equal(result.id, 'target');
    assert.equal(result.body.msg_type, 7);
    assert.match(result.body.content, /日榜第 1 名/);
  } finally { clearTimeout(timer); }
});

test('daily delivery applies the selected ratings and retains original ranks', async t => {
  const s = setup(t, { ratings: ['s', 'e'] });
  for (const [i, rating] of ['q', 'e', 'g', 's'].entries()) s.add(i + 1, { rating });
  s.at('2026-12-07T09:30:00+08:00');
  const app = s.load();
  await app.start();
  assert.deepEqual(s.messages.map(([, msg]) => msg.match(/日榜第 (\d+) 名/)[1]), ['2', '4']);
  assert.deepEqual(s.uploads.map(([, file]) => file), ['danbooru-2.jpg', 'danbooru-4.jpg']);
  app.dispose();
  assert.equal(s.load({ ratings: [] }).tick, undefined);
});

test('bot coming online wakes deferred delivery immediately and large images use chunked upload', async t => {
  const s = setup(t, { dailyPush: [{ groupId: 'group-openid', time: '09:30', count: 1 }] });
  s.add(1);
  s.at('2026-12-07T09:30:00+08:00');
  s.bot.status = 0; // Still connecting at startup.
  let chunked = 0;
  s.bot.config = { uploadThreshold: 10 };
  s.bot.constructor = {
    MessageEncoder: class {
      async chunkedUpload(type, name, bytes, sendNow) {
        chunked++;
        assert.equal(type, 1);
        assert.equal(name, 'danbooru-1.jpg');
        assert.equal(bytes.length, 40);
        assert.equal(sendNow, false);
        return { file_info: 'stored' };
      }
    },
  };
  const app = s.load();
  await app.start();
  assert.equal(s.messages.length, 0);
  assert.match(s.warnings[0], /没有匹配到已上线/);
  s.bot.status = 1;
  await app['bot-status-updated'](s.bot);
  assert.equal(chunked, 1);
  assert.equal(s.messages.length, 1);
});

test('shrinking count below already consumed slots writes the done marker without extra fetch', async t => {
  const s = setup(t, { dailyPush: [{ groupId: 'group-openid', time: '09:30', count: 2 }] });
  s.add(1); s.add(2);
  s.at('2026-12-07T09:30:00+08:00');
  const send = s.bot.internal.sendMessage;
  let calls = 0;
  s.bot.internal.sendMessage = async (...args) => {
    if (++calls === 2) throw Error('lost');
    return send(...args);
  };
  const app = s.load();
  await app.start();
  app.dispose();
  s.bot.internal.sendMessage = send;
  const shrunk = s.load({ dailyPush: [{ groupId: 'group-openid', time: '09:30', count: 1 }] });
  await shrunk.start();
  assert.deepEqual(s.charts, ['2026-12-05']);
  assert.equal(s.messages.length, 1);
});

test('staggered daily groups within cache TTL reuse cached popular chart', async t => {
  const s = setup(t, { dailyPush: [
    { groupId: 'g1', time: '09:30', count: 1 },
    { groupId: 'g2', time: '09:31', count: 1 },
  ] });
  s.add(1);
  const app = s.load();
  await app.start();
  s.at('2026-12-07T09:30:05+08:00');
  await app.tick();
  s.at('2026-12-07T09:30:30+08:00');
  await app.tick();
  assert.deepEqual(s.charts, ['2026-12-05']);
  assert.equal(s.messages.length, 1);
  s.at('2026-12-07T09:31:00+08:00');
  await app.tick();
  assert.deepEqual(s.charts, ['2026-12-05']);
  assert.equal(s.messages.length, 2);
});

test('editing a popular result leaves the cached chart and daily delivery intact', async t => {
  const s = setup(t);
  s.add(42);
  const app = s.load();
  await app.start();
  const [post] = await app.danbooru.popular();
  post.rating = 'e';

  s.at('2026-12-07T09:30:00+08:00');
  await app.tick();
  assert.deepEqual(s.uploads, [[s.group, 'danbooru-42.jpg']]);
  assert.equal(s.messages.length, 1);
  assert.equal((await app.danbooru.popular())[0].rating, 'g');
  assert.deepEqual(s.charts, ['2026-12-05']);
});
