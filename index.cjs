'use strict';
const path = require('node:path');
const { Config, resolveConfig } = require('./src/config.cjs');
const { createService } = require('./src/service.cjs');
const { registerCommands } = require('./src/commands/register.cjs');
const { browseCommands } = require('./src/commands/browse.cjs');
const { createGalleryClient } = require('./src/gallery/client.cjs');
const { createTtlCache } = require('./src/gallery/cache.cjs');
const { createQueries } = require('./src/gallery/queries.cjs');
const { startDailyPush } = require('./daily.cjs');

exports.name = 'danbooru';
exports.inject = { optional: ['http'] };
exports.Config = Config;
exports.DanbooruError = require('./src/gallery/errors.cjs').DanbooruError;

function galleryTransport(ctx) {
  return async (url, init, decode) => {
    const http = ctx.http;
    if (!http) return decode(await fetch(url, init));
    try {
      // Consume the raw response inside Koishi's request scope so size limits
      // and cancellation also apply while the image is still streaming.
      const response = await http(url, { ...init, validateStatus: () => true, responseType: decode });
      return response.data;
    } catch (err) {
      if (http.isError?.(err) && err.cause) throw err.cause;
      throw err;
    }
  };
}

exports.apply = (ctx, config) => {
  const settings = resolveConfig(config);
  const logger = ctx.logger('danbooru');
  const cache = createTtlCache();
  const client = createGalleryClient({
    transport: galleryTransport(ctx),
    concurrency: settings.maxConcurrency,
    timeoutMs: settings.requestTimeout,
    maxImageSize: settings.maxImageSize,
    imagePreference: settings.imagePreference,
    showArtist: settings.showArtist,
    showSource: settings.showSource,
    showRating: settings.showRating,
  });
  ctx.on('dispose', () => {
    client.dispose();
    cache.clear();
  });

  const reserved = settings.enableBrowse ? browseCommands : undefined;
  const queries = createQueries({ ...settings, reserved, cache, client });
  const options = { ...settings, cache, client, queries };
  const root = path.resolve(ctx.baseDir || process.cwd(), settings.dataDir);
  startDailyPush(ctx, settings.dailyPush, root, settings.excluded, logger, settings.allowedRatings, { cache, client });
  ctx.set?.('danbooru', createService(ctx, options));
  registerCommands(ctx, logger, options);
};
