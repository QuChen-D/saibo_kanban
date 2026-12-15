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
  foldMatter, ledgerOfMatter, callModel
} from '../index.js';
import { TIP_PROMPT, parseTips } from '../lib/tips.js';
import { workspaceForSession, appendWorkspace, newWorkspaceId } from '../lib/workspaces.js';
import { fingerprintOfText } from '../lib/fingerprint.js';
import { startBoardServer, notifyBoard } from '../lib/board-http.mjs';
import { installAutostart, uninstallAutostart } from '../lib/autostart.mjs';

const LF = String.fromCharCode(10);
const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const dataDir = process.env.SAIBO_DATA_DIR || defaultDataDir();
const apiKey = process.env.SAIBO_DEEPSEEK_KEY || process.env.DEEPSEEK_API_KEY || '';
const base = process.env.SAIBO_BASE_URL || 'https://api.deepseek.com';
const model = process.env.SAIBO_MODEL || 'deepseek-chat';

// node:sqlite 老版本没有——能开就开，开不了归属解析静默降级
let DatabaseSync = null;
try { ({ DatabaseSync } = await import('node:sqlite')); } catch { /* 宿主 node 太老 */ }

/**
 * Devin 的会话库：宿主把每次工具调用按会话 slug 落进 sessions.db。
 * MCP 协议不递会话 id，但 tool_call_state 的行在调用发起时写——
 * 最近一条 mcp__saibo__ 行的 session_id 就是当前调用方的对话归属。
 */
function devinSessionsDb() {
  const base = process.env.APPDATA
    || (process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Application Support')
      : (process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')));
  return path.join(base, 'devin', 'cli', 'sessions.db');
}

function hostSession() {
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

/** 会话归属：调用方递了就用（跨会话/指定），没递就向宿主要当前对话；名 = title > 宿主对话名。 */
function resolveSession(args) {
  const sid = String(args.sessionId || '').trim();
  const title = String(args.title || '').trim();
  if (sid) return { id: sid, title };
  const host = hostSession();
  return { id: host ? host.id : '', title: title || (host && host.title) || '' };
}

const store = new Store({ dataDir, kinds: normalizeKinds(null) }).load();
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
  // 起新页才弹浏览器：占住端口的是这个会话，值得弹；复用别人的页不重复弹
  if (boardUrl && !started.reused && process.env.SAIBO_NO_OPEN !== '1') {
    try {
      const { spawn } = await import('node:child_process');
      const open = process.platform === 'win32'
        ? spawn('cmd', ['/c', 'start', '', boardUrl], { detached: true, stdio: 'ignore' })
        : spawn('open', [boardUrl], { detached: true, stdio: 'ignore' });
      open.unref();
    } catch { /* 弹不出就算了，URL 照样透传 */ }
  }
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

/** Devin 会话没工作区就当场立一个——指纹拿第一句用户话。 */
function ensureWorkspace(sessionId, firstUserText, title) {
  const found = workspaceForSession(dataDir, sessionId);
  const cleanTitle = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (found) {
    // 对话名跟着宿主走：调用方每轮递当前名，变了就改账——改名自动跟
    if (cleanTitle && cleanTitle !== (found.what || found.title)) {
      const renamed = { ...found, what: cleanTitle, title: cleanTitle, updatedAt: new Date().toISOString(), rev: (found.rev || 1) + 1 };
      appendWorkspace(dataDir, renamed);
      return renamed;
    }
    return found;
  }
  const now = new Date().toISOString();
  // 名 = 对话名，兜底 sessionId（唯一归属本身就是名）；首条消息只进指纹不当名
  const name = cleanTitle || sessionId;
  const row = {
    v: 1, id: newWorkspaceId(), title: name, what: name, summary: '', content: '',
    state: 'draft', sessions: [sessionId],
    fingerprint: fingerprintOfText(firstUserText || ''),
    fingerprintHint: '', rev: 1, createdAt: now, updatedAt: now, by: 'devin-mcp'
  };
  appendWorkspace(dataDir, row);
  return row;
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
    name: 'board_autostart',
    description: '看板页常跑化：装/卸系统自启服务（脱离会话活着）。装完开机自动起，URL 固定 3210——用户要「重启后板也在」才用，默认不用装',
    inputSchema: { type: 'object', properties: {
      action: { type: 'string', description: 'install 装 | uninstall 卸' }
    }, required: ['action'] }
  }
];

async function callTool(name, args) {
  args = args || {};
  switch (name) {
    case 'board_view': {
      const s = resolveSession(args);
      const out = boardView(store, { sessionId: s.id });
      if (boardUrl) out.boardUrl = s.id
        ? boardUrl + '?sessionId=' + encodeURIComponent(s.id)
        : boardUrl;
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
        out.ledger = ledger.slice(-30).map(tip => ({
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
      const user = String(args.user || '').trim();
      const assistant = String(args.assistant || '').trim();
      const tipsText = String(args.tips || '').trim();
      if (!sid) return { ok: false, error: 'sessionId 不能空（也没从宿主解析到当前会话）' };
      if (!user && !tipsText) return { ok: false, error: 'user 和 tips 至少给一个' };
      const ws = ensureWorkspace(sid, user || tipsText.slice(0, 60), s.title);
      const seq = nextSeq(sid);
      appendTranscript(sid, [
        { seq, role: 'assistant', text: assistant, time: new Date().toISOString() },
        { seq, role: 'user', text: user, time: new Date().toISOString() }
      ]);
      const pair = { assistant, user, seqLo: seq, seqHi: seq };
      let texts;
      if (tipsText) {
        // 自蒸馏：Devin 自己就是模型——它写的贴士解析后直接落台账，零 API
        texts = settleTips(store, { workspaceId: ws.id, sessionId: sid, pair }, parseTips(tipsText));
      } else {
        texts = await harvestTurn(store, { workspaceId: ws.id, sessionId: sid, pair }, call);
      }
      // 攒够一包自动收——跟 DSH 那条 autoConsolidate 一个引擎（早退返回 null 不是 promise）
      const packed = await Promise.resolve(autoConsolidate(fakeCtx, store, {}, sid)).catch(() => null);
      notifyBoard();
      return { ok: true, workspace: ws.id, seq, tips: texts ? texts.length : 0, texts: texts || [], packed: Boolean(packed) };
    }
    case 'consolidate': {
      const sid = resolveSession(args).id;
      if (!sid) return { ok: false, error: 'sessionId 不能空（也没从宿主解析到当前会话）' };
      const out = await consolidateWorkspace(fakeCtx, store, { sessionId: sid }, {});
      notifyBoard();
      return { ok: true, ...out };
    }
    case 'board_autostart': {
      const action = String(args.action || '').trim();
      const script = process.env.PLUGIN_ROOT
        ? path.join(process.env.PLUGIN_ROOT, 'bin', 'serve.mjs')
        : fileURLToPath(new URL('./serve.mjs', import.meta.url));
      const ledgerDir = process.env.PLUGIN_DATA || dataDir;
      if (action === 'install') {
        const r = installAutostart({ dataDir: ledgerDir, script, port: 3210 });
        return { ok: true, file: r.file, url: 'http://localhost:3210', note: '开机/登录自动起；现在也已起了一份' };
      }
      if (action === 'uninstall') {
        const removed = uninstallAutostart();
        return { ok: true, removed: removed.length, files: removed };
      }
      return { ok: false, error: 'action 只能 install 或 uninstall' };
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
            ? '赛博看板页面已随本会话起在 ' + boardUrl + ' —— 把这个网址给用户，边对话边在浏览器看板。'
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
