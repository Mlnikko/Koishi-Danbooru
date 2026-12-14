'use strict';
const { defaultRatings, brief, splitHead, originalCredit } = require('../gallery/policy.cjs');
const { createQueries } = require('../gallery/queries.cjs');
const { DanbooruError } = require('../gallery/errors.cjs');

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

function list(title, result, q, format) {
  const items = result.items.map(row => format(row, q.root));
  const lines = [title + ' · 第 ' + result.page + ' 页', ...(items.length ? items : ['本页没有符合条件的结果。'])];
  if (result.hasNext) {
    lines.push('继续浏览 ' + q.root + ' ' + q.name + (q.arg ? ' ' + q.arg : '') + ' --page ' + (result.page + 1));
  }
  return lines.join('\n');
}

function postList(title, posts, q) {
  return list(title, posts, q, post => line(
    post.rank + '. ' + q.root + ' post ' + post.id,
    post.rating.toUpperCase(), brief(post.artist, 45), Number.isFinite(post.score) && post.score + ' 分',
  ));
}

async function findPosts(q) {
  return postList('作品列表', await q.api.posts.search({ tags: q.arg, page: q.page }), q);
}

async function countPosts(q) {
  const count = await q.api.posts.count(q.arg);
  return '图库匹配约 ' + count + ' 张（站点计数，含本插件过滤的作品）。';
}

function postInfo(post, root) {
  const dimensions = post.image_width > 0 && post.image_height > 0 && post.image_width + '×' + post.image_height;
  return [
    line('Danbooru 图号 ' + post.id, post.rating.toUpperCase(), post.file_ext, dimensions),
    line(Number.isFinite(post.score) && '评分 ' + post.score, Number.isFinite(post.fav_count) && '收藏 ' + post.fav_count, post.created_at?.slice(0, 10)),
    post.tag_string_artist && '画师 ' + brief(post.tag_string_artist),
    post.tag_string_character && '角色 ' + brief(post.tag_string_character),
    post.tag_string_copyright && '作品 ' + brief(post.tag_string_copyright),
    '标签 ' + brief(post.tag_string, 450),
    line(originalCredit(post), brief(post.source, 350)),
    post.parent_id && '父图 ' + root + ' info ' + post.parent_id,
    post.has_visible_children && '子图 ' + root + ' posts parent:' + post.id,
  ].filter(Boolean).join('\n');
}

async function aboutPost(q) {
  const id = Number(q.arg);
  if (q.name === 'post') return q.api.media.get(id);
  if (q.name === 'info') return postInfo(await q.api.posts.get(id), q.root);
  const record = await q.api.posts.commentary(id);
  if (!record) return '这张作品没有画师自述。';
  return [brief(record.original_title), brief(record.original_description, 600),
    brief(record.translated_title), brief(record.translated_description, 600)].filter(Boolean).join('\n') || '这张作品没有画师自述。';
}

async function explore(q) {
  const args = q.arg ? q.arg.split(/\s+/) : [];
  const scale = q.name === 'popular' && Object.hasOwn(scales, args[0]) ? args.shift() : 'day';
  if (args.length > 1) return q.usage;
  const result = await q.api.rankings[q.name]({ scale, date: args[0], page: q.page });
  if (q.name === 'popular') return postList(result.date + ' 评分' + scales[scale], result, q);
  if (q.name === 'viewed') return postList(result.date + ' 浏览榜', result, q);
  return list(result.date + ' 热搜', result, q, row => line(brief(row.term), row.count + ' 次'));
}

async function related(q) {
  const tags = await q.api.tags.related(q.arg);
  return tags.length ? ['关联标签', ...tags.map(name => q.root + ' posts ' + brief(name, 170))].join('\n') : '没有找到关联标签。';
}

const directories = {
  tags: {
    title: '标签',
    format: row => line('#' + row.id, brief(row.name), categories[row.category],
      Number.isFinite(row.post_count) && row.post_count + ' 张', row.is_deprecated ? '已弃用' : ''),
  },
  artists: {
    title: '画师',
    format: (row, root) => line(root + ' artist ' + row.id, brief(row.name), brief(row.other_names?.join('、'), 65)),
  },
  pools: {
    title: '图集',
    format: (row, root) => line(root + ' pool ' + row.id, brief(row.name), Number.isFinite(row.post_count) && row.post_count + ' 张'),
  },
};

