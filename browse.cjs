'use strict';
const {
  defaultRatings, brief, splitHead, ratingTerms, getJson, allowedArtwork, readArtwork,
  originalCredit, lastClosedChart, fetchPopular,
} = require('./gallery.cjs');

const pageSize = 8;
const noPost = '作品不存在、匿名不可见或已被过滤。';
const ratingsPaused = '当前未启用任何作品分级，已暂停展示作品。';
const categories = { 0: '普通', 1: '画师', 3: '作品', 4: '角色', 5: '元标签' };
const scales = { day: '日榜', week: '周榜', month: '月榜' };

function line(...values) {
  return values.filter(value => value || value === 0).join(' · ');
}

function isId(arg) {
  return typeof arg === 'string' && /^[1-9]\d*$/.test(arg) && Number.isSafeInteger(Number(arg));
}

function validDate(arg) {
  if (!/^\d{4}-\d\d-\d\d$/.test(arg)) return false;
  const timestamp = Date.parse(arg + 'T00:00:00Z');
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().startsWith(arg);
}

function list(title, records, q, format, hasMore) {
  if (!Array.isArray(records)) throw Error('图库未返回列表');
  const items = records.slice(0, pageSize).map((row, index) => row && format(row, index)).filter(Boolean);
  const lines = [title + ' · 第 ' + q.page + ' 页', ...(items.length ? items : ['本页没有符合条件的结果。'])];
  if ((hasMore ?? records.length >= pageSize) && q.page < 1000) {
    lines.push('继续浏览 /danbooru ' + q.name + (q.arg ? ' ' + q.arg : '') + ' --page ' + (q.page + 1));
  }
  return lines.join('\n');
}

function search(q, resource, params, only, cacheable = true) {
  return getJson('/' + resource + '.json', { ...params, only, page: q.page, limit: pageSize }, {
    deadline: q.deadline,
    cache: cacheable ? q.cache : undefined,
  });
}

function browsable(post, q) {
  // Danbooru omits file URLs on posts hidden from the anonymous viewer.
  return !!(post?.file_url || post?.large_file_url) && allowedArtwork(post, q.excluded, q.allowedRatings);
}

function postList(title, posts, q, hasMore) {
  return list(title, posts, q, (post, index) => browsable(post, q) && line(
    (q.page - 1) * pageSize + index + 1 + '. /danbooru post ' + post.id,
    post.rating.toUpperCase(), brief(post.tag_string_artist, 45), Number.isFinite(post.score) && post.score + ' 分',
  ), hasMore);
}

const postFields = 'id,rating,tag_string,is_deleted,is_pending,is_banned,tag_string_artist,score,file_url,large_file_url';

async function findPosts(q, tags = q.arg, title = '作品列表', applyRatingFilter = true) {
  if (!q.allowedRatings.length) return ratingsPaused;
  let queryTags = tags;
  if (applyRatingFilter && !/(?:^|\s)-?rating:/i.test(queryTags)) {
    const ratings = ratingTerms(q.allowedRatings);
    if (ratings.length) queryTags = [...ratings, queryTags].filter(Boolean).join(' ');
  }
  const posts = await search(q, 'posts', { tags: queryTags }, postFields, false);
  return postList(title, posts, q);
}

async function countPosts(q) {
  const result = await getJson('/counts/posts.json', { tags: q.arg }, { deadline: q.deadline, cache: q.cache });
  const count = result?.counts?.posts;
  if (!Number.isSafeInteger(count) || count < 0) throw Error('图库未返回作品数量');
  return '图库匹配约 ' + count + ' 张（站点计数，含本插件过滤的作品）。';
}

async function getPost(q, id) {
  const post = await getJson('/posts/' + id + '.json', undefined, { deadline: q.deadline, allowMissing: true });
  if (post?.id === Number(id) && browsable(post, q)) return post;
}

function postInfo(post) {
  return [
    line('Danbooru 图号 ' + post.id, post.rating.toUpperCase(), post.file_ext, post.image_width && post.image_width + '×' + post.image_height),
    line(Number.isFinite(post.score) && '评分 ' + post.score, Number.isFinite(post.fav_count) && '收藏 ' + post.fav_count, post.created_at?.slice(0, 10)),
    post.tag_string_artist && '画师 ' + brief(post.tag_string_artist),
    post.tag_string_character && '角色 ' + brief(post.tag_string_character),
    post.tag_string_copyright && '作品 ' + brief(post.tag_string_copyright),
    '标签 ' + brief(post.tag_string, 450),
    line(originalCredit(post), brief(post.source, 350)),
    post.parent_id && '父图 /danbooru info ' + post.parent_id,
    post.has_visible_children && '子图 /danbooru posts parent:' + post.id,
  ].filter(Boolean).join('\n');
}

