'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { getEventListeners, getMaxListeners } = require('node:events');
const { setImmediate: nextTurn } = require('node:timers/promises');
const {
  createGalleryClient, createTtlCache, getJson, readArtwork, fetchPopular,
  isPost, allowedArtwork, browsableArtwork, DanbooruError, formatError, queryFailure,
} = require('../gallery.cjs');

const post = {
  id: 42, rating: 'g', tag_string: 'sky',
  large_file_url: 'https://cdn.donmai.us/sample/art.jpg',
  file_url: 'https://cdn.donmai.us/original/art.jpg',
};
const media = require('./fixtures/media.json');
const jpeg = Buffer.from(media.jpeg, 'base64');
const png = Buffer.from(media.png, 'base64');
const isBusy = err => err.cause?.status === 429 && /过于频繁/.test(queryFailure(err));

test('public visibility requires a file URL in addition to the configured filters', () => {
  const hidden = { id: 42, rating: 'g', tag_string: 'sky' };
  assert.equal(allowedArtwork(hidden), true);
  assert.equal(browsableArtwork(hidden), false);
  assert.equal(browsableArtwork({ ...hidden, file_url: ' ' }), false);
  assert.equal(browsableArtwork({ ...hidden, large_file_url: post.large_file_url }), true);
  assert.equal(browsableArtwork(post, new Set(['sky'])), false);
  assert.equal(browsableArtwork(post, new Set(), ['s']), false);
});

test('missing tag data cannot pass the mandatory filters even with no custom exclusions', async t => {
  const network = t.mock.method(globalThis, 'fetch', assert.fail);
  for (const tag_string of [undefined, null, '', '   ', 'sky AI-GENERATED', 'AI_assisted']) {
    const candidate = { ...post, tag_string };
    assert.equal(isPost(candidate), true);
    assert.equal(allowedArtwork(candidate, new Set()), false);
    assert.equal(await readArtwork(candidate, new Set()), undefined);
    await assert.rejects(readArtwork(candidate, new Set(), { strict: true }), { code: 'FILTERED' });
  }
  await assert.rejects(readArtwork(null, new Set(), { strict: true }), { code: 'NOT_FOUND' });
  assert.equal(network.mock.callCount(), 0);
});

test('post validation checks optional fields without rejecting hidden posts or negative scores', () => {
  assert.equal(isPost({ id: 1, rating: 'g', file_url: null, large_file_url: null, score: -1, pixiv_id: null, parent_id: null }), true);
  for (const invalid of [{ tag_string: [] }, { tag_string_artist: {} }, { file_url: 1 }, { source: true },
    { created_at: 2026 }, { score: '4' }, { file_size: -1 }, { parent_id: 1.5 }, { is_deleted: 0 }]) {
    assert.equal(isPost({ ...post, ...invalid }), false);
  }
});

test('malformed chart rows and JSON never populate the cache, and legacy signatures still work', async t => {
  const cache = createTtlCache();
  const responses = [
    new Response('{'), Response.json([{ ...post, id: 0 }]), Response.json([post, { ...post, rating: 'other' }]),
    Response.json([post]), new Response(null, { status: 410 }),
  ];
  const network = t.mock.method(globalThis, 'fetch', async () => responses.shift());
  const chart = () => fetchPopular('2026-01-01', 'day', 1, 1, performance.now() + 1_000, cache);
  await assert.rejects(chart(), { name: 'DanbooruError', code: 'INVALID_RESPONSE' });
  for (let i = 0; i < 2; i++) {
    await assert.rejects(chart(), { code: 'INVALID_RESPONSE', message: '图库未返回热门榜列表' });
  }
  assert.deepEqual(await chart(), [post]);
  assert.deepEqual(await chart(), [post]);
  assert.equal(await getJson('/absent.json', {}, performance.now() + 1_000, true, cache), undefined);
  assert.equal(await getJson('/absent.json', {}, { cache, allowMissing: true, validate: Array.isArray }), undefined);
  assert.equal(network.mock.callCount(), 5);
});

