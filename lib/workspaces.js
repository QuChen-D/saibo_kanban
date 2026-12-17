/**
 * 工作区台账：一个归属键（scope）一个工作区，第一条 board_focus 就落一条草稿。
 * 只追加，读取时按 id 取最后一条——和看板条目一个路子。
 *
 * scope 是全局模型、宿主给值：Devin 会话归项目（proj:<working_directory>，
 * 没项目落家目录）；DSH 的会话自带归属（sess:<uuid>）；认不到的会话归它本身。
 * sessions[] 只记血缘（哪些会话碰过这个车间），不再是键。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sessionProject, sessionExists } from './host-session.mjs';
import { fingerprintOfText } from './fingerprint.js';

const LEDGER = 'workspaces.jsonl';

function ledgerPath(dataDir) {
  return path.join(dataDir, LEDGER);
}

export function readWorkspaces(dataDir) {
  const file = ledgerPath(dataDir);
  if (!fs.existsSync(file)) return [];
  const byId = new Map();
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line);
      if (!entry || !entry.id) continue;
      byId.set(entry.id, { ...(byId.get(entry.id) || {}), ...entry });
    } catch { /* 坏行跳过 */ }
  }
  return [...byId.values()].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

/**
 * 会话 → 归属键：Devin 会话有工作目录归 `proj:<cwd>`，真会话没项目落
 * `proj:<家目录>`（没项目也是一个项目）；sessions.db 认不到的归 `sess:<id>`
 * ——DSH 的 uuid 会话天然走这条，它的会话本身就是归属。
 */
export function scopeOfSession(sessionId) {
  if (!sessionId) return '';
  const dir = sessionProject(sessionId);
  if (dir) return `proj:${dir}`;
  if (sessionExists(sessionId)) return `proj:${os.homedir()}`;
  return `sess:${sessionId}`;
}

/** 归属键 → 工作区：一个 scope 一个车间。 */
export function workspaceForScope(dataDir, scope) {
  if (!scope) return null;
  return readWorkspaces(dataDir).find(ws => ws.scope === scope && ws.state !== 'merged') || null;
}

/** 这个会话当前的工作区：显式挂载（sessions[] 血缘）优先，scope 键兜底——同项目新会话自动落进同一个车间。 */
export function workspaceForSession(dataDir, sessionId) {
  if (!sessionId) return null;
  const all = readWorkspaces(dataDir);
  const bound = all.find(ws => Array.isArray(ws.sessions) && ws.sessions.includes(sessionId) && ws.state !== 'merged');
  if (bound) return bound;
  const scope = scopeOfSession(sessionId);
  return all.find(ws => ws.scope && ws.scope === scope && ws.state !== 'merged') || null;
}

/** 门面名：磁盘是啥显啥——proj 显目录真名，sess/无 scope 显车间名（=会话名）。只读，不编辑。 */
export function displayOf(ws) {
  const scope = String(ws && ws.scope || '');
  if (scope.startsWith('proj:')) {
    const dir = scope.slice(5).replace(/[\\/]+$/, '');
    return dir.split(/[\\/]/).pop() || dir;
  }
  return (ws && (ws.what || ws.title)) || '';
}

export function newWorkspaceId() {
  return `w-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function appendWorkspace(dataDir, entry) {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.appendFileSync(ledgerPath(dataDir), JSON.stringify(entry) + '\n', 'utf8');
  return entry;
}

/**
 * 车间的唯一归属按 session 定——但同一个对话可能有多个 id
 * （agent 手递的、宿主 slug 解析的），全挂到同一条账上才不会裂。
 * 找不到就按 scope 建草稿——同项目新会话自动落进同一个车间。
 */
export function ensureWorkspace(dataDir, sessionIds, firstUserText, title) {
  const ids = [...new Set(sessionIds.filter(Boolean))];
  const cleanTitle = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  let found = null;
  for (const id of ids) { found = workspaceForSession(dataDir, id); if (found) break; }
  const now = new Date().toISOString();
  if (found) {
    const missing = ids.filter(id => !(found.sessions || []).includes(id));
    const renamed = cleanTitle && cleanTitle !== (found.what || found.title);
    // 改名或补挂会话——同一对话的新 id 自动并进已有车间
    if (missing.length || renamed) {
      const next = {
        ...found,
        sessions: [...(found.sessions || []), ...missing],
        ...(renamed ? { what: cleanTitle, title: cleanTitle } : {}),
        updatedAt: now, rev: (found.rev || 1) + 1
      };
      appendWorkspace(dataDir, next);
      return next;
    }
    return found;
  }
  const name = cleanTitle || ids[0];
  const row = {
    v: 1, id: newWorkspaceId(), title: name, what: name, summary: '', content: '',
    state: 'draft', scope: scopeOfSession(ids[0]), sessions: ids,
    fingerprint: fingerprintOfText(firstUserText || ''),
    fingerprintHint: '', rev: 1, createdAt: now, updatedAt: now, by: 'devin-mcp'
  };
  appendWorkspace(dataDir, row);
  return row;
}

/** 草稿箱：只列还在草稿状态的工作区。 */
export function listDrafts(dataDir) {
  return readWorkspaces(dataDir).filter(ws => (ws.state || 'draft') === 'draft');
}

/**
 * 找这段对话的草稿：先按会话 id，找不到再按指纹认。
 * 认领只做一件事——把新会话 id 追加进 sessions，草稿本身（id / docId / 指纹）一个字不动。
 */
export function resolveWorkspace(dataDir, sessionId, fingerprint, hint) {
  const found = workspaceForSession(dataDir, sessionId);
  if (found) return found;
  if (!fingerprint && !hint) return null;
  const match = readWorkspaces(dataDir).find(ws => {
    if ((ws.state || 'draft') === 'merged') return false;
    if (fingerprint && ws.fingerprint === fingerprint) return true;
    return Boolean(hint) && ws.fingerprintHint === hint;
  });
  if (!match) return null;
  const sessions = [...new Set([...(match.sessions || []), sessionId])];
  const claimed = { ...match, sessions,
    ...(match.scope ? {} : { scope: scopeOfSession(sessionId) }),
    updatedAt: new Date().toISOString(), rev: (match.rev || 1) + 1 };
  appendWorkspace(dataDir, claimed);
  return claimed;
}
