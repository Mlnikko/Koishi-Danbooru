'use strict';
const { crc32 } = require('node:zlib');
const { share } = require('./cache.cjs');
const { request, retryable, defaultDeadline, maxImageBytes } = require('./client.cjs');
const { DanbooruError } = require('./errors.cjs');
const { allowedArtwork, defaultRatings, originalCredit } = require('./policy.cjs');

const mediaUrl = /^https:\/\/cdn\.donmai\.us\/(?:original|sample)\/[\w/-]+\.(?:jpe?g|png)$/i;
const pngHeader = Buffer.from('89504e470d0a1a0a', 'hex');

function validSize(width, height) {
  return width > 0 && height > 0 && width <= 32_768 && height <= 32_768 && width * height <= 100_000_000;
}

// Older Node 20 builds lack zlib.crc32. Use the same PNG checksum on all supported versions.
const crcTable = crc32 ? null : Uint32Array.from({ length: 256 }, (_, n) => {
  for (let bit = 0; bit < 8; bit++) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0);
  return n;
});

function checksum(bytes) {
  if (crc32) return crc32(bytes);
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}

// Validate container boundaries without inflating or decoding untrusted pixel data.
function validPng(bytes) {
  let data = false;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    const end = offset + 8 + length;
    if (end + 4 > bytes.length || bytes.readUInt32BE(end) !== checksum(bytes.subarray(offset + 4, end))) return false;
    const type = bytes.toString('latin1', offset + 4, offset + 8);
    if (offset === 8) {
      if (type !== 'IHDR' || length !== 13 || !validSize(bytes.readUInt32BE(16), bytes.readUInt32BE(20))) return false;
      const depths = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
      if (!depths[bytes[25]]?.includes(bytes[24]) || bytes[26] || bytes[27] || bytes[28] > 1) return false;
    } else if (type === 'IHDR') return false;
    else if (type === 'IDAT' && length) data = true;
    else if (type === 'IEND') return data && length === 0 && end + 4 === bytes.length;
    offset = end + 4;
  }
  return false;
}

function validJpeg(bytes) {
  let offset = 2, components = 0, scanning = false, data = false;
  while (offset < bytes.length) {
    if (scanning) {
      const marker = bytes.indexOf(0xff, offset);
      if (marker < 0) return false;
      if (marker > offset) data = true;
      offset = marker;
    }
    if (bytes[offset++] !== 0xff) return false;
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    // Entropy-coded scans can contain stuffed FF bytes and restart markers.
    if (scanning && (marker === 0 || (marker >= 0xd0 && marker <= 0xd7))) {
      if (marker === 0) data = true;
      continue;
    }
    if (scanning && !data) return false;
    if (marker === 0xd9) return data && offset === bytes.length;
    if (marker < 0xc0 || (marker >= 0xd0 && marker <= 0xd8) || offset + 2 > bytes.length) return false;
    scanning = false;
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length) return false;
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (components || length < 11 || !validSize(bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3))) return false;
      components = bytes[offset + 7];
      if (components > 4 || length !== 8 + 3 * components) return false;
    } else if (marker === 0xda) {
      const count = bytes[offset + 2];
      if (!count || count > components || length !== 6 + 2 * count) return false;
      scanning = true;
      data = false;
    }
    offset += length;
  }
  return false;
}

async function readImage(response, limit) {
  const declared = Number(response.headers.get('content-length'));
  if (declared > limit || limit < 32) {
    await response.body?.cancel();
    return;
  }
  if (!response.body) return;
  // Bound retained memory even if the stream consists of many tiny chunks.
  let bytes = Buffer.alloc(Math.min(limit, 64 * 1024));
  let size = 0, mime;
  for await (const chunk of response.body) {
    const next = size + chunk.length;
    if (next > limit) return;
    if (next > bytes.length) {
      const larger = Buffer.alloc(Math.min(limit, Math.max(next, bytes.length * 2)));
      bytes.copy(larger, 0, 0, size);
      bytes = larger;
    }
    bytes.set(chunk, size);
    size = next;
    if (!mime && size >= 8) {
      if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) mime = 'image/jpeg';
      else if (bytes.subarray(0, 8).equals(pngHeader)) mime = 'image/png';
      else return;
    }
  }
  if (!mime || (declared && !response.headers.has('content-encoding') && declared !== size)) return;
  bytes = bytes.subarray(0, size);
  if (mime === 'image/png' ? validPng(bytes) : validJpeg(bytes)) return { bytes, mime };
}

function caption(art, client) {
  const artist = typeof art.tag_string_artist === 'string'
    ? art.tag_string_artist.replace(/[_<>@\p{Cc}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) : '';
  return [
    client?.showArtist !== false && artist && '画师 ' + artist,
    client?.showSource !== false && originalCredit(art),
    'Danbooru 图号 ' + art.id,
    client?.showRating && '分级 ' + art.rating.toUpperCase(),
  ].filter(Boolean).join(' · ');
}

async function readArtwork(art, excludedTags, options = {}, legacyRatings = defaultRatings) {
  const { client, allowedRatings = legacyRatings, strict } = options ?? {};
  client?.signal.throwIfAborted();
  if (!allowedArtwork(art, excludedTags, allowedRatings)) {
    if (strict) throw new DanbooruError(art == null ? 'NOT_FOUND' : 'FILTERED');
    return;
  }
  // Callers may reuse the post object while the download or its fallback is in flight.
  const id = art.id;
  const description = caption(art, client);
  const limit = client?.maxImageSize ?? maxImageBytes;
  const urls = [art.large_file_url, art.file_url].filter(url => {
    if (typeof url !== 'string' || !mediaUrl.test(url)) return false;
    return !(url === art.file_url && Number.isFinite(art.file_size) && art.file_size > limit);
  });
  if (client?.imagePreference === 'original') urls.reverse();
  const end = defaultDeadline(client);
  const requested = typeof options === 'number' ? options : options?.deadline ?? end;
  const deadline = client ? Math.min(requested, end) : requested;
  let firstError;
  for (const url of new Set(urls)) {
    try {
      // Only the transfer is shared. Policy, caption and mutable bytes belong to the caller.
      const image = await share(client?.mediaRequests, id + ' ' + url, deadline, end, (until, abandoned) =>
        request(url, until, response => readImage(response, limit), 'image/*', {
          client, abandoned, allowMissing: true, attemptTimeoutMs: client?.timeoutMs ?? 15_000,
        }));
      client?.signal.throwIfAborted();
      if (image) {
        const bytes = Buffer.alloc(image.bytes.length);
        image.bytes.copy(bytes);
        return { bytes, mime: image.mime, id, caption: description };
      }
    } catch (err) {
      if (url === urls.at(-1) || !retryable(err.cause) || performance.now() >= deadline) throw err;
      firstError = err;
    }
  }
  if (firstError) throw firstError;
  if (strict) throw new DanbooruError('MEDIA_UNAVAILABLE');
}

module.exports = { readArtwork };
