'use strict';
const { DanbooruError, requestError } = require('./errors.cjs');
const { cachedJson } = require('./cache.cjs');
const { isPost } = require('./policy.cjs');

const gallery = 'https://danbooru.donmai.us';
const userAgent = 'Koishi-Danbooru (https://github.com/Mlnikko/Koishi-Danbooru)';
const retryableStatus = new Set([408, 500, 502, 503, 504]);
const defaultJsonTimeoutMs = 5_000;
const defaultQueryTimeoutMs = 15_000;
const maxImageBytes = 5_000_000;

// One scheduler per Koishi plugin instance. A slot covers response streaming and retries.
function createGalleryClient({
  concurrency = 4, maxQueue = 8, maxWaitMs = 3_000, transport,
  timeoutMs = defaultQueryTimeoutMs, maxImageSize = maxImageBytes,
  imagePreference = 'sample', showArtist = true, showSource = true, showRating = false,
} = {}) {
  const controller = new AbortController();
  const { signal } = controller;
  const queue = [];
  const cooldowns = new Map();
  let active = 0;

  function busy(host) {
    return new DanbooruError('RATE_LIMITED', host + ' 请求过于频繁', { cause: { status: 429 } });
  }

  function check(host) {
    signal.throwIfAborted();
    if (Date.now() < cooldowns.get(host)) throw busy(host);
  }

  function coolDown(host, retryAfter) {
    const now = Date.now();
    const ms = /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - now;
    const duration = Number.isFinite(ms) ? Math.max(1_000, Math.min(ms, 300_000)) : 30_000;
    cooldowns.set(host, Math.max(cooldowns.get(host) || 0, now + duration));
  }

  async function run(host, deadline, task, abandoned) {
    check(host);
    if (active < concurrency) {
      active++;
    } else {
      const remaining = Math.ceil(deadline - performance.now());
      const wait = Math.min(maxWaitMs, remaining);
      if (queue.length >= maxQueue || wait <= 0) throw busy(host);
      await new Promise((resolve, reject) => {
        function cancel() {
          queue.splice(queue.indexOf(entry), 1);
          entry.reject(abandoned?.reason ?? (remaining <= maxWaitMs ? new DanbooruError('TIMEOUT') : busy(host)));
        }
        function cleanup() {
          clearTimeout(timer);
          abandoned?.removeEventListener('abort', cancel);
        }
        const entry = {
          resolve() { cleanup(); resolve(); },
          reject(err) { cleanup(); reject(err); },
        };
        const timer = setTimeout(cancel, wait);
        abandoned?.addEventListener('abort', cancel, { once: true });
        queue.push(entry);
      });
    }
    try {
      return await task();
    } finally {
      // Transfer this slot directly to the next waiting request.
      const next = queue.shift();
      if (next) next.resolve();
      else active--;
    }
  }

  function dispose() {
    controller.abort();
    for (const entry of queue.splice(0)) entry.reject(signal.reason);
  }
  return {
    signal, dispose, run, check, coolDown, transport, timeoutMs,
    maxImageSize: Number.isSafeInteger(maxImageSize) ? Math.min(maxImageSize, maxImageBytes) : maxImageBytes,
    imagePreference, showArtist, showSource, showRating, mediaRequests: new Map(),
  };
}

// Both transfers and retry delays must stop on disposal or when their last caller leaves.
function watchCancellation(client, abandoned, cancel) {
  client?.signal.addEventListener('abort', cancel, { once: true });
  abandoned?.addEventListener('abort', cancel, { once: true });
  return () => {
    client?.signal.removeEventListener('abort', cancel);
    abandoned?.removeEventListener('abort', cancel);
  };
}

function waitForRetry(ms, client, abandoned) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { unwatch(); resolve(); }, ms);
    const unwatch = watchCancellation(client, abandoned, event => {
      clearTimeout(timer);
      unwatch();
      reject(event.target.reason);
    });
  });
}

