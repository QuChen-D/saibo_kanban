#!/usr/bin/env node
/**
 * saibo-mcp — 赛博看板的 Devin/MCP 接入侧。
 *
 * 架构分层：引擎只有一份（index.js 导出的 harvestTurn/emitMeetingCards/
 * boardView），宿主各接各的——DSH 走 apply()，人走 bin/board.mjs，
 * Devin 走这个 stdio MCP server。升级只升引擎，两边天然同步。
 *
 * 接法：devin mcp add saibo -- node /path/to/bin/saibo-mcp.mjs
 * 环境变量：SAIBO_DATA_DIR（台账目录，默认 $DSH_HOME/saibo_kanban）
 *           DEEPSEEK_API_KEY / SAIBO_DEEPSEEK_KEY（蒸馏贴士+签名判官要）
 *           SAIBO_BASE_URL / SAIBO_MODEL（可选，默认 deepseek 官方+deepseek-chat）
 *
 * 协议：stdio 上换行分隔的 JSON-RPC 2.0（MCP 标准传输），手搓无依赖。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { Store, defaultDataDir } from '../store.js';
import { normalizeKinds } from '../core.js';
import { createTools } from '../tools.js';
import {
  boardView, consolidateWorkspace, harvestTurn, settleTips, emitMeetingCards,
  callModel, markCovered, turnCovered,
  applyJudgment, pendingJudges
} from '../index.js';
import { TIP_PROMPT, parseTips, parseBoundary, readTips } from '../lib/tips.js';
import { recordTurnBoundary, openMeeting } from '../lib/meetings.mjs';
import { workspaceForSession, appendWorkspace, newWorkspaceId, scopeOfSession, ensureWorkspace } from '../lib/workspaces.js';
import { fingerprintOfText } from '../lib/fingerprint.js';
import { startBoardServer, notifyBoard } from '../lib/board-http.mjs';
import { ensureServer } from '../lib/ensure-server.mjs';
import { hostSession, sessionExists } from '../lib/host-session.mjs';
import { latestUserNode } from '../lib/devin-turn.mjs';
import { readWorkspaces } from '../lib/workspaces.js';

const LF = String.fromCharCode(10);
const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const dataDir = process.env.SAIBO_DATA_DIR || defaultDataDir();
const apiKey = process.env.SAIBO_DEEPSEEK_KEY || process.env.DEEPSEEK_API_KEY || '';
const base = process.env.SAIBO_BASE_URL || 'https://api.deepseek.com';
const model = process.env.SAIBO_MODEL || 'deepseek-chat';

/** 会话归属：调用方递了就用（跨会话/指定，但要真会话）；没递就向宿主要当前对话；名 = title > 宿主对话名。 */

/** 会话硬杠：不是真会话不许开车间——sessions.db 里有、或已挂在既有车间的才算数。 */
function sessionLegit(sid) {
  if (sessionExists(sid)) return true;
  try {
    return readWorkspaces(dataDir).some(ws => Array.isArray(ws.sessions) && ws.sessions.includes(sid));
  } catch { return false; }
}

/** 会话归属：调用方递了就用（跨会话/指定，但要真会话）；没递就向宿主要当前对话；名 = title > 宿主对话名。 */
function resolveSession(args) {
  const sid = String(args.sessionId || '').trim();
  const title = String(args.title || '').trim();
  const out = sid
    ? { id: sessionLegit(sid) ? sid : '', title: sessionLegit(sid) ? title : '', badId: sessionLegit(sid) ? '' : sid }
    : (() => { const host = hostSession(); return { id: host ? host.id : '', title: title || (host && host.title) || '' }; })();
  return out;
}

const store = new Store({ dataDir, kinds: normalizeKinds(null) }).load();
// scope 迁移（幂等）：老车间补上归属键，假会话清账
try { const { migrateScope } = await import('../lib/migrate.mjs'); migrateScope(dataDir); } catch { /* 迁移失败不挡路 */ }
const readTools = Object.fromEntries(
  createTools(store, { kinds: normalizeKinds(null), maxBriefChars: 4000, dataDir })
    .map(t => [t.name, t])
);

