'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { browse } = require('../browse.cjs');
const { createTtlCache, getJson, lastClosedChart } = require('../gallery.cjs');

const allowed = {
  id: 42, rating: 'g', tag_string: 'scenery', file_url: 'https://cdn.donmai.us/original/art.jpg',
  score: 10, tag_string_artist: 'artist',
};
const excluded = new Set(['furry']);

function gallery(t, handler) {
  return t.mock.method(globalThis, 'fetch', async (url, options) => {
    const { hostname, pathname, searchParams } = new URL(url);
    assert.equal(hostname, 'danbooru.donmai.us');
    assert.equal(options.headers.Accept, 'application/json');
    const value = await handler(pathname, Object.fromEntries(searchParams));
    return value instanceof Response ? value : Response.json(value);
  });
}

test('malformed ids, dates, page numbers and unknown commands do not reach the gallery', async t => {
  const network = gallery(t, assert.fail);
  for (const cmd of ['post', 'info', 'commentary', 'related', 'wiki', 'artist -p 1', 'pool --page=3',
    'post ../1', 'info 0', 'commentary 9007199254740992', 'popular 2025-02-29',
    'viewed week', 'hot 2024-01-12 extra', 'posts sky --page -1', 'posts sky --page',
    'posts -p 2 -p 3 sky', 'posts sky --page 2 -p 3', 'posts --page 1001', 'count --page 2']) {
    assert.match(await browse(cmd, excluded), /用法/, cmd);
  }
  for (const unknown of ['history post 1', 'events 1', 'votes 1', 'missed']) {
    assert.match(await browse(unknown, excluded), /未知图库子命令/, unknown);
  }
  const help = await browse('help', excluded);
  assert.match(help, /posts/);
  assert.match(help, /wiki/);
  assert.doesNotMatch(help, /history/);
  assert.equal(network.mock.callCount(), 0);
});

test('search and rankings keep original positions, auto-apply rating filter, and skip filtered posts', async t => {
  const posts = [{ ...allowed, id: 1, rating: 'e' }, { ...allowed, id: 2, is_banned: true },
    { ...allowed, id: 3, tag_string: 'ai-assisted' }, { ...allowed, id: 4, tag_string: 'furry' },
    { ...allowed, id: 5, file_url: undefined }, { ...allowed, id: 6, is_pending: true },
    { ...allowed, id: 7, is_deleted: true }, allowed];
  const seenTags = [];
  gallery(t, (path, params) => {
    if (path === '/explore/posts/viewed.json') {
      assert.equal(params.date, '2024-02-29');
      assert.equal(params.page, undefined);
      return [...Array(8).fill(allowed), ...posts, allowed];
    }
    assert.equal(params.page, '2');
    assert.equal(params.limit, '8');
    if (path === '/posts.json') seenTags.push(params.tags);
    else {
      assert.equal(path, '/explore/posts/popular.json');
      assert.equal(params.scale, 'month');
      assert.equal(params.date, '2024-02-29');
    }
    return posts;
  });
  for (const input of ['posts sky rating:g', 'posts sky', 'popular month 2024-02-29', 'viewed 2024-02-29']) {
    const msg = await browse(input + ' --page 2', excluded);
    assert.deepEqual(msg.split('\n').slice(1, -1), ['16. /danbooru post 42 · G · artist · 10 分']);
    assert.ok(msg.endsWith('/danbooru ' + input + ' --page 3'));
  }
  assert.match(await browse('posts --page 2 sky', excluded), /第 2 页[\s\S]*16\. \/danbooru post 42/);
  assert.match(await browse('posts -p 2 sky', excluded), /第 2 页[\s\S]*16\. \/danbooru post 42/);
  assert.deepEqual(seenTags, ['sky rating:g', '-rating:e sky', '-rating:e sky', '-rating:e sky']);
});

test('post commands require a current public allowed post before fetching commentary', async t => {
  let blocked = { ...allowed, tag_string: 'furry' };
  const calls = gallery(t, path => { assert.equal(path, '/posts/42.json'); return blocked; });
  for (const input of ['post 42', 'info 42', 'commentary 42']) {
    assert.match(await browse(input, excluded), /不可见或已被过滤/);
  }
  blocked = new Response(null, { status: 404 });
  assert.match(await browse('post 42', excluded), /作品不存在/);
  assert.equal(calls.mock.callCount(), 4);
});

test('info shows dimensions only when both sides are positive', async t => {
  let size;
  gallery(t, () => ({ ...allowed, ...size }));
  const heading = async () => (await browse('info 42', excluded)).split('\n')[0];
  for (size of [{ image_width: 800 }, { image_height: 600 },
    { image_width: 0, image_height: 600 }, { image_width: 800, image_height: 0 }]) {
    assert.equal(await heading(), 'Danbooru 图号 42 · G');
  }
  size = { image_width: 800, image_height: 600 };
  assert.equal(await heading(), 'Danbooru 图号 42 · G · 800×600');
});

