/**
 * 事目台账：这个工作区里「有哪几件事」的活目录。
 *
 * 贴士出生就贴签，签指的是这里的行号（eN）。新目在收贴士的那一刻当场发号——
 * 目表是活表，下一轮贴签就要看到它，不然同一个新事会被开成两个目。
 * append-only：目可以并（并目时改写签），行不删。
 */
import fs from 'node:fs';
import path from 'node:path';

const LF = String.fromCharCode(10);

function mattersFile(dataDir) {
  return path.join(dataDir, 'matters.jsonl');
}

export function readMatters(dataDir) {
  let raw = '';
  try { raw = fs.readFileSync(mattersFile(dataDir), 'utf8'); } catch { return []; }
  // append-only：同一目后写的盖前写的——并目标记（mergedInto）就靠这个落盘。
  // 目号是按工作区各自发的，去重键必须是 工作区|目号，否则两个区的 e1 会互相盖掉。
  const byId = new Map();
  for (const line of raw.split(LF)) {
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line);
      if (!rec || !rec.id) continue;
      const key = String(rec.workspaceId || '') + '|' + rec.id;
      byId.set(key, { ...(byId.get(key) || {}), ...rec });
    } catch { /* 坏行跳过 */ }
  }
  return [...byId.values()];
}

/** 这个工作区的目表，按发号顺序排。已并掉的目不出现——死活看它还收不收料。 */
export function mattersOfWorkspace(rows, workspaceId) {
  return (Array.isArray(rows) ? rows : [])
    .filter(row => row.workspaceId === workspaceId && !row.mergedInto)
    .sort((a, b) => matterNo(a.id) - matterNo(b.id));
}

/** 跟着 mergedInto 链找到最终目号：贴士挂在被并的旧目上时，归到并进去的那个。 */
export function resolveMatterId(rows, matterId) {
  let id = matterId;
  for (let hop = 0; hop < 10 && id; hop += 1) {
    const row = (Array.isArray(rows) ? rows : []).find(r => r.id === id && r.mergedInto);
    if (!row) break;
    id = row.mergedInto;
  }
  return id;
}

/** 并目落盘：给被并的目追加一行 mergedInto 标记，原行不动。 */
export function markMatterMerged(dataDir, rows, dropId, keepId) {
  const drop = (Array.isArray(rows) ? rows : []).find(r => r.id === dropId);
  if (!drop) return null;
  const record = {
    v: 1,
    id: drop.id,
    workspaceId: drop.workspaceId,
    title: drop.title,
    mergedInto: keepId,
    rev: (drop.rev || 1) + 1,
    time: new Date().toISOString(),
    by: 'merge'
  };
  fs.mkdirSync(dataDir, { recursive: true });
  fs.appendFileSync(mattersFile(dataDir), JSON.stringify(record) + LF, 'utf8');
  return record;
}

function matterNo(id) {
  const match = /^e(\d+)$/i.exec(String(id || ''));
  return match ? Number(match[1]) : 0;
}

/** 下一个目号：eN 按工作区从头发号。 */
export function nextMatterId(rows, workspaceId) {
  const mine = mattersOfWorkspace(rows, workspaceId);
  let max = 0;
  for (const row of mine) max = Math.max(max, matterNo(row.id));
  return 'e' + (max + 1);
}

/** 目名撞没撞：标题去空白后相同 → 返回已有的目号，没撞返回空。 */
export function matterByTitle(rows, workspaceId, title) {
  const want = String(title || '').replace(/\s+/g, '').toLowerCase();
  if (!want) return null;
  for (const row of mattersOfWorkspace(rows, workspaceId)) {
    const have = String(row.title || '').replace(/\s+/g, '').toLowerCase();
    if (have === want) return row.id;
  }
  return null;
}

/**
 * 跨工作区关联：双方台账各落一行 related（双向可查，拆的时候两行都改）。
 * related = [{ws, matter}]，整列重写——指针行覆盖式更新，跟 mergedInto 一个路子。
 */
export function linkMatters(dataDir, a, b) {
  if (!a || !b || !a.id || !b.id) return false;
  if (a.id === b.id && a.workspaceId === b.workspaceId) return false;
  const stamp = { ws: b.workspaceId, matter: b.id };
  const stampBack = { ws: a.workspaceId, matter: a.id };
  const relatedOf = (row, target) => {
    const list = Array.isArray(row.related) ? row.related.slice() : [];
    if (!list.some(r => r.ws === target.ws && r.matter === target.matter)) list.push(target);
    return list;
  };
  const now = new Date().toISOString();
  fs.mkdirSync(dataDir, { recursive: true });
  for (const [row, target] of [[a, stamp], [b, stampBack]]) {
    fs.appendFileSync(mattersFile(dataDir), JSON.stringify({
      v: 1, id: row.id, workspaceId: row.workspaceId, title: row.title,
      related: relatedOf(row, target), rev: (row.rev || 1) + 1, time: now, by: 'link'
    }) + LF, 'utf8');
  }
  return true;
}

/** 摘掉关联：两边各自的 related 里去掉对方。 */
export function unlinkMatters(dataDir, a, b) {
  if (!a || !b || !a.id || !b.id) return false;
  const without = (row, target) => (Array.isArray(row.related) ? row.related : [])
    .filter(r => !(r.ws === target.workspaceId && r.matter === target.id));
  const now = new Date().toISOString();
  fs.mkdirSync(dataDir, { recursive: true });
  for (const [row, target] of [[a, b], [b, a]]) {
    fs.appendFileSync(mattersFile(dataDir), JSON.stringify({
      v: 1, id: row.id, workspaceId: row.workspaceId, title: row.title,
      related: without(row, target), rev: (row.rev || 1) + 1, time: now, by: 'link'
    }) + LF, 'utf8');
  }
  return true;
}

/** 当场发号：新目落台账，返回它的目号。 */
export function appendMatter(dataDir, entry) {
  const title = String(entry && entry.title || '').trim();
  if (!title) return null;
  const rows = readMatters(dataDir);
  const workspaceId = String(entry.workspaceId || '');
  const record = {
    v: 1,
    id: entry.id || nextMatterId(rows, workspaceId),
    workspaceId,
    title: title.slice(0, 80),
    time: entry.time || new Date().toISOString(),
    tipId: String(entry.tipId || ''),
    by: entry.by || 'tips'
  };
  fs.mkdirSync(dataDir, { recursive: true });
  fs.appendFileSync(mattersFile(dataDir), JSON.stringify(record) + LF, 'utf8');
  return record;
}
