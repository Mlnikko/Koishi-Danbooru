'use strict';
const { Command, Schema } = require('koishi');
const { ratingLabels, defaultRatings } = require('./gallery/policy.cjs');
const { maxImageBytes } = require('./gallery/client.cjs');
const { tagNamePattern, defaultExcludedTags } = require('./gallery/random.cjs');

// Keep the stored keys flat so existing koishi.yml files need no migration.
const Config = Schema.intersect([
  Schema.object({
    aliases: Schema.array(Schema.string().pattern(/^\/?[\p{L}\p{N}][\p{L}\p{M}\p{N}_-]*$/u).required()).default(['anime'])
      .description('主命令别名，如 anime 或抽图。以字母或数字开头，可包含下划线和连字符。自动支持斜杠前缀，清空后仅保留 danbooru。'),
    enableBrowse: Schema.boolean().default(true)
      .description('注册作品、榜单、画师、图集和 Wiki 等浏览子命令。关闭后仍可抽图和搜索标签。'),
    allowedUsers: Schema.array(Schema.string().pattern(/\S/).required()).default([])
      .description('允许私聊使用指令的用户 ID。留空或包含 * 时不限用户。'),
    groupChat: Schema.boolean().default(true)
      .description('允许在群聊中使用指令。私聊白名单不影响群聊。'),
  }).description('指令与权限'),
  Schema.object({
    ratings: Schema.array(Schema.union(Object.entries(ratingLabels).map(([rating, label]) =>
      Schema.const(rating).description(label))).required()).role('checkbox').default(defaultRatings)
      .description('允许展示的作品分级，适用于抽图、浏览和日榜。全部取消可暂停展示作品。'),
    excludedTags: Schema.array(Schema.string().pattern(tagNamePattern).required()).default(defaultExcludedTags)
      .description('填写要排除的正式标签名，省略开头的减号。自定义列表会替换默认值，清空后仍会排除 AI 生成或辅助作品。'),
  }).description('作品筛选'),
  Schema.object({
    imagePreference: Schema.union([
      Schema.const('sample').description('优先预览图'),
      Schema.const('original').description('优先原图'),
    ]).role('radio').default('sample').description('优先下载的图片版本。该版本不可用或超限时会尝试另一版本。'),
    maxImageSize: Schema.number().min(1).max(maxImageBytes).step(1).default(maxImageBytes)
      .description('单张图片的字节上限，最大 5,000,000 字节。可根据平台限制调低。'),
    showArtist: Schema.boolean().default(true).description('发图时在附带的说明中显示画师。'),
    showSource: Schema.boolean().default(true).description('发图时在附带的说明中显示 Pixiv 作品编号或 X 帖文编号。'),
    showRating: Schema.boolean().default(false).description('发图时在附带的说明中显示作品分级。'),
  }).description('图片与说明'),
  Schema.object({
    dailyPush: Schema.array(Schema.object({
      groupId: Schema.string().pattern(/^[a-z0-9_-]{1,128}$/i).required().description('目标 QQ 群的 openid（channelId）'),
      time: Schema.string().pattern(/^(?:[01]\d|2[0-3]):[0-5]\d$/).default('20:00').description('北京时间 HH:mm'),
      count: Schema.number().min(1).max(10).step(1).default(3).description('每天最多投放几张（1～10）'),
      botId: Schema.string().pattern(/\S/).description('机器人的 selfId。单机器人可留空。'),
    }).required()).default([]).role('table')
      .description('每天从最近已结束的 Danbooru 日榜前十选图发送。仅支持 QQ 适配器，每群一行，留空关闭。'),
    dataDir: Schema.string().pattern(/\S/).default('data/danbooru')
      .description('日榜投放记录目录，相对 Koishi 的 baseDir。'),
  }).description('QQ 群日榜').collapse(),
  Schema.object({
    requestTimeout: Schema.number().min(1_000).max(60_000).step(1).role('ms').default(15_000)
      .description('图库查询的最长等待时间，单位为毫秒（1,000～60,000）。'),
    maxConcurrency: Schema.number().min(1).max(16).step(1).default(4)
      .description('每个插件实例同时进行的图库请求数上限（1～16），包括图片下载。'),
  }).description('请求设置').collapse(),
]);

function resolveConfig(config = {}) {
  const { ratings, excludedTags, aliases, ...options } = Config(config);
  const names = aliases.map(name => Command.normalize(name.replace(/^\//, '')));
  return {
    ...options,
    aliases: [...new Set(names)].filter(name => name !== 'danbooru'),
    excluded: new Set(excludedTags.map(tag => tag.toLowerCase())),
    allowedRatings: Object.keys(ratingLabels).filter(rating => ratings.includes(rating)),
  };
}

module.exports = { Config, resolveConfig };
