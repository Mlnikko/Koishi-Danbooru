'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

function writeAtomic(file, value, { exclusive = false } = {}) {
  const temporary = file + '.' + randomUUID() + '.tmp';
  let descriptor;
  try {
    descriptor = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(descriptor, value);
    fs.closeSync(descriptor); descriptor = undefined;
    // A hard link publishes a fully written new file without replacing a
    // concurrent creator's token. Ordinary snapshots atomically replace it.
    if (exclusive) fs.linkSync(temporary, file);
    else fs.renameSync(temporary, file);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
    try { fs.unlinkSync(temporary); } catch {}
  }
}

// Numeric slots include legacy records, acknowledged messages and unknown receipts.
// A new scheduler waits while an older one can still receive a definitive rejection.
// If that sender crashed, its expired reservation counts as an unknown receipt.
function readDailySlot(file, now) {
  const raw = fs.readFileSync(file, 'utf8');
  const invalid = () => Error(`日榜投放记录文件损坏：${path.basename(file)}`);
  let record;
  try { record = JSON.parse(raw); } catch { throw invalid(); }
  if (Number.isSafeInteger(record) && record > 0) return record;
  if (!Number.isSafeInteger(record?.id) || record.id <= 0 || !Number.isSafeInteger(record.pendingUntil)) throw invalid();
  return now >= record.pendingUntil ? record.id : undefined;
}

function openDailyState(root, groupId, day, now = Date.now()) {
  const dir = path.join(root, 'daily', groupId, day);
  const done = path.join(dir, 'done');
  if (fs.existsSync(done)) return { status: 'done' };
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const slots = new Set(fs.readdirSync(dir).filter(name => /^(?:[1-9]|10)\.json$/.test(name)));
  const used = new Set();
  for (const slot of slots) {
    const id = readDailySlot(path.join(dir, slot), now);
    if (id === undefined) return { status: 'pending' };
    used.add(id);
  }

  function reserve(id, pendingUntil) {
    let index = 1;
    while (slots.has(index + '.json')) index++;
    const name = index + '.json';
    const file = path.join(dir, name);
    try { writeAtomic(file, JSON.stringify({ id, pendingUntil }), { exclusive: true }); }
    catch (err) { if (err.code === 'EEXIST') return; throw err; }
    return {
      release() { fs.unlinkSync(file); },
      commit() {
        writeAtomic(file, String(id));
        slots.add(name);
        used.add(id);
      },
    };
  }

  return {
    status: 'open',
    get count() { return slots.size; },
    has: id => used.has(id),
    reserve,
    finish: () => writeAtomic(done, String(slots.size)),
  };
}

const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
async function pruneOldDailyDirs(root, groupId, today, cutoff) {
  const groupDir = path.join(root, 'daily', groupId);
  let entries;
  try { entries = await fs.promises.readdir(groupDir, { withFileTypes: true }); }
  catch { return; }
  await Promise.all(entries
    .filter(entry => entry.isDirectory() && dayPattern.test(entry.name) && entry.name < cutoff && entry.name !== today)
    .map(entry => fs.promises.rm(path.join(groupDir, entry.name), { recursive: true, force: true }).catch(() => {})));
}

module.exports = { writeAtomic, readDailySlot, openDailyState, pruneOldDailyDirs };
