'use strict';
// Compatibility entry for callers of the original single-file gallery module.
const { createGalleryClient, getJson, fetchPopular } = require('./src/gallery/client.cjs');
const { createTtlCache } = require('./src/gallery/cache.cjs');
const { DanbooruError, formatError, queryFailure } = require('./src/gallery/errors.cjs');
const { readArtwork } = require('./src/gallery/media.cjs');
const { deliveryFailure } = require('./src/delivery/koishi.cjs');

module.exports = {
  ...require('./src/gallery/policy.cjs'),
  createGalleryClient, createTtlCache, getJson, fetchPopular, readArtwork,
  DanbooruError, formatError, queryFailure, deliveryFailure,
};