/** 宿主注入的模型调用：引擎只认 {system,user}→{text}，key 在接入侧管。 */
const call = apiKey
  ? input => callModel({
    base, model, key: apiKey, timeoutMs: 300000, maxTokens: 8000,
    messages: [{ role: 'system', content: input.system }, { role: 'user', content: input.user }]
  })
  : null;

/** 假宿主：consolidateWorkspace 内部要 credentials.resolve——用环境变量喂它。 */
const fakeCtx = {
  get(name) {
    if (name === 'credentials') return { resolve: async () => ({ value: apiKey }) };
    if (name === 'sessions') return { get: () => null };
    return null;
  }
};

/**
 * 看板页内嵌在 MCP 进程里：Devin 没有 UI 挂载面，浏览器标签页就是
 * 「边对话边看看板」的落点。会话起→server 起→页就有；SAIBO_NO_PAGE=1 关掉。
 * 端口被占自动顺延（多会话各起各的）。
 */
let boardUrl = '';
if (process.env.SAIBO_NO_PAGE !== '1') {
  const started = await startBoardServer({
    store, dataDir, apiKey,
    port: Number(process.env.SAIBO_SERVE_PORT || 3210)
  });
  boardUrl = started.url;
  // 页面只起服务不弹浏览器——在 Devin 里由 agent 用宿主预览面板打开，
  // 独立跑 serve.mjs 的人才需要浏览器标签页（那边自己带开页逻辑）
}

/** Devin 会话的 seq 计数：每会话一条递增流水，seq 指针才有处指。 */
function seqFile() { return path.join(dataDir, 'devin-seq.json'); }
function nextSeq(sessionId) {
  let all = {};
  try { all = JSON.parse(fs.readFileSync(seqFile(), 'utf8')); } catch { /* 头一条 */ }
  const n = (Number(all[sessionId]) || 0) + 1;
  all[sessionId] = n;
  fs.mkdirSync(dataDir, { recursive: true });
  const tmp = seqFile() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(all), 'utf8');
  fs.renameSync(tmp, seqFile());
  return n;
}

/** 原文流水也留一份：seq 指针将来回得去（跟 DSH 会话文件一个思路）。 */
function appendTranscript(sessionId, rows) {
  const dir = path.join(dataDir, 'transcripts');
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(
    path.join(dir, sessionId + '.jsonl'),
    rows.map(r => JSON.stringify(r)).join(LF) + LF,
    'utf8'
  );
}

/** 这条会话最后一条用户消息原文（重发去重用）。 */
function lastUserText(sessionId) {
  const file = path.join(dataDir, 'transcripts', sessionId + '.jsonl');
  let raw = '';
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return ''; }
  const lines = raw.split(LF).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const r = JSON.parse(lines[i]);
      if (r && r.role === 'user' && r.text) return String(r.text);
    } catch { /* 坏行跳过 */ }
  }
  return '';
}

