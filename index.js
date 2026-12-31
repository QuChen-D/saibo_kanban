/**
 * saibo-kanban — AI 与人共用的活看板。
 *
 * 数据落在 $DSH_HOME/saibo_kanban/；页面通过 /saibo-kanban/api 读写。
 */
import { Store, defaultDataDir } from './store.js';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createTools } from './tools.js';
import { normalizeKinds, BoardError, condenseBody } from './core.js';
import { readXlsxBuffer } from './lib/xlsx.js';
import { buildImport, describeImport } from './lib/import-map.js';
import {
  workspaceForSession, appendWorkspace, readWorkspaces, newWorkspaceId, resolveWorkspace, scopeOfSession, displayOf
} from './lib/workspaces.js';
import { fingerprintOf, fingerprintHintOf, fingerprintOfText, fingerprintHintOfText } from './lib/fingerprint.js';
import {
  TIP_PROMPT, appendTip, parseTips, parseBoundary,
  readTips, tipsOfWorkspace
} from './lib/tips.js';
import { recordTurnBoundary, openMeeting } from './lib/meetings.mjs';
import { indexOfWorkspace, collideBallot, workspaceOfItem, CardIndex } from './lib/collide.mjs';
import { relatedOf, saveRelated } from './lib/related.js';
import { buildIndex, searchIndex } from './lib/recall.js';
import { appendJudge, readJudges, clearJudge } from './lib/judges.mjs';

export const inject = ['tools', 'webServer'];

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
    maxBriefChars: Number.isFinite(settings.maxBriefChars) ? settings.maxBriefChars : 4000,
    dataDir
  });

  // AI 只拿只读工具。写能力不在 AI 手里，就不存在「它会不会去写」这个问题。
  const READ_ONLY_TOOLS = new Set(['board_brief', 'board_search', 'board_recall']);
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
          const texts = await harvestTips(ctx, store, settings, id, workspace, pair, startedAt);
          // 收过了就把这一轮并进覆盖段（空收也算收过，失败的不记，留给回扫补）
          if (texts !== undefined && Number.isFinite(pair.seqHi)) {
            const lo = Number.isFinite(pair.seqLo) ? pair.seqLo : pair.seqHi;
            try { markCovered(store.dataDir, id, lo, pair.seqHi); } catch { /* 记不上下次多扫一轮 */ }
          }
          // 顺带检索：这轮新贴士去比所有车间的事目，沾边名单重算覆盖
          try {
            if (workspace && workspace.id) refreshRelated(store, workspace.id, texts || []);
          } catch { /* 检索失败不拖垮收贴士 */ }
        })().finally(() => { if (harvestInFlight.get(id) === job) harvestInFlight.delete(id); });
        harvestInFlight.set(id, job);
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

