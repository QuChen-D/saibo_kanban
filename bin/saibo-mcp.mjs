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
import path from 'node:path';
import readline from 'node:readline';
import { Store, defaultDataDir } from '../store.js';
import { normalizeKinds } from '../core.js';
import { createTools } from '../tools.js';
import {
  boardView, consolidateWorkspace, autoConsolidate, harvestTurn,
  foldMatter, ledgerOfMatter, callModel
} from '../index.js';
import { workspaceForSession, appendWorkspace, newWorkspaceId } from '../lib/workspaces.js';
import { fingerprintOfText } from '../lib/fingerprint.js';

const LF = String.fromCharCode(10);
const dataDir = process.env.SAIBO_DATA_DIR || defaultDataDir();
const apiKey = process.env.SAIBO_DEEPSEEK_KEY || process.env.DEEPSEEK_API_KEY || '';
const base = process.env.SAIBO_BASE_URL || 'https://api.deepseek.com';
const model = process.env.SAIBO_MODEL || 'deepseek-chat';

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
function ensureWorkspace(sessionId, firstUserText) {
  const found = workspaceForSession(dataDir, sessionId);
  if (found) return found;
  const now = new Date().toISOString();
  const title = String(firstUserText || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const row = {
    v: 1, id: newWorkspaceId(), title, what: title, summary: '', content: '',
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
      sessionId: { type: 'string', description: '会话 id（定位本车间；空则只看全局）' }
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
    name: 'record_turn',
    description: '记一回合：喂 {assistant, user}，引擎收贴士→归卷→攒够自动收纳。每轮干完活调一次。',
    inputSchema: { type: 'object', properties: {
      sessionId: { type: 'string', description: '会话/工作区标识，同一对话用同一个' },
      user: { type: 'string', description: '这轮用户说的' },
      assistant: { type: 'string', description: '这轮助手输出的' }
    }, required: ['sessionId', 'user'] }
  },
  {
    name: 'consolidate',
    description: '手动收纳：并目→折叠→发卡/拉动→殷鉴，全脚本立即跑完',
    inputSchema: { type: 'object', properties: {
      sessionId: { type: 'string' }
    }, required: ['sessionId'] }
  }
];

async function callTool(name, args) {
  args = args || {};
  switch (name) {
    case 'board_view':
      return boardView(store, { sessionId: String(args.sessionId || '') });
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
    case 'record_turn': {
      const sid = String(args.sessionId || '').trim();
      const user = String(args.user || '').trim();
      const assistant = String(args.assistant || '').trim();
      if (!sid || !user) return { ok: false, error: 'sessionId 和 user 不能空' };
      const ws = ensureWorkspace(sid, user);
      const seq = nextSeq(sid);
      appendTranscript(sid, [
        { seq, role: 'assistant', text: assistant, time: new Date().toISOString() },
        { seq, role: 'user', text: user, time: new Date().toISOString() }
      ]);
      const texts = await harvestTurn(
        store,
        { workspaceId: ws.id, sessionId: sid, pair: { assistant, user, seqLo: seq, seqHi: seq } },
        call
      );
      // 攒够一包自动收——跟 DSH 那条 autoConsolidate 一个引擎（早退返回 null 不是 promise）
      const packed = await Promise.resolve(autoConsolidate(fakeCtx, store, {}, sid)).catch(() => null);
      return { ok: true, workspace: ws.id, seq, tips: texts ? texts.length : 0, texts: texts || [], packed: Boolean(packed) };
    }
    case 'consolidate': {
      const sid = String(args.sessionId || '').trim();
      if (!sid) return { ok: false, error: 'sessionId 不能空' };
      const out = await consolidateWorkspace(fakeCtx, store, { sessionId: sid }, {});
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
          serverInfo: { name: 'saibo-kanban', version: '0.11.0' }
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
