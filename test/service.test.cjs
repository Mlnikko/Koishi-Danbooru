'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { App } = require('koishi');
const plugin = require('..');
const { post, artist, pool, tag, wiki, commentary } = require('./fixtures/gallery.json');
const media = require('./fixtures/media.json');
const jpeg = Buffer.from(media.jpeg, 'base64');
const png = Buffer.from(media.png, 'base64');

const date = '2024-02-29';
const blocked = { ...post, id: 41, rating: 'e' };
const failure = code => err => err instanceof plugin.DanbooruError && err.code === code;

async function setup(t, respond = assert.fail, config = {}) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    calls.push(url);
    const value = await respond(url.pathname, Object.fromEntries(url.searchParams));
    return value instanceof Response ? value : Response.json(value);
  });
  const app = new App();
  app.plugin(plugin, config);
  t.after(() => app.stop());
  await app.start();
  return { app, api: app.danbooru, calls };
}

test('structured search preserves page positions and can be used with browse commands disabled', async t => {
  const { api, calls } = await setup(t, (_path, query) => query.page === '2' ? [blocked, post] : [blocked, blocked],
    { enableBrowse: false, ratings: ['g'] });
  const options = { page: 2, limit: 2, tags: ['scenery', '-snow'] };
  const page = await api.posts.search(options);
  assert.deepEqual(page, { items: [{ ...post, artist: 'a_&_b', rank: 4 }], page: 2, limit: 2, hasNext: true });
  assert.equal(calls[0].searchParams.get('tags'), 'rating:g scenery -snow');
  assert.equal(calls[0].searchParams.get('limit'), '2');
  const empty = await api.posts.search({ ...options, page: 3, tags: 'rating:e' });
  assert.equal(calls[1].searchParams.get('tags'), 'rating:e');
  assert.deepEqual(empty, { items: [], page: 3, limit: 2, hasNext: true });
  assert.equal((await api.posts.search({ ...options, page: 1000 })).hasNext, false);
  assert.match(await api.browse('posts scenery -p 2'), /10\. \/danbooru post 42 · G · a_&_b/);
});

test('media.read on projected search results preserves the same source credits as media.get', async t => {
  const rows = [post, { ...post, id: 43, pixiv_id: null, source: 'https://x.com/artist/status/456' }];
  const { api } = await setup(t, (path, { only }) => {
    if (path === '/posts.json') {
      const fields = only.split(',');
      return rows.map(row => Object.fromEntries(fields.map(key => [key, row[key]])));
    }
    if (path === '/sample/42.png') return new Response(png);
    return rows.find(row => path === '/posts/' + row.id + '.json');
  });
  const { items } = await api.posts.search();
  assert.equal(items.length, 2);
  for (const item of items) {
    const { caption } = await api.media.read(item);
    assert.match(caption, item.id === 42 ? /Pixiv 作品 123/ : /X 帖文 456/);
    assert.equal(caption, (await api.media.get(item.id)).caption);
  }
});

test('filtered rankings and raw legacy popular share the response but never expose the cached rows', async t => {
  const { api, calls } = await setup(t, path => {
    if (path === '/explore/posts/popular.json') return [blocked, post];
    if (path === '/explore/posts/viewed.json') return [post, post, blocked, post];
    if (path === '/explore/posts/searches.json') return [['sky', 5], ['cloud', 3], ['snow', 1]];
    assert.fail(path);
  });
  const options = { date, limit: 2, page: 2 };
  const raw = await api.popular(date, 'week', 2, 2);
  assert.deepEqual(raw, [blocked, post]);
  raw[0].rating = 'g';
  const filtered = await api.rankings.popular({ ...options, scale: 'week' });
  assert.deepEqual(filtered, { ...options, scale: 'week', items: [{ ...post, artist: 'a_&_b', rank: 4 }], hasNext: true });
  filtered.items[0].tag_string = 'furry';
  assert.deepEqual(await api.popular(date, 'week', 2, 2), [blocked, post]);
  assert.equal(calls.length, 1);
  assert.deepEqual(await api.rankings.viewed(options), { ...options, items: [{ ...post, artist: 'a_&_b', rank: 4 }], hasNext: false });
  assert.deepEqual(await api.rankings.hot(options), { ...options, items: [{ term: 'snow', count: 1, rank: 3 }], hasNext: false });
});