async function runAttempt(timeoutMs, client, abandoned, task) {
  const controller = new AbortController();
  const { signal } = controller;
  const unwatch = watchCancellation(client, abandoned, event => controller.abort(event.target.reason));
  const timer = setTimeout(() => controller.abort(new DOMException('请求超时', 'TimeoutError')), timeoutMs);
  try {
    // Settle callers promptly even when the transport ignores cancellation.
    const stopped = new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    return await Promise.race([stopped, task(signal)]);
  } finally {
    clearTimeout(timer);
    unwatch();
  }
}

function retryable(err) {
  return retryableStatus.has(err?.status) || err?.code === 'ETIMEDOUT' || err?.name === 'TimeoutError' || err?.name === 'AbortError'
    || (err?.name === 'TypeError' && err.cause?.message !== 'unexpected redirect');
}

function request(url, deadline, read, accept, { client, abandoned, allowMissing = false, attemptTimeoutMs = defaultJsonTimeoutMs } = {}) {
  const host = new URL(url).hostname;
  async function fetchOnce(signal) {
    const init = {
      headers: { 'User-Agent': userAgent, Accept: accept },
      cache: 'no-store',
      redirect: 'error',
      signal,
    };
    const decode = response => readResponse(response, signal);
    if (client?.transport) return client.transport(url, init, decode);
    return decode(await fetch(url, init));
  }
  async function readResponse(response, signal) {
    if (signal.aborted) return response.body?.cancel();
    if (response.ok) return read(response);
    if (response.status === 429) client?.coolDown(host, response.headers.get('retry-after'));
    await response.body?.cancel();
    if (allowMissing && (response.status === 404 || response.status === 410)) return;
    throw Object.assign(Error('HTTP ' + response.status), { status: response.status });
  }

  async function send() {
    for (let attempt = 0; ; attempt++) {
      client?.check(host);
      abandoned?.throwIfAborted();
      const timeLeft = Math.ceil(deadline - performance.now());
      if (timeLeft <= 0) throw new DanbooruError('TIMEOUT');
      try {
        return await runAttempt(Math.min(attemptTimeoutMs, timeLeft), client, abandoned, fetchOnce);
      } catch (err) {
        client?.signal.throwIfAborted();
        abandoned?.throwIfAborted();
        const wait = 250 * (attempt + 1);
        if (!retryable(err) || attempt >= 2 || performance.now() + wait >= deadline) {
          throw requestError(host, err);
        }
        await waitForRetry(wait, client, abandoned);
      }
    }
  }
  return client ? client.run(host, deadline, send, abandoned) : send();
}

function defaultDeadline(client) {
  return performance.now() + (client?.timeoutMs ?? defaultQueryTimeoutMs);
}

function requestOptions(options, allowMissing, cache) {
  return options && typeof options === 'object' ? options : { deadline: options, allowMissing, cache };
}

function getJson(pathname, params, options, legacyAllowMissing = false, legacyCache) {
  const opts = requestOptions(options, legacyAllowMissing, legacyCache);
  const { client, allowMissing } = opts;
  const limit = defaultDeadline(client);
  const deadline = client ? Math.min(opts.deadline ?? limit, limit) : opts.deadline ?? limit;
  const query = new URLSearchParams(params).toString();
  const url = gallery + pathname + (query ? '?' + query : '');
  return cachedJson(url, { ...opts, deadline }, Math.max(limit, deadline), (end, abandoned) =>
    request(url, end, response => response.json(), 'application/json', { allowMissing, client, abandoned }));
}

async function fetchPopular(date, scale, limit, page = 1, options, legacyCache) {
  const posts = await getJson('/explore/posts/popular.json', { date, scale, limit, page }, {
    ...requestOptions(options, false, legacyCache),
    validate: rows => Array.isArray(rows) && rows.every(isPost),
    label: '热门榜列表',
  });
  return posts.slice(0, limit);
}

module.exports = { createGalleryClient, getJson, fetchPopular, request, retryable, defaultDeadline, maxImageBytes };
