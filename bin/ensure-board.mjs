#!/usr/bin/env node
/**
 * ensure-board — Devin 生命周期钩子递进来的扳机（hooks.json: UserPromptSubmit /
 * SessionStart）。stdin 里宿主直接给 session_id——身份不用查库猜，
 * 扳机不经过 agent，这是"发消息就有板"的确定性链路：
 *
 *   用户发消息 → 钩子跑本脚本 → 板服务在不在（不在就拉起来）
 *   → 本项目的观看桶为 0 → devin-open 开进 IDE 内置浏览器
 *
 * 幂等：观看桶有主就退；60s marker 防连发消息重复开。CLI/无 Devin 环境
 * findExtensionHosts 返空，天然静默退出。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sessionProject, activeSession } from '../lib/host-session.mjs';
import { scopeKeyFor } from '../lib/scope.mjs';
import { pickBoardHost, openIntoHost } from '../lib/devin-open.mjs';
import { ensureServer } from '../lib/ensure-server.mjs';
import { lastTurn } from '../lib/devin-turn.mjs';
import { ensureWorkspace, workspaceForSession } from '../lib/workspaces.js';
import { openMeeting } from '../lib/meetings.mjs';
import { tipCallInput, harvestTurn, turnCovered, markCovered, callModel, pendingJudges, recallContext } from '../index.js';
import { Store, defaultDataDir } from '../store.js';
import { normalizeKinds } from '../core.js';

const here = path.dirname(fileURLToPath(import.meta.url));

/** 台账目录：env > 插件布局推导（plugins_cache/data/<source-id>）> 用户默认。 */
function dataDirOf() {
  if (process.env.SAIBO_DATA_DIR) return process.env.SAIBO_DATA_DIR;
  const pluginRoot = path.dirname(here);          // .../cache/<source-id>/<sha>
  const sourceId = path.basename(path.dirname(pluginRoot));
  const cacheDir = path.dirname(path.dirname(pluginRoot));
  if (path.basename(cacheDir) === 'cache') {
    return path.join(path.dirname(cacheDir), 'data', sourceId);
  }
  return defaultDataDir();
}

const dataDir = dataDirOf();
// 开关：SAIBO_NO_WATCH=1 或台账目录丢 .board-off 文件，整链静默
if (process.env.SAIBO_NO_WATCH === '1') process.exit(0);
try { if (fs.existsSync(path.join(dataDir, '.board-off'))) process.exit(0); } catch { /* 继续 */ }

function readStdin(ms = 1500) {
  return new Promise(resolve => {
    let body = '';
    const timer = setTimeout(() => resolve(body), ms);
    process.stdin.on('data', c => { body += c; if (body.length > 65536) resolve(body); });
    process.stdin.on('end', () => { clearTimeout(timer); resolve(body); });
    process.stdin.on('error', () => { clearTimeout(timer); resolve(body); });
    if (process.stdin.isTTY) { clearTimeout(timer); resolve(body); }
  });
}

const input = await readStdin();
let sessionId = '';
try { sessionId = String(JSON.parse(input).session_id || ''); } catch { /* 空 stdin */ }
if (!sessionId) sessionId = (activeSession() || {}).id || '';

/** 往 agent 上下文注一句话（UserPromptSubmit 的 additionalContext 通道）。只发一发。 */
let injected = false;
const inject = text => {
  if (injected) return;
  injected = true;
  try {
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: text }
    }));
  } catch { /* 注不进去就算了 */ }
};

/**
 * 回灌块：在制行（常驻）+ 上一轮的贴当查询撞他卡切片/鉴碎片（按需），
 * 列空顺手补位。注入那一刻现算——吃完收账/出卡的最新账。零模型调用。
 */
function recallBlock() {
  try {
    const ws = sessionId ? workspaceForSession(dataDir, sessionId) : null;
    if (!ws) return '';
    const rstore = new Store({ dataDir, kinds: normalizeKinds(null) }).load();
    const rc = recallContext(rstore, ws.id);
    return rc.lines.length ? '\nsaibo 板面：\n' + rc.lines.join('\n') : '';
  } catch { return ''; }
}

/** 模型装配（一次定型）：dataDir/model.json > 环境变量 > 无（走鞭策/host）。 */
function modelConfig() {
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(path.join(dataDir, 'model.json'), 'utf8')) || {}; } catch { /* 没配置 */ }
  return {
    key: cfg.key || process.env.SAIBO_DEEPSEEK_KEY || process.env.DEEPSEEK_API_KEY || '',
    base: cfg.base || process.env.SAIBO_BASE_URL || 'https://api.deepseek.com',
    model: cfg.model || process.env.SAIBO_MODEL || 'deepseek-chat'
  };
}
function resolveModel() {
  const { key, base, model } = modelConfig();
  if (!key) return null;
  return input => callModel({
    base, model, key, timeoutMs: 120000, maxTokens: 4000,
    messages: [{ role: 'system', content: input.system }, { role: 'user', content: input.user }]
  });
}

