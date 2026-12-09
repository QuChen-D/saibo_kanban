/**
 * saibo-kanban — AI 与人共用的活看板。
 *
 * 八个工具 + 一个页面（收件箱 / 看板 / 表格）+ 对话里的「kanban」弹窗。
 * 数据落在 $DSH_HOME/saibo_kanban/records.jsonl；页面通过 /saibo-kanban/api 读写。
 * 弹窗里展示本轮相关条目和 AI 本轮的看板改动（改动可回滚），不往用户消息里写任何东西。
 */
import { Store, defaultDataDir } from './store.js';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createTools } from './tools.js';
import { normalizeKinds, BoardError, STATUSES, condenseBody } from './core.js';
import { readXlsxBuffer } from './lib/xlsx.js';
import { buildImport, describeImport } from './lib/import-map.js';
import {
  buildIndex, searchIndex, hitView, buildInjectText, estimateTokens, displayTerms
} from './lib/recall.js';
import { appendRecall, recallStats } from './lib/recall-log.js';
import {
  workspaceForSession, listDrafts, appendWorkspace, readWorkspaces, newWorkspaceId, resolveWorkspace
} from './lib/workspaces.js';
import { fingerprintOf, fingerprintHintOf, fingerprintOfText, fingerprintHintOfText } from './lib/fingerprint.js';
import {
  frameCheckpoint, intentSection, readSummary, writeSummary
} from './lib/compact.js';
import {
  SEED_PROMPT, SLICE_USERS, STEP_PROMPT, foldAnchor, isUnchangedText, sliceByUsers
} from './lib/anchor.js';
import {
  TIP_BUDGET, TIP_PROMPT, appendDismiss, appendTip, parseTips, readDismiss, readTips, removeTips, scoreTips, tipsOfWorkspace
} from './lib/tips.js';
import {
  ASSIGN_PROMPT, PACK_BUDGET, SUMMARY_PROMPT, appendConsolidation, buildAssignMaterial,
  buildSummaryMaterial, eventsToDraftEntries, latestDraft, parseAssign, parseConsolidation, parseSummary,
  planAssignments, planPacks, readConsolidations
} from './lib/consolidate.js';
import { appendEvent, mergeEvent, nextEventId, readEvents, timeStamp } from './lib/events.js';

export const inject = ['tools', 'webServer'];

const STATUS_LABEL = new Map(STATUSES.map(s => [s.id, s.label]));

/** 检索索引按 store 缓存；看板事件数变了才重建。 */
const recallCache = new WeakMap();

function recallIndexFor(store) {
  const cached = recallCache.get(store);
  const rev = String(store.events);
  if (cached && cached.rev === rev) return cached.index;
  const index = buildIndex(store.items);
  recallCache.set(store, { rev, index });
  return index;
}

export function apply(ctx, config) {
  const settings = config && typeof config === 'object' ? config : {};
  const dataDir = typeof settings.dataDir === 'string' && settings.dataDir.trim()
    ? settings.dataDir
    : defaultDataDir();
  const kinds = normalizeKinds(settings.kinds);
  const store = new Store({ dataDir, kinds }).load();
  const turnState = new Map();
  const tools = createTools(store, {
    kinds,
    maxBriefChars: Number.isFinite(settings.maxBriefChars) ? settings.maxBriefChars : 4000
  });

  // AI 只拿只读工具。看板是任务管理，只在收口（完结/搁置/待办）时由人触发产生；
  // 中心卡只在刷新时变。写能力不在 AI 手里，就不存在「它会不会去写」这个问题。
  const READ_ONLY_TOOLS = new Set(['board_brief', 'board_search']);
  for (const tool of tools) {
    if (!READ_ONLY_TOOLS.has(tool.name)) continue;
    ctx.effect(() => ctx.tools.register(tool), `saibo-kanban: ${tool.name}`);
  }

  // AI 手上没有写工具，也就不需要往提示词里写「怎么用」「不要用」——那是补丁。

  // 收到用户消息时，把「上一段 AI 输出 + 这几句用户话」收成贴士。
  // 不放在轮末：轮末的 AI 输出还没被裁决，80% 会跑题，等用户下一句一定会同意或纠正。
  ctx.effect(() => ctx.on('session/event', (session, event) => {
    if (process.env.SAIBO_DEBUG) console.error('[saibo] hook hit', event && event.type);
    try {
      trackTurn(store, turnState, session, event);
      if (event && event.type === 'user/message' && session) {
        const id = session.id;
        const state = turnState.get(id);
        const startedAt = state && state.startTime;
        const job = (async () => {
          const pair = pendingPair(store, session, event);
          if (!pair.user) return;
          const print = workspaceFingerprint(ctx, id, store);
          const workspace = ensureWorkspace(store, id, print, 'tips');
          await harvestTips(ctx, store, settings, id, workspace.id, pair, startedAt);
        })().finally(() => { if (harvestInFlight.get(id) === job) harvestInFlight.delete(id); });
        harvestInFlight.set(id, job);
        // 收完贴士看一眼攒够一包没有；够了就自己压一次，不等人点
        job.then(() => autoConsolidate(ctx, store, settings, id)).catch(() => {});
      }
    } catch (error) {
      if (process.env.SAIBO_DEBUG) console.error('[saibo] session/event hook:', error);
    }
  }), 'saibo-kanban: 轮次跟踪');

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/saibo-kanban/api',
    handler: async (req, res) => {
      if (req.method !== 'POST') {
        res.writeHead(405, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'method not allowed' }));
        return;
      }
      try {
        const payload = await readJsonBody(req);
        const result = await dispatch(ctx, store, settings, turnState, payload.method, payload.args || {});
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, result }));
      } catch (error) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          ok: false,
          error: error && error.message ? error.message : 'unknown error',
          code: error && error.code ? error.code : undefined
        }));
      }
    }
  }), 'saibo-kanban: /saibo-kanban/api');
}

async function dispatch(ctx, store, settings, turnState, method, args) {
  switch (method) {
    case 'list': {
      const result = store.list({ limit: 2000 });
      return { items: result.items.map(publicItem), total: result.total };
    }
    case 'get': {
      const item = store.get(args.id);
      return { item: publicItem(item), history: store.history(args.id) };
    }
    case 'create': {
      const item = store.record({
        title: args.title,
        kind: args.kind || 'task',
        scope: args.scope || '',
        body: args.body || '',
        at: args.at || '',
        status: args.status || 'backlog'
      }, { by: 'human', note: '页面新建' });
      return { item: publicItem(item) };
    }
    case 'update': {
      const result = store.update(args.id, args.patch || {}, {
        by: 'human',
        expectedRev: args.expectedRev,
        note: args.note || '页面修改'
      });
      return { item: publicItem(result.item), changed: result.changed, changes: result.changes };
    }
    case 'rollback': {
      const result = store.rollback(args.id, args.rev, { by: 'human', note: args.note || `回滚到 r${args.rev}` });
      return { item: publicItem(result.item) };
    }
    case 'delete': {
      const result = store.remove(args.id, { by: 'human' });
      return { id: result.id, title: result.title, removed: result.removed, repaired: result.repaired };
    }
    case 'brief': {
      return { markdown: store.brief({}) };
    }
    case 'import.preview': {
      const plan = buildImport(readXlsxBuffer(decodeData(args.data)));
      return { summary: describeImport(plan) };
    }
    case 'import.apply': {
      const plan = buildImport(readXlsxBuffer(decodeData(args.data)));
      return applyPlan(store, plan, args.includeNotes === true);
    }
    case 'recall': {
      return recallTurn(ctx, store, args, settings);
    }
    case 'workspace': {
      return workspaceView(ctx, store, turnState, args, settings);
    }
    case 'workspace.close': {
      return closeWorkspace(ctx, store, turnState, args, settings);
    }
    case 'workspace.summarize': {
      return summarizeWorkspace(ctx, store, turnState, args, settings);
    }
    case 'workspace.consolidate': {
      return consolidateWorkspace(ctx, store, args, settings);
    }
    case 'workspace.save': {
      return saveWorkspace(ctx, store, args);
    }
    case 'drafts.list': {
      return { drafts: listDrafts(store.dataDir) };
    }
    case 'docs.list': {
      return { docs: listDocs(store.dataDir) };
    }
    case 'docs.get': {
      return getDoc(store.dataDir, args.id);
    }
    case 'docs.save': {
      return saveDocBody(store.dataDir, args.id, args.body);
    }
    case 'recall.stats': {
      return recallStats(store.dataDir, Number.isFinite(args.days) ? args.days : 1);
    }
    case 'turn.changes': {
      const sessionId = typeof args.sessionId === 'string' ? args.sessionId : '';
      const state = turnState.get(sessionId);
      if (!state || !Array.isArray(state.changes) || state.changes.length === 0) return { changes: [] };
      if (args.messageId && state.lastAssistantId && args.messageId !== state.lastAssistantId) {
        return { changes: [] };
      }
      return { messageId: state.lastAssistantId, changes: state.changes };
    }
    default:
      throw new Error(`未知方法: ${method}`);
  }
}

/** 活会话的消息列表。 */
function sessionMessages(ctx, sessionId) {
  if (!sessionId) throw new BoardError('NO_SESSION', '缺少会话 id，读不到消息');
  const sessions = ctx.get('sessions');
  if (!sessions) throw new BoardError('NO_SESSIONS', '运行时没有会话服务');
  const session = sessions.get(sessionId);
  if (!session) throw new BoardError('NO_SESSION', '这个会话不在内存里了，请刷新页面再试');
  try {
    return session.deriveMessages();
  } catch (error) {
    throw new BoardError('NO_MESSAGES', '读取会话消息失败');
  }
}