test('parallel and cached consumers validate the same URL independently', async t => {
  const cache = createTtlCache();
  const responses = [{ status: 'ok' }, [post]];
  const network = t.mock.method(globalThis, 'fetch', async () => Response.json(responses.shift()));
  const lookup = validate => getJson('/result.json', {}, { cache, validate, label: '作品列表' });
  const strict = lookup(Array.isArray);
  const loose = lookup(value => !!value.status);
  await assert.rejects(strict, { code: 'INVALID_RESPONSE', message: '图库未返回作品列表' });
  assert.deepEqual(await loose, { status: 'ok' });
  assert.equal(network.mock.callCount(), 1);
  assert.deepEqual(await lookup(Array.isArray), [post]);
  assert.deepEqual(await lookup(Array.isArray), [post]);
  assert.equal(network.mock.callCount(), 2);
});

test('both draw entry signatures reuse the same tag cache', async t => {
  const { searchTags } = require('../draw.cjs');
  const cache = createTtlCache();
  const network = t.mock.method(globalThis, 'fetch', async () => Response.json([{ value: 'sky' }]));
  for (const options of [cache, cache, { cache }]) {
    assert.match(await searchTags('sky', new Set(), options), /\/danbooru sky$/);
  }
  assert.equal(network.mock.callCount(), 1);
});

test('all 16 active transfers can watch instance cancellation and release their listeners', async t => {
  const concurrency = 16;
  const baseline = getMaxListeners(new AbortController().signal);
  const client = createGalleryClient({ concurrency });
  t.after(() => client.dispose());
  assert.equal(getMaxListeners(client.signal), baseline ? Math.max(baseline, concurrency) : 0);
  assert.equal(getMaxListeners(new AbortController().signal), baseline);
  t.mock.method(globalThis, 'fetch', async () => Response.json([]));
  const pending = Array.from({ length: concurrency }, (_, i) => getJson('/tags.json', { i }, { client }));
  assert.equal(getEventListeners(client.signal, 'abort').length, concurrency);
  await Promise.all(pending);
  assert.equal(getEventListeners(client.signal, 'abort').length, 0);
});

test('structured request failures preserve the HTTP status and support legacy formatError calls', async t => {
  let status;
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status }));
  for (const [httpStatus, code] of [[404, 'NOT_FOUND'], [403, 'FORBIDDEN'], [422, 'INVALID_QUERY'], [429, 'RATE_LIMITED']]) {
    status = httpStatus;
    await assert.rejects(getJson('/tags.json', {}), err => {
      assert.ok(err instanceof DanbooruError);
      assert.equal(err.code, code);
      assert.equal(err.status, status);
      assert.equal(err.cause.status, status);
      assert.equal(formatError(err, true), queryFailure(Error('legacy', { cause: { status } }), true));
      return true;
    });
  }
  assert.doesNotMatch(formatError(new DanbooruError('NETWORK_ERROR', 'private details')), /private/);
});

test('a configured timeout stops a non-cooperative transfer and releases the slot', async t => {
  const client = createGalleryClient({ timeoutMs: 25, concurrency: 1, maxQueue: 0 });
  t.after(() => client.dispose());
  const network = t.mock.method(globalThis, 'fetch', async () => Response.json('ok'));
  network.mock.mockImplementationOnce(() => new Promise(() => {}));
  await assert.rejects(getJson('/slow.json', {}, { client }), { name: 'DanbooruError', code: 'TIMEOUT' });
  assert.equal(network.mock.calls[0].arguments[1].signal.aborted, true);
  assert.equal(await getJson('/fast.json', {}, { client }), 'ok');
});

test('one instance bounds active requests and FIFO queue length across API and CDN', async t => {
  const client = createGalleryClient({ concurrency: 1, maxQueue: 1 });
  t.after(() => client.dispose());
  let release;
  const network = t.mock.method(globalThis, 'fetch', url => {
    if (url === post.large_file_url) return new Response(jpeg);
    return new Promise(resolve => { release = resolve; });
  });
  const chart = fetchPopular('2026-01-01', 'day', 1, 1, { client });
  const image = readArtwork(post, new Set(), { client });
  await assert.rejects(getJson('/tags.json', {}, { client }), isBusy);
  assert.equal(network.mock.callCount(), 1);
  release(Response.json([post]));
  assert.deepEqual(await chart, [post]);
  assert.deepEqual((await image).bytes, jpeg);
  assert.equal(network.mock.callCount(), 2);
});

