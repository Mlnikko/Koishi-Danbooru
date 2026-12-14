'use strict';

const messages = {
  NOT_FOUND: '作品不存在或匿名不可见。',
  FILTERED: '作品已被当前设置过滤。',
  RATE_LIMITED: '图库查询过于频繁，请稍后再试。',
  TIMEOUT: '图库请求超时，请稍后再试。',
  INVALID_RESPONSE: '图库未返回有效数据，请稍后再试。',
  MEDIA_UNAVAILABLE: '这张作品没有可发送的 JPEG 或 PNG。',
  FORBIDDEN: '图库拒绝了这次匿名查询（HTTP 403）。',
  INVALID_QUERY: '图库无法处理这些查询条件，请检查标签、页码或搜索语法。',
  NETWORK_ERROR: '二次元图库暂时不可用，请稍后再抽。',
};

class DanbooruError extends Error {
  constructor(code, message = messages[code], { cause, status = cause?.status } = {}) {
    super(message, { cause });
    this.name = 'DanbooruError';
    this.code = code;
    this.status = status;
  }
}

function errorCode(status, cause) {
  if (status === 429) return 'RATE_LIMITED';
  if (status === 403) return 'FORBIDDEN';
  if (status === 404 || status === 410) return 'NOT_FOUND';
  if (status === 400 || status === 422) return 'INVALID_QUERY';
  if (status === 408 || status === 504 || cause?.name === 'TimeoutError' || cause?.code === 'ETIMEDOUT') return 'TIMEOUT';
  if (cause instanceof SyntaxError) return 'INVALID_RESPONSE';
  return 'NETWORK_ERROR';
}

function requestError(host, cause) {
  if (cause instanceof DanbooruError) return cause;
  const code = errorCode(cause?.status, cause);
  const detail = cause?.cause?.code || cause?.cause?.message || cause?.message || '网络请求失败';
  const message = code === 'NETWORK_ERROR' ? host + ' ' + String(detail).replace(/\s+/g, ' ').slice(0, 140) : messages[code];
  return new DanbooruError(code, message, { cause });
}

// Keep raw network diagnostics out of chat, including for legacy wrapped HTTP errors.
function formatError(err, allowSyntax = false) {
  const code = err instanceof DanbooruError ? err.code : errorCode(err?.status ?? err?.cause?.status, err);
  if (code === 'INVALID_QUERY' && !allowSyntax) return messages.NETWORK_ERROR;
  return Object.hasOwn(messages, code) ? messages[code] : messages.NETWORK_ERROR;
}

module.exports = { DanbooruError, formatError, queryFailure: formatError, requestError };
