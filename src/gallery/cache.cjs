'use strict';
const { DanbooruError } = require('./errors.cjs');

const missingEntry = Symbol('missing');
const inflightCaches = new WeakMap();

const defaultCacheTtlMs = 60_000;
const maxCacheEntries = 128;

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

// The transfer can serve more than one command. A short caller times out
// independently while a second caller can still consume the same response.
async function share(inflight, key, deadline, requestDeadline, load) {
  const wait = Math.ceil(deadline - performance.now());
  if (!(wait > 0)) throw new DanbooruError('TIMEOUT');
  if (!inflight) return load(deadline);
  let active = inflight.get(key);
  if (!active) {
    active = { deadline: requestDeadline, waiters: 0, controller: new AbortController() };
    active.pending = load(requestDeadline, active.controller.signal).finally(() => {
      if (inflight.get(key) === active) inflight.delete(key);
    });
    inflight.set(key, active);
  }
  active.waiters++;
  let timer;
  try {
    if (deadline >= active.deadline) return await active.pending;
    return await Promise.race([active.pending, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new DanbooruError('TIMEOUT')), wait);
    })]);
  } finally {
    clearTimeout(timer);
    if (--active.waiters === 0 && inflight.get(key) === active) {
      // The last caller timed out. Do not keep downloading or retrying for nobody.
      inflight.delete(key);
      active.controller.abort();
    }
  }
}

function validateJson(value, validate, label = '有效数据') {
  if (!validate) return;
  try {
    if (validate(value)) return;
  } catch (cause) {
    throw new DanbooruError('INVALID_RESPONSE', '图库未返回' + label, { cause });
  }
  throw new DanbooruError('INVALID_RESPONSE', '图库未返回' + label);
}

async function cachedJson(url, { cache, client, deadline, allowMissing, validate, label }, requestDeadline, load) {
  client?.signal.throwIfAborted();
  const key = allowMissing ? 'optional ' + url : url;
  const cached = cache?.get(key);
  if (cached === missingEntry) return;
  if (cached !== undefined) {
    // A different caller may have cached the URL with a less strict validator.
    try {
      validateJson(cached, validate, label);
      return cached;
    } catch {
      // Refresh incompatible data without evicting another caller's valid entry.
    }
  }

  const inflight = cache && inflightCaches.get(cache);
  const value = await share(inflight, key, deadline, requestDeadline, load);
  client?.signal.throwIfAborted();
  // Share only the wire response. Each consumer applies its own validation.
  if (value !== undefined || !allowMissing) validateJson(value, validate, label);
  if (cache && inflight === inflightCaches.get(cache)) cache.set(key, value === undefined ? missingEntry : value);
  return value;
}

module.exports = { createTtlCache, cachedJson, share };