/**
 * 发送 = 收账扳机（跟 harness 的轮次事件同构——平台干活不靠 agent 自觉）：
 * 读 message_nodes 重建上一轮 → 没收过 → 有模型自己蒸馏落账；没模型往上下文催。
 * seq = 用户消息 node_id，跟 saibo-mcp 的 record_turn 同一套——防重是共享的。
 */
async function harvestLastTurn(sid) {
  const turn = lastTurn(sid);
  if (!turn || !turn.pair.user) return;
  const ws = ensureWorkspace(dataDir, [sid], turn.pair.user, '');
  const store = new Store({ dataDir, kinds: normalizeKinds(null) }).load();
  if (turnCovered(store, sid, turn.userNodeId)) return;
  // 模型调用只有一份：{system,user} 装配一次（引擎的 tipCallInput）——
  // API 走 HTTP 发出去（harvestTurn 全程管线），宿主走 inject 递进来
  // （完成产物经 record_turn.tips 回递，进同一条尾巴）。传输不同，编排同一。
  const input = tipCallInput((openMeeting(dataDir, ws.id) || {}).topic, turn.pair);
  const model = resolveModel();
  if (!model) {
    inject('saibo：上一轮没收账——这是一次模型调用，请完成并把输出作为 tips 传给 saibo.record_turn（user/assistant 参数也填原文）：\n\nSYSTEM:\n'
      + input.system + '\n\nUSER:\n' + input.user + recallBlock());
    return;
  }
  try {
    const texts = await harvestTurn(store, { workspaceId: ws.id, sessionId: sid, pair: turn.pair }, model);
    markCovered(dataDir, sid, turn.userNodeId, turn.userNodeId);
    const pj = pendingJudges(store, ws.id);
    const pjNote = Object.keys(pj).length
      ? `另有 ${Object.keys(pj).length} 个会散案情待签名——案情在 record_turn/board_view 响应的 pendingJudges 里（贴束全文+前卡名），签完调 saibo.judge 递 {name,status}。`
      : '';
    inject(`saibo 已自动收账上一轮（${(texts || []).length} 贴，车间 ${ws.id}）——无需再调 saibo.record_turn。${pjNote}` + recallBlock());
  } catch { /* 收账失败下轮再说，不挡用户 */ }
}
await harvestLastTurn(sessionId);

// 收账没注（已收过/没轮）→ 回灌块单独递一发
{ const rb = recallBlock(); if (rb) inject(rb.trim()); }

const hit = await ensureServer({ dataDir, spawnPath: path.join(here, 'serve.mjs') });
if (!hit) process.exit(0);

// 观看桶 = 章，章跟落点窗走：项目会话→project:proj；无 cwd 会话→它页要落的
// 那扇窗的项目桶（页在哪窗就认哪窗的项目，session: 章只剩落点连项目都没有的
// 兜底）——无章会话的页并进落点窗桶里，跟项目页同一个身份，不再各自为政。
// board-landings.json 记下盖过的章：无 cwd 会话不用每条消息都探窗。
const proj = sessionProject(sessionId) || '';
const landingsFile = path.join(dataDir, 'board-landings.json');
let landings = {};
try { landings = JSON.parse(fs.readFileSync(landingsFile, 'utf8')) || {}; } catch { /* 头一遭 */ }
let scope = proj ? `project:${proj}` : String((landings[sessionId] || {}).scope || '');
if (scope && (hit.ping.viewers || {})[scope] > 0) process.exit(0);

const host = await pickBoardHost(proj);
if (!host) process.exit(0);
if (!proj) {
  scope = host.folders[0] ? `project:${host.folders[0]}` : `session:${sessionId}`;
  landings[sessionId] = { scope };
  try { fs.writeFileSync(landingsFile, JSON.stringify(landings)); } catch { /* 最好努力 */ }
  if ((hit.ping.viewers || {})[scope] > 0) process.exit(0);
}

const marker = path.join(dataDir, `.last-board-open-${Buffer.from(scope).toString('hex').slice(0, 16)}`);
try { if (Date.now() - fs.statSync(marker).mtimeMs < 60_000) process.exit(0); } catch { /* 没开过 */ }

const opened = await openIntoHost(
  `http://localhost:${hit.port}/?sessionId=${encodeURIComponent(sessionId)}&scope=${encodeURIComponent(scope)}`,
  host);
if (opened) { try { fs.writeFileSync(marker, String(Date.now())); } catch { /* 最好努力 */ } }
