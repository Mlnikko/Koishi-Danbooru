'use strict';

const ratingLabels = Object.freeze({
  g: 'G · General（一般）',
  s: 'S · Sensitive（敏感）',
  q: 'Q · Questionable（存疑）',
  e: 'E · Explicit（露骨）',
});
const allRatings = Object.keys(ratingLabels);
const defaultRatings = ['g', 's', 'q'];

const aiTags = new Set(['ai_generated', 'ai-generated', 'ai_assisted', 'ai-assisted']);

function brief(value, limit = 120) {
  if (typeof value !== 'string') return '';
  const text = value.replace(/[\s\p{Cc}]+/gu, ' ').trim();
  return text.length > limit ? text.slice(0, limit - 1) + '…' : text;
}

function splitHead(input) {
  const trimmed = typeof input === 'string' ? input.trim() : '';
  const space = trimmed.search(/\s/);
  return space === -1
    ? [trimmed.toLowerCase(), '']
    : [trimmed.slice(0, space).toLowerCase(), trimmed.slice(space + 1).trimStart()];
}

function ratingTerms(allowedRatings = defaultRatings) {
  if (!allowedRatings.length || allowedRatings.length === allRatings.length) return [];
  if (allowedRatings.length === 1) return ['rating:' + allowedRatings[0]];
  return allRatings.filter(rating => !allowedRatings.includes(rating)).map(rating => '-rating:' + rating);
}

function originalCredit(art) {
  if (Number.isSafeInteger(art.pixiv_id) && art.pixiv_id > 0) return `Pixiv 作品 ${art.pixiv_id}`;
  const post = /^https:\/\/(?:twitter\.com|x\.com)\/\w+\/status\/(\d+)(?:[/?#]|$)/i.exec(art.source || '');
  if (post) return `X 帖文 ${post[1]}`;
}

function isAiTag(tag) {
  return typeof tag === 'string' && aiTags.has(tag.toLowerCase());
}

const textFields = ['tag_string_artist', 'tag_string_character', 'tag_string_copyright', 'file_ext', 'source', 'created_at'];
const nullableTextFields = ['tag_string', 'file_url', 'large_file_url'];
const countFields = ['file_size', 'image_width', 'image_height', 'fav_count'];
const flagFields = ['has_visible_children', 'is_deleted', 'is_banned', 'is_pending'];

function isPost(post) {
  return Number.isSafeInteger(post?.id) && post.id > 0
    && typeof post.rating === 'string' && Object.hasOwn(ratingLabels, post.rating)
    && textFields.every(key => post[key] === undefined || typeof post[key] === 'string')
    && nullableTextFields.every(key => post[key] == null || typeof post[key] === 'string')
    && countFields.every(key => post[key] === undefined || (Number.isSafeInteger(post[key]) && post[key] >= 0))
    && flagFields.every(key => post[key] === undefined || typeof post[key] === 'boolean')
    && (post.score === undefined || Number.isSafeInteger(post.score))
    && [post.pixiv_id, post.parent_id].every(id => id == null || (Number.isSafeInteger(id) && id > 0));
}

function allowedArtwork(art, excludedTags, allowedRatings = defaultRatings) {
  if (!isPost(art) || !allowedRatings.includes(art.rating) || art.is_deleted || art.is_banned || art.is_pending) return false;
  // An absent tag list cannot establish that the mandatory AI exclusions passed.
  if (typeof art.tag_string !== 'string' || !art.tag_string.trim()) return false;
  return !art.tag_string.toLowerCase().split(/\s+/).some(tag => aiTags.has(tag) || excludedTags?.has(tag));
}

function browsableArtwork(post, excludedTags, allowedRatings) {
  // The gallery omits both file URLs for posts hidden from the anonymous viewer.
  return [post?.file_url, post?.large_file_url].some(url => typeof url === 'string' && url.trim())
    && allowedArtwork(post, excludedTags, allowedRatings);
}

const galleryDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
});

function lastClosedChart(scheduledAt) {
  const { year, month, day } = Object.fromEntries(galleryDate.formatToParts(scheduledAt).map(part => [part.type, part.value]));
  return new Date(Date.UTC(+year, month - 1, day - 1)).toISOString().slice(0, 10);
}

module.exports = {
  ratingLabels, allRatings, defaultRatings, ratingTerms, brief, splitHead,
  isPost, isAiTag, allowedArtwork, browsableArtwork, originalCredit, lastClosedChart,
};
