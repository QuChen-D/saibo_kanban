/**
 * 工作区台账：一个会话一个工作区，第一条 board_focus 就落一条草稿。
 * 只追加，读取时按 id 取最后一条——和看板条目一个路子。
 */
import fs from 'node:fs';
import path from 'node:path';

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

/** 这个会话当前的工作区；跨会话复用过的工作区会有多个会话指向它。 */
export function workspaceForSession(dataDir, sessionId) {
  if (!sessionId) return null;
  const all = readWorkspaces(dataDir);
  return all.find(ws => Array.isArray(ws.sessions) && ws.sessions.includes(sessionId) && ws.state !== 'merged') || null;
}

export function newWorkspaceId() {
  return `w-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function appendWorkspace(dataDir, entry) {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.appendFileSync(ledgerPath(dataDir), JSON.stringify(entry) + '\n', 'utf8');
  return entry;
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
  const claimed = { ...match, sessions, updatedAt: new Date().toISOString(), rev: (match.rev || 1) + 1 };
  appendWorkspace(dataDir, claimed);
  return claimed;
}
