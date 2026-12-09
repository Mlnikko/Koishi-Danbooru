'use strict';
const { setTimeout: delay } = require('node:timers/promises');

const gallery = 'https://danbooru.donmai.us';
const ratingLabels = Object.freeze({
  g: 'G · General（一般）',
  s: 'S · Sensitive（敏感）',
  q: 'Q · Questionable（存疑）',
  e: 'E · Explicit（露骨）',
});
const allRatings = Object.keys(ratingLabels);
const defaultRatings = ['g', 's', 'q'];
const userAgent = 'Koishi-Danbooru (https://github.com/Mlnikko/Koishi-Danbooru)';
const mediaUrl = /^https:\/\/cdn\.donmai\.us\/(?:original|sample)\/[\w/-]+\.(?:jpe?g|png)$/i;
const maxImageBytes = 5_000_000;
const pngHeader = Buffer.from('89504e470d0a1a0a', 'hex');
const aiTagPattern = /(?:^|\s)ai[-_](?:generated|assisted)(?:\s|$)/i;
const aiTags = new Set(['ai_generated', 'ai-generated', 'ai_assisted', 'ai-assisted']);
const missingEntry = Symbol('missing');
const inflightCaches = new WeakMap();
const retryableStatus = new Set([408, 500, 502, 503, 504]);
const defaultJsonTimeoutMs = 5_000;
const defaultQueryTimeoutMs = 15_000;
const defaultImageTimeoutMs = 15_000;
const defaultCacheTtlMs = 60_000;
const maxCacheEntries = 128;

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

function queryFailure(err, allowSyntax = false) {
  const status = err.cause?.status;
  if (status === 429) return '图库查询过于频繁，请稍后再试。';
  if (status === 403) return '图库拒绝了这次匿名查询（HTTP 403）。';
  if (allowSyntax && [400, 422].includes(status)) return '图库无法处理这些查询条件，请检查标签、页码或搜索语法。';
  return '二次元图库暂时不可用，请稍后再抽。';
}

function deliveryFailure(err, logger, label) {
  const code = Number(err.response?.data?.code);
  logger?.warn(`${label}发送失败：` + (Number.isSafeInteger(code) ? `错误码 ${code}` : err.message));
  return '图片发送未获确认，请稍后再试。';
}

