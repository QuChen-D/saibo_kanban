#!/usr/bin/env node
/**
 * saibo-mcp — 赛博看板的 Devin/MCP 接入侧。
 *
 * 架构分层：引擎只有一份（index.js 导出的 harvestTurn/consolidateWorkspace/
 * boardView/foldMatter），宿主各接各的——DSH 走 apply()，人走 bin/board.mjs，
 * Devin 走这个 stdio MCP server。升级只升引擎，两边天然同步。
 *
 * 接法：devin mcp add saibo -- node /path/to/bin/saibo-mcp.mjs
 * 环境变量：SAIBO_DATA_DIR（台账目录，默认 $DSH_HOME/saibo_kanban）
 *           DEEPSEEK_API_KEY / SAIBO_DEEPSEEK_KEY（收贴士+殷鉴判官要）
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
  boardView, consolidateWorkspace, autoConsolidate, harvestTurn, settleTips,
  foldMatter, ledgerOfMatter, callModel, markCovered, turnCovered,
  applyJudgment, pendingJudges
} from '../index.js';
import { TIP_PROMPT, parseTips } from '../lib/tips.js';
import { workspaceForSession, appendWorkspace, newWorkspaceId, scopeOfSession, ensureWorkspace } from '../lib/workspaces.js';
import { fingerprintOfText } from '../lib/fingerprint.js';
import { startBoardServer, notifyBoard, setCurrentSession } from '../lib/board-http.mjs';
import { ensureServer } from '../lib/ensure-server.mjs';
import { hostSession, sessionExists, sessionProject } from '../lib/host-session.mjs';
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
  // currentSession 只收宿主真会话——外部/迁移会话不许坐这个指针位
  if (out.id && sessionProject(out.id)) setCurrentSession(out.id);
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

const TOOLS = [
  {
    name: 'board_view',
    description: '车间看板：本道活卡+泳道+排队区+完结计数',
    inputSchema: { type: 'object', properties: {
      sessionId: { type: 'string', description: '会话 id（定位本车间；空自动取宿主当前会话，再空看全局）' }
    } }
  },
  {
    name: 'board_search',
    description: '搜看板条目',
    inputSchema: { type: 'object', properties: {
      query: { type: 'string' }, limit: { type: 'number' }
    } }
  },
  {
    name: 'board_brief',
    description: '看板摘要',
    inputSchema: { type: 'object', properties: {
      scope: { type: 'string' }
    } }
  },
  {
    name: 'card_show',
    description: '看一张卡：字段+修订史+它那条线的贴士流水和折叠产物',
    inputSchema: { type: 'object', properties: {
      id: { type: 'string' }
    }, required: ['id'] }
  },
  {
    name: 'tip_spec',
    description: '贴士的书写规范（收贴士提示词原文）——自己蒸馏贴士前先拿这个看格式',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'record_turn',
    description: '记一回合。两条路：① 你自己把回合蒸馏成贴士，tips 传 STATE|TITLE|CONTENT 行（推荐，零 API，规范见 tip_spec）；② 只传 user+assistant 原文，交给 API 模型收（要有 key）。贴士落台账后归卷，攒够自动收纳。',
    inputSchema: { type: 'object', properties: {
      sessionId: { type: 'string', description: '会话/工作区标识，同一对话用同一个；空则自动取宿主当前会话' },
      title: { type: 'string', description: '这个对话的显示名（空则用宿主会话名；变了就跟着改车间名）' },
      user: { type: 'string', description: '这轮用户说的' },
      assistant: { type: 'string', description: '这轮助手输出的' },
      tips: { type: 'string', description: '你自己蒸馏的贴士：每行 STATE | TITLE | CONTENT' }
    } }
  },
  {
    name: 'consolidate',
    description: '手动收纳：并目→折叠→发卡/拉动→殷鉴，全脚本立即跑完',
    inputSchema: { type: 'object', properties: {
      sessionId: { type: 'string', description: '空则自动取宿主当前会话' }
    } }
  },
  {
    name: 'judge',
    description: '回签名：发卡官案情递到你这了（record_turn/board_view 响应的 pendingJudges，含未进卡贴士段+机械草稿+撞中判词）。你按一目尺寸签三样：卡名（整件事的名，不是末贴的名）、卡态（语境判）、鉴注（撞中才判）。签完递回来——判三在人。',
    inputSchema: { type: 'object', properties: {
      cardRef: { type: 'string', description: 'pendingJudges 的键（workspaceId/matterId）' },
      cardId: { type: 'string', description: '或直接给卡 id' },
      name: { type: 'string', description: '卡名：这整件事的名（名词短语）；机械名仍合适就传机械名' },
      status: { type: 'string', description: '卡态：todo|in_progress|in_review|blocked|backlog|done；拿不准传机械态；done 只在可交付物真做完时签，签错人回滚' },
      warn: { type: 'string', description: '鉴注：撞中判词才判——是不是重蹈覆辙一句话；没撞中/不重复就传空' }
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
      const ref = item && item.source && item.source.ref;
      const parts = String(ref || '').split('/');
      if (parts.length === 2 && parts[0] && parts[1]) {
        const ledger = ledgerOfMatter(store, parts[0], parts[1]);
        out.fold = foldMatter(ledger);
        out.ledger = ledger.map(tip => ({
          id: tip.id, state: tip.state || 'note',
          title: tip.title || '', content: tip.content || tip.text || '',
          seq: tip.source && tip.source.seqLo
        }));
      }
      return out;
    }
    case 'tip_spec':
      return { prompt: TIP_PROMPT, format: 'STATE | TITLE | CONTENT（一行一条）', states: ['NOTE', 'TASK', 'DONE', 'SHELVED', 'BLOCKED', 'RULE'] };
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
      appendTranscript(sid, [
        { seq, role: 'assistant', text: assistant, time: new Date().toISOString() },
        { seq, role: 'user', text: user, time: new Date().toISOString() }
      ]);
      const pair = { assistant, user, seqLo: seq, seqHi: seq };
      let texts;
      if (tipsText) {
        // 自蒸馏：Devin 自己就是模型——它写的贴士解析后直接落台账，零 API
        texts = settleTips(store, { workspaceId: ws.id, sessionId: sid, pair }, parseTips(tipsText), null, call || 'host');
      } else {
        texts = await harvestTurn(store, { workspaceId: ws.id, sessionId: sid, pair }, call);
      }
      markCovered(dataDir, sid, seq, seq);
      // 攒够一包自动收——跟 DSH 那条 autoConsolidate 一个引擎（早退返回 null 不是 promise）
      const packed = await Promise.resolve(autoConsolidate(fakeCtx, store, {}, sid)).catch(() => null);
      notifyBoard();
      const out = { ok: true, workspace: ws.id, seq, tips: texts ? texts.length : 0, texts: texts || [], packed: Boolean(packed) };
      // 宿主判官的案情递进来：本轮发卡撞了殷鉴的，案情挂响应里等判
      const pj = pendingJudges(store, ws.id);
      if (Object.keys(pj).length) out.pendingJudges = pj;
      return out;
    }
    case 'judge': {
      const out = applyJudgment(store, {
        cardRef: args.cardRef, cardId: args.cardId,
        name: args.name, status: args.status, warn: args.warn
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