async function directory(q) {
  const { title, format } = directories[q.name];
  return list(title, await q.api[q.name].search({ keyword: q.arg, page: q.page }), q, format);
}

async function wiki(q) {
  const row = await q.api.wiki.get(isId(q.arg) ? Number(q.arg) : q.arg);
  return [brief(row.title), brief(row.body, 1300), 'https://danbooru.donmai.us/wiki_pages/' + row.id].join('\n');
}

async function artist(q) {
  const row = await q.api.artists.get(Number(q.arg), { page: q.page });
  return [line(brief(row.name), brief(row.other_names?.join('、'))), q.root + ' posts ' + row.name,
    list('画师主页', row.urls, q, url => brief(url, 160))].join('\n');
}

async function pool(q) {
  const row = await q.api.pools.get(Number(q.arg), { page: q.page });
  return postList(brief(row.name), row.posts, q);
}

const browseCommands = new Map();
function command(name, usage, description, paged, run, validate) {
  browseCommands.set(name, { name, usage, description, paged, run, validate });
}
command('posts', '[搜索式]', '列出作品', true, findPosts);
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
    const flag = /^(?:--page|-p)(?:=(.*))?$/i.exec(tokens[i]);
    if (!flag) {
      args.push(tokens[i]);
      continue;
    }
    const value = flag[1] ?? tokens[++i];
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

function browseHelp(allowedRatings = defaultRatings, root = '/danbooru') {
  return [
    'Danbooru 图库命令（也支持 danbooru.<子命令>）',
    '当前作品分级 ' + (allowedRatings.join('、').toUpperCase() || '全部关闭'),
    root + ' [标签] 随机抽图，' + root + ' search 关键词 查标签',
    ...Array.from(browseCommands.values(), c => c.name + (c.usage ? ' ' + c.usage : '') + '  ' + c.description),
    '在 ' + root + ' 后加上面的子命令。翻页示例 ' + root + ' posts scenery --page 2',
  ].join('\n');
}

async function runBrowseCommand(name, rawArgs, excluded, allowedRatings = defaultRatings, options = {}) {
  const { page: explicitPage, cache, client, queries, root = '/danbooru' } = options;
  const key = String(name || '').trim().toLowerCase();
  if (key === 'help') return browseHelp(allowedRatings, root);
  const spec = browseCommands.get(key);
  if (!spec) return '未知图库子命令。用 ' + root + ' help 查看全部功能，或用 ' + root + ' search 初音 查标签。';
  const usage = '用法 ' + root + ' ' + key + (spec.usage ? ' ' + spec.usage : '') + (spec.paged ? ' [--page 页码]' : '');
  const parsed = parseBrowseArgs(rawArgs, spec, explicitPage);
  if (parsed.invalid) return usage;
  const api = queries ?? createQueries({ excluded, allowedRatings, cache, client });
  try {
    return await spec.run({ name: key, arg: parsed.arg, page: parsed.page, usage, api, root });
  } catch (err) {
    if (!(err instanceof DanbooruError)) throw err;
    if (err.code === 'INVALID_QUERY' && !err.status) return usage;
    if (err.code === 'MEDIA_UNAVAILABLE' && key === 'post') {
      return '这张作品没有可发送的 JPEG 或 PNG。可用 ' + root + ' info ' + parsed.arg + ' 看资料。';
    }
    if (err.code === 'FILTERED' && !allowedRatings.length && key !== 'artist' && key !== 'wiki') return ratingsPaused;
    if (err.code === 'NOT_FOUND' || err.code === 'FILTERED') {
      if (key === 'artist') return '没有找到这位公开画师。';
      if (key === 'pool') return '没有找到这个公开图集。';
      if (key === 'wiki') return '没有找到这篇 Wiki。';
      if (['info', 'post', 'commentary'].includes(key)) return noPost;
    }
    throw err;
  }
}

async function browse(input, excluded, allowedRatings = defaultRatings, options = {}) {
  const [name, rest] = splitHead(String(input || ''));
  return runBrowseCommand(name, rest, excluded, allowedRatings, options);
}

module.exports = { browse, runBrowseCommand, browseCommands, browseHelp };