async function aboutPost(q) {
  if (!q.allowedRatings.length) return ratingsPaused;
  const post = await getPost(q, q.arg);
  if (!post) return noPost;
  if (q.name === 'post') return await readArtwork(post, q.excluded, { deadline: q.deadline, allowedRatings: q.allowedRatings })
    || '这张作品没有可发送的 JPEG 或 PNG。可用 /danbooru info ' + post.id + ' 看资料。';
  if (q.name === 'info') return postInfo(post);
  const record = await getJson('/posts/' + post.id + '/artist_commentary.json', undefined, {
    deadline: q.deadline,
    allowMissing: true,
    cache: q.cache,
  });
  if (!record) return '这张作品没有画师自述。';
  return [brief(record.original_title), brief(record.original_description, 600),
    brief(record.translated_title), brief(record.translated_description, 600)].filter(Boolean).join('\n') || '这张作品没有画师自述。';
}

async function explore(q) {
  let [scale, date, extra] = q.arg ? q.arg.split(/\s+/) : [];
  if (q.name !== 'popular' || !Object.hasOwn(scales, scale)) {
    extra = date;
    date = scale;
    scale = 'day';
  }
  if (extra || (date && !validDate(date))) return q.usage;
  date ||= lastClosedChart(Date.now());
  if (q.name === 'popular') {
    if (!q.allowedRatings.length) return ratingsPaused;
    const posts = await fetchPopular(date, scale, pageSize, q.page, { deadline: q.deadline, cache: q.cache });
    return postList(date + ' 评分' + scales[scale], posts, q);
  }
  if (q.name === 'viewed' && !q.allowedRatings.length) return ratingsPaused;
  const route = q.name === 'viewed' ? 'viewed' : 'searches';
  const params = q.name === 'viewed' ? { date, only: postFields } : { date };
  const rows = await getJson('/explore/posts/' + route + '.json', params, { deadline: q.deadline, cache: q.cache });
  if (!Array.isArray(rows)) throw Error('图库未返回榜单');
  // These endpoints return the entire ranking and ignore page and limit.
  const page = rows.slice((q.page - 1) * pageSize, q.page * pageSize);
  const hasMore = rows.length > q.page * pageSize;
  if (q.name === 'viewed') return postList(date + ' 浏览榜', page, q, hasMore);
  return list(date + ' 热搜', page, q, row => Array.isArray(row) && line(brief(row[0]), row[1] + ' 次'), hasMore);
}

async function related(q) {
  const result = await getJson('/related_tag.json', { query: q.arg, limit: pageSize }, { deadline: q.deadline, cache: q.cache });
  if (!Array.isArray(result?.related_tags)) throw Error('图库未返回关联标签');
  const query = q.arg.toLowerCase();
  const tags = result.related_tags.map(row => row?.tag?.name).filter(name => name && name.toLowerCase() !== query);
  return tags.length ? ['关联标签', ...tags.map(name => '/danbooru posts ' + brief(name, 170))].join('\n') : '没有找到关联标签。';
}

const directories = {
  tags: {
    resource: 'tags', title: '标签', field: 'name_matches', order: 'count',
    fields: 'id,name,category,post_count,is_deprecated',
    format: row => line('#' + row.id, brief(row.name), categories[row.category],
      Number.isFinite(row.post_count) && row.post_count + ' 张', row.is_deprecated ? '已弃用' : ''),
  },
  artists: {
    resource: 'artists', title: '画师', field: 'any_name_or_url_matches', order: 'post_count',
    fields: 'id,name,other_names,is_banned,is_deleted',
    baseParams: { 'search[is_deleted]': false, 'search[is_banned]': false },
    format: row => !row.is_banned && !row.is_deleted && line('/danbooru artist ' + row.id,
      brief(row.name), brief(row.other_names?.join('、'), 65)),
  },
  pools: {
    resource: 'pools', title: '图集', field: 'name_contains', order: 'post_count',
    fields: 'id,name,category,post_count,is_deleted',
    baseParams: { 'search[is_deleted]': false },
    format: row => !row.is_deleted && line('/danbooru pool ' + row.id,
      brief(row.name), Number.isFinite(row.post_count) && row.post_count + ' 张'),
  },
};

async function directory(q) {
  const spec = directories[q.name];
  const params = { 'search[order]': spec.order, ...spec.baseParams };
  if (q.arg) params['search[' + spec.field + ']'] = q.arg;
  return list(spec.title, await search(q, spec.resource, params, spec.fields), q, spec.format);
}

async function wiki(q) {
  let page;
  if (isId(q.arg)) {
    page = await getJson('/wiki_pages/' + q.arg + '.json', undefined, {
      deadline: q.deadline, allowMissing: true, cache: q.cache,
    });
  } else {
    const pages = await search(q, 'wiki_pages', { 'search[title_normalize]': q.arg }, 'id,title,body,is_deleted');
    if (!Array.isArray(pages)) throw Error('图库未返回 Wiki 列表');
    const title = q.arg.toLowerCase().replace(/\s+/g, '_');
    page = pages.find(row => row?.title === title);
  }
  return page && !page.is_deleted ? [brief(page.title), brief(page.body, 1300),
    'https://danbooru.donmai.us/wiki_pages/' + page.id].join('\n') : '没有找到这篇 Wiki。';
}

