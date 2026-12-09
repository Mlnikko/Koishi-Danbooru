'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { Universal } = require('koishi');
const { fetchPopular, readArtwork, lastClosedChart } = require('./gallery.cjs');
const { writeAtomic } = require('./state.cjs');

const beijingOffsetMs = 8 * 3600_000;
const dayMs = 86_400_000;
const beijingDay = timestamp => new Date(timestamp + beijingOffsetMs).toISOString().slice(0, 10);
const beijingDayStart = timestamp => Math.floor((timestamp + beijingOffsetMs) / dayMs) * dayMs - beijingOffsetMs;
const parseTimeOffsetMs = time => {
  const [hours, minutes] = time.split(':').map(Number);
  return (hours * 60 + minutes) * 60_000;
};
const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
const defaultRetentionDays = 14;
const baseRetryMs = 5 * 60_000;
const maxRejectRetryMs = 2 * 60 * 60_000;

async function withTimeout(promise) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('QQ 请求超时')), 60_000);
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

async function uploadQQ(session, image, id) {
  const { bot, channelId } = session;
  const name = 'danbooru-' + id + (image.mime === 'image/png' ? '.png' : '.jpg');
  let file;
  if (image.bytes.length > (bot.config?.uploadThreshold ?? 3_000_000)) {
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

// Pluggable delivery transport so non-QQ platforms can be added cleanly later.
const qqDeliverer = {
  resolveTarget: groupSession,
  upload: uploadQQ,
  async send(session, groupId, content, media, rank) {
    try {
      const result = await withTimeout(session.bot.internal.sendMessage(groupId, { msg_type: 7, content, media }));
      if (!result?.id || result.audit_id || result.code) throw Object.assign(Error('QQ 未确认群消息'), { qqCode: result?.code });
    } catch (err) {
      const code = Number(err.qqCode || err.response?.data?.code);
      const status = err.response?.status;
      if (code > 0 && code !== 304023 && (!status || (status >= 400 && status < 500 && status !== 408))) {
        throw Object.assign(Error(`QQ 拒绝发送第 ${rank} 名（错误码 ${code}），请检查目标群的主动消息权限`), { rejected: true });
      }
      throw Error(`第 ${rank} 名未确认送达，已保留该投放名额以免重复推送`);
    }
  },
};

async function pruneOldDailyDirs(root, groupId, today, now, retentionDays = defaultRetentionDays) {
  if (!(retentionDays > 0)) return;
  const cutoff = beijingDay(now - retentionDays * dayMs);
  const groupDir = path.join(root, 'daily', groupId);
  let entries;
  try { entries = await fs.promises.readdir(groupDir, { withFileTypes: true }); }
  catch { return; }
  await Promise.all(entries
    .filter(entry => entry.isDirectory() && dayPattern.test(entry.name) && entry.name < cutoff && entry.name !== today)
    .map(entry => fs.promises.rm(path.join(groupDir, entry.name), { recursive: true, force: true }).catch(() => {})));
}

function startDailyPush(ctx, rows, root, excludedTags, logger, allowedRatings, options = {}) {
  if (new Set(rows.map(row => row.groupId)).size !== rows.length) throw Error('每个 QQ 群只能配置一条日榜投放计划');
  if (!rows.length || allowedRatings?.length === 0) return;
  const { deliverer = qqDeliverer, retentionDays = defaultRetentionDays, cache } = options;
  const active = new Set(), finished = new Map(), retryAt = new Map(), rejectStreak = new Map();
  const schedule = rows.map(row => ({ ...row, offsetMs: parseTimeOffsetMs(row.time) }));
  let closed = false, ready = false, lastPrunedDay = '';

  async function deliver(row, day, chart, loadPosts, loadImage) {
    const dir = path.join(root, 'daily', row.groupId, day);
    const done = path.join(dir, 'done');
    if (fs.existsSync(done)) return true;
    // A slot is reserved before submitting a message, including across restarts.
    const used = new Set();
    const slots = fs.existsSync(dir)
      ? fs.readdirSync(dir).filter(name => /^(?:[1-9]|10)\.json$/.test(name))
      : [];
    const usedSlots = new Set(slots);
    for (const slot of slots) {
      try { used.add(JSON.parse(fs.readFileSync(path.join(dir, slot), 'utf8'))); }
      catch { throw Error(`日榜投放记录文件损坏：${slot}`); }
    }
    if (slots.length >= row.count) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeAtomic(done, String(slots.length));
      return true;
    }
    const target = deliverer.resolveTarget(ctx, row);
    const posts = await loadPosts(chart);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    let count = slots.length, nextSlot = 1, imageError;
    const current = () => !closed && beijingDay(Date.now()) === day;
    for (const [index, post] of posts.entries()) {
      if (!current()) return false;
      if (used.has(post?.id)) continue;
      let image;
      try { image = await loadImage(post); }
      catch (err) {
        // An inaccessible CDN file must not prevent lower-ranked works from being delivered.
        if (err.cause?.status !== 403) imageError = err;
        continue;
      }
      if (!image || !current()) continue;
      const media = await deliverer.upload(target, image, post.id);
      if (!current()) return false;
      while (usedSlots.has(nextSlot + '.json')) nextSlot++;
      const slotName = nextSlot + '.json';
      const slot = path.join(dir, slotName);
      usedSlots.add(slotName);
      nextSlot++;
      try { writeAtomic(slot, JSON.stringify(post.id), { exclusive: true }); }
      catch (err) { if (err.code === 'EEXIST') return false; throw err; }
      const content = `Danbooru ${chart} 日榜第 ${index + 1} 名 · ${image.caption}`;
      try {
        await deliverer.send(target, row.groupId, content, media, index + 1);
      } catch (err) {
        if (err.rejected) {
          try { fs.unlinkSync(slot); } catch {}
        }
        throw err;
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
    if (day !== lastPrunedDay) {
      lastPrunedDay = day;
      for (const row of schedule) rejectStreak.delete(row.groupId);
      await Promise.all(schedule.map(row => pruneOldDailyDirs(root, row.groupId, day, now, retentionDays)));
    }
    const dayStart = beijingDayStart(now);
    const due = schedule.filter(row => {
      const group = row.groupId;
      return !closed && now >= dayStart + row.offsetMs && !active.has(group)
        && finished.get(group) !== day && !(now < retryAt.get(group));
    });
    if (!due.length) return;
    const charts = new Map();
    const images = new Map();
    const loadPosts = date => {
      if (!charts.has(date)) charts.set(date, fetchPopular(date, 'day', 10, 1, { cache }));
      return charts.get(date);
    };
    // Deduplicate identical top-10 artwork downloads across groups within one tick.
    const loadImage = post => {
      const key = post?.id;
      if (!Number.isSafeInteger(key)) return readArtwork(post, excludedTags, { allowedRatings });
      if (!images.has(key)) images.set(key, readArtwork(post, excludedTags, { allowedRatings }));
      return images.get(key);
    };
    await Promise.all(due.map(async row => {
      const group = row.groupId;
      const scheduledAt = dayStart + row.offsetMs;
      active.add(group);
      try {
        if (await deliver(row, day, lastClosedChart(scheduledAt), loadPosts, loadImage)) {
          finished.set(group, day);
          rejectStreak.delete(group);
          retryAt.delete(group);
        }
      } catch (err) {
        let backoff = baseRetryMs;
        if (err.rejected) {
          const streak = (rejectStreak.get(group) || 0) + 1;
          rejectStreak.set(group, streak);
          backoff = Math.min(maxRejectRetryMs, baseRetryMs * (3 ** (streak - 1)));
        }
        retryAt.set(group, Date.now() + backoff);
        logger.warn(`群 ${group} 日榜投放：${err.message}`);
      } finally { active.delete(group); }
    }));
  }
  ctx.on('dispose', () => { closed = true; });
  ctx.on('bot-status-updated', bot => {
    if (closed || bot?.platform !== 'qq' || bot.status !== Universal.Status.ONLINE) return;
    for (const row of rows) {
      const targetBot = row.botId?.trim();
      if (!targetBot || targetBot === bot.selfId) {
        retryAt.delete(row.groupId);
        rejectStreak.delete(row.groupId);
      }
    }
    if (ready) return tick();
  });
  // On hot load Koishi installs the scope filter after the ready hook returns.
  ctx.on('ready', () => { ready = true; ctx.setTimeout(tick, 0); });
  ctx.setInterval(tick, 30_000);
}

module.exports = { startDailyPush, qqDeliverer };