/** 这段对话的指纹；取不到消息就返回空，认领那一步会跳过。 */
/**
 * 身份取「会话文件里的第一句原话」。
 *
 * 不能取 deriveMessages()：那是压缩之后的表面，第一条会变成 checkpoint，
 * 指纹跟着变，换个会话 id 就认不回原来的工作区了。文件里的第一句永远不变。
 * 只解到找到第一条就停，不把整个文件读完。
 */
function firstUserTextFromSessionFile(store, sessionId) {
  const file = findSessionFile(store, sessionId);
  if (!file) return '';
  const buf = fs.readFileSync(file);
  const hit = index => buf[index] === ZSTD_MAGIC[0] && buf[index + 1] === ZSTD_MAGIC[1]
    && buf[index + 2] === ZSTD_MAGIC[2] && buf[index + 3] === ZSTD_MAGIC[3];
  let start = -1;
  for (let i = 0; i < buf.length - 3; i += 1) {
    if (!hit(i)) continue;
    if (start >= 0) {
      const found = scanFramesForFirstUser(buf.subarray(start, i));
      if (found) return found;
    }
    start = i;
  }
  if (start >= 0) {
    try { return scanFramesForFirstUser(buf.subarray(start)) || ''; } catch { /* 坏帧 */ }
  }
  return '';
}

function scanFramesForFirstUser(frame) {
  let text = '';
  try { text = zlib.zstdDecompressSync(frame).toString('utf8'); } catch { return ''; }
  for (const line of text.split(LF)) {
    if (!line) continue;
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    if (rec.type !== 'user/message') continue;
    const content = (rec.data && rec.data.content) || (rec.data && rec.data.message && rec.data.message.content);
    const body = textOfContent(content).trim();
    if (!body) continue;
    if (body.startsWith('This is an automatically generated checkpoint')) continue;
    if (isRuntimeOnly(body)) continue;
    const clean = String(cleanUserText(body)).replace(/\s+/g, ' ').trim();
    if (clean) return clean;
  }
  return '';
}

export { workspaceFingerprint };

/** 认领或新建草稿。贴士要挂宿主，所以这一步必须成功。 */
function ensureWorkspace(store, sessionId, print, by) {
  const found = resolveWorkspace(store.dataDir, sessionId, print.hash, print.hint);
  if (found) return found;
  const now = new Date().toISOString();
  const created = {
    v: 1,
    id: newWorkspaceId(),
    title: '',
    summary: '',
    what: '',
    content: '',
    state: 'draft',
    sessions: [sessionId],
    docId: '',
    fingerprint: print.hash,
    fingerprintHint: print.hint,
    rev: 1,
    createdAt: now,
    updatedAt: now,
    by: by || 'view'
  };
  appendWorkspace(store.dataDir, created);
  return created;
}

function workspaceFingerprint(ctx, sessionId, store) {
  try {
    if (store) {
      const fromFile = firstUserTextFromSessionFile(store, sessionId);
      if (fromFile) {
        return { hash: fingerprintOfText(fromFile), hint: fingerprintHintOfText(fromFile) };
      }
    }
  } catch { /* 读不到文件就退回运行时消息 */ }
  try {
    const messages = sessionMessages(ctx, sessionId);
    return { hash: fingerprintOf(messages), hint: fingerprintHintOf(messages) };
  } catch {
    return { hash: '', hint: '' };
  }
}

/** 取这一轮的用户消息 + 助手消息，供召回当查询。 */
function resolveTurn(ctx, args) {
  if (typeof args.text === 'string' && args.text.trim()) {
    return { user: args.text, prevUser: '', assistant: '', messageId: '' };
  }
  const sessionId = typeof args.sessionId === 'string' ? args.sessionId : '';
  const messages = sessionMessages(ctx, sessionId);
  const start = typeof args.messageId === 'string' && args.messageId
    ? messages.findIndex(m => m && m.id === args.messageId)
    : messages.length - 1;
  if (start < 0) throw new BoardError('NO_MESSAGE', '找不到这条消息');
  const picked = pickTextMessage(messages, start);
  const anchorIndex = picked ? messages.indexOf(picked.message) : start;
  let user = '';
  let prevUser = '';
  let userIndex = -1;
  for (let i = anchorIndex; i >= 0; i -= 1) {
    const message = messages[i];
    if (!message || message.role !== 'user') continue;
    const text = messageText(message);
    if (!text) continue;
    user = text;
    userIndex = i;
    break;
  }
  for (let i = userIndex - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (!message || message.role !== 'user') continue;
    const text = messageText(message);
    if (!text) continue;
    prevUser = text;
    break;
  }
  return {
    user,
    prevUser,
    assistant: picked ? picked.text : '',
    messageId: picked ? picked.message.id : ''
  };
}

