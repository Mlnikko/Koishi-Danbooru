'use strict';
const { fetchPopular } = require('./src/gallery/client.cjs');
const { readArtwork } = require('./src/gallery/media.cjs');

module.exports = {
  ...require('./src/commands/draw.cjs'),
  readArtwork,
  fetchDailyTopTen: date => fetchPopular(date, 'day', 10),
};
