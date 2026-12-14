'use strict';
const { h } = require('koishi');

function deliveryFailure(err, logger, label) {
  const code = Number(err.response?.data?.code);
  logger?.warn(`${label}发送失败：` + (Number.isSafeInteger(code) ? `错误码 ${code}` : err.message));
  return '图片发送未获确认，请稍后再试。';
}

async function deliverResult(session, logger, result, client) {
  if (client?.signal.aborted) return;
  if (typeof result === 'string') return h.escape(result);
  try {
    const ids = await session.send(h.image(result.bytes, result.mime));
    if (!ids?.length) throw Error('平台未确认图片发送');
    if (!client?.signal.aborted) return h.escape(result.caption);
  } catch (err) {
    if (!client?.signal.aborted) return deliveryFailure(err, logger, 'Danbooru 插画');
  }
}

module.exports = { deliverResult, deliveryFailure };
