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

/** 最近活跃会话：用户刚发过消息的那个——MCP 启动时还没工具调用，靠它认领归属。 */
export function activeSession(maxAgeMs = 120_000) {
  if (!DatabaseSync) return null;
  try {
    const dbFile = devinSessionsDb();
    if (!fs.existsSync(dbFile)) return null;
    const db = new DatabaseSync(dbFile, { readOnly: true });
    try {
      const s = db.prepare(
        'select id, title, working_directory, last_activity_at from sessions order by last_activity_at desc limit 1'
      ).get();
      if (!s || !s.id) return null;
      // last_activity_at 是 epoch 秒
      const age = Date.now() - Number(s.last_activity_at) * 1000;
      if (Number.isFinite(age) && age > maxAgeMs) return null;
      return { id: String(s.id), title: String(s.title || ''), cwd: String(s.working_directory || '') };
    } finally { db.close(); }
  } catch { return null; }
}

/** 会话 → 项目（工作目录）：sessions.db 里有 working_directory 就用它，没有返回 ''。 */
export function sessionProject(sessionId) {
  if (!DatabaseSync || !sessionId) return '';
  try {
    const dbFile = devinSessionsDb();
    if (!fs.existsSync(dbFile)) return '';
    const db = new DatabaseSync(dbFile, { readOnly: true });
    try {
      const s = db.prepare('select working_directory from sessions where id = ?').get(sessionId);
      return s && s.working_directory ? String(s.working_directory) : '';
    } finally { db.close(); }
  } catch { return ''; }
}

/** 会话在宿主 sessions.db 里真实存在吗（硬杠用：查无此会话就不许开车间）。 */
export function sessionExists(sessionId) {
  if (!DatabaseSync || !sessionId) return false;
  try {
    const dbFile = devinSessionsDb();
    if (!fs.existsSync(dbFile)) return false;
    const db = new DatabaseSync(dbFile, { readOnly: true });
    try {
      return Boolean(db.prepare('select 1 from sessions where id = ?').get(sessionId));
    } finally { db.close(); }
  } catch { return false; }
}

export function hostSession() {
  if (!DatabaseSync) return null;
  try {
    const dbFile = devinSessionsDb();
    if (!fs.existsSync(dbFile)) return null;
    const db = new DatabaseSync(dbFile, { readOnly: true });
    try {
      // live_row_times 在调用发起时就落行——最新一条 mcp 工具行就是当前调用方。
      // tool_call_state 是调用完成后才补的，用它解析会慢一拍（首调可能张冠李戴上一位调用者）。
      let sid = '';
      try {
        const live = db.prepare(
          "select session_id, started_at from live_row_times where row_key like 'tool:mcp_call_tool%' order by started_at desc limit 1"
        ).get();
        if (live && live.session_id) {
          const age = Date.now() - new Date(String(live.started_at)).getTime();
          if (Number.isFinite(age) && age < 30000) sid = live.session_id;
        }
      } catch { /* 老库没这表就走下一条 */ }
      if (!sid) {
        const row = db.prepare(
          "select session_id from tool_call_state where tool_call_json like '%mcp__saibo__%' order by rowid desc limit 1"
        ).get();
        if (!row || !row.session_id) return null;
        sid = row.session_id;
      }
      let title = '', cwd = '';
      try {
        const s = db.prepare('select title, working_directory from sessions where id = ?').get(sid);
        title = s && s.title ? String(s.title) : '';
        cwd = s && s.working_directory ? String(s.working_directory) : '';
      } catch { /* 表结构变了就算了 */ }
      return { id: sid, title, cwd };
    } finally { db.close(); }
  } catch { return null; }
}
