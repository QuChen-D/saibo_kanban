#!/usr/bin/env node
/**
 * redistill — 原始语料重蒸：sessions.db 切轮 → 递到插件现成收料口。
 *
 * 脚本只搬运资料，不做任何判断：
 *   dump   按 row_id 走 message_nodes，跟钩子同一套切轮（上一条 user 之后到
 *          这条 user 含它），原文吐 redistill/<sid>/turns.jsonl
 *   run    逐轮调引擎入口 harvestTurn——call 装配照抄 saibo-mcp 的环境解析，
 *          有 key 程序自己走模型，没 key 它自己 skip
 *   settle 宿主自蒸馏的产物（Devin 路契约：贴士在宿主侧产出）按 seq 对齐
 *          turns.jsonl，走 record_turn 内部同一个 settleTips 落账
 *
 * 三段都断点可续：已落账的 seq 靠 markCovered/turnCovered 跳过。
 */
import fs from 'node:fs';
import path from 'node:path';
import { Store, defaultDataDir } from '../store.js';
import { normalizeKinds } from '../core.js';
import { harvestTurn, settleTips, autoConsolidate, callModel, markCovered, turnCovered } from '../index.js';
import { parseTips, estimateTokens } from '../lib/tips.js';
import { ensureWorkspace } from '../lib/workspaces.js';
import { devinSessionsDb } from '../lib/host-session.mjs';

const LF = String.fromCharCode(10);
const dataDir = process.env.SAIBO_DATA_DIR || defaultDataDir();

const apiKey = process.env.SAIBO_DEEPSEEK_KEY || process.env.DEEPSEEK_API_KEY || '';
const base = process.env.SAIBO_BASE_URL || 'https://api.deepseek.com';
const model = process.env.SAIBO_MODEL || 'deepseek-chat';
const call = apiKey
  ? input => callModel({
    base, model, key: apiKey, timeoutMs: 300000, maxTokens: 8000,
    messages: [{ role: 'system', content: input.system }, { role: 'user', content: input.user }]
  })
  : null;
const fakeCtx = {
  get(name) {
    if (name === 'credentials') return { resolve: async () => ({ value: apiKey }) };
    if (name === 'sessions') return { get: () => null };
    return null;
  }
};

/** chat_message JSON → 可见文本：跟 devin-turn.textOf 同契约。 */
function textOf(row) {
  try {
    const msg = JSON.parse(row.chat_message);
    const c = msg.content;
    let text = '';
    if (typeof c === 'string') text = c;
    else if (Array.isArray(c)) {
      text = c.map(p => (p && (p.text || p.content)) || '').filter(Boolean).join(LF);
    }
    const tools = Array.isArray(msg.tool_calls)
      ? msg.tool_calls.map(t => `[tool:${t.name}]`).join(' ') : '';
    return { role: String(msg.role || ''), text: (text + (tools ? LF + tools : '')).trim() };
  } catch { return { role: '', text: '' }; }
}

/** 全量切轮：上一条 user 之后到这条 user（含）的助手输出 + 这条 user。 */
function turnsOfSession(sessionId, maxTokens) {
  const dbFile = devinSessionsDb();
  if (!dbFile || !fs.existsSync(dbFile)) throw new Error('sessions.db 不在：' + dbFile);
  // node:sqlite 老版本没有就拉倒——跟 devin-turn 同一个退路
  return import('node:sqlite').then(({ DatabaseSync }) => {
    const db = new DatabaseSync(dbFile, { readOnly: true });
    try {
      const rows = db.prepare(
        'select node_id, chat_message, created_at from message_nodes where session_id = ? order by row_id asc'
      ).all(sessionId);
      const raw = [];
      const buffer = [];
      for (const row of rows) {
        const t = textOf(row);
        if (t.role === 'user' && t.text) {
          raw.push({
            seq: row.node_id, user: t.text,
            assistant: buffer.join(LF + LF),
            startedAt: row.created_at
          });
          buffer.length = 0;
        } else if (t.text) {
          buffer.push(t.text);
        }
      }
      // 同一条 user 消息连着重发 = 中断重试：折成一轮，留最后一次
      // （前几次的工具行多是 "Canceled due to user interrupt"，没有真回复）
      const deduped = [];
      for (const t of raw) {
        const prev = deduped[deduped.length - 1];
        if (prev && prev.user === t.user) { deduped[deduped.length - 1] = t; continue; }
        deduped.push(t);
      }
      const turns = [];
      let spent = 0;
      for (const t of deduped) {
        spent += estimateTokens(t.user + t.assistant);
        turns.push(t);
        if (Number.isFinite(maxTokens) && maxTokens > 0 && spent >= maxTokens) break;
      }
      return { turns, tokens: spent, rawTurns: raw.length };
    } finally { try { db.close(); } catch { /* */ } }
  });
}