/** 只读召回：算一遍相关条目并记账，不注入模型。 */
function recallTurn(ctx, store, args, settings) {
  const turn = resolveTurn(ctx, args);
  const parts = [];
  if (turn.user) parts.push({ text: turn.user, weight: 1 });
  if (turn.prevUser && turn.user.length < 8) parts.push({ text: turn.prevUser, weight: 0.7 });
  if (turn.assistant) parts.push({ text: turn.assistant.slice(0, 1500), weight: 0.4 });

  const threshold = Number.isFinite(settings.recallThreshold) ? settings.recallThreshold : 3;
  const previewLimit = Number.isFinite(settings.recallPreviewLimit) ? settings.recallPreviewLimit : 5;
  const injectLimit = Number.isFinite(settings.recallInjectLimit) ? settings.recallInjectLimit : 4;
  const ranked = searchIndex(recallIndexFor(store), store.items, parts, { limit: previewLimit, threshold });
  const views = ranked.map(hit => hitView(hit, store));
  const injectText = buildInjectText(views, { limit: injectLimit });
  const injectTokens = estimateTokens(injectText);
  const terms = displayTerms(ranked, 6);
  const hitRows = views.filter(view => view.reason !== '低分' && view.reason !== '泛词').length;
  const recallId = `rc-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

  appendRecall(store.dataDir, {
    v: 1,
    recallId,
    time: new Date().toISOString(),
    sessionId: typeof args.sessionId === 'string' ? args.sessionId : '',
    messageId: turn.messageId || '',
    terms,
    hitRows,
    candidateRows: views.length,
    injectText,
    injectTokens,
    injected: false,
    actualTokens: 0
  });

  return {
    recallId,
    messageId: turn.messageId,
    query: { user: turn.user.slice(0, 120), terms },
    views,
    threshold,
    injectText,
    injectTokens,
    displayTokens: 0,
    stats: recallStats(store.dataDir, 1)
  };
}

/**
 * 运行时会往会话里追加上下文块——`<system-reminder>…`、`## Runtime context`、
 * `Current working directory:`、`Time sampled while preparing turn …`。
 * 它们挂在 user 角色消息里，但不该拿来当话题。
 */
const RUNTIME_TAIL = /(?:<system-reminder>|##\s*Runtime context|Current working directory:|Current DSH file policy:|Time sampled while preparing turn)[\s\S]*$/i;
const RUNTIME_HEAD = /^(?:<system-reminder>|##\s*Runtime context|Current working directory:|Current DSH file policy:|Time sampled while preparing turn|This is an automatically generated checkpoint)/i;

function cleanUserText(text) {
  const out = String(text || '').replace(RUNTIME_TAIL, '');
  return out.replace(/\s+/g, ' ').trim();
}

function isRuntimeOnly(text) {
  const t = String(text || '').trim();
  if (!t) return true;
  return RUNTIME_HEAD.test(t);
}

/**
 * 工作区：这个会话最近在聊什么 × 看板上有什么。
 * 查询用最近几条用户消息拼（不是只取最后一句），节点比单轮召回更稳，
 * 换一轮对话图不会整体重排。本轮改动直接算满权，排在最里圈。
 */
export function workspaceView(ctx, store, turnState, args, settings) {
  const sessionId = typeof args.sessionId === 'string' ? args.sessionId : '';
  const messages = sessionMessages(ctx, sessionId);

  const users = [];
  for (let i = messages.length - 1; i >= 0 && users.length < 4; i -= 1) {
    const message = messages[i];
    if (!message || message.role !== 'user') continue;
    const raw = messageText(message);
    if (!raw || isRuntimeOnly(raw)) continue;
    const text = cleanUserText(raw);
    if (text) users.push(text);
  }
  if (users.length === 0) {
    return { sessionId, topic: '', nodes: [], changes: [], terms: [], stats: recallStats(store.dataDir, 1) };
  }

  const topic = users[0].replace(/\s+/g, ' ').trim().slice(0, 42);
  const WEIGHTS = [1, 0.85, 0.7, 0.55];
  const parts = users.map((text, i) => ({ text, weight: WEIGHTS[i] || 0.5 }));

  const threshold = Number.isFinite(settings.recallThreshold) ? settings.recallThreshold : 3;
  const limit = Number.isFinite(settings.workspaceLimit) ? settings.workspaceLimit : 12;
  const ranked = searchIndex(recallIndexFor(store), store.items, parts, { limit, threshold });
  const views = ranked.map(hit => hitView(hit, store));
  let maxScore = 0;
  for (const view of views) if (view.score > maxScore) maxScore = view.score;

  const state = turnState.get(sessionId);
  const messageId = typeof args.messageId === 'string' ? args.messageId : '';
  const changes = state && Array.isArray(state.changes)
    && (!messageId || !state.lastAssistantId || messageId === state.lastAssistantId)
    ? state.changes : [];

  const byId = new Map();
  for (const view of views) {
    const ratio = maxScore > 0 ? view.score / maxScore : 0;
    byId.set(view.id, { ...view, w: Number((0.35 + 0.65 * ratio).toFixed(2)), changed: false });
  }
  for (const change of changes) {
    const prev = byId.get(change.id);
    byId.set(change.id, {
      id: change.id,
      title: change.title,
      status: change.status,
      statusLabel: change.statusLabel,
      kind: change.kind,
      scope: change.scope || '',
      rev: change.rev,
      body: change.body || (prev ? prev.body : ''),
      score: prev ? prev.score : 0,
      coverage: prev ? prev.coverage : 0,
      reason: prev ? prev.reason : '本轮改动',
      matched: prev ? prev.matched : [],
      historyLine: prev ? prev.historyLine : '',
      previousRev: change.previousRev,
      created: !!change.created,
      w: 1,
      changed: true
    });
  }

  const nodes = [...byId.values()].sort((a, b) => b.w - a.w);

  // 工作区：AI 写过的中心摘要就是中心卡；顺带保证草稿文档已经落盘
  const print = workspaceFingerprint(ctx, sessionId, store);
  let workspace = resolveWorkspace(store.dataDir, sessionId, print.hash, print.hint);
  // 草稿在第一句话就该存在：贴士归属草稿，没有草稿贴士就没有宿主。
  if (!workspace) workspace = ensureWorkspace(store, sessionId, print, 'view');
  if (workspace && !workspace.docId) {
    const docId = `d-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const body = [`# ${workspace.title}`, '', `> 草稿 · ${workspace.updatedAt || ''}`, '', workspace.summary || '', ''].join('\n');
    const bytes = writeDocFile(store.dataDir, docId, body);
    appendDocIndex(store.dataDir, {
      v: 1, id: docId, title: workspace.title, sessionId,
      time: new Date().toISOString(), bytes, state: 'draft', note: '工作区草稿'
    });
    appendWorkspace(store.dataDir, { ...workspace, docId, updatedAt: new Date().toISOString() });
    workspace = { ...workspace, docId };
  }
  const focus = workspace
    ? {
      id: workspace.id,
      what: workspace.what || workspace.title || '',
      content: workspace.content || workspace.summary || '',
      state: workspace.state || 'draft',
      docId: workspace.docId || '',
      updatedAt: workspace.updatedAt || ''
    }
    : null;
  const terms6 = displayTerms(ranked, 6);

  // 圈：以中心卡 + 最近一轮贴士为查询包，给所有贴士打分。
  // 最近一轮的贴士不管分值都在圈内；其余按分值过阈值。圈内不设数量上限。
  // 只取这个草稿自己的贴士：贴士归属草稿，草稿归属对话，别的对话的东西不混进来。
  const allTips = workspace ? tipsOfWorkspace(readTips(store.dataDir), workspace.id, workspace.sessions) : [];
  // 「最近一轮」只能算这个会话的——贴士是全局池子，别的对话的最后一轮不能顶掉这里的。
  let lastTurnAt = '';
  for (const tip of allTips) {
    if (!tip.source || tip.source.sessionId !== sessionId) continue;
    const at = tip.source.turnStartedAt ? tip.source.turnStartedAt : '';
    if (at > lastTurnAt) lastTurnAt = at;
  }
  const recentIds = allTips
    .filter(tip => tip.source && tip.source.sessionId === sessionId && tip.source.turnStartedAt === lastTurnAt)
    .map(tip => tip.id);
  const query = [focus ? focus.what : '', focus ? focus.content : '', ...allTips.filter(t => recentIds.includes(t.id)).map(t => t.text)].join(LF);
  const dismissedBy = new Map();
  for (const entry of readDismiss(store.dataDir)) {
    if (entry.workspaceId && workspace && entry.workspaceId !== workspace.id) continue;
    dismissedBy.set(entry.tipId, (dismissedBy.get(entry.tipId) || 0) + 1);
  }
  // 不按阈值切了：总量由进度条压住，所以贴士全部上圈。
  // 分值只用来排布（越相关越靠里），不再决定谁上圈。
  const scored = scoreTips(allTips, query, { recentIds, threshold: 0 });
  const ordered = scored.items.slice().sort((a, b) => (b.recent - a.recent) || (b.score - a.score));
  const tipBudget = Number.isFinite(settings.workspaceTipBudget) ? settings.workspaceTipBudget : TIP_BUDGET;
  const tipTokens = allTips.reduce((sum, tip) => sum + estimateTokens(tip.text), 0);
  const circle = { items: ordered, total: ordered.length };
  const circleNode = (tip, index) => ({
    id: tip.id,
    title: String(tip.text || '').slice(0, 60),
    body: String(tip.text || ''),
    kind: 'tip',
    status: 'tip',
    statusLabel: tip.recent ? '刚记的' : '贴士',
    scope: '',
    rev: 1,
    score: tip.score,
    coverage: 0,
    reason: '分值 ' + tip.score,
    matched: [],
    historyLine: '',
    w: Number((0.35 + 0.65 * (tip.score || 0)).toFixed(2)),
    changed: Boolean(tip.recent),
    recent: Boolean(tip.recent),
    dismissed: dismissedBy.get(tip.id) || 0,
    order: index
  });

  appendRecall(store.dataDir, {
    v: 1,
    recallId: `ws-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    time: new Date().toISOString(),
    sessionId,
    messageId,
    terms: terms6,
    hitRows: ordered.length,
    candidateRows: circle.total,
    injectText: '',
    injectTokens: 0,
    injected: false,
    actualTokens: 0
  });

  return {
    sessionId,
    topic,
    focus,
    nodes: ordered.map(circleNode),
    tips: ordered.map(circleNode),
    allTips: ordered.map(circleNode),
    tipStats: {
      total: ordered.length,
      tokens: tipTokens,
      budget: tipBudget,
      ratio: tipBudget > 0 ? Number((tipTokens / tipBudget).toFixed(3)) : 0,
      lastTurn: lastTurnAt
    },
    consolidation: latestDraft(store.dataDir, workspace.id),
    epoch: Number.isFinite(Number(workspace.epoch)) ? Number(workspace.epoch) : 1,
    events: readEvents(store.dataDir, workspace.id, {
      epoch: Number.isFinite(Number(workspace.epoch)) ? Number(workspace.epoch) : 1
    }).map(event => ({
      id: event.id,
      title: event.title,
      summary: event.summary,
      turns: (event.turns || []).map(turn => ({ when: turn.when, text: turn.text })),
      rev: event.rev
    })),
    changes,
    terms: terms6,
    threshold,
    stats: recallStats(store.dataDir, 1)
  };
}

/** 文档：一篇 md 一个文件，索引追加在 docs.jsonl（只追加，列表按 id 取最后一条）。 */
function docsDir(dataDir) { return path.join(dataDir, 'docs'); }

function docsIndexPath(dataDir) { return path.join(dataDir, 'docs.jsonl'); }

export function listDocs(dataDir) {
  const file = docsIndexPath(dataDir);
  if (!fs.existsSync(file)) return [];
  const byId = new Map();
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line);
      if (!entry || !entry.id) continue;
      byId.set(entry.id, { ...(byId.get(entry.id) || {}), ...entry });
    } catch { /* 坏行跳过 */ }
  }
  return [...byId.values()].sort((a, b) => String(b.time).localeCompare(String(a.time)));
}

function assertDocId(id) {
  if (typeof id !== 'string' || !/^d-[a-z0-9]+$/.test(id)) throw new BoardError('BAD_DOC_ID', '文档 id 不对');
  return id;
}

export function getDoc(dataDir, id) {
  assertDocId(id);
  const file = path.join(docsDir(dataDir), `${id}.md`);
  if (!fs.existsSync(file)) throw new BoardError('NO_DOC', '找不到这篇文档');
  const entry = listDocs(dataDir).find(doc => doc.id === id) || { id, title: id, time: '' };
  return { ...entry, body: fs.readFileSync(file, 'utf8') };
}

function writeDocFile(dataDir, id, body) {
  const dir = docsDir(dataDir);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${id}.md`), body, 'utf8');
  return Buffer.byteLength(body, 'utf8');
}

function appendDocIndex(dataDir, entry) {
  fs.appendFileSync(docsIndexPath(dataDir), JSON.stringify(entry) + '\n', 'utf8');
}

function firstLine(text) {
  for (const raw of String(text || '').split('\n')) {
    const line = raw.replace(/^#+\s*/, '').trim();
    if (line) return line.slice(0, 80);
  }
  return '';
}

export function saveDocBody(dataDir, id, body) {
  if (typeof body !== 'string') throw new BoardError('BAD_BODY', '正文必须是文本');
  const doc = getDoc(dataDir, id);
  const bytes = writeDocFile(dataDir, id, body);
  const entry = {
    v: 1,
    id,
    title: firstLine(body) || doc.title,
    sessionId: doc.sessionId || '',
    time: new Date().toISOString(),
    bytes,
    note: '编辑'
  };
  appendDocIndex(dataDir, entry);
  return { id, title: entry.title, time: entry.time, bytes };
}

function pickScope(nodes) {
  const counts = new Map();
  for (const node of nodes) {
    const scope = String(node.scope || '').trim();
    if (!scope) continue;
    counts.set(scope, (counts.get(scope) || 0) + 1);
  }
  let best = '';
  let bestCount = 0;
  for (const [scope, count] of counts) {
    if (count > bestCount) { best = scope; bestCount = count; }
  }
  return best;
}

/** 完结写成的一条记录：标题是这段在做什么，正文带上关联和本轮改动。 */
function renderRecord({ related, changed }) {
  const lines = [];
  const ids = related.slice(0, 10).map(node => node.id);
  lines.push('关联：' + (ids.length ? ids.join('、') + (related.length > ids.length ? ` 等 ${related.length} 条` : '') : '无'));
  lines.push(changed.length
    ? '本轮改动：' + changed.map(node => node.title).join('；')
    : '本轮没有改动看板。');
  return lines.join('\n');
}

/** 搁置写成的文档：一篇 md，人可以直接打开改。 */
function renderDoc({ title, view, related, changed }) {
  const now = new Date();
  const pad = value => String(value).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
  const lines = [];
  lines.push(`# ${title}`);
  lines.push('');
  lines.push(`> 搁置 · ${stamp} · 来源会话 ${view.sessionId || '—'}`);
  lines.push('');
  lines.push('## 在聊什么');
  lines.push('');
  lines.push(view.topic || '—');
  lines.push('');
  lines.push('## 相关的看板条目');
  lines.push('');
  if (!related.length) lines.push('（无）');
  for (const node of related) {
    lines.push(`- ${node.title}（${node.statusLabel}${node.scope ? ' · ' + node.scope : ''} · ${node.id}）`);
  }
  lines.push('');
  lines.push('## 本轮改动');
  lines.push('');
  if (!changed.length) lines.push('（无）');
  for (const node of changed) lines.push(`- ${node.title}（${node.statusLabel} · ${node.id}）`);
  lines.push('');
  lines.push('## 下一步');
  lines.push('');
  lines.push('（待补）');
  return lines.join('\n') + '\n';
}

/**
 * 工作区收尾：
 *   done   → 写一条「已完成」的看板记录
 *   todo   → 写一条「待办」的看板记录
 *   shelve → 存成一篇 md 文档，不进看板
 */
/**
 * 刷新中心卡：不调模型、不经对话通道，直接从"这个工作区的关联卡片"里按时间排出来拼一段。
 * 之前走 agent.followup 会以用户消息的形式漏到对话里，那条路封掉了。
 */
/** 机械摘要：关联卡片按时间排。模型没开或失败时用它兜底。 */



/**
 * 调一次模型；失败只回原因，不抛。messages 就是 OpenAI 那套 { role, content }。
 * maxTokens 要按用途给：压摘要照 DSH 给到 headroom（65536），写卡片几千就够。
 */
async function callModel({ base, model, key, messages, timeoutMs, maxTokens }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs || 30000);
  try {
    const response = await fetch(base.replace(/\/$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
      body: JSON.stringify({
        model,
        temperature: 0.3,
        max_tokens: Number.isFinite(maxTokens) && maxTokens > 0 ? maxTokens : 4000,
        messages: Array.isArray(messages) ? messages : []
      }),
      signal: controller.signal
    });
    const raw = await response.text();
    let data = null;
    try { data = JSON.parse(raw); } catch { data = null; }
    const choice = data && data.choices && data.choices[0] ? data.choices[0] : null;
    const message = choice && choice.message ? choice.message : null;
    const text = message ? String(message.content || '').trim() : '';
    const finish = choice && choice.finish_reason ? String(choice.finish_reason) : '';
    if (text) return { text, reason: '', finish };
    if (!response.ok) return { text: '', reason: 'http' + response.status + ':' + raw.slice(0, 200), finish };
    if (finish === 'length') return { text: '', reason: 'max-tokens', finish };
    if (message && message.reasoning_content) return { text: '', reason: 'only-reasoning', finish };
    return { text: '', reason: 'shape:' + raw.slice(0, 200), finish };
  } catch (error) {
    return { text: '', reason: 'exception:' + (error && error.message ? error.message : 'unknown'), finish: '' };
  } finally {
    clearTimeout(timer);
  }
}

/** 取最近若干条消息拼成上下文文本。 */

const OWNER_RE = /归属[：:]\s*(w-[a-z0-9]+)/i;

function cardWhen(card) {
  return String(card.createdAt || card.updatedAt || '');
}

/**
 * "这件事"的范围：先看归属到本工作区的卡和本轮改动落在哪个范围，
 * 都没有才退回收回里最靠前的几条。范围定下来，时间线就只取这个范围的卡，
 * 否则召回会把别的项目的卡混进来（之前 G14 建表、G3 工作流全混进看板的时间线）。
 */
function workspaceScope(store, view, workspace) {
  const id = workspace ? workspace.id : '';
  const counts = new Map();
  const bump = card => {
    const scope = String((card && card.scope) || '').trim();
    if (!scope) return;
    counts.set(scope, (counts.get(scope) || 0) + 1);
  };
  if (id) {
    for (const item of store.items.values()) {
      if (!item || item.mergedInto || item.archived) continue;
      const match = OWNER_RE.exec(String(item.body || ''));
      if (match && match[1] === id) bump(item);
    }
  }
  for (const card of view.changes || []) bump(card);
  if (counts.size === 0) {
    for (const card of (view.nodes || []).slice(0, 6)) bump(card);
  }
  let best = '';
  let bestCount = 0;
  for (const [scope, count] of counts) {
    if (count > bestCount) { best = scope; bestCount = count; }
  }
  return best;
}

/**
 * 这件事的卡：同范围的 + 归属到本工作区的 + 本轮改的，去重后按时间从早到晚排。
 * 中心卡要的是"来龙去脉"，所以顺序是时间，不是相关度。
 */
export function timelineFor(store, view, workspace) {
  const id = workspace ? workspace.id : '';
  const byId = new Map();
  const push = card => {
    if (!card || !card.id || byId.has(card.id)) return;
    byId.set(card.id, card);
  };
  const scope = workspaceScope(store, view, workspace);
  if (scope) {
    for (const item of store.items.values()) {
      if (!item || item.mergedInto || item.archived) continue;
      if (String(item.scope || '').trim() === scope) push(item);
    }
  }
  if (id) {
    for (const item of store.items.values()) {
      if (!item || item.mergedInto || item.archived) continue;
      const match = OWNER_RE.exec(String(item.body || ''));
      if (match && match[1] === id) push(item);
    }
  }
  for (const node of view.changes || []) push(node);
  if (byId.size === 0) {
    for (const node of view.nodes || []) push(node);
  }
  const cards = [...byId.values()].sort((a, b) => cardWhen(a).localeCompare(cardWhen(b)));
  return cards.slice(0, 60);
}

/** 「0.8.28: 修了xxx」这种是修复清单，不是设计也不是过程，别喂给模型。 */
function isChore(card) {
  const title = String((card && card.title) || '');
  return (card && card.kind) === 'task' && /^0\.\d/.test(title);
}

export function timelineText(cards, includeChores) {
  const ideas = includeChores ? cards : cards.filter(card => !isChore(card));
  const chores = cards.length - cards.filter(card => isChore(card)).length;
  const lines = ideas.map((card, index) => {
    const when = cardWhen(card).slice(0, 10);
    const state = card.statusLabel || STATUS_LABEL.get(card.status) || card.status || '';
    const kind = card.kind === 'decision' ? '决策' : card.kind === 'pitfall' ? '坑' : card.kind === 'design' ? '设计' : '';
    const head = [state, kind, card.scope].filter(Boolean).join(' · ');
    const body = String(card.body || '').replace(/\s+/g, ' ').slice(0, 180);
    return (index + 1) + '. ' + when + ' · ' + head + ' · ' + card.title + (body ? '：' + body : '');
  }).join('\n');
  if (!includeChores && chores > 0) {
    return lines + '\n（另有 ' + chores + ' 次按版本号的修复，属于工程细节，没有列在这里）';
  }
  return lines;
}

const LF = String.fromCharCode(10);

function firstColon(line) {
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === '：' || line[i] === ':') return i;
  }
  return -1;
}

/** 读「标题：…」+「内容：…」，内容可以多行。 */
export function parseNorthStar(text) {
  const out = { what: '', content: '' };
  let inContent = false;
  for (const raw of String(text || '').split(LF)) {
    const line = raw.trim();
    if (!line) {
      if (inContent && out.content) out.content += LF;
      continue;
    }
    const cut = firstColon(line);
    const head = cut > 0 ? line.slice(0, cut).trim() : '';
    if (head === '标题') { out.what = line.slice(cut + 1).trim(); inContent = false; continue; }
    if (head === '内容') { out.content = line.slice(cut + 1).trim(); inContent = true; continue; }
    if (inContent) out.content += (out.content ? LF : '') + line;
  }
  out.what = out.what.trim();
  out.content = out.content.trim();
  return out;
}

const SESSION_FILE = 'session.v4.jsonl.zstd';
const ZSTD_MAGIC = [0x28, 0xb5, 0x2f, 0xfd];

function sessionsRoot(store) {
  return path.join(path.dirname(store.dataDir), 'sessions');
}

/** 会话文件：<home>/sessions/<分组>/<sessionId>/session.v4.jsonl.zstd */
function findSessionFile(store, sessionId) {
  const root = sessionsRoot(store);
  if (!fs.existsSync(root)) return '';
  let groups = [];
  try { groups = fs.readdirSync(root, { withFileTypes: true }); } catch { return ''; }
  for (const group of groups) {
    if (!group.isDirectory()) continue;
    const candidate = path.join(root, group.name, sessionId, SESSION_FILE);
    if (fs.existsSync(candidate)) return candidate;
  }
  return '';
}

/** 会话文件是 zstd 多帧追加的，按魔数切开逐帧解。 */
function decompressSession(file) {
  const buf = fs.readFileSync(file);
  const hit = index => buf[index] === ZSTD_MAGIC[0] && buf[index + 1] === ZSTD_MAGIC[1]
    && buf[index + 2] === ZSTD_MAGIC[2] && buf[index + 3] === ZSTD_MAGIC[3];
  let text = '';
  let start = -1;
  for (let i = 0; i < buf.length - 3; i += 1) {
    if (!hit(i)) continue;
    if (start >= 0) {
      try { text += zlib.zstdDecompressSync(buf.subarray(start, i)).toString('utf8'); } catch { /* 坏帧跳过 */ }
    }
    start = i;
  }
  if (start >= 0) {
    try { text += zlib.zstdDecompressSync(buf.subarray(start)).toString('utf8'); } catch { /* 坏帧跳过 */ }
  }
  return text;
}

function textOfContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter(part => part && part.type === 'text' && typeof part.text === 'string')
    .map(part => part.text).join(LF);
}

