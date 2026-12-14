'use strict';
const { DanbooruError } = require('./errors.cjs');
const { getJson, defaultDeadline } = require('./client.cjs');
const { defaultRatings, isAiTag, isPost, ratingTerms, browsableArtwork } = require('./policy.cjs');
const { readArtwork } = require('./media.cjs');

const maxTagLength = 170;
const tagNamePattern = /^(?!(?:and|or|search)$)[a-z0-9][a-z0-9_./'!+()&@-]{0,169}$/i;
const maxDrawTags = 2;
const defaultExcludedTags = ['male_focus', 'yaoi', 'furry', 'monster_girl', 'monster_boy'];
const suggestionLimit = 5;

function isDrawTag(tag) {
  return typeof tag === 'string' && tagNamePattern.test(tag);
}

async function suggestTags(keyword, excluded, { cache, client, reserved } = {}) {
  const term = typeof keyword === 'string' ? keyword.trim() : '';
  if (!term || term.length > maxTagLength) throw new DanbooruError('INVALID_QUERY');
  const matches = await getJson('/autocomplete.json', {
    'search[type]': 'tag', 'search[query]': term, limit: suggestionLimit * 2,
  }, {
    cache, client, label: '标签列表',
    validate: rows => Array.isArray(rows) && rows.every(row => typeof row?.value === 'string' && row.value.trim()),
  });
  const tags = new Set();
  for (const match of matches) {
    if (!isDrawTag(match.value)) continue;
    const tag = match.value.toLowerCase();
    if (excluded.has(tag) || isAiTag(tag) || tag === 'help' || reserved?.has(tag)) continue;
    tags.add(tag);
    if (tags.size === suggestionLimit) break;
  }
  return [...tags];
}

function drawTags(tags, excludedTags, allowedRatings) {
  if (!Array.isArray(tags)) throw new DanbooruError('INVALID_QUERY');
  const uniqueTags = new Set();
  for (const tag of tags) {
    if (typeof tag !== 'string' || !isDrawTag(tag.replace(/^-/, ''))) throw new DanbooruError('INVALID_QUERY');
    uniqueTags.add(tag.toLowerCase());
    if (uniqueTags.size > maxDrawTags) throw new DanbooruError('INVALID_QUERY');
  }
  const excluded = new Set([...excludedTags].map(tag => tag.toLowerCase()));
  for (const tag of uniqueTags) {
    if (tag.startsWith('-')) excluded.add(tag.slice(1));
  }
  if ([...uniqueTags].some(tag => excluded.has(tag) || isAiTag(tag))) {
    throw new DanbooruError('FILTERED', '要抽取的标签已被排除，请换个标签再试。');
  }
  if (!allowedRatings.length) throw new DanbooruError('FILTERED', '当前未启用任何作品分级，已暂停抽图。');
  for (const tag of excluded) {
    if (uniqueTags.size >= maxDrawTags) break;
    uniqueTags.add('-' + tag);
  }
  return { excluded, query: [...ratingTerms(allowedRatings), ...uniqueTags].join(' ') };
}

// A chat draw tries the next candidate if the current image is unavailable.
// A metadata-only draw applies the same policy without downloading the file.
async function selectRandom(tags, excludedTags = defaultExcludedTags, allowedRatings = defaultRatings, client, download = false) {
  const { excluded, query } = drawTags(tags, excludedTags, allowedRatings);
  const deadline = defaultDeadline(client);
  let code = 'NOT_FOUND';
  for (let attempt = 0; attempt < 3; attempt++) {
    const post = await getJson('/posts/random.json', { tags: query }, {
      deadline, client, allowMissing: true, validate: isPost, label: '有效作品',
    });
    if (!post) break;
    if (!browsableArtwork(post, excluded, allowedRatings)) {
      code = 'FILTERED';
      continue;
    }
    if (!download) return post;
    const image = await readArtwork(post, excluded, { deadline, allowedRatings, client });
    if (image) return image;
    code = 'MEDIA_UNAVAILABLE';
  }
  throw new DanbooruError(code, tags.length
    ? '没抽到符合这些标签的可发送插画，可以换个标签再试。'
    : '没抽到符合条件的可发送插画，请再试一次。');
}

module.exports = { tagNamePattern, defaultExcludedTags, selectRandom, suggestTags };
