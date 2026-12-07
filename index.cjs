'use strict';
const path = require('node:path');
const { Schema } = require('koishi');
const { drawAnime, tagNamePattern, defaultAnimeExcludedTags } = require('./anime.cjs');
const { ratingLabels, defaultAnimeAllowedRatings } = require('./gallery.cjs');
const { startDailyAnime } = require('./daily-anime.cjs');
const { createGalleryIntents } = require('./natural.cjs');

exports.name = 'danbooru';
exports.inject = { optional: ['chatgptBridge'] };
exports.Config = Schema.object({
  allowedUsers: Schema.array(Schema.string().pattern(/\S/)).default([])
    .description('独立运行时允许私聊抽图的 QQ openid。* 表示所有用户。'),
  groupChat: Schema.boolean().default(false).description('独立运行时允许群成员 @ 机器人抽图。'),
  dataDir: Schema.string().pattern(/\S/).description('日榜投放记录目录，默认 data/danbooru。'),
  enableAnime: Schema.boolean().default(true).description('启用 /anime 抽图、图库查询和日榜推送。用 /anime --help 查看命令。连接主桥时也显示「随机二次元图」按钮。'),
  animeAllowedRatings: Schema.array(Schema.union(Object.entries(ratingLabels).map(([rating, label]) => Schema.const(rating).description(label))))
    .role('checkbox').default(defaultAnimeAllowedRatings).description('允许的作品分级。适用于抽图、作品查询、榜单和定时群推送。全部取消可暂停展示作品。'),
  animeExcludedTags: Schema.array(Schema.string().pattern(tagNamePattern)).default(defaultAnimeExcludedTags)
    .description('抽图、作品浏览和日榜推送共用的排除标签。每项填写一个正式标签名，省略减号。自定义列表会替换默认值，设为 [] 可清空。'),
  animeDailyPush: Schema.array(Schema.object({
    groupId: Schema.string().pattern(/^[a-z0-9_-]{1,128}$/i).required().description('目标 QQ 群的 openid（channelId）'),
    time: Schema.string().pattern(/^(?:[01]\d|2[0-3]):[0-5]\d$/).default('20:00').description('每日投放时间，北京时间 HH:mm'),
    count: Schema.number().min(1).max(10).step(1).default(3).description('每天最多投放几张（1～10）'),
    botId: Schema.string().pattern(/\S/).description('发送机器人的 selfId。单机器人可留空。'),
  })).default([]).role('table').description('每天向指定 QQ 群投放最近已结束的 Danbooru 日榜前十插画。每群一行，空表关闭。'),
});

exports.apply = (ctx, config = {}) => {
  const pushRows = config.animeDailyPush || [];
  if (new Set(pushRows.map(row => row.groupId)).size !== pushRows.length) {
    throw Error('每个 QQ 群只能配置一条日榜投放计划');
  }
  if (config.enableAnime === false) return;
  const base = ctx.baseDir || process.cwd();
  const logger = ctx.logger('danbooru');
  const allowed = new Set((config.allowedUsers || []).map(id => id.trim()));
  const excludedTags = config.animeExcludedTags?.map(tag => tag.toLowerCase());
  const allowedRatings = Object.keys(ratingLabels).filter(rating => (config.animeAllowedRatings ?? defaultAnimeAllowedRatings).includes(rating));
  if (allowedRatings.length && pushRows.length) {
    startDailyAnime(ctx, pushRows, path.resolve(base, config.dataDir || 'data/danbooru'),
      new Set(excludedTags ?? defaultAnimeExcludedTags), logger, allowedRatings);
  }
  ctx.middleware((session, next) => {
    if (ctx.chatgptBridge || session.platform !== 'qq' || !session.userId) return next();
    if (session.isDirect ? !allowed.has('*') && !allowed.has(session.userId)
      : !config.groupChat || !session.stripped?.appel) return next();
    if (session.event?.user?.isBot || session.userId === session.selfId) return next();
    const text = (session.stripped?.content ?? session.content ?? '').trim();
    const command = /^\/anime(?:\s+([\s\S]*))?$/i.exec(text);
    if (!command) return next();
    return drawAnime(session, logger, command[1], undefined, excludedTags, allowedRatings);
  }, true);

  ctx.inject(['chatgptBridge'], scope => {
    const bridge = scope.chatgptBridge;
    const accepts = session => session.platform === 'qq' && ctx.filter(session);
    const { natural, remember } = createGalleryIntents(bridge.sendCommandImage,
      new Set(excludedTags ?? defaultAnimeExcludedTags), allowedRatings, logger);
    scope.on('dispose', bridge.registerImageCommand({
      name: '/anime', argument: '标签、search 关键词或 --help', label: '随机二次元图',
      description: '按已启用的分级抽取 Danbooru 插画。聊天时用「图库」开头，例如「图库随机给我一张初音图」。用 /anime --help 查看图库命令。',
      buttonId: 'bridge_daily_anime', accepts, natural,
      run: (session, value) => drawAnime(session, logger, value, bridge.sendCommandImage, excludedTags, allowedRatings, remember),
    }));
  });
};