export async function dispatch(ctx, store, settings, turnState, method, args) {
  switch (method) {
    case 'list': {
      const result = store.list({ limit: 2000 });
      return { items: result.items.map(publicItem), total: result.total };
    }
    case 'get': {
      const item = store.get(args.id);
      const out = { item: publicItem(item), history: store.history(args.id) };
      // 会议卡的正文就是它那场会的贴束；案情挂着的摆出来，人看得见判官在判什么
      const src = item && item.source;
      const ref = src && src.meetingId && src.workspaceId
        ? src.workspaceId + '/' + src.meetingId
        : (src && src.ref) || '';
      const pj = ref ? readJudges(store.dataDir)[ref] : null;
      if (pj) out.pendingJudge = pj;
      // 卡链全链：prevCard 回溯到头再顺找后继，当前章标 current——
      // supersededBy 老账也认（它也是一种前驱关系）
      const prevOf = it => it && it.source && (it.source.prevCard || it.source.prev);
      const byId = new Map([...store.items.values()].map(i => [i.id, i]));
      const all = [];
      let cur = item, guard = 0;
      while (cur && guard++ < 50) {
        all.unshift(cur);
        const p = prevOf(cur);
        cur = p ? (byId.get(p) || null) : null;
      }
      cur = item; guard = 0;
      while (cur && guard++ < 50) {
        let nxt = cur.supersededBy ? byId.get(cur.supersededBy) : null;
        if (!nxt) {
          nxt = [...store.items.values()].find(i =>
            !i.supersededBy && prevOf(i) === cur.id) || null;
        }
        if (!nxt) break;
        all.push(nxt);
        cur = nxt;
      }
      if (all.length > 1) {
        out.chain = all.map(c => ({
          id: c.id, title: String(c.title || ''), status: c.status,
          archived: !!c.archived, current: c.id === item.id
        }));
      }
      // 鉴命中存的是指针——详情出账时把贴士原文解出来摆着
      if (item && item.precedents && item.precedents.length) {
        const tipById = new Map(readTips(store.dataDir).map(t => [t.id, t]));
        out.item.precedents = item.precedents.map(p => ({
          ...p, text: String((tipById.get(p.tipId) || {}).content || '')
        }));
      }
      return out;
    }
    case 'create': {
      // 车间里快加的卡挂到本车间——没来源的卡在车间看板上没有位置
      let source = null;
      const sessionId = typeof args.sessionId === 'string' ? args.sessionId : '';
      if (sessionId) {
        const ws = workspaceForSession(store.dataDir, sessionId);
        if (ws) source = { type: 'workspace', ref: ws.id };
      }
      const item = store.record({
        title: args.title,
        kind: args.kind || 'task',
        scope: args.scope || '',
        body: args.body || '',
        at: args.at || '',
        status: args.status || 'backlog',
        source
      }, { by: 'human', note: '页面新建' });
      return { item: publicItem(item) };
    }
    case 'relink': {
      // 插链手术：本卡 prevCard 指到目标前驱，原挂该前驱下的后继让位改指本卡——
      // 链序=时间序，孤儿按发生的位次插回去；prevCard 空 = 摘链（只动本针）
      const card = store.get(args.id);
      const prev = String(args.prevCard || '').trim() || null;
      if (prev === card.id) return { ok: false, error: '不能指自己' };
      if (prev) {
        store.get(prev);
        // 环检：从目标前驱顺链往上爬，爬回本卡即成环
        const byId = new Map([...store.items.values()].map(i => [i.id, i]));
        let cur = prev, g = 0;
        while (cur && g++ < 200) {
          if (cur === card.id) return { ok: false, error: '指过去会成环' };
          const c = byId.get(cur);
          cur = c && c.source ? (c.source.prevCard || null) : null;
        }
      }
      // 原后继先找出来（本卡改完指针就瞄不准它了）
      const succ = prev
        ? [...store.items.values()].find(i =>
            i.id !== card.id && i.source && i.source.prevCard === prev)
        : null;
      store.relink(card.id, prev, { by: 'human', note: '插链' });
      if (succ) store.relink(succ.id, card.id, { by: 'human', note: '插链让位' });
      return { ok: true, item: publicItem(store.get(card.id)), moved: succ ? succ.id : null };
    }
    case 'update': {
      const result = store.update(args.id, args.patch || {}, {
        by: 'human',
        expectedRev: args.expectedRev,
        note: args.note || '页面修改'
      });
      // 人挪到 done 也是回盒：done 不占列
      if (result.item.status === 'done' && !result.item.archived) {
        store.archive(args.id, { by: 'human', note: '完结回盒' });
        result.item = store.get(args.id);
      }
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
    case 'board': {
      return boardView(store, args);
    }
    case 'workspace': {
      return workspaceView(ctx, store, turnState, args, settings);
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
    scope: scopeOfSession(sessionId),
    sessions: [sessionId],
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
 * 工作区抽屉 = 监工台：最近一包摘要 + 事稿列表（每个目的现状/任务/状态/拐点）
 * + 贴士积压计数 + 每目的活卡与关联。
 */
export function workspaceView(ctx, store, turnState, args, settings) {
  const sessionId = typeof args.sessionId === 'string' ? args.sessionId : '';
  const messages = sessionMessages(ctx, sessionId);

  let topic = '';
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (!message || message.role !== 'user') continue;
    const raw = messageText(message);
    if (!raw || isRuntimeOnly(raw)) continue;
    const text = cleanUserText(raw);
    if (text) { topic = text.replace(/\s+/g, ' ').trim().slice(0, 42); break; }
  }

  // 草稿在第一句话就该存在：贴士归属草稿，没有草稿贴士就没有宿主。
  const print = workspaceFingerprint(ctx, sessionId, store);
  let workspace = resolveWorkspace(store.dataDir, sessionId, print.hash, print.hint);
  if (!workspace) workspace = ensureWorkspace(store, sessionId, print, 'view');

  return {
    sessionId,
    topic,
    workspace: workspace ? {
      id: workspace.id,
      title: workspace.what || workspace.title || '',
      name: displayOf(workspace),
      updatedAt: workspace.updatedAt || ''
    } : null,
    sweep: sweepState.get(sessionId) || null
  };
}

/**
 * 主看板：活卡 + 泳道（工作区）+ 完结计数。
 * 活卡 = 没归档、没被取代、没被并的；done 回盒后不进板，只进计数。
 */
/**
 * 车间看板：本车间的道 + 沾边名单里的道。
 * 跟本车间不相干的道不出现；没挂工作区的卡（旧账）不上板。
 */
export function boardView(store, args) {
  const sessionId = typeof args.sessionId === 'string' ? args.sessionId : '';
  const workspaces = readWorkspaces(store.dataDir);
  const wsTitle = new Map(workspaces.map(ws => [ws.id, ws.what || ws.title || ws.id]));

  // workspaceId 直查（用户手动切车间）；否则按会话归属解
  const own = args.workspaceId
    ? workspaces.find(ws => ws.id === args.workspaceId && ws.state !== 'merged') || null
    : sessionId ? workspaceForSession(store.dataDir, sessionId) : null;
  const ownId = own ? own.id : '';
  const relatedHits = ownId ? relatedOf(store.dataDir, ownId) : [];
  const relatedIds = [...new Set(relatedHits.map(hit => hit.ws))]
    .filter(id => id && id !== ownId && wsTitle.has(id));

  // 车道顺序：本道在前，沾边道按检索分排
  const lanes = [
    ...(ownId ? [{ id: ownId, title: wsTitle.get(ownId) || ownId, kind: 'own' }] : []),
    ...relatedIds.map(id => ({ id, title: wsTitle.get(id) || id, kind: 'related' }))
  ];
  const laneIds = new Set(lanes.map(l => l.id));

  const laneOf = workspaceOfItem;

  // 各卡各站各列——指针归详情页的链视图，板面不认投影
  const live = [];
  // 三个计数：本道今日成 / 本道累计成 / 全区累计成
  let doneToday = 0;
  let doneLane = 0;
  let doneTotal = 0;
  const today = new Date().toISOString().slice(0, 10);
  const doneRecent = [];
  for (const item of store.items.values()) {
    if (item.archived) {
      if (item.status === 'done') {
        doneTotal += 1;
        const lane = laneOf(item);
        if (lane === ownId) {
          doneLane += 1;
          if (String(item.updatedAt || '').slice(0, 10) === today) doneToday += 1;
        }
        if (laneIds.has(lane)) doneRecent.push(publicItem(item));
      }
      continue;
    }
    if (item.supersededBy || item.mergedInto) continue;
    const lane = laneOf(item);
    if (!laneIds.has(lane)) continue;
    live.push({ ...publicItem(item), lane });
  }
  doneRecent.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  return {
    items: live,
    lanes,
    stats: { doneToday, doneLane, doneTotal },
    queue: [],
    doneRecent: doneRecent.slice(0, 20)
  };
}

const RELATED_LIMIT = 8;
const RELATED_THRESHOLD = 2;

/**
 * 沾边检索：拿这轮新贴士当查询，比别的车间的卡（TF-IDF，零 token）。
 * 过阈值进本车间的沾边名单——每轮重算覆盖，是计算结果不是台账。
 */
export function refreshRelated(store, workspaceId, texts) {
  if (!workspaceId || !Array.isArray(texts) || !texts.length) return;
  const workspaces = readWorkspaces(store.dataDir);
  const liveWs = new Set(workspaces.filter(w => w.state !== 'merged').map(w => w.id));

  const items = new Map();
  for (const item of store.items.values()) {
    const ws = workspaceOfItem(item);
    if (!ws || ws === workspaceId || !liveWs.has(ws)) continue;
    items.set(item.id, {
      id: item.id, title: item.title,
      body: String(item.body || '').slice(0, 1500),
      updatedAt: item.updatedAt, ws
    });
  }
  if (!items.size) { saveRelated(store.dataDir, workspaceId, []); return; }
  const index = buildIndex(items);
  const hits = searchIndex(index, items,
    texts.filter(Boolean).map(text => ({ text, weight: 1 })),
    { limit: RELATED_LIMIT, threshold: RELATED_THRESHOLD, minIdf: 0.3 });
  saveRelated(store.dataDir, workspaceId, hits
    .filter(hit => hit.reason !== '低分')
    .map(hit => ({ ws: hit.item.ws, card: hit.item.id, score: Number(hit.score.toFixed(2)) })));
}

const LF = String.fromCharCode(10);

const SESSION_FILE = 'session.v4.jsonl.zstd';
const ZSTD_MAGIC = [0x28, 0xb5, 0x2f, 0xfd];

/** 收料配方的版本：取材标准（提示词/判据）变了就 +1，旧配方收的覆盖全作废。 */
const HARVEST_RULE = 'v4';

/**
 * 收料覆盖账：每个会话哪些 seq 段收过了（合并区间）。
 * 不记最高水位——某轮收料失败、后面轮次成了，水位会跳过失败轮留洞；
 * 记区间就没有「以下都收过」的假设，洞就是没收过的格，回扫一格不漏。
 * 每条记录带配方版本：版本对不上就当没收过，重修才有意义。
 */
function cursorsFile(dataDir) {
  return path.join(dataDir, 'harvest-cursors.json');
}

function readCovered(dataDir) {
  try {
    const raw = JSON.parse(fs.readFileSync(cursorsFile(dataDir), 'utf8'));
    return raw && raw.covered && typeof raw.covered === 'object' ? raw.covered : {};
  } catch { return {}; }
}

function coveredRuleOf(covered, sessionId) {
  const entry = covered[sessionId];
  if (!entry) return HARVEST_RULE;
  return entry && typeof entry.rule === 'string' ? entry.rule : 'v0';
}

function coveredRanges(covered, sessionId) {
  const entry = covered[sessionId];
  const list = Array.isArray(entry) ? entry : (entry && Array.isArray(entry.ranges) ? entry.ranges : []);
  return list.filter(r => Array.isArray(r) && Number.isFinite(r[0]) && Number.isFinite(r[1]));
}

function mergeRange(ranges, lo, hi) {
  const next = ranges.concat([[Math.min(lo, hi), Math.max(lo, hi)]])
    .sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const r of next) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1] + 1) last[1] = Math.max(last[1], r[1]);
    else out.push([...r]);
  }
  return out;
}

