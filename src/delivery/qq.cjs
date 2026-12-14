'use strict';
const { Universal } = require('koishi');
const qqTimeoutMs = 60_000;

async function withTimeout(promise) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('QQ 请求超时')), qqTimeoutMs);
    })]);
  } finally { clearTimeout(timer); }
}

function matchesBot(bot, row) {
  const targetBot = row.botId?.trim();
  return bot.platform === 'qq' && (!targetBot || bot.selfId === targetBot);
}

function groupSession(ctx, row) {
  const sessions = ctx.bots.filter(bot => matchesBot(bot, row))
    .map(bot => bot.session({ type: 'send', channel: { id: row.groupId, type: Universal.Channel.Type.TEXT }, guild: { id: row.groupId } }))
    .filter(session => ctx.filter(session));
  if (sessions.length > 1) throw Error('匹配到多个 QQ 机器人，请在该群的日榜配置中指定 botId');
  if (sessions[0]?.bot.status !== Universal.Status.ONLINE) {
    throw Object.assign(Error('指定群没有匹配到已上线的 QQ 机器人'), { offline: true });
  }
  return sessions[0];
}

async function uploadQQ(session, image, id) {
  const { bot, channelId } = session;
  const name = 'danbooru-' + id + (image.mime === 'image/png' ? '.png' : '.jpg');
  let file;
  if (image.bytes.length > (bot.config?.uploadThreshold ?? 3_000_000)) {
    const Encoder = bot.constructor?.MessageEncoder;
    const encoder = typeof Encoder === 'function' ? new Encoder(bot, channelId, undefined, { session }) : undefined;
    if (typeof encoder?.chunkedUpload !== 'function') return;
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

const pendingAudit = data => data?.audit_id || data?.data?.message_audit?.audit_id;

const qqDeliverer = {
  targetLabel: 'QQ 群',
  unsupportedMedia: '需要分片上传，当前 QQ 适配器不支持',
  reservationMs: 2 * qqTimeoutMs,
  matchesBot,
  resolveTarget: groupSession,
  upload: uploadQQ,
  async send(session, groupId, content, media, rank) {
    try {
      const result = await withTimeout(session.bot.internal.sendMessage(groupId, { msg_type: 7, content, media }));
      if (!result?.id || pendingAudit(result) || result.code) throw Object.assign(Error('QQ 未确认群消息'), { result });
    } catch (err) {
      const data = err.result ?? err.response?.data;
      const code = Number(data?.code ?? err.qqCode);
      const status = err.response?.status;
      if (code > 0 && code !== 304023 && !pendingAudit(data) && (!status || (status >= 400 && status < 500 && status !== 408))) {
        throw Object.assign(Error(`QQ 拒绝发送第 ${rank} 名（错误码 ${code}），请检查目标群的主动消息权限`), { rejected: true });
      }
      throw Error(`第 ${rank} 名未确认送达，已保留该投放名额以免重复推送`);
    }
  },
};

module.exports = { qqDeliverer };
