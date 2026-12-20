/**
 * migrate — 车间台账迁 v:2：归属键从 sessions[] 换成 scope。
 * 幂等：跑过写 .migrated-scope 标记；动手前整目录备份到 backups/scope-<ts>/。
 *
 * 规则（Devin 台账）：
 *  - 每个非 merged 车间写 scope = proj:<工作目录>；sessions[] 只留真 slug（血缘）
 *  - 同一 scope 撞多个车间 → 最近更新者胜，败者标 merged 并入胜者
 *    （matters/tips/index/records 里 loser 的 workspaceId 全部改挂胜者）
 *  - 假 sessionId 清账：真身可考的换真 slug（saibo_kanban → mammoth-teacher）；
 *    失考的改写 'proj:<工作目录>'（"该项目下所记，具体会话失考"）
 *  - transcripts/、devin-seq.json 同样按归属归并
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readWorkspaces, appendWorkspace } from './workspaces.js';
import { sessionProject, sessionExists } from './host-session.mjs';

const LF = String.fromCharCode(10);
const MARK = '.migrated-scope';

/**
 * 假 id → legacy 档：`legacy--<原id>`。不冒充真会话（seq 空间独立、
 * 指针照样解得开），也不混进 sessions[] 归属——它只是"这段历史是谁记的"标签。
 * 项目目录兜底表：假 id 在 sessions.db 里查无此人，归属从登记映射来。
 */
const DIR_OF_LEGACY = {
  'saibo_kanban': 'C:\\app\\dev\\saibo_kanban',
  'crossborder-selection': 'C:\\app\\dev\\monorepo',
  'monorepo-security101': 'C:\\app\\dev\\monorepo'
};

/** 血缘/指针里的会话 id 体面化：真的留着，假的进 legacy 档。 */
function legitId(sid) {
  if (!sid) return '';
  if (String(sid).startsWith('legacy--')) return sid;   // 幂等：已体面化不再套壳
  return sessionExists(sid) ? sid : `legacy--${sid}`;
}

function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(l => l.trim())
    .map(l => { try { return JSON.parse(l); } catch { return null; } });
}
function writeJsonl(file, rows) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, rows.map(r => JSON.stringify(r)).join(LF) + (rows.length ? LF : ''), 'utf8');
  fs.renameSync(tmp, file);
}
function backup(dataDir) {
  const to = path.join(dataDir, 'backups', 'scope-' + new Date().toISOString().replace(/[:.]/g, '-'));
  fs.mkdirSync(to, { recursive: true });
  for (const name of fs.readdirSync(dataDir)) {
    const src = path.join(dataDir, name);
    try { if (fs.statSync(src).isFile()) fs.copyFileSync(src, path.join(to, name)); } catch { /* 最好努力 */ }
  }
  const tr = path.join(dataDir, 'transcripts');
  if (fs.existsSync(tr)) {
    fs.mkdirSync(path.join(to, 'transcripts'), { recursive: true });
    for (const f of fs.readdirSync(tr)) fs.copyFileSync(path.join(tr, f), path.join(to, 'transcripts', f));
  }
  return to;
}