/**
 * 全文：用户原话原样 + 助手正文原样，带 record seq 方便下次只取增量。
 *
 * 不要思考、工具调用、工具结果——这个会话里它们占了 95.7% 的字，
 * 对「这个人到底要干什么」几乎没有贡献，却会把压缩成本抬十倍。
 */
/**
 * 会话全文，按 DSH 压缩材料那样读：用户原话、助手正文、工具调用、工具结果，全都要。
 *
 * 工具那部分挂到同一轮的助手块里，这样 user/assistant 还是交替的，
 * 一条消息既能单独切段，也不会把工具结果和它对应的调用拆散。
 */
/** 每轮助手只留第一句，上限 90 字——成功案例里就是这么抽的。 */
function firstSentenceOf(text) {
  const line = String(text || '').replace(/\s+/g, ' ').trim();
  const match = line.match(/^(.{0,90}?[。！？.!?])/);
  return (match ? match[1] : line.slice(0, 90)).trim();
}

/**
 * 意图流：每条用户原话（全文）+ 每轮助手的第一句。
 *
 * 这是成功案例第一步的材料形状：这个会话 403 行、38,712 字符。
 * 思考、工具调用、工具结果一律不要——它们占了原文 95% 以上，对「这个人要什么」没贡献。
 */
export function intentStreamFromSessionFile(store, sessionId) {
  const file = findSessionFile(store, sessionId);
  if (!file) return [];
  const text = decompressSession(file);
  if (!text) return [];
  const out = [];
  let turn = 0;
  for (const line of text.split(LF)) {
    if (!line) continue;
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    if (rec.type === 'turn/start') { turn += 1; continue; }
    if (rec.type !== 'user/message' && rec.type !== 'assistant/message') continue;
    const content = (rec.data && rec.data.message && rec.data.message.content) || (rec.data && rec.data.content);
    const body = textOfContent(content).trim();
    if (!body) continue;
    if (body.startsWith('This is an automatically generated checkpoint')) continue;
    const seq = Number(rec.seq) || 0;
    if (rec.type === 'user/message') {
      if (isRuntimeOnly(body)) continue;
      const clean = String(cleanUserText(body)).trim();
      if (!clean) continue;
      out.push({ seq, turn, role: 'user', text: clean });
      continue;
    }
    const prev = out[out.length - 1];
    if (prev && prev.role === 'assistant' && prev.turn === turn) { prev.seq = seq; continue; }
    const clean = firstSentenceOf(cleanUserText(body));
    if (!clean) continue;
    out.push({ seq, turn, role: 'assistant', text: clean });
  }
  return out;
}

