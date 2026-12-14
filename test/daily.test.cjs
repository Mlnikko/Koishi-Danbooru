'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const plugin = require('..');
const { startDailyPush } = require('../daily.cjs');
const media = require('./fixtures/media.json');
const jpeg = Buffer.from(media.jpeg, 'base64');
const png = Buffer.from(media.png, 'base64');

function setup(t, settings = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'danbooru-daily-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let now = Date.parse('2026-12-07T09:29:59+08:00');
  t.mock.method(Date, 'now', () => now);
  const posts = [], charts = [], messages = [], uploads = [], warnings = [], downloads = [];
  const images = new Map();
  const fileBodies = [], messageBodies = [];
  // Delivery failures are caught by the scheduler. Check the recorded calls here.
  t.after(() => {
    for (const data of fileBodies) assert.equal(data.srv_send_msg, false);
    for (const data of messageBodies) {
      assert.equal(data.msg_type, 7);
      assert.deepEqual(data.media, { file_info: 'stored' });
      assert.ok(!('msg_id' in data) && !('event_id' in data));
    }
  });
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    if (url.hostname === 'cdn.donmai.us') {
      downloads.push(url.pathname);
      return new Response(images.get(url.href));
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
        fileBodies.push(data);
        uploads.push([id, data.file_name]);
        return { file_info: 'stored' };
      },
      async sendMessage(id, data) {
        messageBodies.push(data);
        messages.push([id, data.content]);
        return { id: 'sent' };
      },
    },
  };
  function load(options = {}, deliverer) {
    const events = {}, listeners = {};
    const config = plugin.Config({ dailyPush: [{ groupId: group, time: '09:30', count: 3 }], ...settings, ...options });
    const ctx = { baseDir: root, bots: [bot], filter: () => true, set(name, service) { events[name] = service; },
      logger: () => ({ info() {}, warn: message => warnings.push(message) }),
      on(event, fn) {
        (listeners[event] ??= []).push(fn);
        events[event] ??= (...args) => Promise.all(listeners[event].map(listener => listener(...args)));
      },
      setTimeout: fn => { events.start = fn; }, setInterval: fn => { events.tick = fn; },
    };
    if (deliverer) {
      startDailyPush(ctx, config.dailyPush, path.join(root, config.dataDir), new Set(config.excludedTags),
        ctx.logger(), config.ratings, { deliverer });
    } else plugin.apply(ctx, config);
    events.ready?.();
    return events;
  }
  function add(id, extra = {}, image = jpeg) {
    const file_url = 'https://cdn.donmai.us/original/' + id + (image === png ? '.png' : '.jpg');
    images.set(file_url, image);
    posts.push({ id, rating: 'g', tag_string: 'scenery', file_url, ...extra });
  }
  return { root, load, add, charts, uploads, downloads, messages, warnings, bot, group,
    dayDir: path.join(root, 'data/danbooru/daily', group, '2026-12-07'),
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

test('a shared post id across two charts still checks each chart’s current rating', async t => {
  const s = setup(t, { dailyPush: [
    { groupId: 'morning', time: '09:30', count: 1 },
    { groupId: 'evening', time: '20:00', count: 1 },
  ] });
  s.add(1);
  s.at('2026-12-07T20:00:00+08:00');
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async url => {
    const response = await fetch(url);
    if (new URL(url).searchParams.get('date') !== '2026-12-06') return response;
    const [post] = await response.json();
    return Response.json([{ ...post, rating: 'e' }]);
  });
  await s.load().start();
  assert.deepEqual(s.charts.sort(), ['2026-12-05', '2026-12-06']);
  assert.deepEqual(s.uploads, [['morning', 'danbooru-1.jpg']]);
  assert.deepEqual(s.warnings, []);
});

test('pending QQ audit consumes a slot even with a nonzero response code', async t => {
  const s = setup(t, { dailyPush: [{ groupId: 'group-openid', time: '09:30', count: 1 }] });
  s.add(1);
  s.at('2026-12-07T09:30:00+08:00');
  const send = t.mock.method(s.bot.internal, 'sendMessage', async () => ({
    code: 400001, data: { message_audit: { audit_id: 'pending' } },
  }));
  const app = s.load();
  await app.start();
  assert.match(s.warnings[0], /未确认送达/);
  assert.equal(fs.readFileSync(path.join(s.dayDir, '1.json'), 'utf8'), '1');
  await app.dispose();
  await s.load().start();
  assert.equal(send.mock.callCount(), 1);
  assert.equal(fs.readFileSync(path.join(s.dayDir, 'done'), 'utf8'), '1');
});

