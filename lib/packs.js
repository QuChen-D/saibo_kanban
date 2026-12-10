/**
 * 包账：一次收纳干了什么的摘要行——监工台「最近一包」的数据源。
 * 一包一行 append-only：{pack, workspaceId, merged, revised, splits, failed,
 * destroyed, kept, cards, time}
 */
import fs from 'node:fs';
import path from 'node:path';

const LF = String.fromCharCode(10);
const FILE = 'packs.jsonl';

function packsFile(dataDir) {
  return path.join(dataDir, FILE);
}

export function readPacks(dataDir) {
  let raw = '';
  try { raw = fs.readFileSync(packsFile(dataDir), 'utf8'); } catch { return []; }
  const out = [];
  for (const line of raw.split(LF)) {
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line);
      if (rec && rec.pack) out.push(rec);
    } catch { /* 坏行跳过 */ }
  }
  return out;
}

/** 收纳收尾时落一行摘要。 */
export function appendPack(dataDir, entry) {
  const record = {
    v: 1,
    pack: String(entry && entry.pack || ''),
    workspaceId: String(entry && entry.workspaceId || ''),
    merged: Array.isArray(entry && entry.merged) ? entry.merged : [],
    revised: Array.isArray(entry && entry.revised) ? entry.revised : [],
    splits: Array.isArray(entry && entry.splits) ? entry.splits : [],
    failed: Array.isArray(entry && entry.failed) ? entry.failed : [],
    destroyed: Number(entry && entry.destroyed) || 0,
    kept: Number(entry && entry.kept) || 0,
    cards: entry && entry.cards ? entry.cards : {},
    time: (entry && entry.time) || new Date().toISOString()
  };
  if (!record.pack) return null;
  fs.mkdirSync(dataDir, { recursive: true });
  fs.appendFileSync(packsFile(dataDir), JSON.stringify(record) + LF, 'utf8');
  return record;
}

/** 这个工作区最近一包，没有就是 null。 */
export function lastPackOf(rows, workspaceId) {
  const mine = (Array.isArray(rows) ? rows : []).filter(row => row.workspaceId === workspaceId);
  if (!mine.length) return null;
  return mine[mine.length - 1];
}