export function markCovered(dataDir, sessionId, lo, hi) {
  const covered = readCovered(dataDir);
  // 旧配方的区段不能并进来：配方对不上的覆盖等于没收过
  const base = coveredRuleOf(covered, sessionId) === HARVEST_RULE
    ? coveredRanges(covered, sessionId) : [];
  covered[sessionId] = { rule: HARVEST_RULE, ranges: mergeRange(base, lo, hi) };
  const file = cursorsFile(dataDir);
  fs.mkdirSync(dataDir, { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ v: 1, covered }), 'utf8');
  fs.renameSync(tmp, file);
}

function inRanges(ranges, seq) {
  return ranges.some(r => seq >= r[0] && seq <= r[1]);
}

/**
 * 这一轮收过没：覆盖游标区间 + 已落贴士的 seq 区间并集——
 * 钩子自动收和 agent 手动 record_turn 两条路共用的防重闸。
 */
export function turnCovered(store, sessionId, seq) {
  const covered = readCovered(store.dataDir);
  let ranges = coveredRuleOf(covered, sessionId) === HARVEST_RULE
    ? coveredRanges(covered, sessionId) : [];
  for (const tip of readTips(store.dataDir)) {
    const src = tip && tip.source;
    if (!src || src.sessionId !== sessionId) continue;
    const lo = Number(src.seqLo), hi = Number(src.seqHi);
    if (Number.isFinite(lo) && Number.isFinite(hi)) ranges = mergeRange(ranges, lo, hi);
  }
  return inRanges(ranges, seq);
}

/** 回扫进度（内存态）：界面轮询时拿来画「回扫 x/y」。 */
const sweepState = new Map();
export { sweepState };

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

/** 没模型时的兜底：拿这个人最早说的那句当标题，别拿最后一条（那多半是刚改的一句话）。 */
function fallbackSeed(lines) {
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i] && lines[i].role === 'user' && lines[i].text) return lines[i].text.slice(0, 60);
  }
  return '未命名工作区';
}

const CARD_SIGN_STATUSES = new Set(['todo', 'in_progress', 'in_review', 'blocked', 'backlog', 'done']);

/**
 * 宿主签名回写：agent 领走案情（pending-judges.json）签完递 {name,status}
 * 回来——会散案情签名这一刻才落卡（名/态/指针一并就位）；已落的补签名。
 * 旧管线的事目案情已废（线拆了），判三在人。
 */
export function applyJudgment(store, { cardRef, cardId, name, status, flows }) {
  const judges = readJudges(store.dataDir);
  const ref = cardRef || Object.keys(judges).find(k => k === cardId) || cardId;
  if (!ref) return { ok: false, error: '缺 cardRef/cardId' };
  const entry = judges[ref];
  if (!(entry && entry.meetingId)) {
    return { ok: false, error: '这条案情是旧管线留下的——那条线拆了，卡在台账里人直接改' };
  }
  const existing = [...store.items.values()].find(i =>
    i.source && i.source.meetingId === entry.meetingId);
  if (!existing) {
    const item = issueMeetingCard(store, {
      workspaceId: entry.workspaceId,
      meeting: { id: entry.meetingId, topic: entry.topic, seqLo: entry.seqLo, seqHi: entry.seqHi },
      bundle: entry.bundle, prevCard: entry.prevCard, precedents: entry.precedents,
      name: String(name || '').trim() || entry.topic,
      status: String(status || '').trim(), flows
    });
    clearJudge(store.dataDir, ref);
    return { ok: true, item: publicItem(store.get(item.id)) };
  }
  // 已落卡（api 路签过一遍）→ 补签名：名/态不一样才动
  const patch = {};
  if (name && existing.title !== String(name).trim()) patch.title = String(name).trim();
  if (status && CARD_SIGN_STATUSES.has(status) && existing.status !== status) {
    patch.status = queueStatus(store, entry.workspaceId, status, existing.id);
  }
  if (Object.keys(patch).length && !existing.archived) {
    store.update(existing.id, patch, { expectedRev: existing.rev, by: 'ai', note: '签名（host）' });
  }
  applyFlows(store, entry.workspaceId, flows, existing.id);
  if (patch.status === 'done' && !existing.archived) {
    try { store.archive(existing.id, { by: 'ai', note: '签名完结回盒' }); } catch { /* 已归档 */ }
  }
  clearJudge(store.dataDir, ref);
  return { ok: true, item: publicItem(store.get(existing.id)) };
}