/**
 * 会话全文。优先读盘：运行时那份只剩压缩后的窗口，前面的历史全在盘上。
 * 盘上没有（测试、或会话还没落盘）才退回运行时那份，游标按序号算。
 */
export function conversationOf(ctx, store, sessionId) {
  const fromDisk = intentStreamFromSessionFile(store, sessionId);
  if (fromDisk.length) return { source: 'disk', messages: fromDisk };
  const messages = sessionMessages(ctx, sessionId);
  const out = [];
  for (const message of messages) {
    if (!message) continue;
    const raw = messageText(message);
    if (!raw) continue;
    const role = message.role === 'user' ? 'user' : message.role === 'assistant' ? 'assistant' : '';
    if (!role) continue;
    if (role === 'user' && isRuntimeOnly(raw)) continue;
    const clean = String(cleanUserText(raw)).trim();
    if (!clean) continue;
    out.push({ seq: out.length + 1, role, text: clean });
  }
  return { source: 'context', messages: out };
}

/** 分段工具留着给外部用；生成链路已经改成先压后写，不再按段滚。 */
export function chunkLines(lines, perChunk) {
  const size = Number.isFinite(perChunk) && perChunk > 0 ? perChunk : 60;
  const chunks = [];
  let current = [];
  let users = 0;
  for (const line of lines) {
    current.push(line);
    if (line.role === 'user') users += 1;
    if (users >= size) { chunks.push(current); current = []; users = 0; }
  }
  if (current.length) chunks.push(current);
  return chunks.length ? chunks : [[]];
}

/** 没模型时的兜底：拿这个人最早说的那句当标题，别拿最后一条（那多半是刚改的一句话）。 */
function fallbackSeed(lines) {
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i] && lines[i].role === 'user' && lines[i].text) return lines[i].text.slice(0, 60);
  }
  return '未命名工作区';
}

function renderCardDoc(what, content, now) {
  return ['# ' + what, '', '> 草稿 · ' + now, '', content, ''].join(LF);
}

/** 没模型时的兜底：从摘要的「要什么」那节里拿第一句当标题。 */
function cardFromSummary(summary) {
  const intent = intentSection(summary);
  if (!intent) return null;
  const bullets = intent.split(LF).map(line => line.replace(/^[-*]\s*/, '').trim()).filter(Boolean);
  const what = (bullets[0] || '').replace(/^["「]|["」]$/g, '').slice(0, 80);
  if (!what) return null;
  return { what, content: intent.slice(0, 600) };
}

/**
 * 收纳（前半段）：把本工作区的贴士压缩梳理成看板草案。
 *
 * 只生成、只落草案；不入看板库、不删贴士——那是后半段的事。
 */
/**
 * 收纳：把攒下来的贴士压成事件，有拐点的再落成看板草案。
 *
 * 一次收纳 = 若干包，一包 5000 token。每一包走三步：
 *   聚合（模型只归位） → 长编（脚本拼，不花模型） → 总结（模型找拐点、写摘要）
 *
 * 上一包的事件是下一包的前情。所以「刷新」不是另一套逻辑：把积压的几包依次喂进来，
 * 就是同一个函数跑几遍。
 *
 * 收完才销毁这一包的贴士——收纳失败时一个都不删。
 */
async function consolidateInner(ctx, store, args, settings) {
  const sessionId = typeof args.sessionId === 'string' ? args.sessionId : '';
  if (!sessionId) throw new BoardError('NO_SESSION', '缺少会话 id');

  // 这一轮刚收的贴士也要带上，否则点快一点就漏了最后这一轮
  await settleHarvest(sessionId, 20000);

  const print = workspaceFingerprint(ctx, sessionId, store);
  const workspace = ensureWorkspace(store, sessionId, print, 'consolidate');
  const tips = tipsOfWorkspace(readTips(store.dataDir), workspace.id, workspace.sessions)
    .slice()
    .sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')));
  if (!tips.length) throw new BoardError('NO_TIPS', '这个工作区还没有贴士，没什么可收纳的');

  if (!settings || settings.workspaceSummaryModel === false) throw new BoardError('NO_MODEL', '没开模型，收纳需要模型');
  const credentials = ctx.get('credentials');
  const resolved = credentials && typeof credentials.resolve === 'function'
    ? await credentials.resolve('DEEPSEEK_API_KEY')
    : null;
  const key = resolved && resolved.value ? String(resolved.value) : '';
  if (!key) throw new BoardError('NO_KEY', '拿不到 DeepSeek 凭证，收纳需要模型');

  const base = settings.workspaceSummaryBaseUrl || 'https://api.deepseek.com';
  const model = settings.workspaceSummaryModelName || 'deepseek-chat';

  const packs = planPacks(tips, PACK_BUDGET, text => estimateTokens(text));
  // 断代之后，前文从断代处起算：只读当前这一代的事件，旧朝的不串过来
  const epoch = Number.isFinite(Number(workspace.epoch)) ? Number(workspace.epoch) : 1;
  let events = readEvents(store.dataDir, workspace.id, { epoch });
  const done = [];
  const removed = [];

  for (const pack of packs) {
    // 1 聚合：这一包的每条贴士归到哪件事
    const assignOut = await callModel({
      base, model, key, timeoutMs: 300000, maxTokens: 32000,
      messages: [
        { role: 'system', content: ASSIGN_PROMPT },
        { role: 'user', content: buildAssignMaterial(events, pack.tips, {
          what: workspace.what || workspace.title || '',
          content: workspace.content || workspace.summary || ''
        }) }
      ]
    });
    if (!assignOut.text) throw new BoardError('EMPTY', '聚合没给出结果：' + (assignOut.reason || 'unknown'));
    const assign = parseAssign(assignOut.text, pack.tips.length);
    if (!assign.size) throw new BoardError('SHAPE', '聚合结果解析不出来：' + String(assignOut.text).slice(0, 160));

    // 2 长编：按归属分组、组内按时间排。纯脚本。
    const planned = planAssignments(assign, pack.tips, events, known => nextEventId(known));
    const touched = planned.long.slice();

    // 3 总结：找新增拐点、写现状摘要
    const summaryOut = await callModel({
      base, model, key, timeoutMs: 300000, maxTokens: 32000,
      messages: [
        { role: 'system', content: SUMMARY_PROMPT },
        { role: 'user', content: buildSummaryMaterial(
          events.filter(event => touched.some(item => item.id === event.id)),
          touched
        ) }
      ]
    });
    if (!summaryOut.text) throw new BoardError('EMPTY', '总结没给出结果：' + (summaryOut.reason || 'unknown'));
    const summary = parseSummary(summaryOut.text);
    // 这一段什么都没解出来，就别往下走——后面要销毁贴士，宁可中断也不能白扔
    const useful = touched.filter(item => {
      const got = summary.get(item.id);
      return got && (String(got.summary || '').trim() || (got.turns || []).length);
    });
    if (!useful.length) throw new BoardError('SHAPE', '总结结果解析不出来：' + String(summaryOut.text).slice(0, 160));

    // 落盘：新建的、以及这一包拿到材料的老事件，各写一条新版本
    const createdIds = new Set(planned.created.map(item => item.id));
    const now = new Date().toISOString();
    const next = [];
    for (const item of touched) {
      const patch = summary.get(item.id) || {};
      const current = events.find(event => event.id === item.id) || null;
      const merged = mergeEvent(current, {
        id: item.id,
        order: current ? current.order : (events.length + next.length + 1),
        title: item.title,
        summary: patch.summary || '',
        turns: patch.turns || [],
      });
      const record = appendEvent(store.dataDir, {
        workspaceId: workspace.id,
        epoch,
        id: merged.id,
        order: merged.order,
        title: merged.title,
        summary: merged.summary,
        turns: merged.turns,
        rev: merged.rev,
        time: now,
        by: 'consolidate'
      });
      next.push({ ...merged, order: record.order, rev: record.rev });
    }

    events = events
      .filter(event => !next.some(item => item.id === event.id))
      .concat(next)
      .sort((a, b) => (a.order - b.order) || String(a.id).localeCompare(String(b.id)));

    done.push({
      tips: pack.tips.length,
      tokens: pack.tokens,
      span: [
        timeStamp(pack.tips[0] && pack.tips[0].time),
        timeStamp(pack.tips[pack.tips.length - 1] && pack.tips[pack.tips.length - 1].time)
      ],
      assigned: assign.size,
      events: touched.length,
      created: [...createdIds].length,
      turns: touched.reduce((n, item) => n + (((summary.get(item.id) || {}).turns) || []).length, 0)
    });
    for (const tip of pack.tips) removed.push(tip.id);
  }

  // 看板草案：有拐点的事件才成条。旧的待确认草案作废，只留最新这一份。
  for (const draft of readConsolidations(store.dataDir)) {
    if (draft.workspaceId !== workspace.id || draft.status !== 'pending') continue;
    appendConsolidation(store.dataDir, { ...draft, status: 'superseded' });
  }
  const entries = eventsToDraftEntries(events);
  const draft = entries.length
    ? appendConsolidation(store.dataDir, {
      workspaceId: workspace.id,
      sessionId,
      status: 'pending',
      source: {
        packs: done.length,
        tips: removed.length,
        events: events.length,
        model
      },
      entries
    })
    : null;

  // 收完了才销毁。到这儿事件和摘要已经落盘，贴士留着只会被下一包再收一遍。
  const killed = removeTips(store.dataDir, removed);

  return {
    ok: true,
    packs: done,
    events: events.length,
    turns: events.reduce((n, event) => n + (event.turns || []).length, 0),
    draft,
    entries: entries.length,
    tips: removed.length,
    removed: killed
  };
}