function queueDir(sessionId) {
  const dir = path.join(dataDir, 'redistill', sessionId);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const [cmd, ...rest] = process.argv.slice(2);
const arg = name => {
  const i = rest.indexOf('--' + name);
  return i >= 0 ? rest[i + 1] : '';
};

const sessionId = String(arg('session') || '').trim();
if (!cmd || !sessionId) {
  console.log('usage: redistill.mjs <dump|run|settle> --session <id> [--max-tokens N] [--file out.jsonl]');
  process.exit(1);
}

if (cmd === 'dump') {
  const maxTokens = Number(arg('max-tokens') || 0) || Infinity;
  const { turns, tokens } = await turnsOfSession(sessionId, maxTokens);
  const file = path.join(queueDir(sessionId), 'turns.jsonl');
  fs.writeFileSync(file, turns.map(t => JSON.stringify(t)).join(LF) + LF, 'utf8');
  console.log(JSON.stringify({ ok: true, file, turns: turns.length, tokens }));
  process.exit(0);
}

const queueFile = path.join(queueDir(sessionId), 'turns.jsonl');
if (!fs.existsSync(queueFile)) {
  console.log(JSON.stringify({ ok: false, error: '先跑 dump：' + queueFile }));
  process.exit(1);
}
const turns = fs.readFileSync(queueFile, 'utf8').split(LF).filter(Boolean).map(JSON.parse);

const store = new Store({ dataDir, kinds: normalizeKinds(null) }).load();
const ws = ensureWorkspace(dataDir, [sessionId], turns[0] && turns[0].user || '', '');

if (cmd === 'run') {
  let done = 0; let skipped = 0;
  for (const t of turns) {
    if (turnCovered(store, sessionId, t.seq)) { skipped += 1; continue; }
    const pair = { user: t.user, assistant: t.assistant, seqLo: t.seq, seqHi: t.seq };
    const texts = await harvestTurn(store, { workspaceId: ws.id, sessionId, pair, startedAt: t.startedAt }, call);
    if (texts) markCovered(dataDir, sessionId, t.seq, t.seq);
    done += 1;
  }
  await Promise.resolve(autoConsolidate(fakeCtx, store, {}, sessionId)).catch(() => null);
  console.log(JSON.stringify({ ok: true, workspace: ws.id, turns: done, skipped, distilled: Boolean(call) }));
  process.exit(0);
}

if (cmd === 'settle') {
  const outFile = String(arg('file') || path.join(queueDir(sessionId), 'out.jsonl'));
  if (!fs.existsSync(outFile)) {
    console.log(JSON.stringify({ ok: false, error: 'out 文件不在：' + outFile }));
    process.exit(1);
  }
  const bySeq = new Map(turns.map(t => [String(t.seq), t]));
  const outs = fs.readFileSync(outFile, 'utf8').split(LF).filter(Boolean).map(JSON.parse);
  let done = 0; const missing = [];
  for (const o of outs) {
    const t = bySeq.get(String(o.seq));
    if (!t) { missing.push(o.seq); continue; }
    if (turnCovered(store, sessionId, t.seq)) continue;
    const tips = parseTips(String(o.tips || ''));
    if (!tips.length) { markCovered(dataDir, sessionId, t.seq, t.seq); continue; }
    const pair = { user: t.user, assistant: t.assistant, seqLo: t.seq, seqHi: t.seq };
    settleTips(store, { workspaceId: ws.id, sessionId, pair, startedAt: t.startedAt }, tips, undefined, call);
    markCovered(dataDir, sessionId, t.seq, t.seq);
    done += 1;
  }
  await Promise.resolve(autoConsolidate(fakeCtx, store, {}, sessionId)).catch(() => null);
  console.log(JSON.stringify({ ok: true, workspace: ws.id, settled: done, missing: missing.length }));
  process.exit(0);
}

console.log('不认得的子命令：' + cmd);
process.exit(1);
