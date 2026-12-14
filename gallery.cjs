'use strict';
// Compatibility entry for callers of the original single-file gallery module.
const client = require('./src/gallery/client.cjs');
const { createTtlCache } = require('./src/gallery/cache.cjs');
const { DanbooruError, formatError, queryFailure } = require('./src/gallery/errors.cjs');
const media = require('./src/gallery/media.cjs');
const { deliveryFailure } = require('./src/delivery/koishi.cjs');

// Older callers pass a deadline followed by positional options.
function requestOptions(value, allowMissing, cache) {
  return value && typeof value === 'object' ? value : { deadline: value, allowMissing, cache };
}

module.exports = {
  ...require('./src/gallery/policy.cjs'),
  createGalleryClient: client.createGalleryClient, createTtlCache,
  getJson(path, params, options, allowMissing, cache) {
    return client.getJson(path, params, requestOptions(options, allowMissing, cache));
  },
  fetchPopular(date, scale, limit, page, options, cache) {
    return client.fetchPopular(date, scale, limit, page, requestOptions(options, false, cache));
  },
  readArtwork(post, excluded, options, allowedRatings) {
    const opts = typeof options === 'number' ? { deadline: options } : options;
    return media.readArtwork(post, excluded, { allowedRatings, ...opts });
  },
  DanbooruError, formatError, queryFailure, deliveryFailure,
};
