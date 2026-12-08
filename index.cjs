'use strict';
const path = require('node:path');
const { Schema } = require('koishi');
const {
  handleDraw, handleSearch, handleBrowse, searchTags, randomArtwork, tagNamePattern, defaultExcludedTags,
} = require('./draw.cjs');
const { browse, browseCommands } = require('./browse.cjs');
const {
  ratingLabels, defaultRatings, createTtlCache, getJson, allowedArtwork, readArtwork,
  lastClosedChart, fetchPopular, queryFailure,
} = require('./gallery.cjs');
const { startDailyPush } = require('./daily.cjs');

exports.name = 'danbooru';
exports.Config = Schema.object({
  ratings: Schema.array(Schema.union(Object.entries(ratingLabels).map(([rating, label]) => Schema.const(rating).description(label))))
    .role('checkbox').default(defaultRatings)
    .description('允许展示的作品分级，适用于抽图、浏览和定时推送。全部取消可暂停展示作品。'),
  excludedTags: Schema.array(Schema.string().pattern(tagNamePattern)).default(defaultExcludedTags)
    .description('全局排除标签，填写正式标签名（省略减号）。自定义列表会替换默认值，设为 [] 可清空。'),
  enableBrowse: Schema.boolean().default(true)
    .description('启用图库浏览子命令（posts、post、info、popular、artist、pool、wiki 等）。'),
  allowedUsers: Schema.array(Schema.string().pattern(/\S/)).default([])
    .description('允许私聊触发命令的用户 ID 白名单。留空不限制（填入 * 同样不限制）。'),
  groupChat: Schema.boolean().default(true)
    .description('允许群聊触发命令。关闭后仅响应私聊。'),
  dailyPush: Schema.array(Schema.object({
    groupId: Schema.string().pattern(/^[a-z0-9_-]{1,128}$/i).required().description('目标 QQ 群的 openid（channelId）'),
    time: Schema.string().pattern(/^(?:[01]\d|2[0-3]):[0-5]\d$/).default('20:00').description('每日投放时间，北京时间 HH:mm'),
    count: Schema.number().min(1).max(10).step(1).default(3).description('每天最多投放几张（1～10）'),
    botId: Schema.string().pattern(/\S/).description('发送机器人的 selfId。单机器人可留空。'),
  })).default([]).role('table').description('每天向指定 QQ 群投放最近已结束的 Danbooru 日榜前十插画（仅 QQ 适配器）。每群一行，空表关闭。'),
  dataDir: Schema.string().pattern(/\S/).default('data/danbooru')
    .description('日榜投放记录目录（相对 Koishi 的 baseDir）。'),
});

function createService(excluded, allowedRatings, enableBrowse, cache) {
  return {
    config: {
      ratings: [...allowedRatings],
      excludedTags: [...excluded],
      enableBrowse,
    },
    tagNamePattern,
    isAllowed: post => allowedArtwork(post, excluded, allowedRatings),
    lastClosedChart,
    searchTags: keyword => searchTags(keyword, excluded, cache),
    random(tags = []) {
      const normalized = Array.isArray(tags)
        ? [...new Set(tags.map(tag => (typeof tag === 'string' ? tag.toLowerCase() : tag)))]
        : tags;
      return randomArtwork(normalized, excluded, allowedRatings);
    },
    browse: input => browse(input, excluded, allowedRatings, { cache }),
    async getPost(id) {
      if (!allowedRatings.length || !Number.isSafeInteger(id) || id <= 0) return;
      const post = await getJson('/posts/' + id + '.json', {}, undefined, true);
      if (post?.id === id && allowedArtwork(post, excluded, allowedRatings)) return post;
    },
    popular: (date = lastClosedChart(Date.now()), scale = 'day', limit = 10, page = 1) =>
      fetchPopular(date, scale, limit, page, undefined, cache),
    readArtwork: (post, deadline) => readArtwork(post, excluded, deadline, allowedRatings),
    formatError: (err, allowSyntax = false) => queryFailure(err, allowSyntax),
  };
}

exports.apply = (ctx, config = {}) => {
  const pushRows = config.dailyPush || [];
  if (new Set(pushRows.map(row => row.groupId)).size !== pushRows.length) {
    throw Error('每个 QQ 群只能配置一条日榜投放计划');
  }
  const base = ctx.baseDir || process.cwd();
  const logger = ctx.logger('danbooru');
  const allowed = new Set((config.allowedUsers || []).map(id => id.trim()).filter(Boolean));
  const excludedTags = config.excludedTags?.map(tag => tag.toLowerCase());
  const excluded = new Set(excludedTags ?? defaultExcludedTags);
  const allowedRatings = Object.keys(ratingLabels).filter(rating => (config.ratings ?? defaultRatings).includes(rating));
  const enableBrowse = config.enableBrowse !== false;
  const cache = createTtlCache();
  ctx.on?.('dispose', () => cache.clear());

  ctx.set?.('danbooru', createService(excluded, allowedRatings, enableBrowse, cache));

  if (allowedRatings.length && pushRows.length) {
    startDailyPush(ctx, pushRows, path.resolve(base, config.dataDir || 'data/danbooru'),
      excluded, logger, allowedRatings);
  }

  const permitted = session => {
    if (!session?.userId || session.event?.user?.isBot || session.userId === session.selfId) return false;
    if (session.isDirect) return !allowed.size || allowed.has('*') || allowed.has(session.userId);
    return config.groupChat !== false;
  };
  const scope = ctx.intersect ? ctx.intersect(permitted) : ctx;
  const commandOptions = { excludedTags, allowedRatings, enableBrowse, cache };

  const root = scope.command?.('danbooru [tags:text]', 'Danbooru 随机抽图与图库浏览', {
    strictOptions: true, captureQuote: false,
  });
  if (!root) return;

  root.alias('anime', '/anime', '/danbooru')
    .usage('随机抽取 Danbooru 插画或浏览公开图库。\n示例：/danbooru hatsune_miku -snow、/danbooru search 初音、/danbooru posts scenery --page 2')
    .action((argv, tags = '') => {
      if (!permitted(argv.session)) return;
      return handleDraw(argv.session, logger, tags, commandOptions);
    });

  root.subcommand('.search [keyword:text]', '按关键词查找可用标签', { captureQuote: false })
    .alias('/danbooru.search')
    .action((argv, keyword = '') => {
      if (!permitted(argv.session)) return;
      return handleSearch(argv.session, logger, keyword, commandOptions);
    });

  if (enableBrowse) {
    for (const spec of browseCommands.values()) {
      const def = spec.usage ? `.${spec.name} [query:text]` : `.${spec.name}`;
      const sub = root.subcommand(def, spec.description, { strictOptions: true, captureQuote: false })
        .alias('/danbooru.' + spec.name);
      if (spec.paged) sub.option('page', '-p <page:number> 指定页码（1–1000）');
      sub.action((argv, query = '') => {
        if (!permitted(argv.session)) return;
        return handleBrowse(argv.session, logger, spec.name, query, {
          ...commandOptions,
          page: argv.options?.page,
        });
      });
    }
  }
};