/** 待判案情（页面/工具响应透给宿主看）。 */
export function pendingJudges(store, workspaceId) {
  const all = readJudges(store.dataDir);
  const out = {};
  for (const [ref, j] of Object.entries(all)) {
    if (workspaceId && j.workspaceId && j.workspaceId !== workspaceId) continue;
    out[ref] = j;
  }
  return out;
}

// ---------- 成卡链：会散 → 贴束 → 撞库机械放指针 → 递签两笔 → 落卡 ----------

/** 签名调：案情=贴束+前卡名（起名参照物）；出两笔 NAME|STATUS。 */
const MEETING_SIGN_PROMPT = `A discussion just ended. Close it out on the work board.

INPUT
NOTES — what was discussed; this is the new card's content.
PREV CARD — the card this continues, if any; naming reference only.
OTHER CARDS — related cards with id, name and current state.

OUTPUT — one line each:
NAME — one plain sentence: what this new card has to get done. A
  non-technical person must be able to read it and understand the task —
  no jargon, use the words the participants used.
STATUS — the new card's state now: todo | in_progress | in_review |
  blocked | backlog | done.
MOVE — cardId state, one line for each OTHER CARD this discussion
  actually moved. No move, no line.`;

function parseMeetingSign(text) {
  const s = String(text || '');
  const pick = re => { const m = s.match(re); return m ? m[1].trim() : ''; };
  const status = pick(/^\s*STATUS\s*:\s*(\S+)/im).toLowerCase();
  const flows = [];
  for (const m of s.matchAll(/^\s*(?:MOVE|FLOW)\s*:\s*(\S+)\s+(\S+)\s*$/gim)) {
    const st = m[2].toLowerCase();
    if (m[1] && CARD_SIGN_STATUSES.has(st)) flows.push({ id: m[1], status: st });
  }
  return {
    name: pick(/^\s*NAME\s*:\s*(.+)$/im),
    status: CARD_SIGN_STATUSES.has(status) ? status : '',
    flows
  };
}

/**
 * 签名落卡（会散章）：卡一出生名/态/指针全齐——正文=那段会的贴束，
 * prevCard 就是链，precedents 是撞鉴的命中（纯算法挂卡面）。
 * registry 给了就顺手注册，同批后散的会撞得到它。
 */
/** 在制闸：本车间里 excludeId 之外有没有活着的 in_progress 卡。 */
function wipOccupied(store, workspaceId, excludeId) {
  for (const c of store.items.values()) {
    if (c.id === excludeId || c.archived) continue;
    if (c.status === 'in_progress' && workspaceOfItem(c) === workspaceId) return true;
  }
  return false;
}

/** 程序签的 in_progress 列已占→落 todo 排队；人改的路不过这道闸。 */
function queueStatus(store, workspaceId, status, excludeId) {
  return status === 'in_progress' && wipOccupied(store, workspaceId, excludeId) ? 'todo' : status;
}

/** 执行 FLOW：签名判官顺笔改的相关老卡真态——坏行跳过不拖垮签名。 */
function applyFlows(store, workspaceId, flows, selfId) {
  const done = [];
  for (const f of Array.isArray(flows) ? flows : []) {
    const id = String(f && (f.id || f.cardId) || '');
    const st = String(f && f.status || '').toLowerCase();
    if (!id || id === selfId || !CARD_SIGN_STATUSES.has(st)) continue;
    try {
      const card = store.get(id);
      if (!card || workspaceOfItem(card) !== workspaceId) continue;
      const next = queueStatus(store, workspaceId, st, id);
      store.update(id, { status: next }, { expectedRev: card.rev, by: 'ai', note: '签名FLOW' });
      if (next === 'done' && !card.archived) {
        try { store.archive(id, { by: 'ai', note: 'FLOW完结回盒' }); } catch { /* 已归档 */ }
      }
      done.push({ id, status: next });
    } catch { /* 单条坏了不连坐 */ }
  }
  return done;
}

function issueMeetingCard(store, { workspaceId, meeting, bundle, prevCard, precedents, name, status, flows }, registry) {
  const st = queueStatus(store, workspaceId,
    CARD_SIGN_STATUSES.has(status) ? status : 'todo', null);
  const item = store.record({
    title: String(name || meeting.topic || '（未名）').slice(0, 200),
    kind: 'task', status: st, body: bundle,
    precedents: precedents && precedents.length ? precedents : undefined,
    source: {
      type: 'meeting', workspaceId, meetingId: meeting.id,
      seqLo: meeting.seqLo ?? null, seqHi: meeting.seqHi ?? null,
      prevCard: prevCard || null
    }
  }, { by: 'ai', note: '会散出卡' });
  if (registry) {
    registry.cards.push(item);
    registry.byId.set(item.id, item);
    registry.index.add(item.id, String(item.title || '') + '\n' + bundle);
  }
  if (st === 'done') {
    try { store.archive(item.id, { by: 'ai', note: '签名完结回盒' }); } catch { /* 已归档 */ }
  }
  applyFlows(store, workspaceId, flows, item.id);
  return item;
}

/** 鉴库的矿石：搁+戒贴（属性贴将来从这格上扩）。阈值跟接链一档——擦边噪声实测 ≤1.0。 */
const PRECEDENT_STATES = new Set(['shelved', 'rule']);
const PRECEDENT_THRESHOLD = 1.5;

/** 回灌参数：全是参数不是结构——K、地板阈、补位阈都这格，回放统一定档。 */
const RECALL_K_CARD = 3;      // 卡道：撞中卡内摘贴行数
const RECALL_K_PREC = 3;      // 鉴道：贴碎片条数
const RECALL_FLOOR = 0.55;    // 地板阈：撞得不够像就不注
const RECALL_PROMOTE = 1.5;   // 补位阈：撞得很像才自动上岗

