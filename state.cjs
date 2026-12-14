'use strict';
const { writeAtomic, readDailySlot } = require('./src/daily/state.cjs');

module.exports = { writeAtomic, readDailySlot };