test('pool members retain collection order and missing pools stop at metadata', async t => {
  gallery(t, (path, params) => {
    if (path === '/pools/8.json') return { id: 8, name: 'Scenery' };
    if (path === '/pools/10.json') return new Response(null, { status: 404 });
    assert.equal(path, '/posts.json');
    assert.equal(params.tags, 'ordpool:8');
    return [allowed];
  });
  assert.match(await browse('pool 8', excluded), /Scenery[\s\S]*post 42/);
  assert.match(await browse('pool 10', excluded), /没有找到/);
});

test('related tags, counts, hot searches, directories, artist profile, wiki formatting and TTL cache work', async t => {
  const calls = gallery(t, (path, params) => {
    switch (path) {
      case '/related_tag.json':
        assert.equal(params.query, 'Sky');
        return { related_tags: [{ tag: { name: 'sky' } }, { tag: { name: 'cloud' } }] };
      case '/counts/posts.json':
        assert.equal(params.tags, 'sky -snow');
        return { counts: { posts: 456 } };
      case '/explore/posts/searches.json':
        assert.equal(params.date, '2026-12-05');
        return Array.from({ length: 8 }, (_, i) => ['term_' + i, 10 - i]);
      case '/artists.json':
        assert.equal(params['search[order]'], 'post_count');
        assert.equal(params['search[is_deleted]'], 'false');
        assert.equal(params['search[is_banned]'], 'false');
        return [{ id: 9, name: 'kantoku', other_names: ['カントク'] }];
      case '/artists/9.json':
        return { id: 9, name: 'kantoku', other_names: ['カントク'] };
      case '/artist_urls.json':
        assert.equal(params['search[artist_id]'], '9');
        return [{ url: 'https://www.pixiv.net/users/1565632' }];
      case '/pools.json':
        assert.equal(params['search[order]'], 'post_count');
        return [{ id: 8, name: 'Scenery', post_count: 12 }];
      case '/wiki_pages.json':
        return [{ id: 5655, title: 'hatsune_miku', body: 'Virtual singer\nline2', is_deleted: false }];
      default: assert.fail(path);
    }
  });
  const cache = createTtlCache({ ttlMs: 60_000 });
  assert.match(await browse('related Sky', excluded, undefined, { cache }), /posts cloud/);
  assert.doesNotMatch(await browse('related Sky', excluded, undefined, { cache }), /posts sky/);
  assert.equal(calls.mock.callCount(), 1, 'second identical related query should hit cache');
  assert.match(await browse('count sky -snow', excluded), /约 456 张/);
  const hot = await browse('hot 2026-12-05', excluded);
  assert.match(hot, /term_0 · 10 次/);
  assert.doesNotMatch(hot, /继续浏览/);
  assert.match(await browse('artists kantoku', excluded), /artist 9/);
  assert.match(await browse('artist 9', excluded), /pixiv\.net\/users\/1565632/);
  assert.match(await browse('pools scenery', excluded), /pool 8.*12 张/);
  assert.match(await browse('wiki Hatsune Miku', excluded), /Virtual singer line2/);
});

test('empty ratings pause artwork commands without network calls while non-artwork commands work', async t => {
  const network = gallery(t, (path, params) => {
    if (path === '/counts/posts.json') return { counts: { posts: 12 } };
    if (path === '/tags.json') {
      assert.equal(params['search[order]'], 'count');
      return [{ id: 1, name: 'sky', category: 0, post_count: 100 }];
    }
    assert.fail(path);
  });
  for (const input of ['posts sky', 'popular', 'viewed', 'pool 8', 'post 42', 'info 42', 'commentary 42']) {
    assert.match(await browse(input, excluded, []), /已暂停展示作品/, input);
  }
  assert.equal(network.mock.callCount(), 0);
  assert.match(await browse('count sky', excluded, []), /约 12 张/);
  assert.match(await browse('tags sky', excluded, []), /100 张/);
});

test('malformed upstream non-array responses throw descriptive errors', async t => {
  gallery(t, () => ({ unexpected: true }));
  for (const input of ['related sky', 'wiki sky', 'posts sky']) {
    await assert.rejects(() => browse(input, excluded), /图库未返回/, input);
  }
});