/**
 * 回灌：上一轮的贴当查询，给下一轮递三行小料——
 *   WIP     在制卡 id+名 + 它链上其余非done章（带态）——常驻，无查询也出
 *   RELATED 查询→撞他卡（剔在制链）→集内再撞正文行摘片——带id当把手
 *   PREC    查询→撞鉴集（搁+戒，剔本会贴）→原文碎片
 * 顺手补位：在制列为空且查询撞得很像 → 非done卡里自动上岗一张。
 */
export function recallContext(store, workspaceId, { promote = true } = {}) {
  const out = { query: '', lines: [], promoted: null };
  if (!workspaceId) return out;

  // 查询 = 上一轮落的贴（seqLo 最新那批）；零贴 → 卡道/鉴道空注，WIP 照出
  const tips = readTips(store.dataDir).filter(t => t.workspaceId === workspaceId);
  let maxSeq = -1;
  for (const t of tips) {
    const s = t.source && t.source.seqLo;
    if (typeof s === 'number' && s > maxSeq) maxSeq = s;
  }
  const batch = tips.filter(t => t.source && t.source.seqLo === maxSeq);
  out.query = batch.map(t => String(t.content || '')).join('\n').trim();

  const registry = indexOfWorkspace(store.items.values(), workspaceId);
  const open = openMeeting(store.dataDir, workspaceId);
  const ownTips = new Set(open ? open.tipIds : []);
  const prevOf = c => c.source && c.source.prevCard;

  // 补位先于拼行——刚上岗的卡得出现在 WIP 行里
  if (promote && out.query &&
      !registry.cards.some(c => c.status === 'in_progress' && !c.archived)) {
    const idx = new CardIndex();
    for (const c of registry.cards) {
      if (c.archived || c.status === 'done') continue;
      idx.add(c.id, String(c.title || '') + '\n' + String(c.body || ''));
    }
    const hit = idx.query(out.query, { limit: 1, threshold: RECALL_PROMOTE })[0];
    if (hit) {
      try {
        store.update(hit.cardId, { status: 'in_progress' },
          { expectedRev: registry.byId.get(hit.cardId).rev, by: 'ai', note: '补位上岗' });
        out.promoted = hit.cardId;
        registry.byId.get(hit.cardId).status = 'in_progress';
      } catch { /* 补不上就算 */ }
    }
  }

  // WIP 行：在制卡 + 它那条链上其余非done章
  const chainIds = new Set();
  for (const wip of registry.cards.filter(c => c.status === 'in_progress' && !c.archived)) {
    const chain = [wip];
    let cur = wip, g = 0;
    while (g++ < 50) { const p = prevOf(cur); if (!p) break; const c = registry.byId.get(p); if (!c) break; chain.unshift(c); cur = c; }
    cur = wip; g = 0;
    while (g++ < 50) {
      const n = registry.cards.find(c => !c.archived && prevOf(c) === cur.id);
      if (!n) break; chain.push(n); cur = n;
    }
    for (const c of chain) chainIds.add(c.id);
    const rest = chain.filter(c => c.id !== wip.id && c.status !== 'done' && !c.archived);
    out.lines.push('WIP ' + wip.id + ' "' + wip.title + '"'
      + rest.map(c => ' | ' + c.id + ' [' + c.status + '] ' + c.title).join(''));
  }

  if (out.query) {
    // 卡道：撞他卡（剔在制链），集内再撞正文行摘片
    const cardIndex = new CardIndex();
    for (const c of registry.cards) {
      if (chainIds.has(c.id) || c.archived) continue;
      cardIndex.add(c.id, String(c.title || '') + '\n' + String(c.body || ''));
    }
    const hit = cardIndex.query(out.query, { limit: 1, threshold: RECALL_FLOOR })[0];
    if (hit) {
      const card = registry.byId.get(hit.cardId);
      const rows = String(card.body || '').split('\n').map(s => s.trim()).filter(Boolean);
      const rowIndex = new CardIndex();
      rows.forEach((r, i) => rowIndex.add(String(i), r));
      const slices = rowIndex.query(out.query, { limit: RECALL_K_CARD, threshold: RECALL_FLOOR })
        .map(h => rows[Number(h.cardId)]);
      out.lines.push('RELATED ' + card.id + ' "' + card.title + '"'
        + (slices.length ? ': ' + slices.join(' / ') : ''));
    }
    // 鉴道：搁+戒贴碎片，剔本会
    const tipById = new Map(tips.map(t => [t.id, t]));
    const precIndex = new CardIndex();
    for (const t of tips) {
      if (!PRECEDENT_STATES.has(String(t.state || 'note')) || ownTips.has(t.id)) continue;
      precIndex.add(t.id, String(t.content || ''));
    }
    for (const h of precIndex.query(out.query, { limit: RECALL_K_PREC, threshold: RECALL_FLOOR })) {
      const t = tipById.get(h.cardId);
      if (t) out.lines.push('PREC [' + t.state + '] ' + String(t.content || ''));
    }
  }
  return out;
}

/**
 * 成卡主装配线：会散（recordTurnBoundary 返回的 closed）→ 贴束 →
 * 贴士票箱（每贴独立撞卡计票）票王机械放 prevCard → 案情{贴束+前卡名}；
 * 顺手拿贴束撞鉴库（搁+戒贴），命中挂卡面——纯算法零调用。
 * judge=function 当场签 NAME|STATUS 落卡；'host' 或签不上 → 案情挂
 * pendingJudges 等宿主回签。零贴的会不出卡；同会已出过卡跳过（幂等）。
 */