test('directory, commentary and count results stay structured and nested data is isolated', async t => {
  const routes = {
    '/artists.json': [{ ...artist, id: 6, is_banned: true }, artist],
    '/artists/7.json': artist,
    '/artist_urls.json': [{ url: 'https://example.org/artist' }],
    '/pools.json': [pool],
    '/pools/8.json': pool,
    '/posts.json': [blocked, post],
    '/tags.json': [tag],
    '/autocomplete.json': ['POST', 'help', 'Sky', 'sky', 'furry', 'ai_assisted'].map(value => ({ value })),
    '/related_tag.json': { related_tags: [{ tag }, { tag: { name: 'sunny' } }] },
    '/counts/posts.json': { counts: { posts: 0 } },
    '/wiki_pages.json': [wiki],
    '/wiki_pages/11.json': wiki,
    '/posts/42.json': post,
    '/posts/42/artist_commentary.json': commentary,
  };
  const { api, calls } = await setup(t, path => routes[path]);
  const directory = await api.artists.search({ keyword: 'sky' });
  assert.deepEqual(directory.items, [artist]);
  directory.items[0].other_names.pop();
  assert.deepEqual((await api.artists.search({ keyword: 'sky' })).items, [artist]);
  assert.equal(calls.length, 1);
  const profile = await api.artists.get(7, { page: 3, limit: 1 });
  assert.deepEqual(profile.urls, { items: ['https://example.org/artist'], page: 3, limit: 1, hasNext: true });
  assert.deepEqual((await api.pools.search()).items, [pool]);
  assert.equal((await api.pools.get(8)).posts.items[0].rank, 2);
  assert.equal(calls.at(-1).searchParams.get('tags'), 'ordpool:8');
  assert.deepEqual((await api.tags.search()).items, [tag]);
  assert.deepEqual(await api.tags.suggest('sky'), ['sky']);
  assert.deepEqual(await api.tags.related(' Sky '), ['sunny']);
  assert.equal(calls.at(-1).searchParams.get('query'), 'Sky');
  assert.deepEqual(await api.tags.related('Sky'), ['sunny']);
  assert.equal(calls.filter(url => url.pathname === '/related_tag.json').length, 1);
  assert.equal(await api.posts.count(['sky']), 0);
  assert.deepEqual(await api.wiki.get('Blue Sky'), wiki);
  assert.deepEqual(await api.wiki.get(11), wiki);
  assert.deepEqual(await api.posts.commentary(42), commentary);
  routes['/posts/42.json'] = { ...post, tag_string: 'furry' };
  await assert.rejects(api.posts.commentary(42), failure('FILTERED'));
  assert.equal(calls.at(-1).pathname, '/posts/42.json');
});

test('only matching commentary reaches the cache shared by the service and chat', async t => {
  const ids = [41, null, '42', 42];
  const { app, api, calls } = await setup(t, path => {
    if (path === '/posts/42.json') return post;
    if (path === '/posts/42/artist_commentary.json') return { ...commentary, post_id: ids.shift() };
    assert.fail(path);
  });
  for (let i = 0; i < 3; i++) await assert.rejects(api.posts.commentary(42), failure('INVALID_RESPONSE'));
  assert.deepEqual(await api.posts.commentary(42), { ...commentary, post_id: 42 });

  const command = app.$commander.get('danbooru.commentary');
  const session = { isDirect: true, userId: 'alice', selfId: 'bot' };
  assert.equal(await command.execute({ session, args: ['42'] }), 'A &amp; B\nA &lt; B');
  assert.equal(calls.filter(url => url.pathname === '/posts/42/artist_commentary.json').length, 4);
  assert.equal(calls.filter(url => url.pathname === '/posts/42.json').length, 5);
});

test('random metadata skips unsuitable results without downloading and rechecks visibility on media.get', async t => {
  const candidates = [blocked, { ...post, tag_string: 'snow' }, post];
  let visible = true;
  const { api, calls } = await setup(t, path => {
    if (path === '/posts/random.json') return candidates.shift();
    if (path === '/posts/42.json') return visible ? post : { ...post, tag_string: undefined };
    if (path === '/original/42.jpg') return new Response(jpeg);
    if (path === '/sample/42.png') return new Response(png);
    assert.fail(path);
  }, { excludedTags: [], showArtist: false, showSource: false, showRating: true, imagePreference: 'original' });
  const result = await api.posts.random({ tags: ['Sky', '-snow'] });
  assert.deepEqual(result, post);
  assert.equal(calls.length, 3);
  assert.ok(calls.every(url => url.searchParams.get('tags') === '-rating:e sky -snow'));
  assert.deepEqual(await api.media.get(42), { bytes: jpeg, mime: 'image/jpeg', id: 42, caption: 'Danbooru 图号 42 · 分级 G' });
  visible = false;
  await assert.rejects(api.media.get(42), failure('FILTERED'));
  assert.equal(await api.getPost(42), undefined);
  const before = calls.length;
  await assert.rejects(api.media.read(blocked), failure('FILTERED'));
  await assert.rejects(api.media.read({ ...post, file_url: 'https://example.org/a.jpg', large_file_url: null }),
    failure('MEDIA_UNAVAILABLE'));
  assert.equal(calls.length, before);
});

