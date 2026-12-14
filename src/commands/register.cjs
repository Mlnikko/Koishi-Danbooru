'use strict';
const { Argv, h } = require('koishi');
const { handleDraw, handleSearch, handleBrowse } = require('./draw.cjs');
const { browseCommands } = require('./browse.cjs');
const { commandName } = require('./prefix.cjs');

function parseTagOptions(cmd, paged) {
  const parse = cmd.parse;
  function parseTags(input, terminator) {
    const argv = typeof input === 'string' ? Argv.parse(input, terminator) : input;
    let pageSeen = false, invalidPage = false;
    for (const token of argv.tokens || []) {
      if (token.quoted) continue;
      // Koishi otherwise reads -highres and -pink_hair as grouped short options.
      if (/^-[^-\s=][^\s=]/.test(token.content)) token.quoted = true;
      if (paged && /^(?:-p|--page)(?:=|$)/.test(token.content)) {
        // Koishi keeps the last value and treats "--page= 2" as "--page 2".
        invalidPage = pageSeen || token.content.endsWith('=');
        pageSeen = true;
      }
    }
    const result = parse.call(this, argv);
    if (invalidPage) result.options.page = '';
    return result;
  }
  cmd.parse = parseTags;
  return () => { if (cmd.parse === parseTags) cmd.parse = parse; };
}

function registerCommands(ctx, logger, options) {
  const { allowedUsers, groupChat, aliases, enableBrowse, client } = options;
  // Koishi may reuse an existing command (even through an alias) and attach
  // it to our command tree, which would remove it again on plugin disposal.
  const required = ['danbooru', 'danbooru.search'];
  if (enableBrowse) for (const key of browseCommands.keys()) required.push('danbooru.' + key);
  const conflict = required.find(name => ctx.$commander?.get(name));
  if (conflict) {
    logger.warn('指令名 ' + conflict + ' 已被占用，跳过图库指令注册。服务与日榜仍按配置运行。');
    return;
  }
  const allowed = new Set(allowedUsers.map(id => id.trim()).filter(Boolean));
  const allowAllDirect = !allowed.size || allowed.has('*');
  const permitted = session => {
    if (!session?.userId || session.event?.user?.isBot || session.userId === session.selfId) return false;
    return session.isDirect ? (allowAllDirect || allowed.has(session.userId)) : groupChat;
  };
  const scope = ctx.intersect ? ctx.intersect(permitted) : ctx;
  const guardAction = fn => async (argv, ...args) => {
    if (!permitted(argv.session) || client.signal.aborted) return;
    const reply = await fn(argv, args.join(' '));
    if (!client.signal.aborted) return reply;
  };

  // Leave the root argument list empty so Koishi resolves "danbooru posts" and
  // "danbooru.posts" identically. Unmatched arguments are draw tags.
  const commandConfig = { strictOptions: true, captureQuote: false };
  const root = scope.command?.('danbooru', 'Danbooru 随机抽图与图库浏览', commandConfig);
  if (!root) return;

  // Koishi resolves dotted subcommands through the root alias.
  function addAliases(...names) {
    const taken = names.find(name => ctx.$commander.get(name));
    if (taken) logger.warn('指令名 ' + taken + ' 已被占用，跳过别名 ' + names.join('、'));
    else root.alias(...names);
  }
  addAliases('/danbooru');
  for (const alias of aliases) addAliases(alias, '/' + alias);
  root.usage(session => {
    const name = h.escape(commandName(session));
    return `随机抽取 Danbooru 插画。示例：${name} hatsune_miku -snow、${name} search 初音`
      + (enableBrowse ? `、${name} posts scenery --page 2` : '');
  });
  root.action(guardAction((argv, tags) => handleDraw(argv.session, logger, tags, options)));
  ctx.effect(() => parseTagOptions(root));

  const searchCmd = root.subcommand('.search [...keyword]', '按关键词查找可用标签', commandConfig)
    .action(guardAction((argv, keyword) => handleSearch(argv.session, logger, keyword, options)));
  ctx.effect(() => parseTagOptions(searchCmd));

  if (!enableBrowse) return;
  for (const spec of browseCommands.values()) {
    const sub = root.subcommand('.' + spec.name + ' [...query]', spec.description, commandConfig);
    if (spec.paged) sub.option('page', '-p, --page <page:string> 指定页码（1–1000）');
    ctx.effect(() => parseTagOptions(sub, spec.paged));
    sub.action(guardAction((argv, query) => handleBrowse(argv.session, logger, spec.name, query, {
      ...options,
      // Only Koishi's authorized options may set the page in a chat command.
      page: argv.options.page ?? 1,
    })));
  }
}

module.exports = { registerCommands };