export async function emitMeetingCards(store, workspaceId, meetings, judge) {
  if (!workspaceId || !Array.isArray(meetings) || !meetings.length) return;
  try {
    const tips = readTips(store.dataDir).filter(t => t.workspaceId === workspaceId);
    const tipById = new Map(tips.map(t => [t.id, t]));
    const registry = indexOfWorkspace(store.items.values(), workspaceId);
    // 鉴命中索引：搁+戒贴逐条当文档——鉴库立账前先用矿石
    const precIndex = new CardIndex();
    for (const t of tips) {
      if (PRECEDENT_STATES.has(String(t.state || 'note'))) {
        precIndex.add(t.id, String(t.content || ''));
      }
    }
    // 撞鉴时把本场会自己的贴剔掉——它还不是先例，是正文
    const precedentsOf = (text, ownTipIds) => {
      if (!precIndex.size()) return [];
      const own = new Set(ownTipIds);
      return precIndex.query(text, { limit: 6, threshold: PRECEDENT_THRESHOLD })
        .filter(h => !own.has(h.cardId))
        .slice(0, 3)
        .map(h => {
          const t = tipById.get(h.cardId);
          return t && {
            tipId: t.id, kind: String(t.state || ''),
            score: Number(h.score.toFixed(2))
          };
        }).filter(Boolean);
    };
    for (const m of meetings) {
      if (!m.tipIds || !m.tipIds.length) continue;
      if (registry.cards.some(c => c.source && c.source.meetingId === m.id)) continue;
      const bundle = m.tipIds.map(id => tipById.get(id)).filter(Boolean)
        .map(t => String(t.state || 'note').toUpperCase() + ' | ' + String(t.content || ''))
        .join(LF);
      if (!bundle.trim()) continue;
      // 票箱：每张贴独立撞卡计票，票王的卡接 prevCard——撞中谁接谁，
      // 不再恒接链尾；票箱空 = 没有证人举手，独立成章
      const hit = collideBallot(registry.index,
        m.tipIds.map(id => tipById.get(id)).filter(Boolean).map(t => String(t.content || '')));
      let prevCard = null, prevCardName = '', score = 0;
      if (hit) {
        const prev = registry.byId.get(hit.cardId);
        prevCard = hit.cardId;
        prevCardName = prev ? String(prev.title || '') : '';
        score = hit.score;
      }
      // 相关卡名单=票箱名次顺手递签——判官顺手判老卡真态的料；
      // 已归档的剔掉——改不动的卡递进去纯噪声
      const related = (hit ? hit.box : [])
        .map(([id]) => registry.byId.get(id)).filter(c => c && !c.archived)
        .slice(0, 5)
        .map(c => ({ id: c.id, title: String(c.title || ''), status: c.status }));
      const precedents = precedentsOf(bundle, m.tipIds);
      if (typeof judge === 'function') {
        try {
          const out = await judge({
            system: MEETING_SIGN_PROMPT,
            user: 'PREV CARD: ' + (prevCardName || 'none')
              + '\n\nOTHER CARDS:\n' + (related.length
                  ? related.map(c => '- ' + c.id + ' ' + c.title + '（' + c.status + '）').join('\n')
                  : 'none')
              + '\n\nMEETING NOTES:\n' + bundle
          });
          const sig = parseMeetingSign(out && out.text);
          if (sig.name || sig.status) {
            issueMeetingCard(store, {
              workspaceId, meeting: m, bundle, prevCard, precedents,
              name: sig.name || m.topic, status: sig.status, flows: sig.flows
            }, registry);
            continue;
          }
        } catch { /* 签不上落案情，宿主再签 */ }
      }
      appendJudge(store.dataDir, workspaceId + '/' + m.id, {
        kind: 'meeting', workspaceId, meetingId: m.id, topic: m.topic,
        prevCard, prevCardName, score, precedents, related,
        seqLo: m.seqLo ?? null, seqHi: m.seqHi ?? null,
        tipCount: m.tipIds.length, bundle
      });
    }
  } catch { /* 成卡失败不拖垮收账——会账在，下回再发 */ }
}

/**
 * 配方变了就废稿重修：把这个车间的衍生账清掉，底料（会话文件）不动。
 * 清的：贴士、会账本、案情档、覆盖段、沾边名单；
 * 流水线发的卡归档回盒——records 是事件台账不改写，归档就让它们出板。
 */
function resetWorkspaceDerived(store, workspace, sessionIds) {
  const wsId = workspace.id;
  const sessions = new Set(sessionIds.concat(workspace.sessions || []));
  const filterLedger = (name, keep) => {
    const file = path.join(store.dataDir, name);
    if (!fs.existsSync(file)) return;
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(l => l.trim());
    const kept = [];
    for (const line of lines) {
      let rec;
      try { rec = JSON.parse(line); } catch { kept.push(line); continue; }
      if (keep(rec)) kept.push(line);
    }
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, kept.join(LF) + (kept.length ? LF : ''), 'utf8');
    fs.renameSync(tmp, file);
  };
  filterLedger('tips.jsonl', rec => rec.workspaceId !== wsId
    && !(rec.source && sessions.has(rec.source.sessionId) && !rec.workspaceId));
  filterLedger('meetings.jsonl', rec => rec.workspaceId !== wsId);

  // 案情档：本车间的全清（键是 车间/会号）
  try {
    const all = readJudges(store.dataDir);
    const kept = Object.fromEntries(Object.entries(all).filter(([, j]) => j.workspaceId !== wsId));
    const jf = path.join(store.dataDir, 'pending-judges.json');
    fs.writeFileSync(jf + '.tmp', JSON.stringify(kept), 'utf8');
    fs.renameSync(jf + '.tmp', jf);
  } catch { /* 清不动下回再清 */ }

  const covered = readCovered(store.dataDir);
  for (const sid of sessions) delete covered[sid];
  const curFile = cursorsFile(store.dataDir);
  fs.writeFileSync(curFile + '.tmp', JSON.stringify({ v: 1, covered }), 'utf8');
  fs.renameSync(curFile + '.tmp', curFile);

  saveRelated(store.dataDir, wsId, []);

  for (const item of store.items.values()) {
    if (item.archived || workspaceOfItem(item) !== wsId) continue;
    try { store.archive(item.id, { by: 'ai', note: '重修：配方变了' }); } catch { /* 单张失败不阻塞 */ }
  }
}

/**
 * 回扫：从水位线往后，逐轮回放收贴士。
 *
 * 刷新干的就是这件——实时收的是流水，回扫补的是盲区（功能上线前的、
 * 收料失败跳过的）。每个用户消息算一轮：助手窗口 = 上一条用户消息之后
 * 到这条之间的全部输出。收一轮推一格水位线，中途断了下次从断点续。
 */
