/**
 * 宿主会话归属：Devin 的 acp 把每次工具调用按会话 slug 写进 sessions.db
 * （tool_call_state 的行在调用发起时落）。MCP 协议不递会话 id，但最近一条
 * mcp__saibo__ 行的 session_id 就是当前调用方的对话。
 * 独立看板服务也能用它回答「现在在跟谁说话」——最近一次碰看板的会话。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let DatabaseSync = null;
try { ({ DatabaseSync } = await import('node:sqlite')); } catch { /* 老 node 没有 */ }

export function devinSessionsDb() {
  const base = process.env.APPDATA
    || (process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Application Support')
      : (process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')));
  return path.join(base, 'devin', 'cli', 'sessions.db');
}

export function hostSession() {
  if (!DatabaseSync) return null;
  try {
    const dbFile = devinSessionsDb();
    if (!fs.existsSync(dbFile)) return null;
    const db = new DatabaseSync(dbFile, { readOnly: true });
    try {
      const row = db.prepare(
        "select session_id from tool_call_state where tool_call_json like '%mcp__saibo__%' order by rowid desc limit 1"
      ).get();
      if (!row || !row.session_id) return null;
      let title = '';
      try {
        const s = db.prepare('select title from sessions where id = ?').get(row.session_id);
        title = s && s.title ? String(s.title) : '';
      } catch { /* 表结构变了就算了 */ }
      return { id: row.session_id, title };
    } finally { db.close(); }
  } catch { return null; }
}
