'use strict';
const { startScheduler } = require('./src/daily/scheduler.cjs');
const { qqDeliverer } = require('./src/delivery/qq.cjs');

function startDailyPush(ctx, rows, root, excludedTags, logger, allowedRatings, options = {}) {
  return startScheduler(ctx, rows, root, excludedTags, logger, allowedRatings, {
    ...options, deliverer: options.deliverer ?? qqDeliverer,
  });
}

module.exports = { startDailyPush, qqDeliverer };