test('cache deduplicates concurrent lookups, caches missing resources, and streams abort early on invalid media', async t => {
  const { readArtwork } = require('../gallery.cjs');
  const cache = createTtlCache({ ttlMs: 60_000 });
  let relatedHits = 0, commentaryHits = 0, releaseWait;
  const hold = new Promise(resolve => { releaseWait = resolve; });
  const fetchedUrls = [];
  let cancelled = false;
  t.mock.method(globalThis, 'fetch', async input => {
    fetchedUrls.push(input);
    const { pathname } = new URL(input);
    if (pathname === '/related_tag.json') {
      relatedHits++;
      await hold;
      return Response.json({ related_tags: [{ tag: { name: 'cloud' } }] });
    }
    if (pathname === '/posts/42.json') return Response.json(allowed);
    if (pathname === '/posts/42/artist_commentary.json') {
      commentaryHits++;
      return new Response(null, { status: 404 });
    }
    if (pathname === '/sample/bad.jpg') {
      let pulls = 0;
      return new Response(new ReadableStream({
        pull(controller) {
          pulls++;
          if (pulls === 1) controller.enqueue(Buffer.from('<html>not image</html>'));
          else assert.fail('non-image stream should cancel after first chunk');
        },
        cancel() { cancelled = true; },
      }, { highWaterMark: 0 }));
    }
    assert.fail(pathname);
  });

  const p1 = browse('related sky', excluded, undefined, { cache });
  const p2 = browse('related sky', excluded, undefined, { cache });
  releaseWait();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1, r2);
  assert.equal(relatedHits, 1, 'concurrent identical queries should share one in-flight request');

  assert.match(await browse('commentary 42', excluded, undefined, { cache }), /没有画师自述/);
  assert.match(await browse('commentary 42', excluded, undefined, { cache }), /没有画师自述/);
  assert.equal(commentaryHits, 1, '404 commentary should be negatively cached');

  const badResult = await readArtwork({
    ...allowed,
    large_file_url: 'https://cdn.donmai.us/sample/bad.jpg',
    file_url: 'https://cdn.donmai.us/original/huge.jpg',
    file_size: 6_000_000,
  }, excluded);
  assert.equal(badResult, undefined);
  assert.equal(cancelled, true);
  assert.equal(fetchedUrls.includes('https://cdn.donmai.us/original/huge.jpg'), false,
    'oversized file_url should be skipped based on file_size metadata');
});

test('clearing the cache during a lookup leaves the new lookup and its result intact', async t => {
  const cache = createTtlCache();
  const replies = [];
  t.mock.method(globalThis, 'fetch', () => new Promise(resolve => replies.push(resolve)));
  const lookup = () => getJson('/tags.json', undefined, { cache });
  const old = lookup();
  cache.clear();
  const fresh = lookup();
  replies[0](Response.json('old'));
  assert.equal(await old, 'old');
  const concurrent = lookup();
  assert.equal(replies.length, 2);
  replies[1](Response.json('fresh'));
  assert.deepEqual(await Promise.all([fresh, concurrent, lookup()]), ['fresh', 'fresh', 'fresh']);
  assert.equal(await lookup(), 'fresh');
  assert.equal(replies.length, 2);
});

test('parallel optional and required lookups keep their 404 semantics in either order', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
  for (const optionalFirst of [true, false]) {
    const cache = createTtlCache();
    const lookup = allowMissing => getJson('/wiki_pages/123.json', undefined, { allowMissing, cache });
    const first = lookup(optionalFirst), second = lookup(!optionalFirst);
    await Promise.all([
      assert.rejects(optionalFirst ? second : first, err => err.cause?.status === 404),
      (optionalFirst ? first : second).then(value => assert.equal(value, undefined)),
    ]);
  }
});

test('a short deadline expires independently while a shared lookup finishes for another caller', async t => {
  for (const shortFirst of [true, false]) {
    const cache = createTtlCache();
    let reply;
    const network = t.mock.method(globalThis, 'fetch', () => new Promise(resolve => { reply = resolve; }));
    const lookup = short => getJson('/artists.json', undefined, {
      cache, deadline: performance.now() + (short ? 15 : 3_000),
    });
    const first = lookup(shortFirst), second = lookup(!shortFirst);
    await assert.rejects(shortFirst ? first : second, /超时/);
    reply(Response.json('found'));
    assert.equal(await (shortFirst ? second : first), 'found');
    assert.equal(network.mock.callCount(), 1);
    network.mock.restore();
  }
});

test('the last closed chart follows New York midnight across leap day and daylight saving time', () => {
  assert.equal(lastClosedChart(Date.parse('2024-03-01T05:00:00Z')), '2024-02-29');
  assert.equal(lastClosedChart(Date.parse('2024-07-01T03:59:59Z')), '2024-06-29');
  assert.equal(lastClosedChart(Date.parse('2024-07-01T04:00:00Z')), '2024-06-30');
});