test('expired queue entries never run after capacity becomes available', async t => {
  const client = createGalleryClient({ concurrency: 1, maxQueue: 1, maxWaitMs: 20 });
  t.after(() => client.dispose());
  let release;
  const network = t.mock.method(globalThis, 'fetch', () => new Promise(resolve => { release = resolve; }));
  const first = getJson('/first.json', {}, { client });
  await assert.rejects(getJson('/expired.json', {}, { client }), isBusy);
  release(Response.json('ok'));
  assert.equal(await first, 'ok');
  assert.equal(network.mock.callCount(), 1);
});

test('a short caller deadline still allows a shared request to serve the next caller', async t => {
  const client = createGalleryClient({ concurrency: 1, maxQueue: 0 });
  const cache = createTtlCache();
  t.after(() => client.dispose());
  let release;
  const network = t.mock.method(globalThis, 'fetch', () => new Promise(resolve => { release = resolve; }));
  const first = getJson('/tags.json', {}, { client, cache, deadline: performance.now() + 20 });
  const second = getJson('/tags.json', {}, { client, cache });
  await assert.rejects(first, /超时/);
  release(Response.json('ok'));
  assert.equal(await second, 'ok');
  assert.equal(network.mock.callCount(), 1);
});

test('dispose interrupts ignored aborts, shared lookups and queued media without caching late results', async t => {
  const client = createGalleryClient({ concurrency: 1 });
  const cache = createTtlCache();
  let release;
  const network = t.mock.method(globalThis, 'fetch', () => new Promise(resolve => { release = resolve; }));
  const lookup = () => getJson('/tags.json', {}, { cache, client });
  const pending = [lookup(), lookup(), readArtwork(post, new Set(), { client })];
  client.dispose();
  assert.equal(client.signal.aborted, true);
  assert.equal(network.mock.calls[0].arguments[1].signal.aborted, true);
  await Promise.all([...pending, lookup()].map(p => assert.rejects(p, { name: 'AbortError' })));
  release(Response.json(['late']));
  await nextTurn();
  assert.equal(network.mock.callCount(), 1);
  assert.equal(cache.get('https://danbooru.donmai.us/tags.json'), undefined);
});

test('only the last caller timing out during retry backoff releases the slot', async t => {
  const client = createGalleryClient({ concurrency: 1, maxQueue: 0 });
  const cache = createTtlCache();
  t.after(() => client.dispose());
  const network = t.mock.method(globalThis, 'fetch', async () => Response.json('next'));
  network.mock.mockImplementationOnce(() => new Response(null, { status: 503 }));
  const lookup = ms => getJson('/retry.json', {}, { client, cache, deadline: performance.now() + ms });
  await Promise.all([20, 60].map(ms => assert.rejects(lookup(ms), { code: 'TIMEOUT' })));
  assert.equal(await getJson('/next.json', {}, { client }), 'next');
  assert.equal(network.mock.callCount(), 2);
  assert.equal(getEventListeners(client.signal, 'abort').length, 0);
});

test('dispose during retry backoff cancels the retry and original image fallback', async t => {
  const client = createGalleryClient();
  const network = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  const image = readArtwork(post, new Set(), { client });
  await nextTurn();
  client.dispose();
  await assert.rejects(image, { name: 'AbortError' });
  assert.equal(network.mock.callCount(), 1);
});

test('429 cools only the affected host and instance, including already queued requests', async t => {
  let now = Date.UTC(2026, 0, 1);
  t.mock.method(Date, 'now', () => now);
  const client = createGalleryClient({ concurrency: 1 });
  const other = createGalleryClient();
  t.after(() => { client.dispose(); other.dispose(); });
  const network = t.mock.method(globalThis, 'fetch', async url =>
    url === post.large_file_url ? new Response(jpeg) : Response.json('ok'));
  const lookup = client => getJson('/tags.json', {}, { client });
  const httpDate = new Date(now + 5_000).toUTCString();
  for (const [header, duration] of [[httpDate, 5_000], ['2', 2_000], ['0', 1_000], ['600', 300_000], [null, 30_000]]) {
    const before = network.mock.callCount();
    network.mock.mockImplementationOnce(async () => new Response(null, {
      status: 429, headers: header ? { 'Retry-After': header } : {},
    }), before);
    await Promise.all([assert.rejects(lookup(client), isBusy), assert.rejects(lookup(client), isBusy)]);
    now += duration - 1;
    await assert.rejects(lookup(client), isBusy);
    assert.equal(network.mock.callCount(), before + 1);
    assert.deepEqual((await readArtwork(post, new Set(), { client })).bytes, jpeg);
    assert.equal(await lookup(other), 'ok');
    assert.equal(await lookup(undefined), 'ok');
    now++;
    assert.equal(await lookup(client), 'ok');
  }
});

