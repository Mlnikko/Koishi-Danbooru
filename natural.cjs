'use strict';
const { h } = require('koishi');
const { randomArtwork, tagNamePattern } = require('./anime.cjs');
const {
  brief, queryFailure, deliveryFailure, allowedArtwork, readArtwork, getJson, fetchPopular, lastClosedChart, originalCredit,
} = require('./gallery.cjs');

const random = 'danbooru.random', ranking = 'danbooru.ranking', source = 'danbooru.source';
const explicitId = /(?:图号\s*[#＃]?|danbooru\s*[#＃]|danbooru\.donmai\.us\/posts\/)\s*([1-9]\d*)/i;
const fields = (value, names) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === names.length && names.every(k => Object.hasOwn(value, k));
const group = s => [s.selfId || s.bot?.selfId, Boolean(s.isDirect), s.channelId];
const owner = s => JSON.stringify([...group(s), s.userId]);

function createGalleryIntents(sendImage, excluded, ratings, logger) {
  // A QQ image receipt identifies a specific post even after more pictures arrive.
  const cache = new Map();
  function save(key, value) {
    cache.delete(key);
    cache.set(key, { value, expires: Date.now() + 15 * 60000 });
    if (cache.size > 4096) cache.delete(cache.keys().next().value);
  }
  function read(key) {
    const entry = cache.get(key);
    if (entry?.expires > Date.now()) return entry.value;
    cache.delete(key);
  }
  function remember(session, id, receipt, tags) {
    save(owner(session), { id, tags });
    const messageId = Array.isArray(receipt) ? receipt[0] : receipt;
    if (typeof messageId === 'string') save(JSON.stringify(['image', ...group(session), messageId]), id);
  }
  function postId(text, session) {
    const explicit = text.match(explicitId);
    if (explicit) return Number(explicit[1]);
    const quote = session.quote || session.event?.message?.quote || session.elements?.find(e => e.type === 'quote');
    if (!quote) return read(owner(session))?.id;
    const id = read(JSON.stringify(['image', ...group(session), quote.id || quote.attrs?.id]));
    if (id) return id;
    // Adapter may provide a quote of the separate credit message, rather than the image.
    const bot = session.selfId || session.bot?.selfId;
    if (!bot || (quote.user?.id || quote.author?.id) !== bot) return;
    const content = quote.content || (quote.elements || []).filter(e => e.type === 'text').map(e => e.attrs?.content).join(' ');
    const ids = [...content.matchAll(/Danbooru 图号 (\d+)/g)];
    if (ids.length === 1) return Number(ids[0][1]);
  }
  const actions = {
    [random]: {
      description: '从图库找一张已有插画。include 和 exclude 都是正式英文标签数组，合计最多两个。例：初音未来 hatsune_miku，下雪 snow。超出限制请澄清。',
      validate(d) {
        if (!fields(d, ['action', 'include', 'exclude']) || !Array.isArray(d.include) || !Array.isArray(d.exclude)) return false;
        const tags = [...d.include, ...d.exclude];
        return tags.length <= 2 && tags.every(t => typeof t === 'string' && tagNamePattern.test(t))
          && new Set(tags.map(t => t.toLowerCase())).size === tags.length;
      },
      async run(session, d, _, check) {
        const tags = [...new Set([...d.include, ...d.exclude.map(t => '-' + t)].map(t => t.toLowerCase()))];
        let art;
        try {
          art = await randomArtwork(tags, excluded, ratings);
        } catch (err) {
          logger?.warn('Danbooru 图库查询失败：' + err.message);
          return queryFailure(err);
        }
        if (typeof art === 'string') return art;
        check();
        try {
          const receipt = await sendImage(session, art.bytes, art.mime);
          remember(session, art.id, receipt, tags);
          return h.escape(art.caption);
        } catch (err) {
          return deliveryFailure(err, logger, '随机二次元图');
        }
      },
    },
    [ranking]: {
      description: '查看最近已结束的插画评分日榜。count 是 1～10 的整数，默认 3。display 是 images（发图）或 list（只看排名）。其他日期、周期或榜种请澄清。',
      validate: d => fields(d, ['action', 'count', 'display']) && Number.isInteger(d.count) && d.count >= 1
        && d.count <= 10 && ['images', 'list'].includes(d.display),
      async run(session, d, _, check) {
        if (!ratings.length) return '当前未启用任何作品分级，已暂停展示作品。';
        const date = lastClosedChart(Date.now());
        const deadline = performance.now() + 30000;
        let posts;
        try {
          posts = await fetchPopular(date, 'day', d.count, 1, deadline);
        } catch (err) {
          logger?.warn('Danbooru 日榜查询失败：' + err.message);
          return queryFailure(err);
        }
        const lines = [];
        let sent = 0, deliveryIssue;
        for (const [i, post] of posts.entries()) {
          if (!allowedArtwork(post, excluded, ratings)) continue;
          let line = '第 ' + (i + 1) + ' 名 · Danbooru 图号 ' + post.id;
          // QQ allows five passive replies. Reserve the final one for the ranked credits.
          if (d.display === 'images' && sent < 4) {
            let art;
            try { art = await readArtwork(post, excluded, deadline, ratings); }
            catch { /* Keep the rank and post ID when its CDN file is unavailable. */ }
            if (art) {
              check();
              try {
                const receipt = await sendImage(session, art.bytes, art.mime);
                remember(session, art.id, receipt);
              } catch (err) {
                const code = Number(err.response?.data?.code);
                logger?.warn(`日榜第 ${i + 1} 名发送失败：` + (Number.isSafeInteger(code) ? `QQ 错误码 ${code}` : err.message));
                deliveryIssue = 'QQ 未确认第 ' + (i + 1) + ' 名的图片送达。';
                break;
              }
              sent++;
              line = '第 ' + (i + 1) + ' 名 · ' + art.caption;
            }
          }
          lines.push(line);
        }
        if (sent > 1) cache.delete(owner(session));
        const title = date + ' 评分日榜前 ' + d.count;
        if (deliveryIssue) lines.push(deliveryIssue);
        else if (!lines.length) return title + ' 没有符合当前设置的作品。';
        else if (d.display === 'images' && sent < lines.length) lines.push('本次已发 ' + sent + ' 张图片，其余作品列出图号。');
        return h.escape([title, ...lines].join('\n'));
      },
    },
    [source]: {
      description: '查一张图库作品的画师和出处，无额外字段。作品由用户提供的图号、引用或最近一次抽图确定。',
      validate: d => fields(d, ['action']),
      async run(session, _, text = '') {
        if (!ratings.length) return '当前未启用任何作品分级，已暂停展示作品。';
        const id = postId(text, session);
        if (!Number.isSafeInteger(id) || id <= 0) return '请引用机器人发的图片并说「图库 这张是谁画的？」，或发「图库 查图号 12345 的出处」，把数字换成作品图号。';
        let post;
        try {
          post = await getJson('/posts/' + id + '.json', {}, undefined, true);
        } catch (err) {
          logger?.warn('Danbooru 作品出处查询失败：' + err.message);
          return queryFailure(err);
        }
        if (post?.id !== id || !allowedArtwork(post, excluded, ratings)) return '作品不存在、匿名不可见或已被过滤。';
        const artist = brief(post.tag_string_artist);
        return h.escape(['Danbooru 图号 ' + id, artist ? '画师 ' + artist : '图库未标注画师',
          originalCredit(post), brief(post.source, 350)].filter(Boolean).join(' · '));
      },
    },
  };
  function match(text, session) {
    const prefix = /^\s*图库\s*[:：]?\s*/.exec(text);
    if (!prefix) return;
    const request = text.slice(prefix[0].length).trimEnd();
    if (!request) return { action: 'clarify' };
    if (/^(?:能不能|能|可以|帮我)?换个风格[吗吧？?。]*$/.test(request) && read(owner(session))) return { action: 'clarify' };
    if (/^(?:再来|再发|换|再换)(?:一|1)?张[吧呗呀啊！!。]*$/.test(request)) {
      const previous = read(owner(session));
      if (!previous?.tags) return { action: 'clarify' };
      return { action: random, include: previous.tags.filter(t => !t.startsWith('-')),
        exclude: previous.tags.filter(t => t.startsWith('-')).map(t => t.slice(1)) };
    }
    if (/^(?:请|麻烦)?(?:给我|帮我)?(?:来|发|抽|找)(?:一|1)?张(?:随机)?(?:二次元图|动漫图|插画)[吧呗呀啊！!。]*$/.test(request))
      return { action: random, include: [], exclude: [] };
    if (/^(?:请问)?(?:这[张幅](?:图|插画|画)?(?:的|是)?)?(?:谁画的|画师是谁|作者是谁|求出处|查来源)[呀啊呢吗？?。！!]*$/.test(request))
      return { action: source };
    return true;
  }
  return { remember, natural: { actions, match, clarify: '可以说「图库 随机给我一张初音图」「图库 看最近一期日榜前三」，或引用图片说「图库 这张是谁画的？」。找图最多可指定两个标签。' } };
}
module.exports = { createGalleryIntents };