export function migrateScope(dataDir) {
  const mark = path.join(dataDir, MARK);
  try { if (fs.existsSync(mark)) return null; } catch { /* 继续 */ }
  const list = readWorkspaces(dataDir);
  if (!list.length) { try { fs.writeFileSync(mark, 'empty'); } catch { /* 最好努力 */ } return null; }
  backup(dataDir);
  const now = new Date().toISOString();

  // ① 每个车间算出 scope；sessions[] 是归属——假 id 直接删（血缘标签走 legacy--，不占归属位）
  const scoped = list.map(ws => {
    const real = (ws.sessions || []).filter(s => sessionExists(s));
    const dir = (ws.sessions || []).map(s => sessionProject(s) || DIR_OF_LEGACY[s]).find(Boolean)
      || (ws.sessions || []).map(s => sessionExists(s) ? os.homedir() : '').find(Boolean) || '';
    return { ws, scope: dir ? `proj:${dir}` : `sess:${(ws.sessions || [])[0] || ''}`, sessions: real };
  });

  // ② 同 scope 的车间并一：最近更新者胜
  const byScope = new Map();
  for (const e of scoped) if (e.scope && e.ws.state !== 'merged') {
    const prev = byScope.get(e.scope);
    if (!prev || String(e.ws.updatedAt) > String(prev.ws.updatedAt)) byScope.set(e.scope, e);
  }
  const winners = new Set([...byScope.values()].map(e => e.ws.id));
  const remap = new Map();   // loserId -> winnerId
  for (const e of scoped) {
    if (e.ws.state === 'merged' || winners.has(e.ws.id)) continue;
    const winner = byScope.get(e.scope);
    if (winner) remap.set(e.ws.id, winner.ws.id);
  }

  // ③ workspaces.jsonl：胜者写 v:2 + scope + 净 sessions；败者写 merged
  for (const e of scoped) {
    if (e.ws.state === 'merged') continue;
    if (remap.has(e.ws.id)) {
      appendWorkspace(dataDir, { ...e.ws, v: 2, state: 'merged',
        mergedInto: remap.get(e.ws.id), updatedAt: now, rev: (e.ws.rev || 1) + 1 });
    } else {
      appendWorkspace(dataDir, { ...e.ws, v: 2, scope: e.scope,
        sessions: e.sessions, updatedAt: now, rev: (e.ws.rev || 1) + 1 });
    }
  }
  // merged 老车间也补上 scope 字段（血缘留档）
  for (const e of scoped) if (e.ws.state === 'merged' && !e.ws.scope) {
    appendWorkspace(dataDir, { ...e.ws, v: 2, scope: e.scope, sessions: e.sessions, updatedAt: now, rev: (e.ws.rev || 1) + 1 });
  }

  // ④ 依附账改挂：matters/packs 追加修订行；index/records/tips 按指针重写或追加
  const rewired = rec => ({ ...rec, workspaceId: remap.get(rec.workspaceId) || rec.workspaceId });
  for (const name of ['matters.jsonl', 'packs.jsonl']) {
    const file = path.join(dataDir, name);
    const latest = new Map();
    for (const rec of readJsonl(file)) if (rec && rec.id) latest.set(rec.id, rec);
    for (const rec of latest.values()) {
      if (remap.has(rec.workspaceId)) {
        fs.appendFileSync(file, JSON.stringify({ ...rewired(rec), updatedAt: now, rev: (rec.rev || 1) + 1 }) + LF);
      }
    }
  }
  // index.jsonl：指针行重写——workspaceId 改挂胜者，假 sessionId 体面化
  const idxFile = path.join(dataDir, 'index.jsonl');
  const idxRows = readJsonl(idxFile).map(rec => rec && {
    ...rec,
    workspaceId: remap.get(rec.workspaceId) || rec.workspaceId,
    sessionId: legitId(rec.sessionId) || rec.sessionId
  }).filter(Boolean);
  if (idxRows.length) writeJsonl(idxFile, idxRows);
  // tips.jsonl：改挂胜者的贴士追加修订行；假 sessionId 体面化
  const tipsFile = path.join(dataDir, 'tips.jsonl');
  const latestTips = new Map();
  for (const rec of readJsonl(tipsFile)) if (rec && rec.id) latestTips.set(rec.id, rec);
  for (const tip of latestTips.values()) {
    const from = tip.source && tip.source.sessionId;
    const fix = { workspaceId: remap.get(tip.workspaceId) || tip.workspaceId };
    const src = legitId(from);
    if (fix.workspaceId !== tip.workspaceId || (src && src !== from)) {
      fs.appendFileSync(tipsFile, JSON.stringify({
        ...tip, ...fix,
        source: { ...(tip.source || {}), ...(src ? { sessionId: src } : {}) },
        updatedAt: now, rev: (tip.rev || 1) + 1
      }) + LF);
    }
  }
  // records.jsonl：卡片的 source.ref 指着 loser 的，追加修订行改挂胜者
  const recFile = path.join(dataDir, 'records.jsonl');
  const latestRec = new Map();
  for (const rec of readJsonl(recFile)) {
    const it = rec && rec.item;
    if (it && it.id) latestRec.set(it.id, rec);
  }
  for (const rec of latestRec.values()) {
    const src = rec.item.source;
    if (src && remap.has(src.ref)) {
      fs.appendFileSync(recFile, JSON.stringify({
        ...rec, item: { ...rec.item, source: { ...src, ref: remap.get(src.ref) } },
        time: now, rev: (rec.item.rev || 1) + 1
      }) + LF);
    }
  }

  // ⑤ transcripts：假 id 文件改名 legacy 档，行里 sessionId 同步——seq 空间各自独立不撞
  const trDir = path.join(dataDir, 'transcripts');
  if (fs.existsSync(trDir)) {
    for (const f of fs.readdirSync(trDir)) {
      const sid = f.replace(/\.jsonl$/, '');
      if (!sid || sessionExists(sid) || f.endsWith('.migrated')) continue;
      const to = `${legitId(sid)}.jsonl`;
      const rows = fs.readFileSync(path.join(trDir, f), 'utf8').split(/\r?\n/).filter(Boolean)
        .map(l => { try { const r = JSON.parse(l); return { ...r, sessionId: legitId(sid) }; } catch { return null; } })
        .filter(Boolean);
      if (rows.length) writeJsonl(path.join(trDir, to), rows);
      fs.renameSync(path.join(trDir, f), path.join(trDir, f + '.migrated'));
    }
  }

  // ⑥ devin-seq.json：假 id 计数并进 legacy 档
  const seqFile = path.join(dataDir, 'devin-seq.json');
  try {
    const all = JSON.parse(fs.readFileSync(seqFile, 'utf8'));
    const next = {};
    for (const [sid, n] of Object.entries(all)) {
      const to = legitId(sid) || sid;
      next[to] = Math.max(next[to] || 0, Number(n) || 0);
    }
    fs.writeFileSync(seqFile, JSON.stringify(next), 'utf8');
  } catch { /* 没有就算了 */ }

  try { fs.writeFileSync(mark, JSON.stringify({ at: now, merged: Object.fromEntries(remap) })); } catch { /* 最好努力 */ }
  return { merged: Object.fromEntries(remap), scoped: scoped.map(e => ({ id: e.ws.id, scope: e.scope })) };
}
