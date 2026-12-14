'use strict';
const { h } = require('koishi');

function commandName(session) {
  // Koishi stores the matched prefix escaped. Replies escape the entire message later.
  const matched = session?.stripped?.prefix;
  if (matched) return h.unescape(matched) + 'danbooru';

  // A mention or private message can invoke a command without matching a prefix.
  const configured = session?.resolve?.(session.app?.koishi?.config.prefix);
  const prefix = Array.isArray(configured) ? configured.find(Boolean) : configured;
  if (prefix) return prefix + 'danbooru';

  const commands = session?.app?.$commander;
  return commands && commands.get('/danbooru', session)?.name !== 'danbooru' ? 'danbooru' : '/danbooru';
}

module.exports = { commandName };