/** 收纳：排进这个会话的队，跟定纲串起来，不并发。 */
export async function consolidateWorkspace(ctx, store, args, settings) {
  const sessionId = typeof args.sessionId === 'string' ? args.sessionId : '';
  if (!sessionId) throw new BoardError('NO_SESSION', '缺少会话 id');
  return enqueue(sessionId, () => consolidateInner(ctx, store, args, settings));
}

async function summarizeInner(ctx, store, turnState, args, settings) {
  const sessionId = typeof args.sessionId === 'string' ? args.sessionId : '';
  if (!sessionId) throw new BoardError('NO_SESSION', '缺少会话 id');

  // 刷新要带着最后一轮的贴士一起更新：先等这一轮收完，再算圈。
  await settleHarvest(sessionId, 20000);

  const print = workspaceFingerprint(ctx, sessionId, store);
  const workspace = resolveWorkspace(store.dataDir, sessionId, print.hash, print.hint);
  const conversation = conversationOf(ctx, store, sessionId);
  const lines = conversation.messages;
  if (!lines.length) throw new BoardError('NO_MESSAGES', '这段对话还没法读出内容');

  // 增量：会话文件只追加，seq 单调往上。只处理「满 10 条用户消息」的片，
  // 不满的那一截先留着，等下次有新消息再一起算。
  const cached = readSummary(store.dataDir, sessionId);
  const sameSource = Boolean(cached && cached.source === conversation.source);
  const cursor = sameSource && Number.isFinite(Number(cached.cursorSeq)) ? Number(cached.cursorSeq) : -1;
  const fresh = lines.filter(line => (Number(line.seq) || 0) > cursor);

  const useModel = !settings || settings.workspaceSummaryModel !== false;
  let anchorText = sameSource && cached && cached.anchor ? String(cached.anchor) : '';
  // 旧版本可能把「没变」本身存成了锚，这种缓存不能要，得重新定。
  if (anchorText && isUnchangedText(anchorText)) anchorText = '';
  let via = anchorText ? 'cache' : 'local';
  let reason = '';
  let slicesDone = 0;
  let changedSlices = 0;
  let steps = sameSource && cached && Array.isArray(cached.steps) ? cached.steps.slice() : [];
  let lastSeq = cursor;
  let reused = Boolean(anchorText) && fresh.length === 0;

  let key = '';
  const base = (settings && settings.workspaceSummaryBaseUrl) || 'https://api.deepseek.com';
  const model = (settings && settings.workspaceSummaryModelName) || 'deepseek-chat';

  if (useModel) {
    const credentials = ctx.get('credentials');
    const resolved = credentials && typeof credentials.resolve === 'function'
      ? await credentials.resolve('DEEPSEEK_API_KEY')
      : null;
    key = resolved && resolved.value ? String(resolved.value) : '';
    if (!credentials) reason = 'no-credentials-service';
    else if (!resolved) reason = 'no-credential-record';
    else if (!key) reason = 'empty-key';
  }

  // 有满片就推进锚。还没定过锚的时候不挑片——手上有什么就先定一个，
  // 否则新对话在攒满 10 条用户消息之前永远没有中心卡。
  if (useModel && key && fresh.length) {
    try {
      const { slices } = sliceByUsers(fresh, SLICE_USERS);
      const usable = slices.length ? slices : (anchorText ? [] : [fresh]);
      if (usable.length) {
        const folded = await foldAnchor({
          prior: anchorText,
          slices: usable,
          call: input => callModel({
            base, model, key, timeoutMs: 300000, maxTokens: 8000,
            messages: [{ role: 'system', content: input.system }, { role: 'user', content: input.user }]
          })
        });
        slicesDone = usable.length;
        changedSlices = folded.steps.filter(step => step.changed).length;
        steps = steps.concat(folded.steps);
        if (folded.ok) {
          anchorText = folded.anchor;
          via = 'model';
          reason = '';
          reused = false;
          lastSeq = usable[usable.length - 1].reduce((max, m) => Math.max(max, Number(m.seq) || 0), lastSeq);
          writeSummary(store.dataDir, sessionId, {
            sessionId,
            workspaceId: workspace ? workspace.id : '',
            source: conversation.source,
            cursorSeq: lastSeq,
            anchor: anchorText,
            steps
          });
        } else {
          reason = 'anchor:' + folded.reason;
        }
      }
    } catch (error) {
      reason = 'anchor-exception:' + (error && error.message ? error.message : 'unknown');
    }
  }

  // 锚本身就是中心卡：标题 + 内容，不再多写一次
  let state = null;
  let cardVia = 'local';
  if (anchorText) {
    const parsed = parseNorthStar(anchorText);
    if (parsed.what) { state = parsed; cardVia = via === 'local' ? 'cache' : via; }
  }
  if (!state && cached && cached.summary) state = cardFromSummary(cached.summary);
  // 什么都没做也说清楚为什么，别让界面报「未知原因」
  if (!reason && !state && useModel && key && !fresh.length) reason = 'no-new-messages';
  if (!reason && !state && useModel && key && fresh.length && !anchorText) reason = 'anchor-empty';

  const now = new Date().toISOString();

  // 生成失败时：已有北极星就原样保留，不拿垃圾覆盖它
  if (!state) {
    if (workspace && workspace.what) {
      return {
        ok: true, id: workspace.id, what: workspace.what, content: workspace.content || '',
        via: 'local', card: 'local', reason, kept: true, reused
      };
    }
    state = { what: fallbackSeed(lines), content: '' };
    via = 'local';
    cardVia = 'local';
  }

  const docId = (workspace && workspace.docId)
    ? workspace.docId
    : 'd-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const body = renderCardDoc(state.what, state.content, now);
  // 改朝换代：标题变了才算换了目标。只改内容算修史，不算换朝。
  // 换朝之后前文从断代处起算，旧朝事件不并进新朝。
  const prevEpoch = workspace && Number.isFinite(Number(workspace.epoch)) ? Number(workspace.epoch) : 1;
  const titleChanged = Boolean(
    workspace && String(workspace.what || '').trim()
    && String(state.what || '').trim()
    && String(workspace.what).trim() !== String(state.what).trim()
  );
  const epoch = titleChanged ? prevEpoch + 1 : prevEpoch;
  const record = {
    ...(workspace || {}),
    id: workspace ? workspace.id : newWorkspaceId(),
    sessions: workspace ? workspace.sessions : [sessionId],
    fingerprint: workspace && workspace.fingerprint ? workspace.fingerprint : print.hash,
    fingerprintHint: workspace && workspace.fingerprintHint ? workspace.fingerprintHint : print.hint,
    epoch,
    what: state.what,
    content: state.content,
    title: state.what.slice(0, 60),
    summary: state.content,
    state: 'draft',
    docId,
    rev: workspace ? (workspace.rev || 1) + 1 : 1,
    createdAt: workspace ? workspace.createdAt : now,
    updatedAt: now
  };
  writeDocFile(store.dataDir, docId, body);
  if (!workspace) {
    appendDocIndex(store.dataDir, {
      v: 1, id: docId, title: record.title, sessionId, time: now, bytes: body.length, state: 'draft', note: '工作区草稿'
    });
  }
  appendWorkspace(store.dataDir, record);

  // 刷新是手动的那个入口：除了重算中心卡，还负责把积压的贴士全部收完。
  // 正常对话里收纳是攒满一包自己跑；刷新是把「一次一包」连着跑几遍，走的还是同一个函数。
  let consolidated = null;
  try {
    // 定纲已经跑完，这里接着收目：新朝的事件就此起算
    consolidated = await consolidateInner(ctx, store, { sessionId }, settings);
  } catch (error) {
    // 没贴士可收是正常情况，不当失败
    consolidated = error && error.code === 'NO_TIPS' ? null : { error: error && error.message };
  }

  return {
    ok: true, id: record.id, what: state.what, content: state.content, via, card: cardVia, reason,
    slices: slicesDone, changed: changedSlices, cursorSeq: lastSeq, reused,
    epoch, epochChanged: Boolean(titleChanged), consolidated
  };
}

