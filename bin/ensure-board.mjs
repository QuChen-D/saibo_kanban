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
import { devinBoardOpen } from '../lib/devin-open.mjs';
import { ensureServer } from '../lib/ensure-server.mjs';
import { lastTurn } from '../lib/devin-turn.mjs';
import { ensureWorkspace, workspaceForSession } from '../lib/workspaces.js';
import { TIP_PROMPT, parseTips, parseBoundary, readTips } from '../lib/tips.js';
import { recordTurnBoundary, openMeeting } from '../lib/meetings.mjs';
import { settleTips, turnCovered, markCovered, callModel, pendingJudges, emitMeetingCards, recallContext } from '../index.js';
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
  const model = resolveModel();
  if (!model) {
    inject('saibo：上一轮还没收账。本轮收尾请把「助手输出+这条用户消息」自蒸馏调 saibo.record_turn（tips 参数：判词行 TOPIC | unchanged|新题 和 CLOSED | yes|no，贴士每行一条 STATE | CONTENT，规范见 saibo.tip_spec）。' + recallBlock());
    return;
  }
  try {
    const out = await model({
      system: TIP_PROMPT,
      user: ['CURRENT TOPIC: ' + ((openMeeting(dataDir, ws.id) || {}).topic || 'none'), '',
        '【这一回合里助手和工具的输出】', turn.pair.assistant || '（空）', '',
        '【这一轮用户说的】', turn.pair.user].join('\n')
    });
    const tips = parseTips((out && out.text) || '');
    const texts = tips.length
      ? settleTips(store, { workspaceId: ws.id, sessionId: sid, pair: turn.pair }, tips)
      : [];
    // 判词落会账本+会散出卡——跟 record_turn 的 API 路同一套工序
    const tipIds = readTips(dataDir)
      .filter(t => t.source && t.source.sessionId === sid && t.source.seqLo === turn.pair.seqLo)
      .map(t => t.id);
    const segs = recordTurnBoundary(dataDir, {
      workspaceId: ws.id, seq: turn.pair.seqLo,
      boundary: parseBoundary((out && out.text) || ''), tipIds,
      fallbackTopic: (texts && texts[0] || '').slice(0, 60) || undefined
    });
    await emitMeetingCards(store, ws.id, segs.closed, model || 'host');
    markCovered(dataDir, sid, turn.userNodeId, turn.userNodeId);
    const pj = pendingJudges(store, ws.id);
    const pjNote = Object.keys(pj).length
      ? `另有 ${Object.keys(pj).length} 个会散案情待签名——案情在 record_turn/board_view 响应的 pendingJudges 里（贴束全文+前卡名），签完调 saibo.judge 递 {name,status}。`
      : '';
    inject(`saibo 已自动收账上一轮（${tips.length} 贴，车间 ${ws.id}）——无需再调 saibo.record_turn。${pjNote}` + recallBlock());
  } catch { /* 收账失败下轮再说，不挡用户 */ }
}
await harvestLastTurn(sessionId);

// 收账没注（已收过/没轮）→ 回灌块单独递一发
{ const rb = recallBlock(); if (rb) inject(rb.trim()); }

const hit = await ensureServer({ dataDir, spawnPath: path.join(here, 'serve.mjs') });
if (!hit) process.exit(0);

// 观看桶 = 章：这个项目发消息就问「project:dir 这桶有没有人看」
const proj = sessionProject(sessionId) || '';
const scope = proj ? `project:${proj}` : `session:${sessionId}`;
if ((hit.ping.viewers || {})[scope] > 0) process.exit(0);

const marker = path.join(dataDir, `.last-board-open-${Buffer.from(scope).toString('hex').slice(0, 16)}`);
try { if (Date.now() - fs.statSync(marker).mtimeMs < 60_000) process.exit(0); } catch { /* 没开过 */ }

const opened = await devinBoardOpen(
  `http://localhost:${hit.port}/?sessionId=${encodeURIComponent(sessionId)}&scope=${encodeURIComponent(scope)}`,
  proj);
if (opened) { try { fs.writeFileSync(marker, String(Date.now())); } catch { /* 最好努力 */ } }
