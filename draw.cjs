'use strict';
const { h } = require('koishi');
const {
  ratingLabels, defaultRatings, queryFailure, deliveryFailure, getJson, readArtwork, fetchPopular,
} = require('./gallery.cjs');
const { browse } = require('./browse.cjs');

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

async function searchTags(keyword, excluded = new Set()) {
  if (!keyword || keyword.length > maxTagLength) return searchUsage;
  const query = new URLSearchParams({ 'search[type]': 'tag', 'search[query]': keyword, limit: String(suggestionLimit * 2) });
  const matches = await getJson('/autocomplete.json', query);
  if (!Array.isArray(matches)) throw Error('图库未返回标签列表');
  const tags = [...new Set(matches.map(match => match?.value)
    .filter(tag => isDrawTag(tag) && !excluded.has(tag.toLowerCase())))].slice(0, suggestionLimit);
  if (!tags.length) return '没有找到匹配的标签，可以试试其他名称或英文拼写。';
  return h.escape(['发送任一命令即可按标签抽图', ...tags.map(tag => '/danbooru ' + tag)].join('\n'));
}

async function fetchArtwork(tags, excludedTags, allowedRatings) {
  const deadline = performance.now() + 15000;
  const queryTags = new Set(tags);
  // Use spare search slots for exclusions and check the entire list before downloading.
  for (const tag of excludedTags) {
    if (queryTags.size >= maxDrawTags) break;
    queryTags.add('-' + tag);
  }
  const ratingTerms = allowedRatings.length === 1 ? ['rating:' + allowedRatings[0]]
    : Object.keys(ratingLabels).filter(rating => !allowedRatings.includes(rating)).map(rating => '-rating:' + rating);
  const query = new URLSearchParams({ tags: [...ratingTerms, ...queryTags].join(' ') });
  for (let attempt = 0; attempt < 3; attempt++) {
    const art = await getJson('/posts/random.json', query, deadline, queryTags.size > 0);
    if (art === undefined) return;
    const image = await readArtwork(art, excludedTags, deadline, allowedRatings);
    if (image) return image;
  }
  if (!queryTags.size) throw Error('图库未返回符合抽取条件的插画');
}

async function sendImage(session, bytes, mime) {
  const ids = await session.send(h.image(bytes, mime));
  if (!ids?.length) throw Error('平台未确认图片发送');
  return ids[0];
}

async function randomArtwork(tags, excludedTags = defaultExcludedTags, allowedRatings = defaultRatings) {
  if (!Array.isArray(tags) || tags.length > maxDrawTags || !tags.every(tag => typeof tag === 'string' && isDrawTag(tag.replace(/^-/, '')))) return tagUsage;
  const excluded = new Set([...excludedTags].map(tag => tag.toLowerCase()));
  for (const tag of tags) if (tag.startsWith('-')) excluded.add(tag.slice(1));
  if (tags.some(tag => excluded.has(tag))) return '要抽取的标签已被排除，请换个标签再试。';
  if (!allowedRatings.length) return '当前未启用任何作品分级，已暂停抽图。';
  return await fetchArtwork(tags, excluded, allowedRatings) || '没抽到符合这些标签的可发送插画，可以换个标签再试。';
}

function drawOnlyHelp(allowedRatings) {
  return [
    'Danbooru 抽图命令（也支持 /anime）',
    '当前作品分级 ' + (allowedRatings.join('、').toUpperCase() || '全部关闭'),
    '/danbooru [标签]  随机抽图（最多两个标签，加 - 可排除）',
    '/danbooru search 关键词  查找可用标签',
  ].join('\n');
}

async function handleDraw(session, logger, value = '', options = {}) {
  const {
    excludedTags = defaultExcludedTags,
    allowedRatings = defaultRatings,
    enableBrowse = true,
  } = options;
  const input = h.unescape(value).trim();
  const excluded = new Set([...excludedTags].map(tag => tag.toLowerCase()));
  const search = /^search(?:\s+([\s\S]+))?$/i.exec(input);
  let art;
  try {
    if (search) return await searchTags(search[1], excluded);
    if (input.startsWith('--')) {
      if (!enableBrowse) {
        return input.toLowerCase() === '--help' ? h.escape(drawOnlyHelp(allowedRatings)) : '图库浏览功能未启用。';
      }
      const result = await browse(input, excluded, allowedRatings);
      if (typeof result === 'string') return h.escape(result);
      art = result;
    } else {
      const tags = input ? [...new Set(input.toLowerCase().split(/\s+/))] : [];
      art = await randomArtwork(tags, excluded, allowedRatings);
      if (typeof art === 'string') return art;
    }
  } catch (err) {
    logger?.warn('Danbooru 图库查询失败：' + err.message);
    return queryFailure(err, input.startsWith('--'));
  }
  try {
    await sendImage(session, art.bytes, art.mime);
    return h.escape(art.caption);
  } catch (err) {
    return deliveryFailure(err, logger, 'Danbooru 插画');
  }
}

module.exports = {
  handleDraw, searchTags, randomArtwork, tagNamePattern, defaultExcludedTags, readArtwork,
  fetchDailyTopTen: date => fetchPopular(date, 'day', 10),
};
