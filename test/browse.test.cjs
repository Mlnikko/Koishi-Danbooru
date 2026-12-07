'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { browse } = require('../browse.cjs');

const allowed = { id: 42, rating: 'g', tag_string: 'scenery', file_url: 'https://cdn.donmai.us/original/art.jpg',
  score: 10, tag_string_artist: 'artist', media_asset: { id: 4 } };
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

test('malformed ids, dates, page numbers and history types do not reach the gallery', async t => {
  const network = gallery(t, assert.fail);
  for (const flag of ['--post ../1', '--info 0', '--notes 9007199254740992', '--popular 2025-02-29',
    '--viewed week', '--hot 2024-01-12 extra', '--missed day', '--history __proto__ 1',
    '--posts sky --page -1', '--posts --page 2 sky', '--posts --page 1001', '--count --page 2']) {
    assert.match(await browse(flag, excluded), /用法/, flag);
  }
  assert.match(await browse('--help', excluded), /--history/);
  assert.equal(network.mock.callCount(), 0);
});

test('search and rankings keep original positions and skip hidden or filtered posts without downloading', async t => {
  const posts = [{ ...allowed, id: 1, rating: 'e' }, { ...allowed, id: 2, is_banned: true },
    { ...allowed, id: 3, tag_string: 'ai-assisted' }, { ...allowed, id: 4, tag_string: 'furry' },
    { ...allowed, id: 5, file_url: undefined }, { ...allowed, id: 6, is_pending: true },
    { ...allowed, id: 7, is_deleted: true }, allowed];
  gallery(t, (path, params) => {
    if (path === '/explore/posts/viewed.json') {
      assert.equal(params.date, '2024-02-29');
      assert.equal(params.page, undefined);
      return [...Array(8).fill(allowed), ...posts, allowed];
    }
    assert.equal(params.page, '2');
    assert.equal(params.limit, '8');
    if (path === '/posts.json') assert.equal(params.tags, 'sky rating:g');
    else {
      assert.equal(path, '/explore/posts/popular.json');
      assert.equal(params.scale, 'month');
      assert.equal(params.date, '2024-02-29');
    }
    return posts;
  });
  for (const input of ['--posts sky rating:g', '--popular month 2024-02-29', '--viewed 2024-02-29']) {
    const msg = await browse(input + ' --page 2', excluded);
    assert.deepEqual(msg.split('\n').slice(1, -1), ['16. /anime --post 42 · G · artist · 10 分']);
    assert.ok(msg.endsWith('/anime ' + input + ' --page 3'));
  }
});

test('post-specific records require a current public post before querying comments, media or history', async t => {
  let blocked = { ...allowed, tag_string: 'furry' };
  const calls = gallery(t, path => { assert.equal(path, '/posts/42.json'); return blocked; });
  const inputs = ['--post 42', '--info 42', '--commentary 42', '--notes 42', '--comments 42', '--media 42',
    '--events 42', '--ai-tags 42', '--replacements 42', '--favorited-by 42', '--votes 42', '--history commentary 42'];
  for (const input of inputs) assert.match(await browse(input, excluded), /不可见或已被过滤/);
  blocked = new Response(null, { status: 404 });
  assert.match(await browse('--post 42', excluded), /作品不存在/);
  assert.equal(calls.mock.callCount(), inputs.length + 1);
});

test('pool and favorite group members retain collection order and private groups stop at metadata', async t => {
  gallery(t, (path, params) => {
    if (path === '/pools/8.json') return { id: 8, name: 'Scenery' };
    if (path === '/favorite_groups/9.json') return { id: 9, name: 'Landscapes', is_public: true };
    if (path === '/favorite_groups/10.json') return new Response(null, { status: 404 });
    assert.equal(path, '/posts.json');
    assert.ok(['ordpool:8', 'ordfavgroup:9'].includes(params.tags));
    return [allowed];
  });
  assert.match(await browse('--pool 8', excluded), /Scenery[\s\S]*--post 42/);
  assert.match(await browse('--group 9', excluded), /Landscapes[\s\S]*--post 42/);
  assert.match(await browse('--group 10', excluded), /没有找到/);
});