function normText(s) {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

const TOOLS = [
  {
    name: 'board_view',
    description: 'The workspace board: live cards standing in their status columns, plus related lanes and the done count.',
    inputSchema: { type: 'object', properties: {
      sessionId: { type: 'string', description: 'session id locating this workspace; empty = host current session, then global' }
    } }
  },
  {
    name: 'board_search',
    description: 'Search board cards.',
    inputSchema: { type: 'object', properties: {
      query: { type: 'string' }, limit: { type: 'number' }
    } }
  },
  {
    name: 'board_brief',
    description: 'Board summary.',
    inputSchema: { type: 'object', properties: {
      scope: { type: 'string' }
    } }
  },
  {
    name: 'card_show',
    description: 'One card in full: fields, revision history, and every chapter of its chain (walking the card links backward and forward).',
    inputSchema: { type: 'object', properties: {
      id: { type: 'string' }
    }, required: ['id'] }
  },
  {
    name: 'tip_spec',
    description: 'The note-writing spec (the verbatim prompt for distilling turns into notes) — read it before writing tips yourself.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'record_turn',
    description: 'Close out one turn. Two paths: 1) distill the turn yourself — pass tips as TOPIC/CLOSED verdict lines + STATE|CONTENT note lines (preferred, no API; format in tip_spec); 2) pass raw user+assistant text and let the API model distill (needs a key). Notes land in the ledger; verdicts cut the meeting — a closed meeting issues a card.',
    inputSchema: { type: 'object', properties: {
      sessionId: { type: 'string', description: 'session/workspace id — same conversation keeps the same id; empty = host current session' },
      title: { type: 'string', description: 'display name of this conversation (empty = host session name; renames the workspace)' },
      user: { type: 'string', description: 'what the user said this turn' },
      assistant: { type: 'string', description: 'what the assistant output this turn' },
      tips: { type: 'string', description: 'your own distilled notes: TOPIC/CLOSED verdict lines + one STATE | CONTENT line each' }
    } }
  },
  {
    name: 'consolidate',
    description: 'Manual review pass — not built yet, the slot is reserved.',
    inputSchema: { type: 'object', properties: {
      sessionId: { type: 'string', description: 'empty = host current session' }
    } }
  },
  {
    name: 'judge',
    description: 'A discussion ended; sign off its new card. You are given: what was discussed, the name of the card it continues, and possibly related older cards (id, name, current state). Do three things: name the new card, sign its current state, and sign a new state for any older card this discussion actually moved — unmoved cards need nothing.',
    inputSchema: { type: 'object', properties: {
      cardRef: { type: 'string', description: 'key of the pending entry (a key in pendingJudges from other tool results)' },
      cardId: { type: 'string', description: 'or the card id directly' },
      name: { type: 'string', description: 'new card name: one plain sentence about what this card has to get done — a non-technical person must be able to understand it, no jargon' },
      status: { type: 'string', description: 'new card state: todo|in_progress|in_review|blocked|backlog|done' },
      flows: { type: 'array', description: 'older cards this discussion actually moved: [{id,status}]', items: { type: 'object', properties: { id: { type: 'string' }, status: { type: 'string' } } } }
    } }
  }
];

/**
 * 发送就是对账扳机（跟 Devin 钩子同一条语义，全域通用）：每次工具调用
 * 顺手查板服务出处——还是旧版残留就杀掉重拉。节流 30s + 后台跑，不挡调用。
 */
const SPAWN_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'serve.mjs');
let lastSweep = 0;
function freshnessSweep() {
  if (Date.now() - lastSweep < 30_000) return;
  lastSweep = Date.now();
  ensureServer({ dataDir, spawnPath: SPAWN_PATH }).catch(() => { /* 对账失败不挡路 */ });
}

