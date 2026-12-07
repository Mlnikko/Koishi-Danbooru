'use strict';
const { setTimeout: delay } = require('node:timers/promises');
const { h } = require('koishi');

const gallery = 'https://danbooru.donmai.us';
const tagUsage = '最多填写两个 Danbooru 标签，用空格分隔。在标签前加 - 可排除，例如 /anime hatsune_miku -snow。可用 /anime search 初音 查标签。';
const searchUsage = '请在 /anime search 后输入关键词，例如 /anime search 初音。';
const maxTagLength = 170;
const tagNamePattern = /^(?!(?:and|or|search)$)[a-z0-9][a-z0-9_./'!+()&@-]{0,169}$/i;
const maxDrawTags = 2;
const defaultAnimeExcludedTags = ['male_focus', 'yaoi', 'furry', 'monster_girl', 'monster_boy'];
const suggestionLimit = 5;
const allowedRatings = new Set(['g', 's', 'q']);
const userAgent = 'Koishi-Danbooru (https://github.com/Mlnikko/Koishi-Danbooru)';
const mediaUrl = /^https:\/\/cdn\.donmai\.us\/(?:original|sample)\/[\w/-]+\.(?:jpe?g|png)$/i;
const maxImageBytes = 5_000_000;
const pngHeader = Buffer.from('89504e470d0a1a0a', 'hex');
const retryableStatus = new Set([408, 500, 502, 503, 504]);

function originalCredit(art) {
  if (Number.isSafeInteger(art.pixiv_id) && art.pixiv_id > 0) return `Pixiv 作品 ${art.pixiv_id}`;
  const post = /^https:\/\/(?:twitter\.com|x\.com)\/\w+\/status\/(\d+)(?:[/?#]|$)/i.exec(art.source || '');
  if (post) return `X 帖文 ${post[1]}`;
}

async function request(url, deadline, read, allowMissing = false) {
  const host = new URL(url).hostname;
  for (let attempt = 0; ; attempt++) {
    const timeLeft = Math.ceil(deadline - performance.now());
    if (timeLeft <= 0) throw Error(host + ' 请求超时');
    try {
      const response = await fetch(url, {
        headers: { 'User-Agent': userAgent }, cache: 'no-store', redirect: 'error',
        signal: AbortSignal.timeout(Math.min(5000, timeLeft)),
      });
      if (response.ok) return await read(response);
      await response.body?.cancel();
      if (allowMissing && (response.status === 404 || response.status === 410)) return;
      throw Object.assign(Error('HTTP ' + response.status), { status: response.status });
    } catch (err) {
      const wait = 250 * (attempt + 1);
      const retryable = retryableStatus.has(err.status) || err.name === 'TimeoutError' || err.name === 'AbortError'
        || (err.name === 'TypeError' && err.cause?.message !== 'unexpected redirect');
      if (!retryable || attempt >= 2 || performance.now() + wait >= deadline) {
        const detail = err.cause?.code || err.cause?.message || err.message;
        throw Error(host + ' ' + String(detail).replace(/\s+/g, ' ').slice(0, 140), { cause: err });
      }
      await delay(wait);
    }
  }
}

async function readImage(response) {
  if (Number(response.headers.get('content-length')) > maxImageBytes) {
    await response.body?.cancel();
    return;
  }
  if (!response.body) return;
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maxImageBytes) return;
    chunks.push(chunk);
  }
  if (size < 32) return;
  const bytes = Buffer.concat(chunks, size);
  if (bytes.subarray(0, 8).equals(pngHeader)) return { bytes, mime: 'image/png' };
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { bytes, mime: 'image/jpeg' };
}

function isDrawTag(tag) {
  return typeof tag === 'string' && tagNamePattern.test(tag);
}

async function searchTags(keyword) {
  if (!keyword || keyword.length > maxTagLength) return searchUsage;
  const query = new URLSearchParams({ 'search[type]': 'tag', 'search[query]': keyword, limit: String(suggestionLimit) });
  const matches = await request(gallery + '/autocomplete.json?' + query, performance.now() + 15000, response => response.json());
  const tags = [...new Set(matches.map(match => match?.value).filter(isDrawTag))].slice(0, suggestionLimit);
  if (!tags.length) return '没有找到匹配的标签，可以试试其他名称或英文拼写。';
  return h.escape(['发送任一命令即可按标签抽图', ...tags.map(tag => '/anime ' + tag)].join('\n'));
}

async function readArtwork(art, excludedTags, deadline = performance.now() + 15000) {
  if (!allowedRatings.has(art?.rating) || !Number.isSafeInteger(art.id)
    || art.is_deleted || art.is_banned || art.is_pending || /(?:^|\s)ai[-_](?:generated|assisted)(?:\s|$)/i.test(art.tag_string || '')) return;
  if (excludedTags.size && (typeof art.tag_string !== 'string' || !art.tag_string.trim()
    || art.tag_string.toLowerCase().split(/\s+/).some(tag => excludedTags.has(tag)))) return;
  const url = [art.large_file_url, art.file_url].find(value => typeof value === 'string' && mediaUrl.test(value));
  if (!url) return;
  const image = await request(url, deadline, readImage, true);
  if (!image) return;
  const artist = typeof art.tag_string_artist === 'string'
    ? art.tag_string_artist.replace(/[_<>@\p{Cc}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) : '';
  const caption = [artist && `画师 ${artist}`, originalCredit(art), `Danbooru 图号 ${art.id}`].filter(Boolean).join(' · ');
  return { ...image, caption };
}

async function fetchDailyTopTen(date) {
  const query = new URLSearchParams({ date, scale: 'day', limit: '10' });
  const posts = await request(gallery + '/explore/posts/popular.json?' + query, performance.now() + 15000, response => response.json());
  if (!Array.isArray(posts)) throw Error('图库未返回日榜列表');
  return posts.slice(0, 10);
}

async function fetchArtwork(tags, excludedTags) {
  const deadline = performance.now() + 15000;
  const queryTags = new Set(tags);
  // Use spare search slots for exclusions and check the entire list before downloading.
  for (const tag of excludedTags) {
    if (queryTags.size >= maxDrawTags) break;
    queryTags.add('-' + tag);
  }
  const query = new URLSearchParams({ tags: ['-rating:e', ...queryTags].join(' ') });
  for (let attempt = 0; attempt < 3; attempt++) {
    const art = await request(gallery + '/posts/random.json?' + query, deadline, response => response.json(), queryTags.size > 0);
    if (art === undefined) return;
    const image = await readArtwork(art, excludedTags, deadline);
    if (image) return image;
  }
  if (!queryTags.size) throw Error('图库未返回符合抽取条件的插画');
}

async function sendStandaloneImage(session, bytes, mime) {
  const ids = await session.send(h.image(bytes, mime));
  if (!ids?.length) throw Error('QQ 未确认图片发送');
}

async function drawAnime(session, logger, value = '', sendImage = sendStandaloneImage, excludedTags = defaultAnimeExcludedTags) {
  const input = h.unescape(value).trim();
  const search = /^search(?:\s+([\s\S]+))?$/i.exec(input);
  let art;
  try {
    if (search) return await searchTags(search[1]);
    const tags = input ? input.toLowerCase().split(/\s+/) : [];
    if (tags.length > maxDrawTags || !tags.every(tag => isDrawTag(tag.replace(/^-/, '')))) return tagUsage;
    const excluded = new Set(excludedTags);
    for (const tag of tags) {
      if (tag.startsWith('-')) excluded.add(tag.slice(1));
    }
    if (tags.some(tag => excluded.has(tag))) return '要抽取的标签已被排除，请换个标签再试。';
    art = await fetchArtwork(tags, excluded);
    if (!art) return '没抽到符合这些标签的可发送插画，可以换个标签再试。';
  } catch (err) {
    logger.warn('随机二次元图库查询失败：' + err.message);
    return '二次元图库暂时不可用，请稍后再抽。';
  }
  try {
    // The image and its credit use distinct QQ replies. Wait for the image receipt first.
    await sendImage(session, art.bytes, art.mime);
    return h.escape(art.caption);
  } catch (err) {
    const code = Number(err.response?.data?.code);
    logger.warn('随机二次元图发送失败：' + (Number.isSafeInteger(code) ? `QQ 错误码 ${code}` : err.message));
    return 'QQ 未确认图片发送，请稍后再抽。';
  }
}

module.exports = { drawAnime, tagNamePattern, defaultAnimeExcludedTags, fetchDailyTopTen, readArtwork };