/** 刷新：排进这个会话的队，先定纲再收目；两队任务跑完才回前端。 */
export async function summarizeWorkspace(ctx, store, turnState, args, settings) {
  const sessionId = typeof args.sessionId === 'string' ? args.sessionId : '';
  if (!sessionId) throw new BoardError('NO_SESSION', '缺少会话 id');
  return enqueue(sessionId, () => summarizeInner(ctx, store, turnState, args, settings));
}

/** 人手改草稿：标题 + 摘要，两个地方（草稿箱、中心卡）都走这里。 */
export function saveWorkspace(ctx, store, args) {
  const sessionId = typeof args.sessionId === 'string' ? args.sessionId : '';
  const id = typeof args.id === 'string' ? args.id : '';
  let workspace = id ? readWorkspaces(store.dataDir).find(item => item.id === id) : null;
  if (!workspace && sessionId) {
    const print = workspaceFingerprint(ctx, sessionId, store);
    workspace = resolveWorkspace(store.dataDir, sessionId, print.hash, print.hint);
  }
  if (!workspace) throw new BoardError('NO_WORKSPACE', '没有这个工作区');

  const what = typeof args.what === 'string' && args.what.trim()
    ? args.what.trim()
    : (workspace.what || workspace.title || '');
  const content = typeof args.content === 'string'
    ? args.content.trim()
    : (workspace.content || workspace.summary || '');
  const summary = content;
  const title = what.slice(0, 60);
  const now = new Date().toISOString();
  const docId = workspace.docId || '';
  const body = renderCardDoc(what, content, now);
  if (docId) writeDocFile(store.dataDir, docId, body);
  if (docId) {
    appendDocIndex(store.dataDir, {
      v: 1, id: docId, title,
      sessionId: (Array.isArray(workspace.sessions) && workspace.sessions[0]) || sessionId,
      time: now, bytes: summary.length, state: 'draft', note: '工作区草稿'
    });
  }
  appendWorkspace(store.dataDir, { ...workspace, what, content, title, summary, docId, updatedAt: now, rev: (workspace.rev || 1) + 1 });
  return { ok: true, id: workspace.id, what, content, docId, updatedAt: now };
}

