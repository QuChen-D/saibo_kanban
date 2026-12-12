/**
 * 挂接台账：「这段原文归这个目」的指针行。
 *
 * 贴士死了指针不死——事稿里每句话能顺着这里回原始轮次；
 * 拆目、重修、重切也都不必再请模型判断归属。
 * seq↔目 多对多：同一段原文可以被几个目各指一遍。
 * append-only，只有收纳成功的目才落行——失败的目贴士还活着，下包重收。
 */
import fs from 'node:fs';
import path from 'node:path';

const LF = String.fromCharCode(10);
const FILE = 'index.jsonl';

function linksFile(dataDir) {
  return path.join(dataDir, FILE);
}

export function readLinks(dataDir) {
  let raw = '';
  try { raw = fs.readFileSync(linksFile(dataDir), 'utf8'); } catch { return []; }
  const out = [];
  for (const line of raw.split(LF)) {
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line);
      if (rec && rec.matterId) out.push(rec);
    } catch { /* 坏行跳过 */ }
  }
  return out;
}

/**
 * 落一批挂接行。一行 = 一条贴士的指针：
 * { matterId, workspaceId, pack, sessionId, seqLo, seqHi, tipId }
 */
export function appendLinks(dataDir, rows) {
  const list = (Array.isArray(rows) ? rows : []).filter(row => row && row.matterId && row.sessionId);
  if (!list.length) return 0;
  fs.mkdirSync(dataDir, { recursive: true });
  const now = new Date().toISOString();
  const lines = list.map(row => JSON.stringify({
    v: 1,
    matterId: String(row.matterId),
    workspaceId: String(row.workspaceId || ''),
    pack: String(row.pack || ''),
    sessionId: String(row.sessionId),
    seqLo: Number.isFinite(Number(row.seqLo)) ? Number(row.seqLo) : null,
    seqHi: Number.isFinite(Number(row.seqHi)) ? Number(row.seqHi) : null,
    tipId: String(row.tipId || ''),
    tipTitle: String(row.tipTitle || ''),
    time: row.time || now
  }) + LF).join('');
  fs.appendFileSync(linksFile(dataDir), lines, 'utf8');
  return list.length;
}

/** 这个目的全部挂接行。 */
export function linksOfMatter(rows, matterId) {
  return (Array.isArray(rows) ? rows : []).filter(row => row.matterId === matterId);
}

/** 挂接改签：并目时把指向 dropId 的挂接行改指 keepId。整文件重写，append-only 的指针层。 */
export function retagLinks(dataDir, dropId, keepId) {
  const all = readLinks(dataDir);
  let touched = 0;
  for (const row of all) {
    if (row.matterId === dropId) { row.matterId = keepId; touched += 1; }
  }
  if (!touched) return 0;
  const tmp = linksFile(dataDir) + '.tmp';
  fs.writeFileSync(tmp, all.map(rec => JSON.stringify(rec) + LF).join(''), 'utf8');
  fs.renameSync(tmp, linksFile(dataDir));
  return touched;
}
