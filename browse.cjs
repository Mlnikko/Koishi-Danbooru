'use strict';
const {
  defaultAnimeAllowedRatings, brief, getJson, allowedArtwork, readArtwork, originalCredit, lastClosedChart, fetchPopular,
} = require('./gallery.cjs');

const pageSize = 8;
const noPost = '作品不存在、匿名不可见或已被过滤。';
const ratingsPaused = '当前未启用任何作品分级，已暂停展示作品。';
const categories = { 0: '普通', 1: '画师', 3: '作品', 4: '角色', 5: '元标签' };
const scales = { day: '日榜', week: '周榜', month: '月榜' };

function normalizeWikiTitle(title) {
  return title.trim().toLowerCase().replace(/\s+/g, '_');
}

function line(...values) {
  return values.filter(value => value || value === 0).join(' · ');
}

function isId(arg) {
  return /^[1-9]\d*$/.test(arg) && Number.isSafeInteger(Number(arg));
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
    lines.push('继续浏览 /anime --' + q.name + (q.arg ? ' ' + q.arg : '') + ' --page ' + (q.page + 1));
  }
  return lines.join('\n');
}

function search(q, resource, params, only) {
  return getJson('/' + resource + '.json', { ...params, only, page: q.page, limit: pageSize }, q.deadline);
}

function browsable(post, q) {
  // Danbooru omits file URLs on posts hidden from the anonymous viewer.
  return !!(post?.file_url || post?.large_file_url) && allowedArtwork(post, q.excluded, q.allowedRatings);
}

function postList(title, posts, q, hasMore) {
  return list(title, posts, q, (post, index) => browsable(post, q) && line(
    (q.page - 1) * pageSize + index + 1 + '. /anime --post ' + post.id,
    post.rating.toUpperCase(), brief(post.tag_string_artist, 45), Number.isFinite(post.score) && post.score + ' 分',
  ), hasMore);
}

const postFields = 'id,rating,tag_string,is_deleted,is_pending,is_banned,tag_string_artist,score,file_url,large_file_url';

async function findPosts(q, tags = q.arg, title = '作品列表') {
  if (!q.allowedRatings.length) return ratingsPaused;
  const posts = await search(q, 'posts', { tags }, postFields);
  return postList(title, posts, q);
}

async function countPosts(q) {
  const result = await getJson('/counts/posts.json', { tags: q.arg }, q.deadline);
  const count = result?.counts?.posts;
  if (!Number.isSafeInteger(count) || count < 0) throw Error('图库未返回作品数量');
  return '图库匹配约 ' + count + ' 张（站点计数，含本插件过滤的作品）。';
}

async function getPost(q, id) {
  const post = await getJson('/posts/' + id + '.json', {}, q.deadline, true);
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
    post.parent_id && '父图 /anime --info ' + post.parent_id,
    post.has_visible_children && '子图 /anime --posts parent:' + post.id,
  ].filter(Boolean).join('\n');
}

const postTables = {
  comments: ['comments', '站内评论', { 'search[is_deleted]': false }, 'id,body,is_deleted,post_id',
    row => !row.is_deleted && brief(row.body, 150)],
  notes: ['notes', '图内注释', { 'search[is_active]': true }, 'id,x,y,body,is_active,post_id',
    row => row.is_active && line('(' + row.x + ', ' + row.y + ')', brief(row.body, 150))],
  events: ['post_events', '作品事件', {}, 'event_at,model_type,model_id,post_id',
    row => line(row.event_at, row.model_type + ' #' + row.model_id)],
  replacements: ['post_replacements', '换源记录', {}, 'id,created_at,old_file_ext,file_ext,post_id',
    row => line(row.created_at, (row.old_file_ext || '?') + ' → ' + (row.file_ext || '?'))],
  votes: ['post_votes', '公开评分记录', { 'search[is_deleted]': false }, 'user_id,score,post_id,is_deleted,updated_at',
    row => !row.is_deleted && line(row.updated_at, row.score + ' 分', row.user_id && '用户 #' + row.user_id)],
  'favorited-by': ['favorites', '公开收藏记录', {}, 'post_id,user[name]',
    row => brief(row.user?.name)],
};