export function closeWorkspace(ctx, store, turnState, args, settings) {
  const sessionId = typeof args.sessionId === 'string' ? args.sessionId : '';
  const mode = args.mode === 'shelve' ? 'shelve' : args.mode === 'todo' ? 'todo' : 'done';
  const view = workspaceView(ctx, store, turnState, { sessionId, messageId: args.messageId }, settings);
  const topic = String(view.topic || '').trim() || '未命名工作区';
  const title = topic.slice(0, 60);
  const related = (view.nodes || []).filter(Boolean);
  const changed = related.filter(node => node.changed);

  if (mode === 'shelve') {
    const id = `d-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const bytes = writeDocFile(store.dataDir, id, renderDoc({ title, view, related, changed }));
    const entry = {
      v: 1,
      id,
      title,
      sessionId,
      time: new Date().toISOString(),
      bytes,
      note: '搁置'
    };
    appendDocIndex(store.dataDir, entry);
    return { mode, doc: entry };
  }

  const item = store.record({
    title,
    kind: 'task',
    scope: pickScope(changed) || pickScope(related) || '',
    body: renderRecord({ related, changed }),
    status: mode === 'todo' ? 'todo' : 'done'
  }, { by: 'human', note: mode === 'todo' ? '工作区收尾：转待办' : '工作区收尾：完结' });
  return { mode, item: publicItem(item) };
}

/**
 * 正在收贴士的那几轮，按会话记着。
 * 刷新的时候要等它落地——否则你点得快一点，最后一轮的贴士还没写完，圈里就没有它。
 */
const harvestInFlight = new Map();

/**
 * 同一个会话的「定纲」和「收目」排成一条队，一件一件来。
 *
 * 为什么必须排队而不是各跑各的：收纳要拿中心卡当纲，而中心卡可能改朝换代。
 * 两边并行的话，收纳跑到一半纲换了，那批事件就落在旧朝下面——正是要防的不同频。
 *
 * 为什么不是「一次做完」：定纲和收目是两件事，各自要跑好几个来回，
 * 合在一起失败时说不清是谁坏，也没法只重跑一件。
 */
const pipeline = new Map();

function enqueue(sessionId, task) {
  const key = String(sessionId || '');
  if (!key) return Promise.resolve(null);
  const prev = pipeline.get(key) || Promise.resolve();
  // run 把真实结果（含失败）交给调用方；tail 永远不 reject，队列不能因为一件失败就断
  const run = prev.then(() => task());
  const tail = run.catch(() => null);
  pipeline.set(key, tail);
  tail.finally(() => { if (pipeline.get(key) === tail) pipeline.delete(key); });
  return run;
}

/**
 * 攒够一包就自动收纳这一包。
 *
 * 「攒够」按没被收走的贴士总量算：到 5000 就是一包。正常对话里，聊着聊着自然就满了；
 * 手动刷新走的是同一条路，只是它会把积压的全部收完。
 *
 * 不阻塞对话：收纳要跑几个来回，出结果了前端下次拉工作区就能看见。
 */
function autoConsolidate(ctx, store, settings, sessionId) {
  if (!sessionId) return null;
  if (!settings || settings.workspaceSummaryModel === false) return null;
  const workspace = workspaceForSession(store.dataDir, sessionId);
  if (!workspace) return null;
  const tips = tipsOfWorkspace(readTips(store.dataDir), workspace.id, workspace.sessions);
  if (!tips.length) return null;
  const total = tips.reduce((sum, tip) => sum + estimateTokens(tip.text), 0);
  if (total < PACK_BUDGET) return null;
  // 自动跑的这次没人等结果，失败自己咽下去，不往外抛
  return enqueue(sessionId, () => consolidateInner(ctx, store, { sessionId }, settings)).catch(() => null);
}

/**
 * 收到用户消息时，取出「上一段 AI 输出 + 自那次输出之后的全部用户消息」。
 *
 * 取 AI 侧的是整段（一轮里可能有多条 assistant 消息，工具调用中间也有），
 * 只取最后一条会丢掉大部分内容。用户侧要连起来：用户可能连着说几句 AI 才回。
 * 新会话第一条没有 N-1，AI 侧就是空。
 */
/** 会话事件里这一句用户话的正文。 */
function eventUserText(event) {
  const data = event && event.data ? event.data : null;
  if (!data) return '';
  const content = data.content || (data.message && data.message.content);
  const body = textOfContent(content).trim();
  if (!body || isRuntimeOnly(body)) return '';
  return String(cleanUserText(body)).trim();
}

/** 会话全文流：用户原话 + 助手正文，都是全文；跳过 runtime 和 checkpoint。 */
function fullStreamFromSessionFile(store, sessionId) {
  const file = findSessionFile(store, sessionId);
  if (!file) return [];
  const text = decompressSession(file);
  if (!text) return [];
  const out = [];
  for (const line of text.split(LF)) {
    if (!line) continue;
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    if (rec.type !== 'user/message' && rec.type !== 'assistant/message') continue;
    const content = (rec.data && rec.data.message && rec.data.message.content) || (rec.data && rec.data.content);
    const body = textOfContent(content).trim();
    if (!body) continue;
    if (body.startsWith('This is an automatically generated checkpoint')) continue;
    if (rec.type === 'user/message') {
      if (isRuntimeOnly(body)) continue;
      const clean = String(cleanUserText(body)).trim();
      if (!clean) continue;
      out.push({ role: 'user', text: clean });
      continue;
    }
    out.push({ role: 'assistant', text: body });
  }
  return out;
}

/** 内存里那份消息，口径跟盘上一致，兜底用。 */
function memoryStream(session) {
  let messages = [];
  try {
    messages = session && typeof session.deriveMessages === 'function' ? session.deriveMessages() : [];
  } catch { return []; }
  const out = [];
  for (const message of messages) {
    if (!message) continue;
    const raw = messageText(message);
    if (!raw) continue;
    if (message.role === 'user') {
      if (isRuntimeOnly(raw)) continue;
      const clean = String(cleanUserText(raw)).trim();
      if (clean) out.push({ role: 'user', text: clean });
      continue;
    }
    if (message.role === 'assistant') out.push({ role: 'assistant', text: raw });
  }
  return out;
}

/**
 * 配「上一段助手正文 + 这一句用户话」。
 *
 * 助手侧优先读盘：内存那份是压缩后的窗口，长对话里助手原文早变成摘要了，
 * 拿摘要做贴士，贴士就只剩结论没有细节。盘上永远是真原文。
 * 用户这一句从事件里取，保证即时——事件到达时盘上可能还没写进去。
 */
function pendingPair(store, session, event) {
  const fromEvent = eventUserText(event);
  let stream = [];
  try { stream = session && session.id ? fullStreamFromSessionFile(store, session.id) : []; } catch { stream = []; }
  if (!stream.length) stream = memoryStream(session);
  if (fromEvent) {
    // 盘上已经有这句用户话：截到它为止。后面出现的助手消息都是本轮正在产生的，
    // 不属于「上一轮」，混进来就会把这一轮自己的旁白当成上一轮的素材。
    let cut = -1;
    for (let i = stream.length - 1; i >= 0; i -= 1) {
      if (stream[i].role === 'user' && stream[i].text === fromEvent) { cut = i; break; }
    }
    stream = cut >= 0 ? stream.slice(0, cut + 1) : stream.concat([{ role: 'user', text: fromEvent }]);
  }
  const users = [];
  const assistants = [];
  let phase = 0; // 0 收用户，1 收助手；碰到更早的用户消息就停
  for (let i = stream.length - 1; i >= 0; i -= 1) {
    const item = stream[i];
    if (!item || !item.text) continue;
    if (item.role === 'user') {
      if (phase === 1) break;
      users.unshift(item.text);
      continue;
    }
    phase = 1;
    assistants.unshift(item.text);
  }
  return { assistant: assistants.join(LF + LF), user: users.join(LF + LF) };
}

/**
 * 一轮结束（这里是收到用户消息那一刻），把这一对浓缩成贴士。
 *
 * 不设排除项：写的时候不筛，用的时候才筛。被否掉的方案也要记——AI 没有潜台词理解力，
 * 不带理由它下次会重提。失败一律静默，但要留排查记录。
 */
async function harvestTips(ctx, store, settings, sessionId, workspaceId, pair, startedAt) {
  const trace = (stage, extra) => {
    try {
      fs.mkdirSync(store.dataDir, { recursive: true });
      fs.appendFileSync(
        path.join(store.dataDir, 'tips-debug.jsonl'),
        JSON.stringify({ at: new Date().toISOString(), sessionId, workspaceId, stage, ...(extra || {}) }) + '\n',
        'utf8'
      );
    } catch { /* 排查日志本身不能出事 */ }
  };

  try {
    const user = String((pair && pair.user) || '').trim();
    const assistant = String((pair && pair.assistant) || '').trim();
    trace('start', { userChars: user.length, assistantChars: assistant.length });
    if (!user) { trace('skip', { why: 'no-user' }); return; }
    if (user.length + assistant.length < 20) { trace('skip', { why: 'too-short' }); return; }
    if (!workspaceId) { trace('skip', { why: 'no-workspace' }); return; }
    if (settings && settings.workspaceTipsModel === false) { trace('skip', { why: 'disabled' }); return; }

    const credentials = ctx.get('credentials');
    const resolved = credentials && typeof credentials.resolve === 'function'
      ? await credentials.resolve('DEEPSEEK_API_KEY')
      : null;
    const key = resolved && resolved.value ? String(resolved.value) : '';
    if (!key) { trace('skip', { why: 'no-key' }); return; }

    const base = settings.workspaceSummaryBaseUrl || 'https://api.deepseek.com';
    const model = settings.workspaceSummaryModelName || 'deepseek-chat';
    const out = await callModel({
      base, model, key, timeoutMs: 300000, maxTokens: 8000,
      messages: [
        { role: 'system', content: TIP_PROMPT },
        { role: 'user', content: ['助手上一轮说：', assistant || '（这是第一轮，还没有助手的回复）', '', '用户这一轮回复：', user].join(LF) }
      ]
    });
    if (!out.text) { trace('skip', { why: 'empty-model', reason: out.reason }); return; }

    const tips = parseTips(out.text);
    for (const text of tips) {
      appendTip(store.dataDir, {
        text,
        workspaceId,
        time: new Date().toISOString(),
        source: {
          sessionId,
          turnStartedAt: new Date(startedAt || Date.now()).toISOString()
        }
      });
    }
    trace('done', { tips: tips.length });
  } catch (error) {
    trace('error', { message: error && error.message ? error.message : 'unknown' });
  }
}

/** 等这个会话正在收的那一轮落盘，最多等 ms。刷新用。 */
async function settleHarvest(sessionId, ms) {
  const pending = harvestInFlight.get(sessionId);
  if (!pending) return false;
  let timer = null;
  const timeout = new Promise(resolve => { timer = setTimeout(() => resolve('timeout'), ms || 20000); });
  try {
    await Promise.race([pending, timeout]);
    return true;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** 记录每轮起点、最后一条助手消息，轮末算改动、顺便收贴士。 */
function trackTurn(store, turnState, session, event) {
  if (!session || !event) return;
  const sessionId = session.id;
  if (event.type === 'user/message') {
    const body = textOfContent((event.data && event.data.content) || (event.data && event.data.message && event.data.message.content));
    const clean = body && !isRuntimeOnly(body) ? String(cleanUserText(body)).trim() : '';
    turnState.set(sessionId, { startTime: Date.now(), lastAssistantId: '', changes: [], userText: clean, assistantText: '' });
    return;
  }
  if (event.type === 'assistant/message') {
    const state = turnState.get(sessionId) || { startTime: Date.now(), lastAssistantId: '', changes: [], userText: '', assistantText: '' };
    const message = event.data && event.data.message;
    state.lastAssistantId = message && message.id ? message.id : state.lastAssistantId;
    const body = textOfContent(message && message.content);
    if (body) state.assistantText = (state.assistantText ? state.assistantText + '\n' : '') + String(body).trim();
    turnState.set(sessionId, state);
    return;
  }
  if (event.type === 'turn/end') {
    const state = turnState.get(sessionId) || { startTime: Date.now(), lastAssistantId: '', changes: [], userText: '', assistantText: '' };
    state.changes = collectChanges(store, state.startTime);
    state.endedAt = Date.now();
    turnState.set(sessionId, state);
    if (turnState.size > 60) {
      const oldest = turnState.keys().next().value;
      if (oldest !== sessionId) turnState.delete(oldest);
    }
  }
}

/** 找出这轮（起点之后）改过的条目，附上上一版状态供回滚。 */
export function collectChanges(store, since) {
  const out = [];
  for (const [id, item] of store.items) {
    const meta = store.meta.get(id);
    const time = meta ? Date.parse(meta.time) : NaN;
    if (!Number.isFinite(time) || time < since) continue;
    const created = Date.parse(item.createdAt) >= since;
    let previousRev = null;
    let from = null;
    if (!created) {
      previousRev = item.rev - 1;
      try {
        const prev = previousRev > 0 ? store.revision(id, previousRev) : null;
        if (prev) {
          from = {
            status: prev.status,
            title: prev.title,
            body: String(prev.body || '').slice(0, 200)
          };
        }
      } catch { /* 忽略回读失败 */ }
    }
    out.push({
      id,
      title: item.title,
      kind: item.kind,
      scope: item.scope,
      body: String(item.body || '').slice(0, 400),
      status: item.status,
      statusLabel: STATUS_LABEL.get(item.status) || item.status,
      rev: item.rev,
      previousRev,
      created,
      from,
      note: meta ? meta.note : '',
      time: meta ? meta.time : ''
    });
  }
  out.sort((a, b) => String(b.time).localeCompare(String(a.time)));
  return out;
}

/**
 * 从 from 往前找第一条有文字的助手消息。
 * 工具调用步骤没有文字，点它的「＋ 看板」时落到前面最近的答复上。
 */function pickTextMessage(messages, from) {
  for (let i = from; i >= 0; i -= 1) {
    const message = messages[i];
    if (!message || message.role !== 'assistant') continue;
    const text = messageText(message);
    if (text) return { message, text };
  }
  return null;
}

function messageText(message) {
  const blocks = Array.isArray(message.content) ? message.content : [];
  const texts = [];
  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text' && typeof block.text === 'string') texts.push(block.text);
  }
  return texts.join('\n\n').trim();
}

function publicItem(item) {
  return {
    id: item.id,
    title: item.title,
    kind: item.kind,
    status: item.status,
    scope: item.scope,
    body: item.body,
    at: item.at || '',
    createdAt: item.createdAt,
    archived: item.archived,
    rev: item.rev,
    updatedAt: item.updatedAt,
    supersededBy: item.supersededBy,
    mergedInto: item.mergedInto
  };
}

function decodeData(data) {
  if (typeof data !== 'string' || data.length < 16) throw new Error('没有收到文件内容');
  return Buffer.from(data, 'base64');
}

function applyPlan(store, plan, includeNotes = false) {
  const existing = new Set([...store.items.values()].map(i => `${i.scope}|${i.title}`));
  let imported = 0;
  let skipped = 0;
  const write = (item, note) => {
    if (existing.has(`${item.scope}|${item.title}`)) { skipped += 1; return; }
    store.record({
      title: item.title, kind: item.kind, scope: item.scope, body: condenseBody(item.body), status: item.status
    }, { by: 'human', note });
    existing.add(`${item.scope}|${item.title}`);
    imported += 1;
  };
  for (const item of plan.main) write(item, '导入：任务主表');
  for (const item of plan.rolling) write(item, '导入：长期滚动项');
  if (plan.notes && includeNotes === true) write(plan.notes, '导入：节点说明');
  return { imported, skipped, summary: describeImport(plan) };
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 4 * 1024 * 1024) {
        reject(new Error('body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      try { resolve(body ? JSON.parse(body) : {}); } catch (error) { reject(error); }
    });
    req.on('error', reject);
  });
}
