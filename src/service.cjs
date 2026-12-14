'use strict';
const { Context } = require('koishi');
const { searchTags, randomArtwork } = require('./commands/draw.cjs');
const { browse } = require('./commands/browse.cjs');
const { tagNamePattern } = require('./gallery/random.cjs');
const { allowedArtwork, lastClosedChart } = require('./gallery/policy.cjs');
const { getPost } = require('./gallery/queries.cjs');
const { fetchPopular } = require('./gallery/client.cjs');
const { readArtwork } = require('./gallery/media.cjs');
const { formatError } = require('./gallery/errors.cjs');

function createService(ctx, { excluded, allowedRatings, enableBrowse, cache, client, queries }) {
  // Expose snapshots of each group. Replacing a method must not change how chat commands run.
  const groups = Object.fromEntries(Object.entries(queries).map(([name, methods]) => [name, Object.freeze({ ...methods })]));
  const service = {
    ...groups,
    config: Object.freeze({
      ratings: Object.freeze([...allowedRatings]),
      excludedTags: Object.freeze([...excluded]),
      enableBrowse,
    }),
    tagNamePattern: new RegExp(tagNamePattern),
    isAllowed: post => allowedArtwork(post, excluded, allowedRatings),
    lastClosedChart,
    formatError,
    // Preserve the return types and unescaped text of the original service.
    searchTags: keyword => searchTags(keyword, excluded, { cache, client, enableBrowse }),
    random: (tags = []) => randomArtwork(tags, excluded, allowedRatings, client),
    browse: input => browse(input, excluded, allowedRatings, { queries }),
    getPost: id => getPost(id, excluded, allowedRatings, { client }),
    popular: async (date = lastClosedChart(Date.now()), scale = 'day', limit = 10, page = 1) =>
      structuredClone(await fetchPopular(date, scale, limit, page, { cache, client })),
    readArtwork: (post, deadline) => readArtwork(post, excluded, { deadline, allowedRatings, client }),
  };
  Object.defineProperty(service, Context.current, { value: ctx, enumerable: false });
  return service;
}

module.exports = { createService };