test('a hot reload waits for an in-flight submission and retries after a confirmed rejection', { timeout: 3000 }, async t => {
  const s = setup(t, { dailyPush: [{ groupId: 'group-openid', time: '09:30', count: 1 }] });
  s.add(1);
  s.at('2026-12-07T09:30:00+08:00');
  let submit, reply;
  const started = new Promise(resolve => { submit = resolve; });
  const pending = new Promise(resolve => { reply = resolve; });
  const send = t.mock.method(s.bot.internal, 'sendMessage');
  send.mock.mockImplementationOnce(() => { submit(); return pending; });
  const old = s.load();
  const submitting = old.start();
  await started;
  await old.dispose();
  const fresh = s.load();
  try {
    await fresh.start();
    assert.deepEqual(fs.readdirSync(s.dayDir), ['1.json']);
    assert.equal(send.mock.callCount(), 1);
  } finally {
    reply({ code: 400001 });
    await submitting;
  }
  assert.deepEqual(fs.readdirSync(s.dayDir), []);
  s.at('2026-12-07T09:40:00+08:00');
  await fresh.tick();
  await fresh.dispose();
  await s.load().start();
  assert.equal(send.mock.callCount(), 2);
  assert.equal(s.messages.length, 1);
  assert.equal(fs.readFileSync(path.join(s.dayDir, '1.json'), 'utf8'), '1');
  assert.equal(fs.readFileSync(path.join(s.dayDir, 'done'), 'utf8'), '1');
});

test('legacy slots and expired reservations count as used without resending after a crash', async t => {
  const s = setup(t);
  for (const id of [1, 2, 3]) s.add(id);
  s.at('2026-12-07T09:30:00+08:00');
  fs.mkdirSync(s.dayDir, { recursive: true });
  fs.writeFileSync(path.join(s.dayDir, '1.json'), '1');
  fs.writeFileSync(path.join(s.dayDir, '2.json'), JSON.stringify({ id: 2, pendingUntil: Date.now() + 60_000 }));
  const app = s.load();
  await app.start();
  assert.deepEqual(s.charts, []);
  s.at('2026-12-07T09:32:00+08:00');
  await app.tick();
  assert.deepEqual(s.uploads, [[s.group, 'danbooru-3.jpg']]);
  assert.equal(s.messages.length, 1);
  assert.equal(fs.readFileSync(path.join(s.dayDir, 'done'), 'utf8'), '3');
});

test('an existing done marker stops a restarted schedule before fetching the chart', async t => {
  const s = setup(t);
  s.add(1);
  s.at('2026-12-07T09:30:00+08:00');
  fs.mkdirSync(s.dayDir, { recursive: true });
  fs.writeFileSync(path.join(s.dayDir, 'done'), '0');
  await s.load().start();
  assert.deepEqual(s.charts, []);
  assert.deepEqual(s.warnings, []);
  assert.deepEqual(fs.readdirSync(s.dayDir), ['done']);
});

test('malformed slot records prevent delivery and do not mark the day complete', async t => {
  const s = setup(t);
  s.add(1);
  s.at('2026-12-07T09:30:00+08:00');
  fs.mkdirSync(s.dayDir, { recursive: true });
  fs.writeFileSync(path.join(s.dayDir, '1.json'), '{"id":1}');
  await s.load().start();
  assert.match(s.warnings[0], /投放记录文件损坏.*1\.json/);
  assert.deepEqual(s.charts, []);
  assert.deepEqual(fs.readdirSync(s.dayDir), ['1.json']);
});