async function callTool(name, args) {
  args = args || {};
  freshnessSweep();
  switch (name) {
    case 'board_view': {
      const s = resolveSession(args);
      if (s.badId) return { ok: false, error: `sessionId「${s.badId}」查无此会话（不在宿主会话库、也没挂在既有车间）——不建车间` };
      const out = boardView(store, { sessionId: s.id });
      if (boardUrl) out.boardUrl = s.id
        ? boardUrl + '?sessionId=' + encodeURIComponent(s.id)
        : boardUrl;
      const pj = s.id ? pendingJudges(store, (workspaceForSession(dataDir, s.id) || {}).id) : pendingJudges(store);
      if (Object.keys(pj).length) out.pendingJudges = pj;
      return out;
    }
    case 'board_search':
      return readTools.board_search.execute({ query: args.query || '', limit: args.limit }, {});
    case 'board_brief':
      return readTools.board_brief.execute({ scope: args.scope }, {});
    case 'card_show': {
      const item = store.get(String(args.id || ''));
      const out = { item, history: store.history(item.id) };
      // 链：prevCard 顺指针回溯到头，再顺找后继——详情能看到全部章
      const prevOf = it => it && it.source && it.source.prevCard;
      const chain = [];
      let cur = item, guard = 0;
      while (cur && guard++ < 50) {
        chain.unshift({ id: cur.id, title: cur.title, status: cur.status, archived: !!cur.archived });
        const prev = prevOf(cur);
        cur = prev ? [...store.items.values()].find(i => i.id === prev) : null;
      }
      cur = item; guard = 0;
      while (cur && guard++ < 50) {
        const next = [...store.items.values()].find(i => !i.archived && prevOf(i) === cur.id);
        if (!next) break;
        chain.push({ id: next.id, title: next.title, status: next.status, archived: !!next.archived });
        cur = next;
      }
      if (chain.length > 1) {
        for (const c of chain) c.current = c.id === item.id;
        out.chain = chain;
      }
      // 鉴命中存指针——card_show 解出原文
      if (item.precedents && item.precedents.length) {
        const tipById = new Map(readTips(store.dataDir).map(t => [t.id, t]));
        out.item = { ...item, precedents: item.precedents.map(p => ({
          ...p, text: String((tipById.get(p.tipId) || {}).content || '')
        })) };
      }
      return out;
    }
    case 'tip_spec': {
      const s = resolveSession(args);
      const sid = s.id;
      const cur = sid ? openMeeting(dataDir, (workspaceForSession(dataDir, sid) || {}).id) : null;
      return {
        prompt: TIP_PROMPT,
        format: 'TOPIC | unchanged|新题\nCLOSED | yes|no\nSTATE | CONTENT（一行一条，或 NONE）',
        states: ['NOTE', 'TASK', 'DONE', 'SHELVED', 'BLOCKED', 'RULE'],
        currentTopic: cur ? cur.topic : 'none'
      };
    }
    case 'record_turn': {
      const s = resolveSession(args);
      const sid = s.id;
      if (s.badId) return { ok: false, error: `sessionId「${s.badId}」查无此会话（不在宿主会话库、也没挂在既有车间）——不建车间` };
      const user = String(args.user || '').trim();
      const assistant = String(args.assistant || '').trim();
      const tipsText = String(args.tips || '').trim();
      if (!sid) return { ok: false, error: 'sessionId 不能空（也没从宿主解析到当前会话）' };
      if (!user && !tipsText) return { ok: false, error: 'user 和 tips 至少给一个' };
      // 同一对话可能有两个 id（递的 + 宿主 slug）——都挂进车间，身份永不合裂
      const host = hostSession();
      const ws = ensureWorkspace(dataDir, [sid, host && host.id], user || tipsText.slice(0, 60), s.title);
      // seq 空间 = 用户消息 node_id（跟钩子自动收账同一套）；库认不到退计数器
      const seq = (latestUserNode(sid) || {}).nodeId || nextSeq(sid);
      // 防重：这轮钩子已经自动收过就不重复落账
      if (turnCovered(store, sid, seq)) {
        return { ok: true, workspace: ws.id, seq, already: true, tips: 0, texts: [] };
      }
      // 重发去重：同一条用户消息再发一遍（打断重试）不重判——同文同判是噪声
      const lastUser = lastUserText(sid);
      if (user && lastUser && normText(user) === normText(lastUser)) {
        markCovered(dataDir, sid, seq, seq);
        return { ok: true, workspace: ws.id, seq, dup: true, tips: 0, texts: [] };
      }
      appendTranscript(sid, [
        { seq, role: 'assistant', text: assistant, time: new Date().toISOString() },
        { seq, role: 'user', text: user, time: new Date().toISOString() }
      ]);
      const pair = { assistant, user, seqLo: seq, seqHi: seq };
      let texts, segs;
      if (tipsText) {
        // 自蒸馏：Devin 自己就是模型——它写的贴士解析后直接落台账，零 API
        texts = settleTips(store, { workspaceId: ws.id, sessionId: sid, pair }, parseTips(tipsText));
        // 边界判词落会账本（自蒸馏路：判词在 tips 文本里，这侧自己落）
        const boundary = parseBoundary(tipsText);
        const tipIds = readTips(dataDir)
          .filter(t => t.source && t.source.sessionId === sid && t.source.seqLo === seq)
          .map(t => t.id);
        segs = recordTurnBoundary(dataDir, {
          workspaceId: ws.id, seq, boundary, tipIds,
          fallbackTopic: (texts && texts[0] || '').slice(0, 60) || undefined
        });
        // 会散出卡：自蒸馏路的判官就是宿主自己（配了 API 就当场签）
        await emitMeetingCards(store, ws.id, segs.closed, call || 'host');
      } else {
        // API 路：边界落账+成卡都在 harvestTurn 内做完，segs 走 aux 带出来
        const aux = {};
        texts = await harvestTurn(store, { workspaceId: ws.id, sessionId: sid, pair }, call, undefined, aux);
        segs = aux.segs || { closed: [], current: null };
      }
      markCovered(dataDir, sid, seq, seq);
      notifyBoard();
      const out = {
        ok: true, workspace: ws.id, seq, tips: texts ? texts.length : 0, texts: texts || [],
        currentTopic: segs.current ? segs.current.topic : 'none',
        closedMeetings: segs.closed.map(m => ({ id: m.id, topic: m.topic, seqLo: m.seqLo, seqHi: m.seqHi, tips: m.tipIds.length, reason: m.closeReason }))
      };
      // 会散案情递进来：等签的卡挂响应里，签完调 judge 递回
      const pj = pendingJudges(store, ws.id);
      if (Object.keys(pj).length) out.pendingJudges = pj;
      return out;
    }
    case 'judge': {
      const out = applyJudgment(store, {
        cardRef: args.cardRef, cardId: args.cardId,
        name: args.name, status: args.status, flows: args.flows
      });
      notifyBoard();
      return out;
    }
    case 'consolidate': {
      const s = resolveSession(args);
      if (s.badId) return { ok: false, error: `sessionId「${s.badId}」查无此会话（不在宿主会话库、也没挂在既有车间）——不建车间` };
      const sid = s.id;
      if (!sid) return { ok: false, error: 'sessionId 不能空（也没从宿主解析到当前会话）' };
      const out = await consolidateWorkspace(fakeCtx, store, { sessionId: sid }, {});
      notifyBoard();
      return { ok: true, ...out };
    }
    default:
      throw Object.assign(new Error('unknown tool: ' + name), { code: -32601 });
  }
}

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + LF);
}

