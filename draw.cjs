'use strict';
const draw = require('./src/commands/draw.cjs');
const { fetchPopular, readArtwork } = require('./gallery.cjs');

module.exports = {
  ...draw,
  searchTags(keyword, excluded, options) {
    return draw.searchTags(keyword, excluded, typeof options?.get === 'function' ? { cache: options } : options);
  },
  readArtwork,
  fetchDailyTopTen: date => fetchPopular(date, 'day', 10),
};