test('confirmed QQ rejection backs off exponentially even across bot reconnects', async t => {
  const s = setup(t, { dailyPush: [{ groupId: 'group', time: '09:30', count: 1 }] });
  s.add(1);
  s.at('2026-12-07T09:30:00+08:00');
  const send = s.bot.internal.sendMessage;
  s.bot.internal.sendMessage = async () => { throw Object.assign(Error('denied'), { response: { status: 403, data: { code: 400001 } } }); };
  const app = s.load();
  await app.start();
  assert.match(s.warnings[0], /400001/);
  // Still inside initial 5m backoff.
  await app['bot-status-updated'](s.bot);
  await app.tick();
  assert.equal(s.uploads.length, 1);
  // After 5m, second rejection triggers 15m backoff.
  s.at('2026-12-07T09:36:00+08:00');
  await app.tick();
  assert.equal(s.uploads.length, 2);
  // At +6m (09:42) still backed off (needs +15m until 09:51).
  s.bot.internal.sendMessage = send;
  s.at('2026-12-07T09:42:00+08:00');
  await app['bot-status-updated'](s.bot);
  await app.tick();
  assert.equal(s.messages.length, 0);
  // After 15m backoff expires, delivery succeeds.
  s.at('2026-12-07T09:52:00+08:00');
  await app.tick();
  assert.equal(s.messages.length, 1);
});

for (const failure of ['upload failure', 'confirmed rejection', 'unknown receipt']) {
  test('a late ' + failure + ' settles the old day without delaying the next Beijing day', async t => {
    const s = setup(t, { dailyPush: [{ groupId: 'group-openid', time: '00:00', count: 1 }] });
    s.add(1);
    s.at('2026-12-07T23:59:59+08:00');
    const app = s.load();
    const method = failure === 'upload failure' ? 'sendFileGuild' : 'sendMessage';
    const request = t.mock.method(s.bot.internal, method);
    request.mock.mockImplementationOnce(async () => {
      // The midnight tick resets retries while the previous day's catch-up is in flight.
      s.at('2026-12-08T00:00:00+08:00');
      await app.tick();
      if (failure === 'confirmed rejection') return { code: 400001 };
      throw Error(failure);
    });
    await app.start();
    assert.equal(s.messages.length, 0);
    if (failure === 'unknown receipt') {
      assert.equal(fs.readFileSync(path.join(s.dayDir, '1.json'), 'utf8'), '1');
    } else {
      assert.deepEqual(fs.readdirSync(s.dayDir), []);
    }

    s.at('2026-12-08T00:00:30+08:00');
    if (failure === 'confirmed rejection') {
      request.mock.mockImplementationOnce(async () => ({ code: 400001 }));
    }
    await app.tick();
    assert.deepEqual(s.charts, ['2026-12-05', '2026-12-06']);
    if (failure === 'confirmed rejection') {
      // Today's first rejection starts a fresh five-minute backoff.
      assert.equal(request.mock.callCount(), 2);
      assert.equal(s.messages.length, 0);
      s.at('2026-12-08T00:05:30+08:00');
      await app.tick();
    }
    assert.equal(s.messages.length, 1);
    const nextDay = path.join(s.dayDir, '..', '2026-12-08');
    assert.equal(fs.readFileSync(path.join(nextDay, 'done'), 'utf8'), '1');
  });
}

test('disposing during upload does not submit a message or reserve a slot', async t => {
  const s = setup(t);
  s.add(1);
  s.at('2026-12-07T09:30:00+08:00');
  const app = s.load();
  const send = t.mock.method(s.bot.internal, 'sendMessage');
  const upload = t.mock.method(s.bot.internal, 'sendFileGuild', async () => {
    await app.dispose();
    return { file_info: 'stored' };
  });
  await app.start();
  assert.equal(upload.mock.callCount(), 1);
  assert.equal(send.mock.callCount(), 0);
  assert.deepEqual(s.warnings, []);
  assert.deepEqual(fs.readdirSync(s.dayDir), []);
});

