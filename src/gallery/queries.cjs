'use strict';
const { getJson, fetchPopular, defaultDeadline } = require('./client.cjs');
const { defaultRatings, ratingTerms, isPost, browsableArtwork, lastClosedChart } = require('./policy.cjs');
const { readArtwork } = require('./media.cjs');
const { selectRandom, suggestTags } = require('./random.cjs');
const { DanbooruError } = require('./errors.cjs');

const postFields = 'id,rating,tag_string,is_deleted,is_pending,is_banned,tag_string_artist,score,pixiv_id,source,file_url,large_file_url,file_size';
const isId = value => Number.isSafeInteger(value) && value > 0;
const text = value => typeof value === 'string' && !!value.trim();
const count = value => Number.isSafeInteger(value) && value >= 0;
const optional = (value, valid) => value === undefined || valid(value);
const flag = value => typeof value === 'boolean';
const record = row => isId(row?.id) && optional(row.is_deleted, flag) && optional(row.is_banned, flag);
const named = row => record(row) && text(row.name);
const visible = row => !row.is_deleted && !row.is_banned;
const tag = row => named(row) && optional(row.category, count) && optional(row.post_count, count)
  && optional(row.is_deprecated, flag);
const artist = row => named(row) && (row.other_names == null || (Array.isArray(row.other_names) && row.other_names.every(text)));
const pool = row => named(row) && optional(row.category, text) && optional(row.post_count, count);
const wiki = row => record(row) && text(row.title) && typeof row.body === 'string';
const commentaryFields = ['original_title', 'original_description', 'translated_title', 'translated_description'];
const directories = {
  tags: { field: 'name_matches', order: 'count', only: 'id,name,category,post_count,is_deprecated', validate: tag },
  artists: { field: 'any_name_or_url_matches', order: 'post_count', only: 'id,name,other_names,is_banned,is_deleted',
    validate: artist, params: { 'search[is_deleted]': false, 'search[is_banned]': false } },
  pools: { field: 'name_contains', order: 'post_count', only: 'id,name,category,post_count,is_deleted',
    validate: pool, params: { 'search[is_deleted]': false } },
};

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value)) return false;
  const timestamp = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().startsWith(value);
}

function check(condition) {
  if (!condition) throw new DanbooruError('INVALID_QUERY', '请检查图库查询参数。');
}

function terms(tags = '') {
  if (Array.isArray(tags)) {
    check(Array.from(tags).every(text));
    tags = tags.join(' ');
  }
  check(typeof tags === 'string' && tags.length <= 500);
  return tags.trim();
}

function pagination(options) {
  check(options && typeof options === 'object' && !Array.isArray(options));
  const { page = 1, limit = 8 } = options;
  check(isId(page) && page <= 1000 && isId(limit) && limit <= 100);
  return { page, limit };
}

// Use the upstream page length, not the number of surviving rows. Filtering
// does not renumber works or make a full page the last one.
function pageOf(rows, { page, limit }, project, more = rows.length >= limit) {
  const items = rows.slice(0, limit).map((row, i) => project(row, (page - 1) * limit + i + 1)).filter(Boolean);
  return { items, page, limit, hasNext: page < 1000 && more };
}

function requireRatings(allowedRatings) {
  if (!allowedRatings.length) throw new DanbooruError('FILTERED', '当前未启用任何作品分级，已暂停展示作品。');
}

async function list(route, params, req, validate, label = '列表') {
  return getJson(route, params, { ...req, validate: rows => Array.isArray(rows) && rows.every(validate), label });
}

async function detail(resource, id, validate, req, params) {
  check(isId(id));
  const row = await getJson('/' + resource + '/' + id + '.json', params, {
    ...req, allowMissing: true, validate: value => validate(value) && value.id === id, label: '有效详情',
  });
  if (!row) throw new DanbooruError('NOT_FOUND');
  if (!visible(row)) throw new DanbooruError('FILTERED');
  return structuredClone(row);
}

async function postById(id, excluded, allowedRatings, req) {
  check(isId(id));
  requireRatings(allowedRatings);
  // Refresh visibility before serving details, commentary or an image.
  const post = await detail('posts', id, isPost, { ...req, cache: undefined });
  if (!browsableArtwork(post, excluded, allowedRatings)) throw new DanbooruError('FILTERED');
  return post;
}

