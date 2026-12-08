'use strict';
const { h } = require('koishi');
const {
  defaultRatings, ratingTerms, queryFailure, deliveryFailure, getJson, readArtwork, fetchPopular,
} = require('./gallery.cjs');
const { browseCommands, runBrowseCommand } = require('./browse.cjs');

const tagUsage = '最多填写两个 Danbooru 标签，用空格分隔。在标签前加 - 可排除，例如 /danbooru hatsune_miku -snow。可用 /danbooru search 初音 查标签。';
const searchUsage = '请在 search 后输入关键词，例如 /danbooru search 初音。';
const maxTagLength = 170;
const tagNamePattern = /^(?!(?:and|or|search)$)[a-z0-9][a-z0-9_./'!+()&@-]{0,169}$/i;
const maxDrawTags = 2;
const defaultExcludedTags = ['male_focus', 'yaoi', 'furry', 'monster_girl', 'monster_boy'];
const suggestionLimit = 5;

function isDrawTag(tag) {
  return typeof tag === 'string' && tagNamePattern.test(tag);
}

async function searchTags(keyword, excluded = new Set(), cache) {
  const term = typeof keyword === 'string' ? keyword.trim() : '';
  if (!term || term.length > maxTagLength) return searchUsage;
  const query = new URLSearchParams({ 'search[type]': 'tag', 'search[query]': term, limit: String(suggestionLimit * 2) });
  const matches = await getJson('/autocomplete.json', query, undefined, false, cache);
  if (!Array.isArray(matches)) throw Error('图库未返回标签列表');
  const tags = [...new Set(matches.map(match => match?.value)
    .filter(tag => isDrawTag(tag) && !excluded.has(tag.toLowerCase())))].slice(0, suggestionLimit);
  if (!tags.length) return '没有找到匹配的标签，可以试试其他名称或英文拼写。';
  return ['发送任一命令即可按标签抽图', ...tags.map(tag => '/danbooru ' + tag)].join('\n');
}

async function fetchArtwork(tags, excludedTags, allowedRatings) {
  const deadline = performance.now() + 15_000;
  const hasUserTags = tags.length > 0;
  const queryTags = new Set(tags);
  // Use spare search slots for exclusions and check the entire list before downloading.
  for (const tag of excludedTags) {
    if (queryTags.size >= maxDrawTags) break;
    queryTags.add('-' + tag);
  }
  const ratings = ratingTerms(allowedRatings);
  const query = new URLSearchParams({ tags: [...ratings, ...queryTags].join(' ') });
  for (let attempt = 0; attempt < 3; attempt++) {
    const art = await getJson('/posts/random.json', query, deadline, hasUserTags);
    if (art === undefined) return;
    const image = await readArtwork(art, excludedTags, deadline, allowedRatings);
    if (image) return image;
  }
  if (!hasUserTags) throw Error('图库未返回符合抽取条件的插画');
}

async function sendImage(session, bytes, mime) {
  const ids = await session.send(h.image(bytes, mime));
  if (!ids?.length) throw Error('平台未确认图片发送');
  return ids[0];
}

async function randomArtwork(tags, excludedTags = defaultExcludedTags, allowedRatings = defaultRatings) {
  if (!Array.isArray(tags) || tags.length > maxDrawTags
    || !tags.every(tag => typeof tag === 'string' && isDrawTag(tag.replace(/^-/, '')))) return tagUsage;
  const normalized = [...new Set(tags.map(tag => tag.toLowerCase()))];
  const excluded = new Set([...excludedTags].map(tag => tag.toLowerCase()));
  for (const tag of normalized) if (tag.startsWith('-')) excluded.add(tag.slice(1));
  if (normalized.some(tag => excluded.has(tag))) return '要抽取的标签已被排除，请换个标签再试。';
  if (!allowedRatings.length) return '当前未启用任何作品分级，已暂停抽图。';
  return await fetchArtwork(normalized, excluded, allowedRatings) || '没抽到符合这些标签的可发送插画，可以换个标签再试。';
}

function drawOnlyHelp(allowedRatings) {
  return [
    'Danbooru 抽图命令（也支持 /anime）',
    '当前作品分级 ' + (allowedRatings.join('、').toUpperCase() || '全部关闭'),
    '/danbooru [标签]  随机抽图（最多两个标签，加 - 可排除）',
    '/danbooru search 关键词  查找可用标签',
  ].join('\n');
}

async function deliverResult(session, logger, result) {
  if (typeof result === 'string') return h.escape(result);
  try {
    await sendImage(session, result.bytes, result.mime);
    return h.escape(result.caption);
  } catch (err) {
    return deliveryFailure(err, logger, 'Danbooru 插画');
  }
}

async function handleSearch(session, logger, keyword = '', options = {}) {
  const { excludedTags = defaultExcludedTags, cache } = options;
  const excluded = new Set([...excludedTags].map(tag => tag.toLowerCase()));
  try {
    return h.escape(await searchTags(h.unescape(keyword).trim(), excluded, cache));
  } catch (err) {
    logger?.warn('Danbooru 图库查询失败：' + err.message);
    return queryFailure(err, false);
  }
}

async function handleBrowse(session, logger, subcommand, rawArgs = '', options = {}) {
  const {
    excludedTags = defaultExcludedTags,
    allowedRatings = defaultRatings,
    enableBrowse = true,
    page,
    cache,
  } = options;
  const key = String(subcommand || '').trim().toLowerCase();
  if (!enableBrowse) {
    return h.escape(key === 'help' ? drawOnlyHelp(allowedRatings) : '图库浏览功能未启用。');
  }
  const excluded = new Set([...excludedTags].map(tag => tag.toLowerCase()));
  let result;
  try {
    result = await runBrowseCommand(key, h.unescape(rawArgs).trim(), excluded, allowedRatings, { page, cache });
  } catch (err) {
    logger?.warn('Danbooru 图库查询失败：' + err.message);
    return queryFailure(err, true);
  }
  return deliverResult(session, logger, result);
}

async function handleDraw(session, logger, value = '', options = {}) {
  const {
    excludedTags = defaultExcludedTags,
    allowedRatings = defaultRatings,
    enableBrowse = true,
    cache,
  } = options;
  const input = h.unescape(value).trim();
  const search = /^search(?:\s+([\s\S]+))?$/i.exec(input);
  if (search) return handleSearch(session, logger, search[1] || '', { excludedTags, cache });

  const space = input.search(/\s/);
  const head = (space === -1 ? input : input.slice(0, space)).toLowerCase();
  const rest = space === -1 ? '' : input.slice(space + 1);
  if (head === 'help' || (enableBrowse && browseCommands.has(head))) {
    return handleBrowse(session, logger, head, rest, { excludedTags, allowedRatings, enableBrowse, cache });
  }

  const excluded = new Set([...excludedTags].map(tag => tag.toLowerCase()));
  let result;
  try {
    const tags = input ? [...new Set(input.toLowerCase().split(/\s+/))] : [];
    result = await randomArtwork(tags, excluded, allowedRatings);
  } catch (err) {
    logger?.warn('Danbooru 图库查询失败：' + err.message);
    return queryFailure(err, false);
  }
  return deliverResult(session, logger, result);
}

module.exports = {
  handleDraw, handleSearch, handleBrowse, searchTags, randomArtwork,
  tagNamePattern, defaultExcludedTags, readArtwork,
  fetchDailyTopTen: date => fetchPopular(date, 'day', 10),
};