for (const host of ['danbooru.donmai.us', 'cdn.donmai.us']) {
  test('disposing aborts the daily request to ' + host + ' without a retry warning', async t => {
    const s = setup(t);
    s.add(1);
    s.at('2026-12-07T09:30:00+08:00');
    const app = s.load();
    const fetch = globalThis.fetch;
    let signal;
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      if (new URL(url).hostname === host) {
        signal = options.signal;
        await app.dispose();
      }
      return fetch(url, options);
    });
    await app.start();
    assert.equal(signal?.aborted, true);
    assert.deepEqual(s.uploads, []);
    assert.deepEqual(s.warnings, []);
  });
}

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
  const file = 'https://cdn.donmai.us/original/a.jpg';
  t.mock.method(globalThis, 'fetch', async url => url === file ? new Response(jpeg) : Response.json([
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

test('daily uploads and captions share the plugin image settings', async t => {
  const s = setup(t, { maxImageSize: 100, showArtist: false, showSource: false, showRating: true });
  s.add(1, { file_size: jpeg.length });
  s.add(2, { tag_string_artist: 'test_artist', pixiv_id: 123 }, png);
  s.at('2026-12-07T09:30:00+08:00');
  await s.load().start();
  assert.deepEqual(s.downloads, ['/original/2.png']);
  assert.deepEqual(s.uploads, [[s.group, 'danbooru-2.png']]);
  assert.equal(s.messages.length, 1);
  assert.match(s.messages[0][1], /日榜第 2 名.*图号 2.*分级 G/);
  assert.doesNotMatch(s.messages[0][1], /画师|Pixiv/);
});

test('bot coming online wakes deferred delivery immediately and large images use chunked upload', async t => {
  const s = setup(t, { dailyPush: [{ groupId: 'group-openid', time: '09:30', count: 1 }] });
  s.add(1);
  s.at('2026-12-07T09:30:00+08:00');
  s.bot.status = 0; // Still connecting at startup.
  const chunked = [];
  s.bot.config = { uploadThreshold: 10 };
  s.bot.constructor = {
    MessageEncoder: class {
      async chunkedUpload(...args) {
        chunked.push(args);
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
  assert.deepEqual(chunked, [[1, 'danbooru-1.jpg', jpeg, false]]);
  assert.equal(s.messages.length, 1);
});

test('an older QQ adapter skips large images without blocking subsequent candidates', async t => {
  const s = setup(t, { dailyPush: [{ groupId: 'group-openid', time: '09:30', count: 1 }] });
  s.add(1);
  s.add(2, {}, png);
  s.bot.config.uploadThreshold = 100;
  s.bot.constructor = { MessageEncoder: class {} };
  s.at('2026-12-07T09:30:00+08:00');
  const app = s.load();
  await app.start();
  assert.match(s.warnings[0], /第 1 名.*分片上传/);
  assert.deepEqual(s.uploads, [[s.group, 'danbooru-2.png']]);
  assert.equal(s.messages.length, 1);
  assert.match(s.messages[0][1], /日榜第 2 名/);
  assert.equal(fs.readFileSync(path.join(s.dayDir, '1.json'), 'utf8'), '2');
});

test('a custom deliverer controls bot matching, opaque targets, skipped uploads and send receipts', async t => {
  const s = setup(t, { dailyPush: [{ groupId: 'group-openid', botId: 'test', time: '09:30', count: 1 }] });
  s.add(1);
  s.add(2);
  s.at('2026-12-07T09:30:00+08:00');
  const target = Symbol('target'), media = Symbol('media');
  let online = false;
  const uploads = [], sent = [];
  const app = s.load({}, {
    matchesBot: (bot, row) => bot.platform === 'test' && row.botId === bot.selfId,
    async resolveTarget() {
      if (!online) throw Object.assign(Error('offline'), { offline: true });
      return target;
    },
    async upload(destination, image, id) {
      uploads.push([destination, image.id, id]);
      if (id === 2) return media;
    },
    async send(...args) { sent.push(args); },
  });
  await app.start();
  online = true;
  await app['bot-status-updated'](s.bot);
  assert.deepEqual(s.charts, []);
  await app['bot-status-updated']({ platform: 'test', selfId: 'test', status: 1 });
  assert.deepEqual(uploads, [[target, 1, 1], [target, 2, 2]]);
  assert.equal(sent.length, 1);
  const [destination, group, content, uploaded, rank] = sent[0];
  assert.deepEqual([destination, group, uploaded, rank], [target, s.group, media, 2]);
  assert.match(content, /日榜第 2 名/);
  assert.match(s.warnings[1], /当前平台不支持此图片/);
  assert.equal(fs.readFileSync(path.join(s.dayDir, '1.json'), 'utf8'), '2');
  assert.deepEqual(s.messages, []);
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
