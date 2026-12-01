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
import { fingerprintOf, fingerprintHintOf } from './lib/fingerprint.js';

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

const BOARD_WORK_HINT = [
  '看板：',
  '- 开工时用 board_focus 把这件事讲清楚——做什么、为什么、谁来做、什么时候、在哪、怎么做，用人话，不要列字段。没变就不用写。',
  '- 中途冒出的独立结论（决策、坑、设计、新任务）各记一张卡，正文最后一行写「归属：<中心 id>」。',
  '- 只记能单独读懂的一句话结论，"我刚做了什么"不记。'
].join('\n');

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

  for (const tool of tools) {
    ctx.effect(() => ctx.tools.register(tool), `saibo-kanban: ${tool.name}`);
  }

  {
    const prompt = ctx.get('systemPrompt');
    if (prompt) {
      ctx.effect(() => prompt.section({
        name: 'saibo-kanban:work',
        order: 641,
        text: BOARD_WORK_HINT
      }), 'saibo-kanban: 看板协作约定');
    }
  }

  // 每轮开始时记录起点，轮末算出这轮改了哪些条目。
  ctx.effect(() => ctx.on('session/event', (session, event) => {
    try { trackTurn(store, turnState, session, event); } catch { /* 不影响对话 */ }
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
function workspaceFingerprint(ctx, sessionId) {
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
const RUNTIME_HEAD = /^(?:<system-reminder>|##\s*Runtime context|Current working directory:|Current DSH file policy:|Time sampled while preparing turn)/i;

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
  const print = workspaceFingerprint(ctx, sessionId);
  let workspace = resolveWorkspace(store.dataDir, sessionId, print.hash, print.hint);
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
      items: Array.isArray(workspace.items) ? workspace.items : [],
      state: workspace.state || 'draft',
      docId: workspace.docId || '',
      updatedAt: workspace.updatedAt || ''
    }
    : null;
  const terms = displayTerms(ranked, 6);

  appendRecall(store.dataDir, {
    v: 1,
    recallId: `ws-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    time: new Date().toISOString(),
    sessionId,
    messageId,
    terms,
    hitRows: nodes.filter(node => !node.changed).length,
    candidateRows: nodes.length,
    injectText: '',
    injectTokens: 0,
    injected: false,
    actualTokens: 0
  });

  return {
    sessionId,
    topic,
    focus,
    nodes,
    changes,
    terms,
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



/** 调一次模型；失败只回原因，不抛。 */
async function callModel({ base, model, key, system, user, timeoutMs }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs || 30000);
  try {
    const response = await fetch(base.replace(/\/$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
      body: JSON.stringify({
        model,
        temperature: 0.3,
        max_tokens: 4000,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user }
        ]
      }),
      signal: controller.signal
    });
    const raw = await response.text();
    let data = null;
    try { data = JSON.parse(raw); } catch { data = null; }
    const text = data && data.choices && data.choices[0] && data.choices[0].message
      ? String(data.choices[0].message.content || '').trim()
      : '';
    if (text) return { text, reason: '' };
    if (!response.ok) return { text: '', reason: 'http' + response.status + ':' + raw.slice(0, 200) };
    return { text: '', reason: 'shape:' + raw.slice(0, 200) };
  } catch (error) {
    return { text: '', reason: 'exception:' + (error && error.message ? error.message : 'unknown') };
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

/** 刷新中心卡：优先调一次模型（用用户自己的凭证），失败退回机械摘要。 */
const DIMS = ['why', 'who', 'when', 'where', 'how'];

const MAP_PROMPT = [
  '这一段是一段长对话里的一小段，按时间排好；每行是这个人说的，或者助手当轮的第一句。',
  '读完，按下面的格式回答，不要写别的内容：',
  '这一段在做什么：一句话，写他推动的事，不要写谁说了什么',
  'what：这一段里他要做成的事，一句话',
  'why：这一段里能看出的原因（没有就省略这一行）',
  'who：……',
  'when：……',
  'where：……',
  'how：……（怎么算做好、用什么办法）'
].join('\n');

const MERGE_PROMPT = [
  '下面是同一段对话按时间切成的小段，每段给出：这一段在做什么、what、以及 why/who/when/where/how。',
  '这是这个人一整段工作，不是一段聊天记录。北极星是「从头到尾要做什么」，不是「最近在忙什么」。',
  '',
  '第 1 步：列 2 到 4 个候选目标，允许不同抽象层次；每个候选后面写上它覆盖哪几段。',
  '第 2 步：选覆盖段数最多的那个。覆盖一样多时选对象更具体的。只覆盖最后一两段的候选，一般不是北极星。',
  '第 3 步：用选中的那个写 what——一句话，说清这件事要做什么；主语是这件事，不是人。',
  '        其余元素从各段里挑，合并去重；几段矛盾的，以段号大的为准。',
  '',
  '只输出这些行，先候选再卡片：',
  '候选：A（第1-6段）；B（第3-6段）',
  '选择：A',
  'what：……',
  'why：……',
  'who：……',
  'when：……',
  'where：……',
  'how：……',
  '',
  '不要写「用户 / 助手 / 这段对话」，也不要描述讨论过程；没有的元素直接省略，不要写「无」。'
].join('\n');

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
  const magicHit = index => buf[index] === ZSTD_MAGIC[0] && buf[index + 1] === ZSTD_MAGIC[1]
    && buf[index + 2] === ZSTD_MAGIC[2] && buf[index + 3] === ZSTD_MAGIC[3];
  let text = '';
  let start = -1;
  for (let i = 0; i < buf.length - 3; i += 1) {
    if (!magicHit(i)) continue;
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
    .map(part => part.text).join(String.fromCharCode(10));
}

/**
 * 从会话文件读全程：deriveMessages 只给压缩后的窗口，前面的历史全在盘上。
 * 压缩摘要本身跳过——它只是历史的一份残影，这里读的是原文。
 */
export function intentFromSessionFile(store, sessionId) {
  const file = findSessionFile(store, sessionId);
  if (!file) return null;
  const text = decompressSession(file);
  if (!text) return null;
  const out = [];
  for (const line of text.split(String.fromCharCode(10))) {
    if (!line) continue;
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    if (rec.type !== 'user/message' && rec.type !== 'assistant/message') continue;
    const content = (rec.data && rec.data.message && rec.data.message.content) || (rec.data && rec.data.content);
    const body = textOfContent(content);
    if (!body) continue;
    if (body.trim().startsWith('This is an automatically generated checkpoint')) continue;
    if (rec.type === 'user/message') {
      if (isRuntimeOnly(body)) continue;
      const clean = String(cleanUserText(body)).replace(/\s+/g, ' ').trim();
      if (!clean) continue;
      const prev = out[out.length - 1];
      if (prev && prev.role === 'user' && prev.text === clean.slice(0, 400)) continue;
      out.push({ role: 'user', text: clean.slice(0, 400) });
      continue;
    }
    const prev = out[out.length - 1];
    if (prev && prev.role === 'assistant') continue;
    const clean = String(cleanUserText(body)).replace(/\s+/g, ' ').trim();
    if (!clean) continue;
    out.push({ role: 'assistant', text: firstSentenceOf(clean) });
  }
  return out.length ? out : null;
}

/** 这一段对话里，这个人说过的每一句 + 每轮助手的第一句。 */
function intentLines(ctx, store, sessionId) {
  const fromDisk = intentFromSessionFile(store, sessionId);
  if (fromDisk && fromDisk.length) return fromDisk;
  const messages = sessionMessages(ctx, sessionId);
  const out = [];
  for (const message of messages) {
    if (!message) continue;
    const raw = messageText(message);
    if (!raw) continue;
    if (message.role === 'user') {
      if (isRuntimeOnly(raw)) continue;
      const text = String(cleanUserText(raw)).replace(/\s+/g, ' ').trim();
      if (!text) continue;
      out.push({ role: 'user', text: text.slice(0, 400) });
      continue;
    }
    if (message.role !== 'assistant') continue;
    const prev = out[out.length - 1];
    if (prev && prev.role === 'assistant') continue;
    const text = String(cleanUserText(raw)).replace(/\s+/g, ' ').trim();
    if (!text) continue;
    out.push({ role: 'assistant', text: firstSentenceOf(text) });
  }
  return out;
}

function firstSentenceOf(text) {
  const marks = '。！？.!?';
  const head = String(text).slice(0, 120);
  for (let i = 0; i < head.length; i += 1) {
    if (marks.includes(head[i])) return head.slice(0, i + 1).trim();
  }
  return head.slice(0, 90).trim();
}

export function chunkLines(lines, perChunk) {
  const size = Number.isFinite(perChunk) && perChunk > 0 ? perChunk : 40;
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

function renderChunk(lines) {
  return lines.map(line => (line.role === 'user' ? '用户：' : '助手：') + line.text).join('\n');
}

/** 一行一行读 "what：…" / "why：…" 这种格式。 */
export function parseCard(text) {
  let what = '';
  const items = [];
  for (const rawLine of String(text || '').split('\n')) {
    let line = rawLine.trim();
    while (line && '-*·•'.includes(line[0])) line = line.slice(1).trim();
    if (!line) continue;
    let cut = -1;
    for (let i = 0; i < line.length; i += 1) {
      if (line[i] === '：' || line[i] === ':') { cut = i; break; }
    }
    if (cut <= 0) continue;
    const dim = line.slice(0, cut).trim().toLowerCase();
    const value = line.slice(cut + 1).trim();
    if (!value) continue;
    if (dim === 'what') { if (!what) what = value; continue; }
    if (!DIMS.includes(dim)) continue;
    items.push({ dim, text: value });
  }
  return { what, items };
}

function fallbackWhat(lines) {
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (lines[i] && lines[i].role === 'user' && lines[i].text) return lines[i].text.slice(0, 60);
  }
  return '未命名工作区';
}

function renderCardDoc(what, items, now) {
  const rows = ['# ' + what, '', '> 草稿 · ' + now, ''];
  if (items.length) {
    for (const item of items) rows.push('- ' + item.dim + '：' + item.text);
    rows.push('');
  }
  return rows.join('\n');
}

/**
 * 中心卡 = 北极星：what（做什么）+ items（why/who/when/where/how 里有的那些）。
 * 材料是整段对话的意图流，分段压一遍再归并，避免只压最近几轮压出「现在在改提示词」。
 */
export async function summarizeWorkspace(ctx, store, turnState, args, settings) {
  const sessionId = typeof args.sessionId === 'string' ? args.sessionId : '';
  if (!sessionId) throw new BoardError('NO_SESSION', '缺少会话 id');

  const print = workspaceFingerprint(ctx, sessionId);
  const workspace = resolveWorkspace(store.dataDir, sessionId, print.hash, print.hint);
  const lines = intentLines(ctx, store, sessionId);
  if (!lines.length) throw new BoardError('NO_MESSAGES', '这段对话还没法读出内容');

  const chunks = chunkLines(lines, 60);
  const useModel = !settings || settings.workspaceSummaryModel !== false;
  let what = '';
  let items = [];
  let via = 'local';
  let reason = '';

  if (useModel) {
    try {
      const credentials = ctx.get('credentials');
      const resolved = credentials && typeof credentials.resolve === 'function'
        ? await credentials.resolve('DEEPSEEK_API_KEY')
        : null;
      const key = resolved && resolved.value ? String(resolved.value) : '';
      if (!credentials) reason = 'no-credentials-service';
      else if (!resolved) reason = 'no-credential-record';
      else if (!key) reason = 'empty-key';
      if (key) {
        const base = (settings && settings.workspaceSummaryBaseUrl) || 'https://api.deepseek.com';
        const model = (settings && settings.workspaceSummaryModelName) || 'deepseek-chat';
        const parts = [];
        for (const chunk of chunks) {
          const out = await callModel({
            base, model, key, timeoutMs: 60000,
            system: MAP_PROMPT,
            user: renderChunk(chunk)
          });
          if (!out.text) { reason = out.reason || 'empty-map'; break; }
          parts.push('【第 ' + (parts.length + 1) + ' 段】\n' + out.text);
        }
        if (parts.length === chunks.length) {
          const merged = await callModel({
            base, model, key, timeoutMs: 60000,
            system: MERGE_PROMPT,
            user: parts.join('\n\n')
          });
          if (merged.text) {
            const card = parseCard(merged.text);
            if (card.what) { what = card.what; items = card.items; via = 'model'; reason = ''; }
            else reason = 'shape:' + String(merged.text).slice(0, 160);
          } else {
            reason = merged.reason || 'empty-merge';
          }
        }
      }
    } catch (error) {
      reason = 'exception:' + (error && error.message ? error.message : 'unknown');
    }
  }

  if (!what) {
    via = 'local';
    what = fallbackWhat(lines);
    items = [];
  }

  const now = new Date().toISOString();
  const docId = (workspace && workspace.docId)
    ? workspace.docId
    : 'd-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const body = renderCardDoc(what, items, now);
  const record = {
    ...(workspace || {}),
    id: workspace ? workspace.id : newWorkspaceId(),
    sessions: workspace ? workspace.sessions : [sessionId],
    fingerprint: workspace && workspace.fingerprint ? workspace.fingerprint : print.hash,
    fingerprintHint: workspace && workspace.fingerprintHint ? workspace.fingerprintHint : print.hint,
    what,
    items,
    title: what.slice(0, 60),
    summary: items.map(item => item.dim + '：' + item.text).join('\n'),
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
  return { ok: true, id: record.id, what, items, via, reason, chunks: chunks.length };
}

/** 人手改草稿：标题 + 摘要，两个地方（草稿箱、中心卡）都走这里。 */
export function saveWorkspace(ctx, store, args) {
  const sessionId = typeof args.sessionId === 'string' ? args.sessionId : '';
  const id = typeof args.id === 'string' ? args.id : '';
  let workspace = id ? readWorkspaces(store.dataDir).find(item => item.id === id) : null;
  if (!workspace && sessionId) {
    const print = workspaceFingerprint(ctx, sessionId);
    workspace = resolveWorkspace(store.dataDir, sessionId, print.hash, print.hint);
  }
  if (!workspace) throw new BoardError('NO_WORKSPACE', '没有这个工作区');

  const what = typeof args.what === 'string' && args.what.trim()
    ? args.what.trim()
    : (workspace.what || workspace.title || '');
  const items = Array.isArray(args.items)
    ? args.items
      .map(item => ({ dim: String(item && item.dim || '').toLowerCase(), text: String(item && item.text || '').trim() }))
      .filter(item => ['why', 'who', 'when', 'where', 'how'].includes(item.dim) && item.text)
    : (Array.isArray(workspace.items) ? workspace.items : []);
  const summary = items.map(item => item.dim + '：' + item.text).join(String.fromCharCode(10));
  const title = what.slice(0, 60);
  const now = new Date().toISOString();
  const docId = workspace.docId || '';
  const body = renderCardDoc(what, items, now);
  if (docId) writeDocFile(store.dataDir, docId, body);
  if (docId) {
    appendDocIndex(store.dataDir, {
      v: 1, id: docId, title,
      sessionId: (Array.isArray(workspace.sessions) && workspace.sessions[0]) || sessionId,
      time: now, bytes: summary.length, state: 'draft', note: '工作区草稿'
    });
  }
  appendWorkspace(store.dataDir, { ...workspace, what, items, title, summary, docId, updatedAt: now, rev: (workspace.rev || 1) + 1 });
  return { ok: true, id: workspace.id, what, items, docId, updatedAt: now };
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

/** 记录每轮起点、最后一条助手消息，轮末算改动。 */function trackTurn(store, turnState, session, event) {
  if (!session || !event) return;
  const sessionId = session.id;
  if (event.type === 'user/message') {
    turnState.set(sessionId, { startTime: Date.now(), lastAssistantId: '', changes: [] });
    return;
  }
  if (event.type === 'assistant/message') {
    const state = turnState.get(sessionId) || { startTime: Date.now(), lastAssistantId: '', changes: [] };
    const message = event.data && event.data.message;
    state.lastAssistantId = message && message.id ? message.id : state.lastAssistantId;
    turnState.set(sessionId, state);
    return;
  }
  if (event.type === 'turn/end') {
    const state = turnState.get(sessionId) || { startTime: Date.now(), lastAssistantId: '', changes: [] };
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
