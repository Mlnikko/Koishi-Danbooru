'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { Universal } = require('koishi');
const { fetchPopular, readArtwork, lastClosedChart } = require('./gallery.cjs');
const { writeAtomic } = require('./state.cjs');

const beijingDay = timestamp => new Date(timestamp + 8 * 3600000).toISOString().slice(0, 10);

async function withTimeout(promise) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('QQ 请求超时')), 60000);
    })]);
  } finally { clearTimeout(timer); }
}

function groupSession(ctx, row) {
  const targetBot = row.botId?.trim();
  const sessions = ctx.bots.filter(bot => bot.platform === 'qq' && (!targetBot || bot.selfId === targetBot))
    .map(bot => bot.session({ type: 'send', channel: { id: row.groupId, type: Universal.Channel.Type.TEXT }, guild: { id: row.groupId } }))
    .filter(session => ctx.filter(session));
  if (sessions.length > 1) throw Error('匹配到多个 QQ 机器人，请在该群的日榜配置中指定 botId');
  if (sessions[0]?.bot.status !== Universal.Status.ONLINE) throw Error('指定群没有匹配到已上线的 QQ 机器人');
  return sessions[0];
}

async function upload(session, image, id) {
  const { bot, channelId } = session;
  const name = 'danbooru-' + id + (image.mime === 'image/png' ? '.png' : '.jpg');
  let file;
  if (image.bytes.length > (bot.config?.uploadThreshold ?? 3000000)) {
    const encoder = new bot.constructor.MessageEncoder(bot, channelId, undefined, { session });
    encoder.session = session;
    file = await withTimeout(encoder.chunkedUpload(1, name, image.bytes, false));
  } else {
    file = await withTimeout(bot.internal.sendFileGuild(channelId, {
      file_type: 1, file_name: name, file_data: image.bytes.toString('base64'), srv_send_msg: false,
    }));
  }
  if (!file?.file_info) throw Error('QQ 未确认群图片上传');
  return { file_info: file.file_info };
}

function startDailyAnime(ctx, rows, root, excludedTags, logger, allowedRatings) {
  const active = new Set(), finished = new Map(), retryAt = new Map();
  let closed = false, ready = false;
  if (new Set(rows.map(row => row.groupId)).size !== rows.length) throw Error('每个 QQ 群只能配置一条日榜投放计划');

  async function deliver(row, day, chart, loadPosts) {
    const dir = path.join(root, 'anime-daily', row.groupId, day);
    const done = path.join(dir, 'done');
    if (fs.existsSync(done)) return true;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    // A slot is reserved before submitting a message, including across restarts.
    const used = new Set();
    const slots = fs.readdirSync(dir).filter(name => /^(?:[1-9]|10)\.json$/.test(name));
    for (const slot of slots) used.add(JSON.parse(fs.readFileSync(path.join(dir, slot), 'utf8')));
    if (slots.length >= row.count) {
      writeAtomic(done, String(slots.length));
      return true;
    }
    const session = groupSession(ctx, row);
    const posts = await loadPosts(chart);
    let count = slots.length, nextSlot = 1, imageError;
    const current = () => !closed && beijingDay(Date.now()) === day;
    for (const [index, post] of posts.entries()) {
      if (!current()) return false;
      if (used.has(post?.id)) continue;
      let image;
      try { image = await readArtwork(post, excludedTags, undefined, allowedRatings); }
      catch (err) {
        // An inaccessible CDN file must not prevent lower-ranked works from being delivered.
        if (err.cause?.status !== 403) imageError = err;
        continue;
      }
      if (!image || !current()) continue;
      const media = await upload(session, image, post.id);
      if (!current()) return false;
      while (slots.includes(nextSlot + '.json')) nextSlot++;
      const slot = path.join(dir, nextSlot + '.json');
      nextSlot++;
      try { writeAtomic(slot, JSON.stringify(post.id), { exclusive: true }); }
      catch (err) { if (err.code === 'EEXIST') return false; throw err; }
      const content = `Danbooru ${chart} 日榜第 ${index + 1} 名 · ${image.caption}`;
      try {
        const result = await withTimeout(session.bot.internal.sendMessage(row.groupId, { msg_type: 7, content, media }));
        if (!result?.id || result.audit_id || result.code) throw Object.assign(Error('QQ 未确认群消息'), { qqCode: result?.code });
      } catch (err) {
        const code = Number(err.qqCode || err.response?.data?.code);
        const status = err.response?.status;
        if (code > 0 && code !== 304023 && (!status || (status >= 400 && status < 500 && status !== 408))) {
          fs.unlinkSync(slot);
          throw Error(`QQ 拒绝发送第 ${index + 1} 名（错误码 ${code}），请检查目标群的主动消息权限`);
        }
        throw Error(`第 ${index + 1} 名未确认送达，已保留该投放名额以免重复推送`);
      }
      used.add(post.id);
      if (++count >= row.count) break;
    }
    if (!current()) return false;
    if (imageError && count < row.count) throw imageError;
    writeAtomic(done, String(count));
    logger.info(`群 ${row.groupId} 已处理 ${chart} 日榜，共使用 ${count}/${row.count} 个投放名额。`);
    return true;
  }

  async function tick() {
    const now = Date.now(), day = beijingDay(now);
    const charts = new Map();
    const loadPosts = date => {
      if (!charts.has(date)) charts.set(date, fetchPopular(date, 'day', 10));
      return charts.get(date);
    };
    await Promise.all(rows.map(async row => {
      const group = row.groupId;
      const scheduledAt = Date.parse(day + 'T' + row.time + ':00+08:00');
      if (closed || now < scheduledAt || active.has(group) || finished.get(group) === day || now < retryAt.get(group)) return;
      active.add(group);
      try {
        if (await deliver(row, day, lastClosedChart(scheduledAt), loadPosts)) finished.set(group, day);
      } catch (err) {
        retryAt.set(group, Date.now() + 5 * 60000);
        logger.warn(`群 ${group} 日榜投放：${err.message}`);
      } finally { active.delete(group); }
    }));
  }
  ctx.on('dispose', () => { closed = true; });
  ctx.on('bot-status-updated', bot => {
    if (closed || bot?.platform !== 'qq' || bot.status !== Universal.Status.ONLINE) return;
    for (const row of rows) {
      const targetBot = row.botId?.trim();
      if (!targetBot || targetBot === bot.selfId) retryAt.delete(row.groupId);
    }
    if (ready) return tick();
  });
  // On hot load Koishi installs the scope filter after the ready hook returns.
  ctx.on('ready', () => { ready = true; ctx.setTimeout(tick, 0); });
  ctx.setInterval(tick, 30000);
}

module.exports = { startDailyAnime };