test('structured failures keep typed codes and the legacy APIs retain their empty results and prompts', async t => {
  const { api } = await setup(t, path => {
    if (path === '/posts/42.json') return post;
    if (path === '/tags.json') return new Response(null, { status: 429 });
    return new Response(null, { status: 404 });
  });
  assert.equal(await api.posts.commentary(42), undefined);
  await assert.rejects(api.posts.get(43), failure('NOT_FOUND'));
  await assert.rejects(api.posts.random(), failure('NOT_FOUND'));
  await assert.rejects(api.media.get(42), failure('MEDIA_UNAVAILABLE'));
  assert.equal(await api.getPost(43), undefined);
  assert.equal(await api.readArtwork(post), undefined);
  assert.match(await api.random(), /没抽到符合条件/);
  assert.match(await api.browse('post 42'), /没有可发送的 JPEG 或 PNG/);
  await assert.rejects(api.tags.search(), err =>
    failure('RATE_LIMITED')(err) && err.status === 429 && /频繁/.test(api.formatError(err)));
});

test('invalid arguments and disabled artwork fail before network access', async t => {
  const { api, calls } = await setup(t, assert.fail, { ratings: [] });
  for (const call of [
    () => api.posts.search({ tags: ['sky', 2] }), () => api.tags.search({ keyword: 42 }),
    () => api.posts.search({ page: 0 }), () => api.tags.search({ limit: 101 }), () => api.pools.search(null),
    () => api.rankings.hot({ date: '2025-02-29' }), () => api.rankings.popular({ scale: 'year' }),
    () => api.posts.get(-1), () => api.posts.random({ tags: ['rating:e'] }), () => api.wiki.get(''),
    () => api.tags.suggest(' '), () => api.tags.related({}), () => api.artists.get('7'),
  ]) await assert.rejects(call, failure('INVALID_QUERY'));
  for (const call of [
    () => api.posts.get(42), () => api.media.get(42), () => api.posts.random(), () => api.posts.search(),
    () => api.pools.get(8), () => api.rankings.viewed(), () => api.posts.commentary(42),
  ]) await assert.rejects(call, failure('FILTERED'));
  assert.equal(calls.length, 0);
});

test('malformed successful responses never enter the instance cache', async t => {
  const replies = [];
  const { api, calls } = await setup(t, () => replies.shift());
  const cases = [
    [() => api.tags.search(), [{ ...tag, post_count: '3' }], [tag]],
    [() => api.artists.search(), [{ ...artist, other_names: 'A' }], [artist]],
    [() => api.pools.search(), [{ ...pool, is_deleted: 'no' }], [pool]],
    [() => api.tags.related('sky'), { related_tags: [{}] }, { related_tags: [{ tag }] }],
    [() => api.tags.suggest('sky'), [{ value: 1 }], [{ value: 'sky' }]],
    [() => api.wiki.get(11), { ...wiki, id: 12 }, wiki],
    [() => api.posts.count(), { counts: { posts: -1 } }, { counts: { posts: 0 } }],
    [() => api.rankings.hot({ date }), [['sky', 'x']], [['sky', 3]]],
    [() => api.rankings.popular({ date }), [{ ...post, score: 'abc' }], [post]],
  ];
  for (const [query, invalid, valid] of cases) {
    const before = calls.length;
    replies.push(invalid, valid);
    await assert.rejects(query, failure('INVALID_RESPONSE'));
    assert.deepEqual(await query(), await query());
    assert.equal(calls.length - before, 2);
  }
});

test('mutations to public method groups and the consumer regex cannot change internal commands', async t => {
  const { api, calls } = await setup(t, () => post);
  assert.ok(Object.isFrozen(api.posts));
  assert.throws(() => { api.posts.get = () => blocked; }, TypeError);
  api.tagNamePattern.test = () => false;
  assert.deepEqual(await api.posts.random({ tags: ['sky'] }), post);
  assert.match(await api.browse('info 42'), /图号 42/);
  assert.equal(calls.length, 2);
});

test('configured concurrency and request timeout apply across public query and media methods', { timeout: 5000 }, async t => {
  let finishPost;
  const { api, calls } = await setup(t, path => {
    if (path === '/posts/42.json') return new Promise(resolve => { finishPost = resolve; });
    if (path === '/sample/42.png') return new Response(png);
    // Simulate a transport ignoring cancellation.
    if (path === '/posts/43.json') return new Promise(() => {});
    assert.fail(path);
  }, { maxConcurrency: 1, requestTimeout: 1000 });
  const first = api.posts.get(42);
  const image = api.media.read(post);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls.map(url => url.pathname), ['/posts/42.json']);
  finishPost(post);
  assert.deepEqual(await first, post);
  assert.deepEqual((await image).bytes, png);
  await assert.rejects(api.posts.get(43), failure('TIMEOUT'));
  assert.equal(calls.length, 3);
});
