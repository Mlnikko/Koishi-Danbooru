'use strict';
const { Universal } = require('koishi');
const { readArtwork } = require('../gallery/media.cjs');
const { fetchPopular } = require('../gallery/client.cjs');
const { lastClosedChart } = require('../gallery/policy.cjs');
const { openDailyState, pruneOldDailyDirs } = require('./state.cjs');

const beijingOffsetMs = 8 * 3600_000;
const dayMs = 86_400_000;
const beijingDay = timestamp => new Date(timestamp + beijingOffsetMs).toISOString().slice(0, 10);
const beijingDayStart = timestamp => Math.floor((timestamp + beijingOffsetMs) / dayMs) * dayMs - beijingOffsetMs;
const parseTimeOffsetMs = time => {
  const [hours, minutes] = time.split(':').map(Number);
  return (hours * 60 + minutes) * 60_000;
};
const defaultRetentionDays = 14;
const baseRetryMs = 5 * 60_000;
const maxRejectRetryMs = 2 * 60 * 60_000;

/**
 * Daily delivery contract. Target and media values are opaque to the scheduler.
 * - resolveTarget(ctx, row) returns the destination. Set error.offline = true
 *   to wake on the next online event matching the optional matchesBot(bot, row).
 * - upload(target, image, id) must not send a message. Return undefined for an
 *   unsupported image, or throw to retry later without consuming a slot.
 * - send(target, groupId, content, media, rank) resolves on confirmation. Only
 *   a definitive rejection can set error.rejected = true and release the slot.
 *   All other errors count as unknown receipts. Bound the send timeout below
 *   reservationMs (default 2 minutes) so a reloaded instance can await settlement.
 */
function startScheduler(ctx, rows, root, excludedTags, logger, allowedRatings, options) {
  const { deliverer, retentionDays = defaultRetentionDays, cache, client } = options;
  if (new Set(rows.map(row => row.groupId)).size !== rows.length) {
    throw Error('每个 ' + (deliverer.targetLabel || '群') + '只能配置一条日榜投放计划');
  }
  if (!rows.length || allowedRatings?.length === 0) return;
  const active = new Set(), finished = new Map(), retries = new Map(), rejectStreak = new Map();
  const schedule = rows.map(row => ({ ...row, offsetMs: parseTimeOffsetMs(row.time) }));
  let closed = false, ready = false, lastPrunedDay = '';
  const isCurrent = day => !closed && beijingDay(Date.now()) === day;

  async function deliver(row, day, chart, loadPosts, loadImage) {
    const state = openDailyState(root, row.groupId, day);
    if (state.status === 'done') return true;
    if (state.status === 'pending') return false;
    if (state.count >= row.count) {
      state.finish();
      return true;
    }
    const target = await deliverer.resolveTarget(ctx, row);
    if (!isCurrent(day)) return false;
    const posts = await loadPosts(chart);
    let imageError;
    for (const [index, post] of posts.entries()) {
      if (!isCurrent(day)) return false;
      if (state.has(post?.id)) continue;
      let image;
      try { image = await loadImage(post); }
      catch (err) {
        // An inaccessible CDN file must not prevent lower-ranked works from being delivered.
        if ((err.status ?? err.cause?.status) !== 403) imageError = err;
        continue;
      }
      if (!image || !isCurrent(day)) continue;
      const media = await deliverer.upload(target, image, post.id);
      if (!isCurrent(day)) return false;
      const rank = index + 1;
      if (media == null) {
        const reason = deliverer.unsupportedMedia || '当前平台不支持此图片';
        logger.warn(`群 ${row.groupId} 日榜第 ${rank} 名已跳过，${reason}。`);
        continue;
      }
      const slot = state.reserve(post.id, Date.now() + (deliverer.reservationMs ?? 120_000));
      if (!slot) return false;
      const content = `Danbooru ${chart} 日榜第 ${rank} 名 · ${image.caption}`;
      let rejected = false;
      try {
        await deliverer.send(target, row.groupId, content, media, rank);
      } catch (err) {
        rejected = err.rejected === true;
        throw err;
      } finally {
        if (rejected) slot.release();
        else slot.commit();
      }
      if (state.count >= row.count) break;
    }
    if (!isCurrent(day)) return false;
    if (imageError && state.count < row.count) throw imageError;
    state.finish();
    logger.info(`群 ${row.groupId} 已处理 ${chart} 日榜，共使用 ${state.count}/${row.count} 个投放名额。`);
    return true;
  }

  async function tick() {
    if (closed) return;
    const now = Date.now(), day = beijingDay(now);
    if (day !== lastPrunedDay) {
      lastPrunedDay = day;
      retries.clear();
      rejectStreak.clear();
      if (retentionDays > 0) {
        const cutoff = beijingDay(now - retentionDays * dayMs);
        await Promise.all(schedule.map(row => pruneOldDailyDirs(root, row.groupId, day, cutoff)));
        if (!isCurrent(day)) return;
      }
    }
    const dayStart = beijingDayStart(now);
    const due = schedule.filter(row => {
      const group = row.groupId;
      return now >= dayStart + row.offsetMs && !active.has(group)
        && finished.get(group) !== day && !(now < retries.get(group)?.at);
    });
    if (!due.length) return;
    const charts = new Map();
    const images = new Map();
    const loadPosts = date => {
      if (!charts.has(date)) charts.set(date, fetchPopular(date, 'day', 10, 1, { cache, client }));
      return charts.get(date);
    };
    // Groups reading the same list share entries. Separate charts may give the
    // same post different tags, ratings or URLs, so never reuse a decision by id.
    const loadImage = post => {
      if (!images.has(post)) images.set(post, readArtwork(post, excludedTags, { allowedRatings, client }));
      return images.get(post);
    };
    await Promise.all(due.map(async row => {
      const group = row.groupId;
      const scheduledAt = dayStart + row.offsetMs;
      active.add(group);
      try {
        const done = await deliver(row, day, lastClosedChart(scheduledAt), loadPosts, loadImage);
        if (done && isCurrent(day)) {
          finished.set(group, day);
          rejectStreak.delete(group);
          retries.delete(group);
        }
      } catch (err) {
        if (closed && err.name === 'AbortError') return;
        logger.warn(`群 ${group} 日榜投放：${err.message}`);
        // A late receipt still settles its own slot, but retries belong to today's schedule.
        if (!isCurrent(day)) return;
        let backoff = baseRetryMs;
        if (err.rejected === true) {
          const streak = (rejectStreak.get(group) || 0) + 1;
          rejectStreak.set(group, streak);
          backoff = Math.min(maxRejectRetryMs, baseRetryMs * (3 ** (streak - 1)));
        }
        retries.set(group, { at: Date.now() + backoff, offline: err.offline });
      } finally { active.delete(group); }
    }));
  }
  ctx.on('dispose', () => { closed = true; });
  ctx.on('bot-status-updated', bot => {
    if (closed || bot?.status !== Universal.Status.ONLINE) return;
    let matched = false;
    for (const row of rows) {
      if (deliverer.matchesBot && !deliverer.matchesBot(bot, row)) continue;
      matched = true;
      if (retries.get(row.groupId)?.offline) retries.delete(row.groupId);
    }
    if (ready && matched) return tick();
  });
  // On hot load Koishi installs the scope filter after the ready hook returns.
  ctx.on('ready', () => { ready = true; ctx.setTimeout(tick, 0); });
  ctx.setInterval(tick, 30_000);
}

module.exports = { startScheduler };
