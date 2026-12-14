'use strict';
const { queryFailure, DanbooruError } = require('../gallery/errors.cjs');
const { tagNamePattern, defaultExcludedTags, selectRandom, suggestTags } = require('../gallery/random.cjs');
const { deliverResult } = require('../delivery/koishi.cjs');
const { browseCommands, runBrowseCommand } = require('./browse.cjs');
const { commandName } = require('./prefix.cjs');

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

async function reply(session, logger, options, query, allowSyntax = false) {
  const { client } = options;
  try {
    const result = await query(resolveExcluded(options), commandName(session));
    return deliverResult(session, logger, result, client);
  } catch (err) {
    if (client?.signal.aborted) return;
    logger?.warn('Danbooru 图库查询失败：' + err.message);
    return queryFailure(err, allowSyntax);
  }
}

function handleSearch(session, logger, keyword = '', options = {}) {
  return reply(session, logger, options, (excluded, root) => searchTags(keyword, excluded, { ...options, root }));
}

function handleBrowse(session, logger, subcommand, rawArgs = '', options = {}) {
  return reply(session, logger, options, (excluded, root) =>
    runBrowseCommand(subcommand, rawArgs, excluded, options.allowedRatings, { ...options, root }), true);
}

function handleDraw(session, logger, value = '', options = {}) {
  const input = value.trim();
  if (/^help(?:\s|$)/i.test(input)) return handleBrowse(session, logger, 'help', '', options);
  const tags = input ? input.split(/\s+/) : [];
  return reply(session, logger, options, (excluded, root) =>
    randomArtwork(tags, excluded, options.allowedRatings, options.client, root));
}

module.exports = {
  handleDraw, handleSearch, handleBrowse, searchTags, randomArtwork, tagNamePattern, defaultExcludedTags,
};
