/**
 * devin-turn — 从 sessions.db 的 message_nodes 重建 Devin 会话的「一轮」。
 *
 * message_nodes：session_id + node_id + parent_node_id + chat_message(JSON)
 * + created_at，row_id 有序。一轮 = 上一条 user 之后到最新 user（含）之间
 * 的全部助手输出 + 这条 user——UserPromptSubmit 那一刻正好闭合。
 *
 * seq 空间用 node_id：天然单调唯一，钩子脚本和 saibo-mcp 共用一套——
 * 不用自己维护 devin-seq 计数器，两个写入方也不会撞号。
 */
import fs from 'node:fs';
import { devinSessionsDb } from './host-session.mjs';

let DatabaseSync = null;
try { ({ DatabaseSync } = await import('node:sqlite')); } catch { /* 老 node 没有 */ }

/** chat_message JSON → 可见文本：content 是字符串或 [{type:'text',text}...] 数组。 */
function textOf(row) {
  try {
    const msg = JSON.parse(row.chat_message);
    const c = msg.content;
    let text = '';
    if (typeof c === 'string') text = c;
    else if (Array.isArray(c)) {
      text = c.map(p => (p && (p.text || p.content)) || '').filter(Boolean).join('\n');
    }
    // 工具调用也算输出内容（蒸馏素材），压成一行摘要
    const tools = Array.isArray(msg.tool_calls)
      ? msg.tool_calls.map(t => `[tool:${t.name}]`).join(' ') : '';
    return { role: String(msg.role || ''), text: (text + (tools ? '\n' + tools : '')).trim() };
  } catch { return { role: '', text: '' }; }
}

function openDb() {
  if (!DatabaseSync) return null;
  const file = devinSessionsDb();
  if (!fs.existsSync(file)) return null;
  try { return new DatabaseSync(file, { readOnly: true }); } catch { return null; }
}

/** 最新一条用户消息节点（seq = node_id）。 */
export function latestUserNode(sessionId) {
  const db = openDb();
  if (!db || !sessionId) return null;
  try {
    const row = db.prepare(
      'select node_id, chat_message, created_at from message_nodes where session_id = ? order by row_id desc limit 50'
    ).all(sessionId).find(r => textOf(r).role === 'user');
    if (!row) return null;
    const t = textOf(row);
    return { nodeId: row.node_id, text: t.text, time: row.created_at };
  } catch { return null; } finally { try { db.close(); } catch { /* */ } }
}

/**
 * 发送时要收的一轮：上一条 user 之后到最新 user（含）之间的助手输出。
 * 返回 { pair:{user,assistant,seqLo,seqHi}, userNodeId }；没有两轮内容返回 null。
 */
export function lastTurn(sessionId) {
  const db = openDb();
  if (!db || !sessionId) return null;
  try {
    const rows = db.prepare(
      'select node_id, chat_message, created_at from message_nodes where session_id = ? order by row_id desc limit 2000'
    ).all(sessionId).map(r => ({ nodeId: r.node_id, time: r.created_at, ...textOf(r) }));
    const ui = rows.findIndex(r => r.role === 'user');
    if (ui < 0) return null;
    const user = rows[ui];
    // 往上一条 user 走：之间的 assistant/tool 全是这一轮的助手输出
    const assistants = [];
    for (let i = ui + 1; i < rows.length; i += 1) {
      if (rows[i].role === 'user') break;
      if (rows[i].text) assistants.unshift(rows[i].text);
    }
    return {
      pair: {
        user: user.text,
        assistant: assistants.join('\n\n'),
        seqLo: user.nodeId, seqHi: user.nodeId
      },
      userNodeId: user.nodeId
    };
  } catch { return null; } finally { try { db.close(); } catch { /* */ } }
}