function createQueries({ excluded = new Set(), allowedRatings = defaultRatings, cache, client, reserved } = {}) {
  const request = () => ({ client, cache, deadline: defaultDeadline(client) });
  function postItem(post, rank) {
    return browsableArtwork(post, excluded, allowedRatings) && { ...structuredClone(post), artist: post.tag_string_artist || '', rank };
  }

  async function postsPage(tags, page, req, applyRating = true) {
    requireRatings(allowedRatings);
    if (applyRating && !/(?:^|\s)-?rating:/i.test(tags)) {
      tags = [...ratingTerms(allowedRatings), tags].filter(Boolean).join(' ');
    }
    const rows = await list('/posts.json', { tags, only: postFields, ...page }, { ...req, cache: undefined }, isPost);
    return pageOf(rows, page, postItem);
  }

  function directory(resource) {
    const spec = directories[resource];
    return async (options = {}) => {
      const page = pagination(options);
      const { keyword = '' } = options;
      check(typeof keyword === 'string' && keyword.length <= 500);
      const params = { 'search[order]': spec.order, ...spec.params, only: spec.only, ...page };
      if (keyword.trim()) params['search[' + spec.field + ']'] = keyword.trim();
      const rows = await list('/' + resource + '.json', params, request(), spec.validate);
      return pageOf(rows, page, row => visible(row) && structuredClone(row));
    };
  }

  async function chart(kind, options = {}) {
    const { page, limit } = pagination(options);
    const { date = lastClosedChart(Date.now()), scale = 'day' } = options;
    check(validDate(date) && (kind === 'popular' ? ['day', 'week', 'month'].includes(scale) : scale === 'day'));
    if (kind !== 'hot') requireRatings(allowedRatings);
    if (kind === 'popular') {
      const rows = await fetchPopular(date, scale, limit, page, request());
      return { date, scale, ...pageOf(rows, { page, limit }, postItem) };
    }
    // Both routes return one complete chart regardless of page/limit.
    const viewed = kind === 'viewed';
    const rows = await list(viewed ? '/explore/posts/viewed.json' : '/explore/posts/searches.json',
      viewed ? { date, only: postFields } : { date }, request(),
      viewed ? isPost : row => Array.isArray(row) && text(row[0]) && count(row[1]), '榜单');
    const project = viewed ? postItem : ([term, count], rank) => ({ term, count, rank });
    return { date, ...pageOf(rows.slice((page - 1) * limit, page * limit), { page, limit }, project, rows.length > page * limit) };
  }

  return {
    posts: {
      async search(options = {}) {
        const page = pagination(options);
        return postsPage(terms(options.tags), page, request());
      },
      get: id => postById(id, excluded, allowedRatings, request()),
      async random(options = {}) {
        check(options && typeof options === 'object' && !Array.isArray(options));
        const { tags = [] } = options;
        return selectRandom(tags, excluded, allowedRatings, client);
      },
      async count(tags) {
        const row = await getJson('/counts/posts.json', { tags: terms(tags) }, {
          ...request(), validate: value => count(value?.counts?.posts),
          label: '作品数量',
        });
        return row.counts.posts;
      },
      async commentary(id) {
        const req = request();
        await postById(id, excluded, allowedRatings, req);
        const record = await getJson('/posts/' + id + '/artist_commentary.json', undefined, {
          ...req, allowMissing: true, label: '画师自述',
          validate: row => row && (!Object.hasOwn(row, 'post_id') || row.post_id === id)
            && commentaryFields.some(key => Object.hasOwn(row, key))
            && commentaryFields.every(key => row[key] == null || typeof row[key] === 'string'),
        });
        if (!record) return;
        return structuredClone(record);
      },
    },
    tags: {
      search: directory('tags'),
      suggest: keyword => suggestTags(keyword, excluded, { client, cache, reserved }),
      async related(query) {
        check(text(query) && query.length <= 500);
        query = query.trim();
        const result = await getJson('/related_tag.json', { query, limit: 8 }, {
          ...request(), label: '关联标签',
          validate: value => Array.isArray(value?.related_tags) && value.related_tags.every(row => text(row?.tag?.name)),
        });
        return result.related_tags.map(row => row.tag.name).filter(name => name.toLowerCase() !== query.toLowerCase());
      },
    },
    artists: {
      search: directory('artists'),
      async get(id, options = {}) {
        const page = pagination(options);
        const req = request();
        const row = await detail('artists', id, artist, req);
        const urls = await list('/artist_urls.json', {
          'search[artist_id]': id, 'search[is_active]': true, only: 'url', ...page,
        }, req, entry => text(entry?.url));
        return { ...row, urls: pageOf(urls, page, entry => entry.url) };
      },
    },
    pools: {
      search: directory('pools'),
      async get(id, options = {}) {
        const page = pagination(options);
        requireRatings(allowedRatings);
        const req = request();
        const row = await detail('pools', id, pool, req, { only: 'id,name,is_deleted' });
        return { ...row, posts: await postsPage('ordpool:' + id, page, req, false) };
      },
    },
    rankings: {
      popular: options => chart('popular', options),
      viewed: options => chart('viewed', options),
      hot: options => chart('hot', options),
    },
    media: {
      read: post => readArtwork(post, excluded, { ...request(), allowedRatings, strict: true }),
      async get(id) {
        const req = request();
        const post = await postById(id, excluded, allowedRatings, req);
        return readArtwork(post, excluded, { ...req, allowedRatings, strict: true });
      },
    },
    wiki: {
      async get(key) {
        if (typeof key === 'number') return detail('wiki_pages', key, wiki, request());
        check(text(key) && key.length <= 500);
        const rows = await list('/wiki_pages.json', {
          'search[title_normalize]': key, only: 'id,title,body,is_deleted', page: 1, limit: 8,
        }, request(), wiki, 'Wiki 列表');
        const title = key.trim().toLowerCase().replace(/\s+/g, '_');
        const row = rows.find(entry => entry.title === title);
        if (!row || !visible(row)) throw new DanbooruError('NOT_FOUND');
        return structuredClone(row);
      },
    },
  };
}

// The original helper signals missing or filtered posts with undefined.
async function getPost(id, excluded, allowedRatings = defaultRatings, { client, deadline } = {}) {
  if (!isId(id)) return;
  try {
    return await postById(id, excluded, allowedRatings, { client, deadline });
  } catch (err) {
    if (!(err instanceof DanbooruError) || !['NOT_FOUND', 'FILTERED'].includes(err.code)) throw err;
  }
}

module.exports = { createQueries, getPost };
