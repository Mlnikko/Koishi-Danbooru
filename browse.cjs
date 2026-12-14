'use strict';
const { getPost } = require('./src/gallery/queries.cjs');

module.exports = { ...require('./src/commands/browse.cjs'), getPost };