function originalCredit(art) {
  if (Number.isSafeInteger(art.pixiv_id) && art.pixiv_id > 0) return `Pixiv 作品 ${art.pixiv_id}`;
  const post = /^https:\/\/(?:twitter\.com|x\.com)\/\w+\/status\/(\d+)(?:[/?#]|$)/i.exec(art.source || '');
  if (post) return `X 帖文 ${post[1]}`;
}

function createTtlCache({ ttlMs = defaultCacheTtlMs, maxEntries = maxCacheEntries } = {}) {
  const entries = new Map();
  const cache = {
    get(key) {
      const hit = entries.get(key);
      if (!hit) return undefined;
      if (hit.expires <= Date.now()) {
        entries.delete(key);
        return undefined;
      }
      entries.delete(key);
      entries.set(key, hit);
      return hit.value;
    },
    set(key, value, customTtlMs = ttlMs) {
      if (!(customTtlMs > 0)) return value;
      const now = Date.now();
      if (entries.has(key)) entries.delete(key);
      else if (entries.size >= maxEntries) {
        for (const [entryKey, entry] of entries) {
          if (entry.expires <= now) entries.delete(entryKey);
        }
        if (entries.size >= maxEntries) entries.delete(entries.keys().next().value);
      }
      entries.set(key, { value, expires: now + customTtlMs });
      return value;
    },
    clear() {
      entries.clear();
      inflightCaches.set(cache, new Map());
    },
  };
  inflightCaches.set(cache, new Map());
  return cache;
}

async function request(url, deadline, read, accept, { allowMissing = false, attemptTimeoutMs = defaultJsonTimeoutMs } = {}) {
  const host = new URL(url).hostname;
  for (let attempt = 0; ; attempt++) {
    const timeLeft = Math.ceil(deadline - performance.now());
    if (timeLeft <= 0) throw Error(host + ' 请求超时');
    try {
      const response = await fetch(url, {
        headers: { 'User-Agent': userAgent, Accept: accept },
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(Math.min(attemptTimeoutMs, timeLeft)),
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

function detectImageMime(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  for (let i = 0; i < pngHeader.length; i++) if (bytes[i] !== pngHeader[i]) return;
  return 'image/png';
}

async function readImage(response) {
  if (Number(response.headers.get('content-length')) > maxImageBytes) {
    await response.body?.cancel();
    return;
  }
  if (!response.body) return;
  const chunks = [];
  let size = 0;
  let mime;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maxImageBytes) return;
    chunks.push(chunk);
    if (mime === undefined && size >= 8) {
      mime = detectImageMime(chunks.length === 1 ? chunk : Buffer.concat(chunks, size));
      if (!mime) return;
    }
  }
  if (size < 32 || !mime) return;
  return { bytes: Buffer.concat(chunks, size), mime };
}

async function waitForJson(pending, deadline) {
  const timeLeft = Math.ceil(deadline - performance.now());
  let timer;
  try {
    return await Promise.race([pending, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('danbooru.donmai.us 请求超时')), timeLeft);
    })]);
  } finally { clearTimeout(timer); }
}

function getJson(pathname, params, options, legacyAllowMissing = false, legacyCache) {
  const defaultDeadline = performance.now() + defaultQueryTimeoutMs;
  const { deadline = defaultDeadline, allowMissing = false, cache } = options && typeof options === 'object'
    ? options : { deadline: options, allowMissing: legacyAllowMissing, cache: legacyCache };
  const query = new URLSearchParams(params).toString();
  const url = gallery + pathname + (query ? '?' + query : '');
  const key = allowMissing ? 'optional ' + url : url;
  const inflight = cache && inflightCaches.get(cache);
  const cached = cache?.get(key);
  if (cached !== undefined) return Promise.resolve(cached === missingEntry ? undefined : cached);
  if (deadline <= performance.now()) return Promise.reject(Error('danbooru.donmai.us 请求超时'));

  let active = inflight?.get(key);
  if (!active) {
    // A shared request can serve callers at different stages of their command deadline.
    const requestDeadline = inflight ? Math.max(defaultDeadline, deadline) : deadline;
    const pending = request(url, requestDeadline, response => response.json(), 'application/json', { allowMissing })
      .then(value => {
        if (cache && inflight === inflightCaches.get(cache)) cache.set(key, value === undefined ? missingEntry : value);
        return value;
      });
    if (!inflight) return pending;
    active = { deadline: requestDeadline, pending: pending.finally(() => inflight.delete(key)) };
    inflight.set(key, active);
  }
  return deadline >= active.deadline ? active.pending : waitForJson(active.pending, deadline);
}

function allowedArtwork(art, excludedTags, allowedRatings = defaultRatings) {
  if (!allowedRatings.includes(art?.rating) || !Number.isSafeInteger(art.id)
    || art.id <= 0 || art.is_deleted || art.is_banned || art.is_pending) return false;
  if (!excludedTags?.size) return !aiTagPattern.test(art.tag_string || '');
  if (typeof art.tag_string !== 'string' || !art.tag_string.trim()) return false;
  return !art.tag_string.toLowerCase().split(/\s+/).some(tag => aiTags.has(tag) || excludedTags.has(tag));
}

async function readArtwork(art, excludedTags, options = {}, legacyRatings = defaultRatings) {
  const {
    deadline = typeof options === 'number' ? options : performance.now() + 15_000,
    allowedRatings = legacyRatings,
  } = typeof options === 'object' && options !== null ? options : {};
  if (!allowedArtwork(art, excludedTags, allowedRatings)) return;
  const urls = [...new Set([art.large_file_url, art.file_url].filter(value => {
    if (typeof value !== 'string' || !mediaUrl.test(value)) return false;
    return !(value === art.file_url && Number.isFinite(art.file_size) && art.file_size > maxImageBytes);
  }))];
  let image;
  for (const url of urls) {
    // Allow image streams to use the full remaining deadline instead of aborting
    // large multi-MB CDN downloads at the 5s JSON timeout threshold.
    image = await request(url, deadline, readImage, 'image/*', {
      allowMissing: true,
      attemptTimeoutMs: defaultImageTimeoutMs,
    });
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

async function fetchPopular(date, scale, limit, page = 1, options, legacyCache) {
  const posts = await getJson('/explore/posts/popular.json', { date, scale, limit, page }, options, false, legacyCache);
  if (!Array.isArray(posts)) throw Error('图库未返回热门榜列表');
  return posts.slice(0, limit);
}

module.exports = {
  ratingLabels, allRatings, defaultRatings, brief, splitHead, ratingTerms, createTtlCache,
  queryFailure, deliveryFailure, getJson, allowedArtwork, originalCredit,
  readArtwork, lastClosedChart, fetchPopular,
};