async function artist(q) {
  const row = await getJson('/artists/' + q.arg + '.json', undefined, {
    deadline: q.deadline, allowMissing: true, cache: q.cache,
  });
  if (!row || row.is_deleted || row.is_banned) return '没有找到这位公开画师。';
  const urls = await search(q, 'artist_urls', { 'search[artist_id]': row.id, 'search[is_active]': true }, 'url');
  return [line(brief(row.name), brief(row.other_names?.join('、'))), '/danbooru posts ' + row.name,
    list('画师主页', urls, q, entry => brief(entry.url, 160))].join('\n');
}

async function pool(q) {
  if (!q.allowedRatings.length) return ratingsPaused;
  const record = await getJson('/pools/' + q.arg + '.json', { only: 'id,name,is_deleted' }, {
    deadline: q.deadline, allowMissing: true, cache: q.cache,
  });
  if (!record || record.is_deleted) return '没有找到这个公开图集。';
  return findPosts(q, 'ordpool:' + q.arg, brief(record.name), false);
}

const browseCommands = new Map();
function command(name, usage, description, paged, run, validate) {
  browseCommands.set(name, { name, usage, description, paged, run, validate });
}
command('posts', '[搜索式]', '列出作品', true, q => findPosts(q));
command('count', '[搜索式]', '查询站点作品数', false, countPosts);
command('post', '图号', '按图号发图', false, aboutPost, isId);
command('info', '图号', '作品资料与来源', false, aboutPost, isId);
command('commentary', '图号', '画师自述及翻译', false, aboutPost, isId);
command('popular', '[day|week|month] [日期]', '评分榜', true, explore);
command('viewed', '[日期]', '浏览榜', true, explore);
command('hot', '[日期]', '热搜榜', true, explore);
command('tags', '[关键词]', '查标签', true, directory);
command('related', '标签', '查关联标签', false, related);
command('artists', '[关键词]', '搜画师', true, directory);
command('artist', '编号', '画师别名与主页', true, artist, isId);
command('pools', '[关键词]', '搜图集', true, directory);
command('pool', '编号', '按图集顺序浏览', true, pool, isId);
command('wiki', '标题或编号', 'Wiki 正文', false, wiki);

function parseBrowseArgs(rawArgs, spec, explicitPage) {
  const tokens = rawArgs ? rawArgs.trim().split(/\s+/).filter(Boolean) : [];
  const args = [];
  let flagPage;
  for (let i = 0; i < tokens.length; i++) {
    if (!/^(--page|-p)$/i.test(tokens[i])) {
      args.push(tokens[i]);
      continue;
    }
    const value = tokens[++i];
    if (!spec.paged || explicitPage !== undefined || flagPage !== undefined || !isId(value) || Number(value) > 1000) {
      return { invalid: true };
    }
    flagPage = Number(value);
  }
  const page = explicitPage ?? flagPage ?? 1;
  if (!Number.isSafeInteger(page) || page < 1 || page > 1000) return { invalid: true };
  if (!spec.paged && page !== 1) return { invalid: true };
  const arg = args.join(' ');
  if (arg.length > 500 || (!spec.usage && arg) || (!arg && spec.usage && !spec.usage.startsWith('['))) {
    return { invalid: true };
  }
  if (spec.validate && !spec.validate(arg)) return { invalid: true };
  return { arg, page, invalid: false };
}

function browseHelp(allowedRatings = defaultRatings) {
  return [
    'Danbooru 图库命令（也支持 /anime 与 danbooru.<子命令>）',
    '当前作品分级 ' + (allowedRatings.join('、').toUpperCase() || '全部关闭'),
    '/danbooru [标签] 随机抽图；/danbooru search 关键词 查标签',
    ...Array.from(browseCommands.values(), c => c.name + (c.usage ? ' ' + c.usage : '') + '  ' + c.description),
    '在 /danbooru 后加上面的子命令。翻页示例 /danbooru posts scenery --page 2',
  ].join('\n');
}

async function runBrowseCommand(name, rawArgs, excluded, allowedRatings = defaultRatings, { page: explicitPage, cache } = {}) {
  const key = String(name || '').trim().toLowerCase();
  if (key === 'help') return browseHelp(allowedRatings);
  const spec = browseCommands.get(key);
  if (!spec) return '未知图库子命令。用 /danbooru help 查看全部功能，或用 /danbooru search 初音 查标签。';
  const usage = '用法 /danbooru ' + key + (spec.usage ? ' ' + spec.usage : '') + (spec.paged ? ' [--page 页码]' : '');
  const parsed = parseBrowseArgs(rawArgs, spec, explicitPage);
  if (parsed.invalid) return usage;
  return spec.run({
    name: key, arg: parsed.arg, page: parsed.page, usage, excluded, allowedRatings,
    deadline: performance.now() + 15_000, cache,
  });
}

async function browse(input, excluded, allowedRatings = defaultRatings, options = {}) {
  const [name, rest] = splitHead(String(input || ''));
  return runBrowseCommand(name, rest, excluded, allowedRatings, options);
}

module.exports = { browse, runBrowseCommand, browseCommands, browseHelp };