test('temporary preview failure falls back to an eligible original, while 403 and 429 stop immediately', async t => {
  const client = createGalleryClient();
  t.after(() => client.dispose());
  let status = 503;
  const network = t.mock.method(globalThis, 'fetch', async url =>
    url === post.file_url ? new Response(jpeg) : new Response(null, { status }));
  assert.deepEqual((await readArtwork(post, new Set(), { client })).bytes, jpeg);
  assert.equal(network.mock.calls.at(-1).arguments[0], post.file_url);
  assert.equal(getEventListeners(client.signal, 'abort').length, 0);
  for (status of [403, 429]) {
    const before = network.mock.callCount();
    await assert.rejects(readArtwork(post, new Set(), { client }), err => err.cause?.status === status);
    assert.equal(network.mock.callCount(), before + 1);
  }
});

test('media transfers merge in flight and isolate policy, captions, deadlines and mutable bytes', async t => {
  const client = createGalleryClient({ concurrency: 1, maxQueue: 0 });
  t.after(() => client.dispose());
  let release;
  const network = t.mock.method(globalThis, 'fetch', () => new Promise(resolve => { release = resolve; }));
  const first = readArtwork(post, new Set(), { client, deadline: performance.now() + 20 });
  const second = readArtwork(post, new Set(), { client });
  const third = readArtwork({ ...post, tag_string_artist: 'blue_sky' }, new Set(), { client });
  assert.equal(await readArtwork(post, new Set(['sky']), { client }), undefined);
  await assert.rejects(first, { code: 'TIMEOUT' });
  assert.equal(network.mock.callCount(), 1);
  release(new Response(jpeg));
  const [a, b] = await Promise.all([second, third]);
  assert.notEqual(a.bytes.buffer, b.bytes.buffer);
  a.bytes.fill(0);
  assert.deepEqual(b.bytes, jpeg);
  assert.equal(a.caption, 'Danbooru 图号 42');
  assert.equal(b.caption, '画师 blue sky · Danbooru 图号 42');
  network.mock.mockImplementation(async () => new Response(png));
  const fresh = await readArtwork(post, new Set(), { client });
  assert.equal(fresh.mime, 'image/png');
  assert.equal(network.mock.callCount(), 2);
});

test('reusing a post during a shared download preserves the original caption and fallback key', async t => {
  const client = createGalleryClient({ showRating: true });
  t.after(() => client.dispose());
  const network = t.mock.method(globalThis, 'fetch', async url =>
    url === post.file_url ? new Response(jpeg) : new Response(null, { status: 404 }));
  const mutable = { ...post, tag_string_artist: 'blue_sky', pixiv_id: 123 };
  const first = readArtwork(mutable, new Set(), { client });
  const second = readArtwork({ ...post, source: 'https://x.com/test/status/456' }, new Set(), { client });
  Object.assign(mutable, {
    id: 99, rating: 'e', tag_string_artist: 'other', pixiv_id: 999,
    large_file_url: null, file_url: 'https://cdn.donmai.us/original/other.jpg', file_size: 9_000_000,
  });
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.id, post.id);
  assert.equal(a.caption, '画师 blue sky · Pixiv 作品 123 · Danbooru 图号 42 · 分级 G');
  assert.equal(b.caption, 'X 帖文 456 · Danbooru 图号 42 · 分级 G');
  assert.deepEqual(a.bytes, jpeg);
  assert.deepEqual(network.mock.calls.map(call => call.arguments[0]), [post.large_file_url, post.file_url]);
});