async function sweepHistory(ctx, store, settings, sessionId, workspace) {
  const stream = fullStreamFromSessionFile(store, sessionId);
  if (!stream.length) return { done: 0, total: 0, failed: 0 };

  // 贴士是永存流水，不销毁；没 seq 的老行排到最前，不挡覆盖
  const pool = tipsOfWorkspace(readTips(store.dataDir), workspace.id, workspace.sessions);

  // 覆盖 = 账本里同配方的区间 + 贴士 seq 段（账本丢了也能靠贴士拼回来）
  const covered = readCovered(store.dataDir);
  let ranges = coveredRuleOf(covered, sessionId) === HARVEST_RULE
    ? coveredRanges(covered, sessionId) : [];
  for (const tip of pool) {
    const lo = Number(tip.source && tip.source.seqLo);
    const hi = Number(tip.source && tip.source.seqHi);
    if (Number.isFinite(lo) && Number.isFinite(hi)) ranges = mergeRange(ranges, lo, hi);
  }

  const users = stream.filter(m => m.role === 'user' && !inRanges(ranges, m.seq));
  if (!users.length) { sweepState.delete(sessionId); return { done: 0, total: 0, failed: 0 }; }
  const state = { done: 0, total: users.length, failed: 0 };
  sweepState.set(sessionId, state);
  // 并发别贪：每路都要解压一份会话流建索引，2 路够平衡速度和内存了
  try {
    for (let i = 0; i < users.length; i += SWEEP_CONCURRENCY) {
      const batch = users.slice(i, i + SWEEP_CONCURRENCY);
      const results = await Promise.all(batch.map(async u => {
        const idx = stream.indexOf(u);
        let start = 0;
        for (let j = idx - 1; j >= 0; j -= 1) { if (stream[j].role === 'user') { start = j + 1; break; } }
        const assistants = stream.slice(start, idx).filter(m => m.role !== 'user');
        const pair = {
          assistant: assistants.map(m => m.text).join(LF + LF),
          user: u.text,
          seqLo: Number((assistants[0] || u).seq) || null,
          seqHi: u.seq
        };
        const texts = await harvestTips(ctx, store, settings, sessionId, workspace, pair, u.time || undefined);
        return { u, texts };
      }));
      let failed = false;
      for (const { u, texts } of results) {
        if (texts === undefined) { state.failed += 1; failed = true; continue; }
        markCovered(store.dataDir, sessionId, u.seq, u.seq);
        state.done += 1;
      }
      if (failed) break;
    }
  } finally {
    sweepState.delete(sessionId);
  }
  return state;
}
const SWEEP_CONCURRENCY = 2;

/**
 * 收纳改道复盘：抽鉴（按贴类分卷）+ 链互撞巡检——还没装，先把口子留着。
 * 旧管线（并目→折叠→发卡/拉动）整拆，判三在人。
 */
export async function consolidateWorkspace(ctx, store, args, settings) {
  const sessionId = typeof args.sessionId === 'string' ? args.sessionId : '';
  if (!sessionId) throw new BoardError('NO_SESSION', '缺少会话 id');
  return { ok: true, packed: false, note: '收纳改道复盘：抽鉴+链互撞巡检还没装' };
}

async function summarizeInner(ctx, store, turnState, args, settings) {
  const sessionId = typeof args.sessionId === 'string' ? args.sessionId : '';
  if (!sessionId) throw new BoardError('NO_SESSION', '缺少会话 id');

  // 刷新要带着最后一轮的贴士一起更新：先等这一轮收完，再收目。
  await settleHarvest(sessionId, 20000);

  const print = workspaceFingerprint(ctx, sessionId, store);
  let workspace = resolveWorkspace(store.dataDir, sessionId, print.hash, print.hint);
  if (!workspace) workspace = ensureWorkspace(store, sessionId, print, 'refresh');

  // 门面：人没填过标题就拿第一句用户话顶上——一句话的标签，不值得调模型。
  if (!String(workspace.what || workspace.title || '').trim()) {
    const conversation = conversationOf(ctx, store, sessionId);
    const what = fallbackSeed(conversation.messages);
    workspace = {
      ...workspace, what, title: what.slice(0, 60),
      updatedAt: new Date().toISOString(), rev: (workspace.rev || 1) + 1
    };
    appendWorkspace(store.dataDir, workspace);
  }

  // 刷新 = 回扫没收过的历史 + 收一包。这个车间挂过的会话都算它的产出；
  // 可能几百轮，进队列后台跑，不挂在请求上等。
  // 配方对不上先废稿重修——旧标准收的料不算收过。
  enqueue(sessionId, async () => {
    const ids = [...new Set([sessionId, ...(workspace.sessions || [])])];
    const covered = readCovered(store.dataDir);
    const stale = ids.some(sid => coveredRuleOf(covered, sid) !== HARVEST_RULE);
    if (stale) resetWorkspaceDerived(store, workspace, ids);
    for (const sid of ids) await sweepHistory(ctx, store, settings, sid, workspace);
    return null;
  });

  return {
    ok: true, id: workspace.id, what: workspace.what || workspace.title || '',
    content: workspace.content || '', started: true
  };
}

/** 刷新：排进这个会话的队；收贴士和收纳串行，不并发。 */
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
  appendWorkspace(store.dataDir, { ...workspace, what, content, title, summary, updatedAt: now, rev: (workspace.rev || 1) + 1 });
  return { ok: true, id: workspace.id, what, content, updatedAt: now };
}

/**
 * 正在收贴士的那几轮，按会话记着。
 * 刷新的时候要等它落地——否则你点得快一点，最后一轮的贴士还没写完，圈里就没有它。
 */
const harvestInFlight = new Map();

/**
 * 同一个会话的活排成一条队，一件一件来。
 * 收贴士、收纳、刷新都会写台账，并发着写就说不清谁先谁后——
 * 排队让失败也说得清是哪一件坏的，还能只重跑一件。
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
      out.push({ role: 'user', seq: Number(rec.seq) || 0, time: rec.time || '', text: clean });
      continue;
    }
    out.push({ role: 'assistant', seq: Number(rec.seq) || 0, time: rec.time || '', text: body });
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
      users.unshift(item);
      continue;
    }
    phase = 1;
    assistants.unshift(item);
  }
  // seq 指针：盖住「上一段助手 + 这几句用户话」整个区间；读不到 seq（内存兜底）就留 null
  const seqLo = Number((assistants[0] || users[0] || {}).seq) || null;
  const seqHi = Number((users[users.length - 1] || {}).seq) || null;
  return {
    assistant: assistants.map(item => item.text).join(LF + LF),
    user: users.map(item => item.text).join(LF + LF),
    seqLo,
    seqHi
  };
}

/**
 * 调一次模型；失败只回原因，不抛。messages 就是 OpenAI 那套 { role, content }。
 * maxTokens 要按用途给：压摘要照 DSH 给到 headroom（65536），写卡片几千就够。
 */