async function aboutPost(q) {
  if (!q.allowedRatings.length) return ratingsPaused;
  const post = await getPost(q, q.arg);
  if (!post) return noPost;
  if (q.name === 'post') return await readArtwork(post, q.excluded, q.deadline, q.allowedRatings)
    || '这张作品没有可发送的 JPEG 或 PNG。可用 /anime --info ' + post.id + ' 看资料。';
  if (q.name === 'info') return postInfo(post);
  if (q.name === 'commentary') {
    const record = await getJson('/posts/' + post.id + '/artist_commentary.json', {}, q.deadline, true);
    if (!record) return '这张作品没有画师自述。';
    return [brief(record.original_title), brief(record.original_description, 600),
      brief(record.translated_title), brief(record.translated_description, 600)].filter(Boolean).join('\n') || '这张作品没有画师自述。';
  }
  if (q.name === 'media') {
    const asset = post.media_asset;
    if (!asset?.id) return '这张作品没有媒体资料。';
    const records = await search(q, 'media_metadata', { 'search[media_asset_id]': asset.id }, 'metadata');
    if (!Array.isArray(records)) throw Error('图库未返回媒体资料');
    const metadata = records[0]?.metadata ?? {};
    const fields = Object.entries(metadata).filter(([, v]) => typeof v === 'string' || typeof v === 'number');
    return [line('媒体 #' + asset.id, asset.file_ext, Number.isFinite(asset.file_size) && asset.file_size + ' 字节',
      asset.image_width && asset.image_width + '×' + asset.image_height),
      ...fields.slice(0, 12).map(([k, v]) => brief(k, 60) + ' = ' + brief(String(v), 70))].join('\n');
  }
  if (q.name === 'ai-tags') {
    const rows = await search(q, 'ai_tags', { 'search[post_id]': post.id }, 'tag[name],score');
    return list('机器预测标签', rows, q, row => row.tag?.name && line(brief(row.tag.name), '得分 ' + row.score));
  }
  const [resource, title, params, fields, format] = postTables[q.name];
  const rows = await search(q, resource, { ...params, 'search[post_id]': post.id }, fields);
  return list(title, rows, q, row => row.post_id === post.id && format(row));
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
    const posts = await fetchPopular(date, scale, pageSize, q.page, q.deadline);
    return postList(date + ' 评分' + scales[scale], posts, q);
  }
  if (q.name === 'viewed' && !q.allowedRatings.length) return ratingsPaused;
  const route = { viewed: 'viewed', hot: 'searches', missed: 'missed_searches' }[q.name];
  const params = q.name === 'missed' ? {} : { date };
  if (q.name === 'viewed') params.only = postFields;
  const rows = await getJson('/explore/posts/' + route + '.json', params, q.deadline);
  if (!Array.isArray(rows)) throw Error('图库未返回榜单');
  // These three endpoints return the entire ranking and ignore page and limit.
  const page = rows.slice((q.page - 1) * pageSize, q.page * pageSize);
  const hasMore = rows.length > q.page * pageSize;
  if (q.name === 'viewed') return postList(date + ' 浏览榜', page, q, hasMore);
  return list(q.name === 'hot' ? date + ' 热搜' : '无结果热搜', page, q,
    row => Array.isArray(row) && line(brief(row[0]), row[1] + ' 次'), hasMore);
}

async function related(q) {
  const result = await getJson('/related_tag.json', { query: q.arg, limit: pageSize }, q.deadline);
  if (!Array.isArray(result?.related_tags)) throw Error('图库未返回关联标签');
  const query = q.arg.toLowerCase();
  const tags = result.related_tags.map(row => row?.tag?.name).filter(name => name && name.toLowerCase() !== query);
  return tags.length ? ['关联标签', ...tags.map(name => '/anime --posts ' + brief(name, 170))].join('\n') : '没有找到关联标签。';
}

const directories = {
  tags: ['tags', '标签', 'name_matches', 'id,name,category,post_count,is_deprecated',
    row => line('#' + row.id, brief(row.name), categories[row.category], Number.isFinite(row.post_count) && row.post_count + ' 张', row.is_deprecated ? '已弃用' : '')],
  aliases: ['tag_aliases', '标签别名', 'name_matches', 'antecedent_name,consequent_name',
    row => brief(row.antecedent_name) + ' → ' + brief(row.consequent_name)],
  implies: ['tag_implications', '标签蕴含', 'name_matches', 'antecedent_name,consequent_name',
    row => brief(row.antecedent_name) + ' → ' + brief(row.consequent_name)],
  artists: ['artists', '画师', 'any_name_or_url_matches', 'id,name,other_names,is_banned,is_deleted',
    row => !row.is_banned && !row.is_deleted && line('/anime --artist ' + row.id, brief(row.name), brief(row.other_names?.join('、'), 65))],
  pools: ['pools', '图集', 'name_contains', 'id,name,category,post_count,is_deleted',
    row => !row.is_deleted && line('/anime --pool ' + row.id, brief(row.name), Number.isFinite(row.post_count) && row.post_count + ' 张')],
  groups: ['favorite_groups', '公开收藏夹', 'name_contains', 'id,name,is_public',
    row => row.is_public && line('/anime --group ' + row.id, brief(row.name))],
  users: ['users', '用户', 'name_matches', 'id,name,post_upload_count',
    row => line('#' + row.id, brief(row.name), Number.isFinite(row.post_upload_count) && '投稿 ' + row.post_upload_count)],
  wikis: ['wiki_pages', 'Wiki 搜索', 'title_or_body_matches', 'id,title,is_deleted',
    row => !row.is_deleted && line('/anime --wiki ' + row.id, brief(row.title))],
};

