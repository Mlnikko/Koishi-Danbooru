'use strict';
const path = require('node:path');
const { Schema } = require('koishi');
const { drawAnime, tagNamePattern, defaultAnimeExcludedTags } = require('./anime.cjs');
const { startDailyAnime } = require('./daily-anime.cjs');

exports.name = 'danbooru';
exports.inject = { optional: ['chatgptBridge'] };
exports.Config = Schema.object({
  allowedUsers: Schema.array(Schema.string().pattern(/\S/)).default([])
    .description('独立运行时允许私聊抽图的 QQ openid。* 表示所有用户。'),
  groupChat: Schema.boolean().default(false).description('独立运行时允许群成员 @ 机器人抽图。'),
  dataDir: Schema.string().pattern(/\S/).description('日榜投放记录目录，默认 data/danbooru。'),
  enableAnime: Schema.boolean().default(true).description('启用 /anime 随机抽图、搜标签和按标签抽图。连接主桥时也显示「随机二次元图」按钮。'),
  animeExcludedTags: Schema.array(Schema.string().pattern(tagNamePattern)).default(defaultAnimeExcludedTags)
    .description('所有随机二次元抽图共用的排除列表。每项填写一个正式标签名，省略减号。自定义列表会替换默认值，设为 [] 可清空。'),
  animeDailyPush: Schema.array(Schema.object({
    groupId: Schema.string().pattern(/^[a-z0-9_-]{1,128}$/i).required().description('目标 QQ 群的 openid（channelId）'),
    time: Schema.string().pattern(/^(?:[01]\d|2[0-3]):[0-5]\d$/).default('20:00').description('每日投放时间，北京时间 HH:mm'),
    count: Schema.number().min(1).max(10).step(1).default(3).description('每天最多投放几张（1～10）'),
    botId: Schema.string().description('发送机器人的 selfId。单机器人可留空。'),
  })).default([]).role('table').description('每天向指定 QQ 群投放最近已结束的 Danbooru 日榜前十插画。每群一行，空表关闭。'),
});

exports.apply = (ctx, config = {}) => {
  const base = ctx.baseDir || process.cwd();
  const logger = ctx.logger('danbooru');
  const allowed = new Set((config.allowedUsers || []).map(id => id.trim()));
  const excludedTags = config.animeExcludedTags?.map(tag => tag.toLowerCase());
  if (config.enableAnime !== false && config.animeDailyPush?.length) {
    startDailyAnime(ctx, config.animeDailyPush, path.resolve(base, config.dataDir || 'data/danbooru'),
      new Set(excludedTags ?? defaultAnimeExcludedTags), logger);
  }
  ctx.middleware((session, next) => {
    if (config.enableAnime === false || ctx.chatgptBridge || session.platform !== 'qq' || !session.userId) return next();
    if (session.isDirect ? !allowed.has('*') && !allowed.has(session.userId)
      : !config.groupChat || !session.stripped?.appel) return next();
    if (session.event?.user?.isBot || session.userId === session.selfId) return next();
    const text = (session.stripped?.content ?? session.content ?? '').trim();
    const command = /^\/anime(?:\s+([\s\S]*))?$/i.exec(text);
    if (!command) return next();
    return drawAnime(session, logger, command[1], undefined, excludedTags);
  }, true);

  ctx.inject(['chatgptBridge'], scope => {
    const bridge = scope.chatgptBridge;
    const accepts = session => session.platform === 'qq' && ctx.filter(session);
    if (config.enableAnime !== false) {
      scope.on('dispose', bridge.registerImageCommand({
        name: '/anime', argument: '标签或 search 关键词', label: '随机二次元图',
        description: '随机抽一张 Danbooru G、S、Q 级插画，最多两个标签，可用 -标签 排除，用 /anime search 初音 查标签',
        buttonId: 'bridge_daily_anime', accepts,
        run: (session, value) => drawAnime(session, logger, value, bridge.sendCommandImage, excludedTags),
      }));
    }
  });
};