export async function callModel({ base, model, key, messages, timeoutMs, maxTokens }) {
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

/**
 * 一轮结束（这里是收到用户消息那一刻），把这一对记成带签贴士。
 *
 * 贴士出生带签：事目表摆在上下文里，模型照抄目号；写「新|标题|…」的当场发号，
 * 下一轮就能直接挂它。不设排除项：宁繁勿略，被否掉的方案也要记。
 * 失败一律静默，但要留排查记录。
 */
/**
 * 引擎入口（宿主无关）：一回合 → 收贴士 → 归卷落台账。
 * call 是宿主注入的模型调用 {system,user} → {text,reason}；
 * 返回这轮贴士的检索文本（顺带检索当查询用），null=没收成。
 * DSH 走 harvestTips，Devin/MCP 直接调这个——引擎只有一份。
 */
/**
 * 蒸贴的模型入参：{system,user} 只装配这一次——
 * API 走 HTTP 发出去，宿主走 inject 递进来；传输不同，编排同一。
 */
export function tipCallInput(curTopic, pair) {
  return {
    system: TIP_PROMPT,
    user: [
      'CURRENT TOPIC: ' + (curTopic || 'none'), '',
      '【这一回合里助手和工具的输出】', String((pair && pair.assistant) || '').trim() || '（这是第一轮，还没有助手的回复）', '',
      '【这一轮用户说的】', String((pair && pair.user) || '')
    ].join(LF)
  };
}

/**
 * 模型产出 → 落账尾巴（公共工序）：蒸贴文本 → 贴/判词/切会/出卡。
 * 文本从哪来不问——API 返回、宿主 record_turn 递回，进的是同一条管线。
 * judge='host' 时案情挂 pendingJudges 等宿主签；judge=function 当场签。
 */
export async function settleTurnText(store, { workspaceId, sessionId, pair, startedAt }, text, judge, trace, aux) {
  trace = trace || (() => {});
  const tips = parseTips(text);
  const boundary = parseBoundary(text);
  const texts = tips.length
    ? settleTips(store, { workspaceId, sessionId, pair, startedAt }, tips, trace)
    : [];
  // 判词落会账本：模型说「没有」段界照样走——只认 NONE 也得闭会
  const tipIds = readTips(store.dataDir)
    .filter(t => t.source && t.source.sessionId === sessionId && t.source.seqLo === pair.seqLo)
    .map(t => t.id);
  const segs = recordTurnBoundary(store.dataDir, {
    workspaceId, seq: pair.seqLo, boundary, tipIds,
    fallbackTopic: (texts && texts[0] || '').slice(0, 60) || undefined
  });
  if (aux) aux.segs = segs;
  // 会散出卡：本轮没贴也可能是散会轮（贴在前几轮落过了）——emit 在早退前跑
  await emitMeetingCards(store, workspaceId, segs.closed, judge || 'host');
  return { tips, texts, segs };
}

export async function harvestTurn(store, { workspaceId, sessionId, pair, startedAt }, call, trace, aux) {
  trace = trace || (() => {});
  const user = String((pair && pair.user) || '').trim();
  const assistant = String((pair && pair.assistant) || '').trim();
  if (!user) { trace('skip', { why: 'no-user' }); return null; }
  if (!workspaceId) { trace('skip', { why: 'no-workspace' }); return null; }
  if (typeof call !== 'function') { trace('skip', { why: 'no-call' }); return null; }
  const cur = openMeeting(store.dataDir, workspaceId);
  const out = await call(tipCallInput(cur && cur.topic, { user, assistant }));
  if (!out || !out.text) { trace('skip', { why: 'empty-model', reason: out && out.reason }); return null; }

  const { tips, texts } = await settleTurnText(store, { workspaceId, sessionId, pair, startedAt }, out.text, call, trace, aux);
  // 模型说「没有」也是收过了——水位线照样往前推，下轮不重复收
  if (!tips.length) { trace('skip', { why: 'parse-empty' }); return []; }
  return texts;
}

/**
 * 贴士落台账的纯脚本段（宿主无关）：解析好的贴士 → 只落本体。
 * 归属是会账本的事（判词分账），贴士这格没有目了。
 * Devin 自蒸馏路径直接调它——模型那步在宿主侧被 Devin 自己顶掉了，零 API。
 */
export function settleTips(store, { workspaceId, sessionId, pair, startedAt }, tips, trace) {
  trace = trace || (() => {});
  const turnStartedAt = new Date(startedAt || Date.now()).toISOString();
  const texts = [];
  let n = 0;
  for (const tip of tips) {
    const rec = appendTip(store.dataDir, {
      title: tip.title, content: tip.content, state: tip.state,
      workspaceId, time: new Date().toISOString(),
      source: { sessionId, turnStartedAt, seqLo: pair.seqLo ?? null, seqHi: pair.seqHi ?? null }
    });
    if (!rec) continue;
    n += 1;
    const label = (tip.title || '') + ' ' + (tip.content || '');
    if (!texts.includes(label)) texts.push(label);
  }
  trace('done', { tips: n });
  return texts;
}

async function harvestTips(ctx, store, settings, sessionId, workspace, pair, startedAt) {
  const workspaceId = workspace && workspace.id;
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
    const call = input => callModel({
      base, model, key, timeoutMs: 300000, maxTokens: 8000,
      messages: [{ role: 'system', content: input.system }, { role: 'user', content: input.user }]
    });
    return await harvestTurn(store, { workspaceId, sessionId, pair, startedAt }, call, trace);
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

/** 记每轮起点：贴士的 source.turnStartedAt 用它。 */
function trackTurn(store, turnState, session, event) {
  if (!session || !event || event.type !== 'user/message') return;
  turnState.set(session.id, { startTime: Date.now() });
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
    mergedInto: item.mergedInto,
    source: item.source || null,
    precedents: item.precedents || null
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
