'use strict';
const { setTimeout: delay } = require('node:timers/promises');
const gallery = 'https://danbooru.donmai.us';
const ratingLabels = { g: 'G · General（一般）', s: 'S · Sensitive（敏感）', q: 'Q · Questionable（存疑）', e: 'E · Explicit（露骨）' };
const defaultAnimeAllowedRatings = ['g', 's', 'q'];
const userAgent = 'Koishi-Danbooru (https://github.com/Mlnikko/Koishi-Danbooru)';
const mediaUrl = /^https:\/\/cdn\.donmai\.us\/(?:original|sample)\/[\w/-]+\.(?:jpe?g|png)$/i;
const maxImageBytes = 5_000_000;
const pngHeader = Buffer.from('89504e470d0a1a0a', 'hex');
const retryableStatus = new Set([408, 500, 502, 503, 504]);

function brief(value, limit = 120) {
  if (typeof value !== 'string') return '';
  const text = value.replace(/[\s\p{Cc}]+/gu, ' ').trim();
  return text.length > limit ? text.slice(0, limit - 1) + '…' : text;
}

function queryFailure(err, allowSyntax = false) {
  const status = err.cause?.status;
  if (status === 429) return '图库查询过于频繁，请稍后再试。';
  if (status === 403) return '图库拒绝了这次匿名查询（HTTP 403）。';
  if (allowSyntax && [400, 422].includes(status)) return '图库无法处理这些查询条件，请检查标签、页码或搜索语法。';
  return '二次元图库暂时不可用，请稍后再抽。';
}

function deliveryFailure(err, logger, label) {
  const code = Number(err.response?.data?.code);
  logger?.warn(`${label}发送失败：` + (Number.isSafeInteger(code) ? `QQ 错误码 ${code}` : err.message));
  return 'QQ 未确认图片发送，请稍后再抽。';
}

function originalCredit(art) {
  if (Number.isSafeInteger(art.pixiv_id) && art.pixiv_id > 0) return `Pixiv 作品 ${art.pixiv_id}`;
  const post = /^https:\/\/(?:twitter\.com|x\.com)\/\w+\/status\/(\d+)(?:[/?#]|$)/i.exec(art.source || '');
  if (post) return `X 帖文 ${post[1]}`;
}

async function request(url, deadline, read, accept, allowMissing = false) {
  const host = new URL(url).hostname;
  for (let attempt = 0; ; attempt++) {
    const timeLeft = Math.ceil(deadline - performance.now());
    if (timeLeft <= 0) throw Error(host + ' 请求超时');
    try {
      const response = await fetch(url, {
        headers: { 'User-Agent': userAgent, Accept: accept }, cache: 'no-store', redirect: 'error',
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
    if (size > maxImageBytes) {
      await response.body?.cancel();
      return;
    }
    chunks.push(chunk);
  }
  if (size < 32) return;
  const bytes = Buffer.concat(chunks, size);
  if (bytes.subarray(0, 8).equals(pngHeader)) return { bytes, mime: 'image/png' };
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { bytes, mime: 'image/jpeg' };
}

function getJson(path, params = {}, deadline = performance.now() + 15000, allowMissing = false) {
  const query = new URLSearchParams(params).toString();
  return request(gallery + path + (query ? '?' + query : ''), deadline, response => response.json(), 'application/json', allowMissing);
}

function allowedArtwork(art, excludedTags, allowedRatings = defaultAnimeAllowedRatings) {
  if (!allowedRatings.includes(art?.rating) || !Number.isSafeInteger(art.id)
    || art.id <= 0 || art.is_deleted || art.is_banned || art.is_pending || /(?:^|\s)ai[-_](?:generated|assisted)(?:\s|$)/i.test(art.tag_string || '')) return false;
  if (excludedTags.size && (typeof art.tag_string !== 'string' || !art.tag_string.trim()
    || art.tag_string.toLowerCase().split(/\s+/).some(tag => excludedTags.has(tag)))) return false;
  return true;
}

async function readArtwork(art, excludedTags, deadline = performance.now() + 15000, allowedRatings = defaultAnimeAllowedRatings) {
  if (!allowedArtwork(art, excludedTags, allowedRatings)) return;
  const urls = [...new Set([art.large_file_url, art.file_url].filter(value => typeof value === 'string' && mediaUrl.test(value)))];
  let image;
  for (const url of urls) {
    image = await request(url, deadline, readImage, 'image/*', true);
    if (image) break;
  }
  if (!image) return;
  const artist = typeof art.tag_string_artist === 'string'
    ? art.tag_string_artist.replace(/[_<>@\p{Cc}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) : '';
  const caption = [artist && `画师 ${artist}`, originalCredit(art), `Danbooru 图号 ${art.id}`].filter(Boolean).join(' · ');
  return { ...image, id: art.id, caption };
}

const galleryDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
});

function lastClosedChart(scheduledAt) {
  const { year, month, day } = Object.fromEntries(galleryDate.formatToParts(scheduledAt).map(part => [part.type, part.value]));
  return new Date(Date.UTC(+year, month - 1, day - 1)).toISOString().slice(0, 10);
}

async function fetchPopular(date, scale, limit, page = 1, deadline) {
  const posts = await getJson('/explore/posts/popular.json', { date, scale, limit, page }, deadline);
  if (!Array.isArray(posts)) throw Error('图库未返回热门榜列表');
  return posts.slice(0, limit);
}

module.exports = {
  ratingLabels, defaultAnimeAllowedRatings, brief, queryFailure, deliveryFailure,
  getJson, allowedArtwork, originalCredit, readArtwork, lastClosedChart, fetchPopular,
};