test('original preference, media byte limits and per-instance caption options apply to fallbacks', async t => {
  const client = createGalleryClient({
    maxImageSize: png.length, imagePreference: 'original', showArtist: false, showSource: false, showRating: true,
  });
  t.after(() => client.dispose());
  const network = t.mock.method(globalThis, 'fetch', async url => new Response(url === post.file_url ? jpeg : png));
  const candidate = { ...post, tag_string_artist: 'test_artist', pixiv_id: 123 };
  const result = await readArtwork(candidate, new Set(), { client });
  assert.equal(result.caption, 'Danbooru 图号 42 · 分级 G');
  assert.deepEqual(result.bytes, png);
  assert.deepEqual(network.mock.calls.map(call => call.arguments[0]), [post.file_url, post.large_file_url]);
  await readArtwork({ ...candidate, file_size: png.length + 1 }, new Set(), { client });
  assert.equal(network.mock.callCount(), 3);
  assert.equal(network.mock.calls.at(-1).arguments[0], post.large_file_url);
  assert.equal(createGalleryClient({ maxImageSize: 8_000_000 }).maxImageSize, 5_000_000);
});

test('the stream stops at the configured byte limit even without Content-Length', async t => {
  const client = createGalleryClient({ maxImageSize: png.length - 1 });
  t.after(() => client.dispose());
  let cancelled = false;
  const chunks = [png.subarray(0, 3), png.subarray(3, 30), png.subarray(30)];
  t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({
    pull(controller) {
      assert.ok(chunks.length, 'stream should not be read past the byte limit');
      controller.enqueue(chunks.shift());
    },
    cancel() { cancelled = true; },
  }, { highWaterMark: 0 })));
  await assert.rejects(readArtwork({ ...post, large_file_url: null }, new Set(), { client, strict: true }),
    { code: 'MEDIA_UNAVAILABLE' });
  assert.equal(cancelled, true);
});

test('container validation rejects invalid dimensions, truncated and corrupted files before delivery', async t => {
  const corruptPng = Buffer.from(png);
  corruptPng[45] ^= 1;
  const oversized = Buffer.from(jpeg);
  const frame = oversized.indexOf(Buffer.from([0xff, 0xc0]));
  oversized.writeUInt16BE(20_000, frame + 5);
  oversized.writeUInt16BE(20_000, frame + 7);
  const zeroWidth = Buffer.from(jpeg);
  zeroWidth.writeUInt16BE(0, frame + 7);
  const brokenSegment = Buffer.from(jpeg);
  brokenSegment.writeUInt16BE(0xffff, 4);
  const candidate = { ...post, large_file_url: undefined };
  let bytes;
  t.mock.method(globalThis, 'fetch', async () => new Response(bytes));
  for (bytes of [corruptPng, oversized, zeroWidth, brokenSegment, jpeg.subarray(0, -1), png.subarray(0, -8),
    Buffer.concat([jpeg, Buffer.from('extra')]), Buffer.concat([png.subarray(0, 33), png.subarray(-12)])]) {
    assert.equal(await readArtwork(candidate, new Set()), undefined);
    await assert.rejects(readArtwork(candidate, new Set(), { strict: true }), { code: 'MEDIA_UNAVAILABLE' });
  }
  for (bytes of [png, jpeg]) {
    const media = await readArtwork(candidate, new Set(), performance.now() + 1_000, ['g']);
    assert.deepEqual(media.bytes, bytes);
  }
});

test('the last expiring caller aborts a shared transfer and frees its queue entry', async t => {
  const client = createGalleryClient({ concurrency: 1, maxQueue: 1 });
  t.after(() => client.dispose());
  const network = t.mock.method(globalThis, 'fetch', async () => Response.json('next'));
  network.mock.mockImplementationOnce(() => new Promise(() => {}));
  const slow = readArtwork(post, new Set(), { client, deadline: performance.now() + 100 });
  const queued = getJson('/queued.json', {}, { cache: createTtlCache(), client, deadline: performance.now() + 20 });
  await assert.rejects(queued, { code: 'TIMEOUT' });
  const next = getJson('/next.json', {}, { client });
  await assert.rejects(slow, { code: 'TIMEOUT' });
  assert.equal(network.mock.calls[0].arguments[1].signal.aborted, true);
  assert.equal(await next, 'next');
  assert.deepEqual(network.mock.calls.map(call => new URL(call.arguments[0]).pathname), ['/sample/art.jpg', '/next.json']);
});