function reply(id, result) { send({ jsonrpc: '2.0', id, result }); }
function replyError(id, code, message) { send({ jsonrpc: '2.0', id, error: { code, message } }); }

async function handle(msg) {
  const { id, method, params } = msg || {};
  if (method && method.startsWith('notifications/')) return; // 通知不回
  try {
    switch (method) {
      case 'initialize':
        reply(id, {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'saibo-kanban', version: pkg.version },
          instructions: boardUrl
            ? '赛博看板页面已随本会话起在 ' + boardUrl + ' —— 项目窗口没板时值守会自动开进 IDE 内部浏览器，你只管用工具干活，不要把网址丢给用户当作业。'
            : '赛博看板 MCP 已起（看板页未开启）。'
        });
        return;
      case 'ping':
        reply(id, {});
        return;
      case 'tools/list':
        reply(id, { tools: TOOLS });
        return;
      case 'tools/call': {
        try {
          const out = await callTool(params && params.name, params && params.arguments);
          reply(id, { content: [{ type: 'text', text: JSON.stringify(out, null, 1) }] });
        } catch (error) {
          reply(id, {
            content: [{ type: 'text', text: '错误: ' + (error && error.message || error) }],
            isError: true
          });
        }
        return;
      }
      default:
        if (id !== undefined) replyError(id, -32601, 'method not found: ' + method);
    }
  } catch (error) {
    if (id !== undefined) replyError(id, -32603, String(error && error.message || error));
  }
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', line => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try { msg = JSON.parse(trimmed); } catch { return; }
  handle(msg).catch(() => {});
});
