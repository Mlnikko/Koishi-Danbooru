'use strict';
const { h } = require('koishi');
const { defaultRatings } = require('../gallery/policy.cjs');
const { queryFailure, DanbooruError } = require('../gallery/errors.cjs');
const { tagNamePattern, defaultExcludedTags, selectRandom, suggestTags } = require('../gallery/random.cjs');
const { deliverResult } = require('../delivery/koishi.cjs');
const { browseCommands, runBrowseCommand } = require('./browse.cjs');

function commandName(session) {
  return (session?.stripped?.prefix || '/') + 'danbooru';
}

function resolveExcluded(options = {}) {
  if (options.excluded instanceof Set) return options.excluded;
  return new Set([...(options.excludedTags ?? defaultExcludedTags)].map(tag => tag.toLowerCase()));
}

async function searchTags(keyword, excluded = new Set(), { cache, client, enableBrowse = true, root = '/danbooru' } = {}) {
  try {
    const tags = await suggestTags(keyword, excluded, { cache, client, reserved: enableBrowse ? browseCommands : undefined });
    if (!tags.length) return '没有找到匹配的标签，可以试试其他名称或英文拼写。';
    return ['发送任一命令即可按标签抽图', ...tags.map(tag => root + ' ' + tag)].join('\n');
  } catch (err) {
    if (err instanceof DanbooruError && err.code === 'INVALID_QUERY' && !err.status) {
      return '请在 search 后输入关键词，例如 ' + root + ' search 初音。';
    }
    throw err;
  }
}

async function randomArtwork(tags, excludedTags, allowedRatings, client, root = '/danbooru') {
  try {
    return await selectRandom(tags, excludedTags, allowedRatings, client, true);
  } catch (err) {
    if (err instanceof DanbooruError && !err.status) {
      if (err.code === 'INVALID_QUERY') {
        return '最多填写两个 Danbooru 标签，用空格分隔。在标签前加 - 可排除，例如 ' + root
          + ' hatsune_miku -snow。可用 ' + root + ' search 初音 查标签。';
      }
      if (['NOT_FOUND', 'FILTERED', 'MEDIA_UNAVAILABLE'].includes(err.code)) return err.message;
    }
    throw err;
  }
}

function drawOnlyHelp(allowedRatings, root) {
  return [
    'Danbooru 抽图命令',
    '当前作品分级 ' + (allowedRatings.join('、').toUpperCase() || '全部关闭'),
    root + ' [标签]  随机抽图（最多两个标签，加 - 可排除）',
    root + ' search 关键词  查找可用标签',
  ].join('\n');
}

async function runQuery(logger, client, allowSyntax, fn) {
  try {
    return await fn();
  } catch (err) {
    if (client?.signal.aborted) return;
    logger?.warn('Danbooru 图库查询失败：' + err.message);
    return queryFailure(err, allowSyntax);
  }
}

async function handleSearch(session, logger, keyword = '', options = {}) {
  const excluded = resolveExcluded(options);
  return runQuery(logger, options.client, false, async () => {
    return h.escape(await searchTags(keyword, excluded, { ...options, root: commandName(session) }));
  });
}

async function handleBrowse(session, logger, subcommand, rawArgs = '', options = {}) {
  const { allowedRatings = defaultRatings, enableBrowse = true, client } = options;
  const root = commandName(session);
  const key = String(subcommand || '').trim().toLowerCase();
  if (!enableBrowse) {
    return h.escape(key === 'help' ? drawOnlyHelp(allowedRatings, root) : '图库浏览功能未启用。');
  }
  const excluded = resolveExcluded(options);
  const result = await runQuery(logger, client, true, () =>
    runBrowseCommand(key, rawArgs.trim(), excluded, allowedRatings, { ...options, root }));
  return deliverResult(session, logger, result, client);
}

async function handleDraw(session, logger, value = '', options = {}) {
  const { allowedRatings = defaultRatings, client } = options;
  const input = value.trim();
  if (/^help(?:\s|$)/i.test(input)) return handleBrowse(session, logger, 'help', '', options);
  const excluded = resolveExcluded(options);
  const tags = input ? input.split(/\s+/) : [];
  const result = await runQuery(logger, client, false, () => randomArtwork(tags, excluded, allowedRatings, client, commandName(session)));
  return deliverResult(session, logger, result, client);
}

module.exports = {
  handleDraw, handleSearch, handleBrowse, searchTags, randomArtwork, tagNamePattern, defaultExcludedTags,
};