async function directory(q) {
  const [resource, title, field, fields, format] = directories[q.name];
  const params = {};
  if (q.arg) params['search[' + field + ']'] = q.arg;
  if (q.name === 'pools' || q.name === 'artists' || q.name === 'wikis') params['search[is_deleted]'] = false;
  if (q.name === 'artists') params['search[is_banned]'] = false;
  if (q.name === 'groups') params['search[is_public]'] = true;
  if (q.name === 'aliases' || q.name === 'implies') params['search[status]'] = 'active';
  return list(title, await search(q, resource, params, fields), q, format);
}

async function wiki(q) {
  // Titles can contain slashes and punctuation. Search by exact title without putting it in a URL path.
  let page;
  if (isId(q.arg)) {
    page = await getJson('/wiki_pages/' + q.arg + '.json', {}, q.deadline, true);
  } else {
    const pages = await search(q, 'wiki_pages', { 'search[title_normalize]': q.arg }, 'id,title,body,is_deleted');
    if (!Array.isArray(pages)) throw Error('图库未返回 Wiki 列表');
    const title = normalizeWikiTitle(q.arg);
    page = pages.find(row => row?.title === title);
  }
  return page && !page.is_deleted ? [brief(page.title), brief(page.body, 1300),
    'https://danbooru.donmai.us/wiki_pages/' + page.id].join('\n') : '没有找到这篇 Wiki。';
}

async function artist(q) {
  const row = await getJson('/artists/' + q.arg + '.json', {}, q.deadline, true);
  if (!row || row.is_deleted || row.is_banned) return '没有找到这位公开画师。';
  const urls = await search(q, 'artist_urls', { 'search[artist_id]': row.id, 'search[is_active]': true }, 'url');
  return [line(brief(row.name), brief(row.other_names?.join('、'))), '/anime --posts ' + row.name,
    list('画师主页', urls, q, entry => brief(entry.url, 160))].join('\n');
}

async function collection(q) {
  if (!q.allowedRatings.length) return ratingsPaused;
  const pool = q.name === 'pool';
  const resource = pool ? 'pools' : 'favorite_groups';
  const record = await getJson('/' + resource + '/' + q.arg + '.json', { only: 'id,name,is_deleted,is_public' }, q.deadline, true);
  if (!record || record.is_deleted || (!pool && !record.is_public)) return '没有找到这个公开图集或收藏夹。';
  return findPosts(q, (pool ? 'ordpool:' : 'ordfavgroup:') + q.arg, brief(record.name));
}

const histories = {
  post: ['post_versions', 'post_id', 'version,updated_at,added_tags,removed_tags',
    row => line(row.added_tags?.length ? '+' + row.added_tags.join(' +') : '', row.removed_tags?.length ? '−' + row.removed_tags.join(' −') : '')],
  notes: ['note_versions', 'post_id', 'version,updated_at,body', row => row.body],
  commentary: ['artist_commentary_versions', 'post_id', 'updated_at,original_title,original_description', row => line(row.original_title, row.original_description)],
  tag: ['tag_versions', 'tag_id', 'version,updated_at,name,category', row => line(row.name, categories[row.category])],
  pool: ['pool_versions', 'pool_id', 'version,updated_at,name,description', row => line(row.name, row.description)],
  artist: ['artist_versions', 'artist_id', 'updated_at,name,other_names', row => line(row.name, row.other_names?.join('、'))],
  wiki: ['wiki_page_versions', 'wiki_page_id', 'updated_at,title,body', row => line(row.title, row.body)],
};

async function history(q) {
  const [kind, id, extra] = q.arg.split(/\s+/);
  if (!Object.hasOwn(histories, kind) || !isId(id) || extra) return q.usage;
  const [resource, key, fields, summary] = histories[kind];
  if (key === 'post_id') {
    if (!q.allowedRatings.length) return ratingsPaused;
    if (!await getPost(q, id)) return noPost;
  }
  const rows = await search(q, resource, { ['search[' + key + ']']: id }, fields);
  return list('编辑记录 ' + kind + ' #' + id, rows, q, row => line(row.updated_at, row.version && 'v' + row.version, brief(summary(row), 130)));
}