test('public favorites, related tag objects, counts and both search ranking formats use the upstream structures', async t => {
  gallery(t, (path, params) => {
    switch (path) {
      case '/favorites.json':
        assert.equal(params['search[user_name]'], 'A.B');
        return [{ post: allowed }, { post: { ...allowed, id: 13, rating: 'e' } }];
      case '/related_tag.json':
        assert.equal(params.query, 'sky');
        return { related_tags: [{ tag: { name: 'sky' } }, { tag: { name: 'cloud' } }] };
      case '/counts/posts.json':
        assert.equal(params.tags, 'sky -snow');
        return { counts: { posts: 456 } };
      case '/explore/posts/searches.json':
        assert.equal(params.date, '2026-12-05');
        return [['old', 90], ...Array(7).fill(['other', 20]), ['sky', 12]];
      case '/explore/posts/missed_searches.json':
        assert.deepEqual(params, {});
        return [['typo', 5]];
      default: assert.fail(path);
    }
  });
  assert.doesNotMatch(await browse('--favorites A.B', excluded), /--post 13/);
  assert.match(await browse('--favorites A.B', excluded), /--post 42/);
  assert.match(await browse('--related sky', excluded), /--posts cloud/);
  assert.match(await browse('--count sky -snow', excluded), /约 456 张/);
  assert.match(await browse('--hot 2026-12-05 --page 2', excluded), /第 2 页\nsky · 12 次$/);
  assert.match(await browse('--missed', excluded), /typo · 5 次/);
});

test('wiki normalization, directory filters, media/artist/history formatting and exact-page boundaries', async t => {
  gallery(t, (path, params) => {
    switch (path) {
      case '/dtext_links.json':
        assert.equal(params['search[link_target]'], 'hatsune_miku');
        return [{ model_id: 5655, model_type: 'WikiPage' }];
      case '/wiki_pages.json':
        return [{ id: 5655, title: 'hatsune_miku', body: 'Virtual singer\nline2', is_deleted: false }];
      case '/artists.json':
        assert.equal(params['search[is_deleted]'], 'false');
        assert.equal(params['search[is_banned]'], 'false');
        return [{ id: 9, name: 'kantoku', other_names: ['カントク'] }];
      case '/favorite_groups.json':
        assert.equal(params['search[is_public]'], 'true');
        return [{ id: 12, name: 'Walls', is_public: true }];
      case '/posts/42.json':
        return allowed;
      case '/media_metadata.json':
        return [{ metadata: { 'File:FileType': 'JPEG' } }];
      case '/post_votes.json':
        assert.equal(params['search[is_deleted]'], 'false');
        return [{ post_id: 42, score: 1, user_id: 7, updated_at: '2026-12-07' }];
      case '/post_replacements.json':
        return [{ post_id: 42, created_at: '2026-12-07', file_ext: 'png' }];
      case '/artist_versions.json':
        return [{ updated_at: '2026-12-07', name: 'kantoku', other_names: ['カントク'] }];
      case '/explore/posts/missed_searches.json':
        return Array.from({ length: 8 }, (_, i) => ['term_' + i, 10 - i]);
      default: assert.fail(path);
    }
  });
  assert.match(await browse('--wiki-links Hatsune Miku', excluded), /--wiki 5655/);
  assert.match(await browse('--wiki Hatsune Miku', excluded), /Virtual singer line2/);
  assert.match(await browse('--artists kantoku', excluded), /--artist 9/);
  assert.match(await browse('--groups Walls', excluded), /--group 12/);
  assert.match(await browse('--media 42', excluded), /媒体 #4.*File:FileType = JPEG/s);
  assert.match(await browse('--votes 42', excluded), /1 分/);
  assert.match(await browse('--replacements 42', excluded), /\? → png/);
  assert.match(await browse('--history artist 9', excluded), /kantoku/);
  const missed = await browse('--missed', excluded);
  assert.doesNotMatch(missed, /继续浏览/);
});

test('empty allowedRatings pauses artwork commands without network calls while non-artwork commands work', async t => {
  const network = gallery(t, path => {
    if (path === '/counts/posts.json') return { counts: { posts: 12 } };
    if (path === '/tags.json') return [{ id: 1, name: 'sky', category: 0, post_count: 100 }];
    assert.fail(path);
  });
  for (const input of ['--posts sky', '--popular', '--viewed', '--pool 8', '--group 9',
    '--favorites alice', '--post 42', '--info 42', '--history post 42']) {
    assert.match(await browse(input, excluded, []), /已暂停展示作品/, input);
  }
  assert.equal(network.mock.callCount(), 0);
  assert.match(await browse('--count sky', excluded, []), /约 12 张/);
  assert.match(await browse('--tags sky', excluded, []), /100 张/);
});

test('malformed upstream non-array responses throw descriptive errors', async t => {
  gallery(t, path => (path === '/posts/42.json' ? allowed : { unexpected: true }));
  for (const input of ['--favorites alice', '--related sky', '--wiki sky', '--media 42']) {
    await assert.rejects(() => browse(input, excluded), /图库未返回/, input);
  }
});