// Keep help, validation and dispatch together so every command has a discoverable entry point.
const commands = new Map();
function command(name, usage, description, paged, run, validate) {
  commands.set(name, { usage, description, paged, run, validate });
}
command('posts', '[搜索式]', '列出作品', true, q => findPosts(q));
command('count', '[搜索式]', '查询站点作品数', false, countPosts);
for (const [name, description] of Object.entries({
  post: '发图', info: '作品资料与来源', commentary: '画师自述及翻译', comments: '评论', notes: '图内注释',
  media: '媒体资料', 'ai-tags': '机器预测标签', events: '作品事件', replacements: '换源记录', votes: '公开评分记录', 'favorited-by': '公开收藏记录',
})) command(name, '图号', description, Object.hasOwn(postTables, name) || name === 'ai-tags', aboutPost, isId);
command('popular', '[day|week|month] [日期]', '评分榜', true, explore);
command('viewed', '[日期]', '浏览榜', true, explore);
command('hot', '[日期]', '热搜榜', true, explore);
command('missed', '', '无结果热搜', true, explore);
for (const [name, [, description]] of Object.entries(directories)) command(name, '[关键词]', description, true, directory);
command('related', '标签', '关联标签', false, related);
command('wiki', '标题或编号', 'Wiki 正文', false, wiki);
command('wiki-links', '标题', '引用该词条的 Wiki', true, async q => {
  const target = normalizeWikiTitle(q.arg);
  const rows = await search(q, 'dtext_links', {
    'search[model_type]': 'WikiPage', 'search[link_type]': 'wiki_link', 'search[link_target]': target,
  }, 'model_id,model_type');
  return list('引用 ' + brief(q.arg) + ' 的 Wiki', rows, q, row => row.model_type === 'WikiPage' && '/anime --wiki ' + row.model_id);
});
command('artist', '编号', '画师别名与主页', true, artist, isId);
command('pool', '编号', '按图集顺序浏览', true, collection, isId);
command('group', '编号', '按收藏夹顺序浏览', true, collection, isId);
command('favorites', '用户名', '用户公开收藏', true, async q => {
  if (!q.allowedRatings.length) return ratingsPaused;
  const records = await search(q, 'favorites', { 'search[user_name]': q.arg }, 'post[' + postFields + ']');
  if (!Array.isArray(records)) throw Error('图库未返回收藏列表');
  return postList('公开收藏 ' + q.arg, records.map(row => row?.post), q);
});
command('history', '类型 编号', 'post/notes/commentary/tag/pool/artist/wiki 编辑记录', true, history);

async function browse(input, excluded, allowedRatings = defaultAnimeAllowedRatings) {
  const [flag, ...args] = input.split(/\s+/);
  const name = flag.slice(2).toLowerCase();
  if (name === 'help') return ['Danbooru 公开图库命令', '当前作品分级 ' + (allowedRatings.join('、').toUpperCase() || '全部关闭'), '/anime [标签] 随机抽图；/anime search 关键词 查标签',
    ...Array.from(commands, ([key, c]) => '--' + key + (c.usage ? ' ' + c.usage : '') + '  ' + c.description),
    '在 /anime 后加上面的选项。翻页示例 /anime --posts scenery --page 2'].join('\n');
  const spec = commands.get(name);
  if (!spec) return '未知图库命令。用 /anime --help 查看全部功能，或用 /anime search 初音 查标签。';
  const usage = '用法 /anime --' + name + (spec.usage ? ' ' + spec.usage : '') + (spec.paged ? ' [--page 页码]' : '');
  let page = 1;
  const pageIndex = args.findIndex(item => item.toLowerCase() === '--page');
  if (pageIndex !== -1) {
    if (!spec.paged || pageIndex !== args.length - 2 || !isId(args.at(-1)) || Number(args.at(-1)) > 1000) return usage;
    page = Number(args.pop());
    args.pop();
  }
  const arg = args.join(' ');
  if (arg.length > 500 || (!spec.usage && arg) || (!arg && spec.usage && !spec.usage.startsWith('['))) return usage;
  if (spec.validate && !spec.validate(arg)) return usage;
  return spec.run({ name, arg, page, usage, excluded, allowedRatings, deadline: performance.now() + 15000 });
}

module.exports = { browse };
