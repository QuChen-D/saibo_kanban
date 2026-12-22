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
  TIP_PROMPT, appendTip, estimateTokens, isFragmentLine, parseTips,
  readTips, retagTips, tipsOfWorkspace
} from './lib/tips.js';
import {
  appendMatter, markMatterMerged, mattersOfWorkspace,
  readMatters, resolveMatterId
} from './lib/matters.js';
import { appendLinks, readLinks, retagLinks } from './lib/linklog.js';
import { appendPack } from './lib/packs.js';
import { relatedOf, saveRelated } from './lib/related.js';
import { buildIndex, grams, searchIndex } from './lib/recall.js';
import { appendJudge, readJudges, clearJudge } from './lib/judges.mjs';

export const inject = ['tools', 'webServer'];

/** 新贴士攒到这个量（token）就自动收一次。只是批次边界，不是历史单位。 */
const PACK_BUDGET = 5000;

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

export async function dispatch(ctx, store, settings, turnState, method, args) {
  switch (method) {
    case 'list': {
      const result = store.list({ limit: 2000 });
      return { items: result.items.map(publicItem), total: result.total };
    }
    case 'get': {
      const item = store.get(args.id);
      const out = { item: publicItem(item), history: store.history(args.id) };
      // 点卡看前文：挂在事目上的卡，把它那条线的贴士台账和折叠产物带上——
      // 纪事本末要整本：前文不截断，流水多长书就多长
      const ref = item && item.source && item.source.ref;
      const parts = String(ref || '').split('/');
      if (parts.length === 2 && parts[0] && parts[1]) {
        const ledger = ledgerOfMatter(store, parts[0], parts[1]);
        out.fold = foldMatter(ledger);
        out.ledger = ledger.map(tip => ({
          id: tip.id, state: tip.state || 'note',
          title: tip.title || '', content: tip.content || tip.text || '',
          seq: tip.source && tip.source.seqLo, time: tip.time
        }));
        // 发卡官案情：这张卡有待签的就摆在详情里，人看得见判官在判什么
        const pj = readJudges(store.dataDir)[ref];
        if (pj) out.pendingJudge = pj;
      }
      // 卡链：前任页 ←→ 后任页——同一篇纪事本末的上下页
      const safeGet = id => { try { return publicItem(store.get(id)); } catch { return null; } };
      const prevId = item.source && item.source.prev ? item.source.prev : '';
      let nextId = item.supersededBy || '';
      if (!nextId) {
        const succ = [...store.items.values()].find(i =>
          i.source && i.source.prev === item.id && !i.supersededBy);
        if (succ) nextId = succ.id;
      }
      out.chain = { prev: prevId ? safeGet(prevId) : null, next: nextId ? safeGet(nextId) : null };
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
      // 工位空了（回盒/挪搁架）→ 推归拢补位
      if (result.item.archived || result.item.status === 'backlog') {
        const wsId = laneOfRef(result.item.source && result.item.source.ref);
        if (wsId) reconcileLane(store, wsId, null, null);
      }
      return { item: publicItem(result.item), changed: result.changed, changes: result.changes };
    }
    case 'rollback': {
      const result = store.rollback(args.id, args.rev, { by: 'human', note: args.note || `回滚到 r${args.rev}` });
      return { item: publicItem(result.item) };
    }
    case 'delete': {
      let lane = '';
      try { lane = laneOfRef(store.get(args.id).source && store.get(args.id).source.ref); } catch { /* 查不到也照删 */ }
      const result = store.remove(args.id, { by: 'human' });
      if (lane) reconcileLane(store, lane, null, null);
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
    sweep: sweepState.get(sessionId) || null,
    pack: packState.get(sessionId) || null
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

  const laneOf = item => {
    const src = item && item.source;
    if (!src || typeof src.ref !== 'string') return '';
    return src.ref.split('/')[0] || '';
  };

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
  // 排队区：工单产出来先排队，工位空了按相关度拉进来
  const queue = ownId
    ? rankQueue(store, ownId, queueCandidates(store, ownId))
        .map(c => ({ ref: ownId + '/' + c.matter.id, title: c.fold.cardTitle || c.matter.title, status: c.fold.status }))
    : [];
  return {
    items: live,
    lanes,
    stats: { doneToday, doneLane, doneTotal, wipLimit: WIP_LIMIT },
    queue,
    doneRecent: doneRecent.slice(0, 20)
  };
}

const RELATED_LIMIT = 8;
const RELATED_THRESHOLD = 2;

/**
 * 沾边检索：拿这轮新贴士当查询，比所有车间的事目（TF-IDF，零 token）。
 * 过阈值进本车间的沾边名单——每轮重算覆盖，是计算结果不是台账。
 */
export function refreshRelated(store, workspaceId, texts) {
  if (!workspaceId || !Array.isArray(texts) || !texts.length) return;
  const matterRows = readMatters(store.dataDir);
  const linkRows = readLinks(store.dataDir);
  const tipRows = readTips(store.dataDir);
  const workspaces = readWorkspaces(store.dataDir);

  // 目的检索签名：目名 + 挂着贴士的标题（挂接指针为主，老贴士 mu 兜底）
  const titlesOf = new Map();
  for (const row of linkRows) {
    const list = titlesOf.get(row.matterId) || [];
    if (row.tipTitle) list.push(row.tipTitle);
    titlesOf.set(row.matterId, list);
  }
  for (const tip of tipRows) {
    if (!tip.mu) continue;
    const list = titlesOf.get(tip.mu) || [];
    const label = tip.title || tip.content || tip.text || '';
    if (label) list.push(label);
    titlesOf.set(tip.mu, list);
  }

  const items = new Map();
  for (const ws of workspaces) {
    if (ws.state === 'merged' || ws.id === workspaceId) continue;
    for (const m of mattersOfWorkspace(matterRows, ws.id)) {
      const key = ws.id + '/' + m.id;
      items.set(key, {
        id: key,
        title: m.title,
        body: (titlesOf.get(m.id) || []).slice(-30).join('\n'),
        updatedAt: m.time,
        ws: ws.id, matter: m.id
      });
    }
  }
  if (!items.size) { saveRelated(store.dataDir, workspaceId, []); return; }
  const index = buildIndex(items);
  const hits = searchIndex(index, items,
    texts.filter(Boolean).map(text => ({ text, weight: 1 })),
    { limit: RELATED_LIMIT, threshold: RELATED_THRESHOLD, minIdf: 0.3 });
  saveRelated(store.dataDir, workspaceId, hits
    .filter(hit => hit.reason !== '低分')
    .map(hit => ({
      ws: hit.item.ws, matter: hit.item.matter,
      score: Number(hit.score.toFixed(2))
    })));
}

/**
 * 归卷：贴士落地时的排架步——拿贴士那句话去检索本车间目表，
 * 挂得上就挂（好几个都沾就多挂），谁都够不着才发新号。
 * 零 token：排架是查重那个家族的活，不请模型。
 * tips: [{text}] → 返回 [{text, mu}]，一条贴士可能展开成多条挂接。
 */
const FILE_THRESHOLD = 1.5;
const FILE_MARGIN = 0.6;

function fileTips(store, workspaceId, tips, links) {
  const matterRows = readMatters(store.dataDir);
  const catalog = mattersOfWorkspace(matterRows, workspaceId);
  const linkRows = links || readLinks(store.dataDir);
  const items = new Map();
  // 目表的签名料：目名 + 已挂贴士的标题——检索签名越厚挂得越准（雪球同源）
  const titlesOf = new Map();
  for (const row of linkRows) {
    const list = titlesOf.get(row.matterId) || [];
    if (row.tipTitle) list.push(row.tipTitle);
    titlesOf.set(row.matterId, list);
  }
  const addItem = m => {
    items.set(m.id, {
      id: m.id, title: m.title,
      body: (titlesOf.get(m.id) || []).slice(-20).join('\n'),
      updatedAt: m.time
    });
  };
  for (const m of catalog) addItem(m);
  let index = items.size ? buildIndex(items) : null;
  let dirty = false;

  const out = [];
  for (const tip of tips) {
    let mus = [];
    if (index || dirty) {
      if (dirty) { index = buildIndex(items); dirty = false; }
      if (index) {
        const query = String(tip.title || '') + '\n' + String(tip.content || tip.text || '');
        const hits = searchIndex(index, items, [{ text: query, weight: 1 }],
          { limit: 5, threshold: FILE_THRESHOLD, minIdf: 0.3 })
          .filter(hit => hit.reason !== '低分');
        if (hits.length) {
          const top = hits[0].score;
          mus = hits.filter(hit => hit.score >= top * FILE_MARGIN).map(hit => hit.item.id);
        }
      }
    }
    if (!mus.length) {
      // 机械兜底：标题是排版残片（围栏/目录树/标记符）的「新」直接弃——残片不是事
      if (isFragmentLine(tip.title)) continue;
      const created = appendMatter(store.dataDir, {
        workspaceId, title: String(tip.title || tip.content || '').slice(0, 40)
      });
      if (!created) continue;
      catalog.push(created);
      matterRows.push(created);
      addItem(created);
      dirty = true;
      mus = [created.id];
    }
    for (const mu of mus) out.push({ tip, mu });
  }
  return out;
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

/** 收纳进度（内存态）：收纳中 → 发卡 x 张，界面轮询时拿来画全程进度。 */
const packState = new Map();
export { sweepState, packState };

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

/** 包戳：一次收纳的运行号，挂在事稿版本和挂接行上。 */
function newPackId() {
  return 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 4);
}

// ---------- 折叠：贴士台账 → 看板视图（全机械，零 token） ----------

/** 这个目的活卡：挂在 source.ref = 工作区/目号 上，没被取代、被并、收档的。 */
function liveCardFor(store, workspaceId, matterId) {
  const ref = workspaceId + '/' + matterId;
  for (const item of store.items.values()) {
    const src = item && item.source;
    if (!src || src.ref !== ref) continue;
    if (item.supersededBy || item.mergedInto || item.archived) continue;
    return item;
  }
  return null;
}

/**
 * 目的贴士台账：挂接指针 + 老贴士的 mu 字段（兼容）两边并集，按 seq 排序。
 * 贴士本体在 tips.jsonl 只存一次；index.jsonl 的挂接行说它归谁。
 */
export function ledgerOfMatter(store, workspaceId, matterId, matterRows, tipRows, linkRows) {
  const links = linkRows || readLinks(store.dataDir);
  const tips = tipRows || readTips(store.dataDir);
  const matters = matterRows || readMatters(store.dataDir);
  const ids = new Set();
  for (const row of links) {
    if (row.workspaceId !== workspaceId) continue;
    if (resolveMatterId(matters, row.matterId) !== matterId) continue;
    if (row.tipId) ids.add(row.tipId);
  }
  for (const tip of tips) {
    const mu = tip.mu ? resolveMatterId(matters, tip.mu) : '';
    if (mu === matterId) ids.add(tip.id);
  }
  const out = tips.filter(tip => ids.has(tip.id));
  out.sort((a, b) =>
    (Number(a.source && a.source.seqLo) || 0) - (Number(b.source && b.source.seqLo) || 0)
    || String(a.time || '').localeCompare(String(b.time || '')));
  return out;
}

const TASK_J = 0.4;

function jaccardText(a, b) {
  const ga = new Set(grams(a)), gb = new Set(grams(b));
  if (!ga.size || !gb.size) return 0;
  let n = 0;
  for (const g of ga) if (gb.has(g)) n += 1;
  return n / (ga.size + gb.size - n);
}

/**
 * 折叠：把一条线的贴士台账按 seq 折出当前状态/任务/卡名。
 * 覆盖 = 查重定身份，时间定胜负：毕贴士先查重对目内未结任务，对上才覆盖；
 * 对不上谁都不踩（误关任务的代价是赖在板上——偏向多留）。
 */
export function foldMatter(ledger) {
  let status = 'todo';
  const openTasks = [];
  let taskSeq = -1;
  let cardTitle = '';
  for (const tip of ledger) {
    const seq = Number(tip.source && tip.source.seqLo) || 0;
    const state = tip.state || 'note';
    const title = tip.title || String(tip.content || '').slice(0, 40);
    const content = String(tip.content || tip.text || '');
    if (title) cardTitle = title;
    if (state === 'rule') continue; // 戒进鉴库，不碰状态
    if (state === 'task') {
      let best = -1, bi = -1;
      for (let i = 0; i < openTasks.length; i += 1) {
        const j = jaccardText(title + ' ' + content, openTasks[i].title + ' ' + openTasks[i].content);
        if (j > best) { best = j; bi = i; }
      }
      if (bi >= 0 && best >= TASK_J) openTasks[bi] = { title, content, seq };
      else openTasks.push({ title, content, seq });
      taskSeq = seq;
      status = 'todo';
      continue;
    }
    if (state === 'done') {
      let best = -1, bi = -1;
      for (let i = 0; i < openTasks.length; i += 1) {
        const j = jaccardText(title + ' ' + content, openTasks[i].title + ' ' + openTasks[i].content);
        if (j > best) { best = j; bi = i; }
      }
      if (bi >= 0 && best >= TASK_J) openTasks.splice(bi, 1);
      status = openTasks.length ? 'in_progress' : 'in_review';
      continue;
    }
    if (state === 'blocked') { status = 'blocked'; continue; }
    if (state === 'shelved') { status = 'backlog'; continue; }
    // 记：也算活——任务之后又来了新流水，说明在干
    if (openTasks.length && seq > taskSeq && status === 'todo') status = 'in_progress';
    else if (status === 'backlog' || status === 'in_review' || status === 'blocked') {
      status = openTasks.length ? 'in_progress' : 'todo';
    }
  }
  return {
    status,
    task: openTasks.length ? openTasks[openTasks.length - 1].content : '',
    openTasks,
    cardTitle
  };
}

// ---------- 看板 = 工作区：WIP 上限 + 排队拉动 ----------

/** 板面工位上限：小团队专注当下，流转区里同时只站这么多卡。 */
const WIP_LIMIT = 20;
/** 占工位的状态；搁架不算在办。 */
const FLOW_STATUSES = new Set(['todo', 'in_progress', 'in_review', 'blocked']);

function laneOfRef(ref) {
  return String(ref || '').split('/')[0] || '';
}

/** 这道里占着工位的卡数。 */
function wipCount(store, workspaceId) {
  let n = 0;
  for (const item of store.items.values()) {
    if (item.archived || item.supersededBy || item.mergedInto) continue;
    if (laneOfRef(item.source && item.source.ref) !== workspaceId) continue;
    if (!FLOW_STATUSES.has(item.status)) continue;
    n += 1;
  }
  return n;
}

/** 折叠全目表：每目一份 {matter, fold, ledger}，收纳和排队共用。 */
function foldedMatters(store, workspaceId) {
  const matterRows = readMatters(store.dataDir);
  const tips = readTips(store.dataDir);
  const links = readLinks(store.dataDir);
  const out = [];
  for (const m of mattersOfWorkspace(matterRows, workspaceId)) {
    const ledger = ledgerOfMatter(store, workspaceId, m.id, matterRows, tips, links);
    out.push({ matter: m, fold: foldMatter(ledger), ledger });
  }
  return out;
}

/** 签名完结过的目：最近一条「完结回盒」修订比最新贴士还新 → 已收工，别再发。 */
function closedBySignature(store, workspaceId, matterId, ledger) {
  const ref = workspaceId + '/' + matterId;
  let closedAt = '';
  for (const item of store.items.values()) {
    if (item.source && item.source.ref === ref && item.archived) {
      // records 重放后的 item.updatedAt 就是最后修订时间；完结卡的最后修订即回盒那条
      const hist = store.history(item.id);
      const close = hist.filter(h => /回盒|完结/.test(h.note || '')).pop();
      if (close) closedAt = String(close.time || '');
    }
  }
  if (!closedAt) return false;
  const lastTip = ledger && ledger.length ? String(ledger[ledger.length - 1].time || '') : '';
  // 回盒之后没来新料 → 收工态成立；新料进来了 → 复活，让回板
  return closedAt >= lastTip;
}

/** 排队区候选：折叠出有活/待评审/受阻、且还没活卡、且没被签名完结的目。 */
function queueCandidates(store, workspaceId, folded) {
  const list = folded || foldedMatters(store, workspaceId);
  const out = [];
  for (const f of list) {
    const queueable = f.fold.status === 'in_review' || f.fold.status === 'blocked'
      || (f.fold.task && f.fold.status !== 'backlog');
    if (!queueable) continue;
    if (liveCardFor(store, workspaceId, f.matter.id)) continue;
    if (closedBySignature(store, workspaceId, f.matter.id, f.ledger)) continue;
    out.push(f);
  }
  return out;
}

/**
 * 排队顺序 = 与当下在办事项的关联度（同一个检索引擎）：
 * 拿流转区里每张卡的文本当查询，去比排队目的折叠产物，
 * 谁跟手头活最沾谁先补。板上空的就按目的新旧排。
 */
function rankQueue(store, workspaceId, candidates) {
  const liveTexts = [];
  for (const item of store.items.values()) {
    if (item.archived || item.supersededBy || item.mergedInto) continue;
    if (laneOfRef(item.source && item.source.ref) !== workspaceId) continue;
    if (!FLOW_STATUSES.has(item.status)) continue;
    liveTexts.push(String(item.title || '') + '\n' + String(item.body || ''));
  }
  const byTime = (a, b) => String(b.matter.time || '').localeCompare(String(a.matter.time || ''));
  if (!liveTexts.length) return candidates.slice().sort(byTime);
  const items = new Map();
  for (const c of candidates) {
    items.set(c.matter.id, {
      id: c.matter.id, title: c.matter.title,
      body: [c.fold.cardTitle, c.fold.task,
        ...c.ledger.slice(-10).map(tip => tip.title || tip.content)].join('\n'),
      updatedAt: c.matter.time
    });
  }
  const index = buildIndex(items);
  const hits = searchIndex(index, items, liveTexts.map(text => ({ text, weight: 1 })),
    { limit: Math.min(candidates.length, 50), threshold: 0, minIdf: 0.3 });
  const scoreOf = new Map(hits.map(hit => [hit.item.id, hit.score]));
  return candidates.slice().sort((a, b) =>
    (scoreOf.get(b.matter.id) || 0) - (scoreOf.get(a.matter.id) || 0) || byTime(a, b));
}

// ---------- 殷鉴：被否路径和原则是抗体，不是死库存 ----------

/** 鉴库：全车间（不只是本道）的 搁+戒 贴士——被否的方向和原则是全局的。 */
function precedentPool(store) {
  const pool = [];
  for (const tip of readTips(store.dataDir)) {
    if (tip.state !== 'shelved' && tip.state !== 'rule') continue;
    pool.push(tip);
  }
  return pool;
}

const PRECEDENT_THRESHOLD = 1.5;

/**
 * 撞库（纯检索，无模型）：拿卡的标题+任务检索鉴库。
 * 返回 {stub: 原判词提示, verdicts: 命中判词列表} 或 null——
 * 怎么判交给发卡官那次调用，这步只负责「撞没撞上」。
 */
function precedentScan(store, candidate) {
  const pool = precedentPool(store);
  if (!pool.length) return null;
  const items = new Map();
  for (const tip of pool) {
    items.set(tip.id, {
      id: tip.id, title: tip.title || '',
      body: String(tip.content || tip.text || ''), updatedAt: tip.time
    });
  }
  const index = buildIndex(items);
  // 查询 = 卡名 + 任务 + 料（这条线最近几条贴士标题）——设计：拿卡的任务+料去撞
  const query = [
    String(candidate.fold.cardTitle || candidate.matter.title),
    String(candidate.fold.task || ''),
    ...(candidate.ledger || []).slice(-10).map(tip => tip.title || tip.content || '')
  ].join('\n');
  // 鉴库里每条都是警报，没有「泛词」这回事——minIdf 归零，不然小库永远撞不中
  const hits = searchIndex(index, items, [{ text: query, weight: 1 }],
    { limit: 3, threshold: PRECEDENT_THRESHOLD, minIdf: 0 });
  if (!hits.length) return null;
  const verdicts = hits.map(hit => '- ' + (hit.item.title || '') + ': '
    + String(hit.item.body || '').slice(0, 200)).join(LF);
  const top = hits[0].item;
  return {
    verdicts,
    stub: '（待判：先看原判词）' + (top.title || '') + '：' + String(top.body || '').slice(0, 200)
  };
}

// ---------- 发卡官：模型在一目尺寸上看料，签卡名/卡态/鉴注 ----------

const CARD_SIGN_STATUSES = new Set(['todo', 'in_progress', 'in_review', 'blocked', 'backlog', 'done']);

const CARD_SIGN_PROMPT = `You are signing a kanban card for one work matter.
You get the matter's mechanically folded draft plus its recent un-carded ledger entries.
Produce exactly three lines:

NAME: the matter's name — a noun phrase naming the WHOLE affair (the saga), not the latest entry's label. Keep the mechanical name if it still fits.
STATUS: one of todo | in_progress | in_review | blocked | backlog | done — the matter's real state judged from the ledger's flow. Keep the mechanical status when unsure. Sign "done" only when a deliverable is verifiably finished in the ledger; a wrong call is rolled back by a human rev, so do not leave it undone out of caution.
WARN: only when PAST VERDICTS are listed — one line saying whether the new work repeats a rejected path (cite which verdict). Write CLEAR if it does not repeat. Omit this line entirely when no verdicts were given.`;

function parseCardSign(text) {
  const s = String(text || '');
  const pick = re => { const m = s.match(re); return m ? m[1].trim() : ''; };
  const status = pick(/^\s*STATUS\s*:\s*(\S+)/im).toLowerCase();
  const warn = pick(/^\s*WARN\s*:\s*(.+)$/im);
  return {
    name: pick(/^\s*NAME\s*:\s*(.+)$/im),
    status: CARD_SIGN_STATUSES.has(status) ? status : '',
    warn: /^clear$/i.test(warn) ? '' : warn
  };
}

/** 签名落卡：名/态补写，鉴注区整段按判词重写。done 也放行——签完结就归档回盒。 */
function applySignature(store, ref, sig, byNote) {
  const item = [...store.items.values()].find(i => {
    const r = i && i.source && i.source.ref;
    return r === ref && !i.archived;
  });
  if (!item) return { ok: false, error: `卡没找到（${ref}）` };
  const patch = {};
  if (sig.name && item.title !== sig.name) patch.title = sig.name;
  if (sig.status && item.status !== sig.status) patch.status = sig.status;
  let body = String(item.body || '').replace(/\n*⚠ 鉴注：[^\n]*/g, '').trimEnd();
  if (sig.warn) body += LF + LF + '⚠ 鉴注：' + sig.warn;
  if (body !== item.body) patch.body = body;
  if (Object.keys(patch).length) {
    store.update(item.id, patch, { expectedRev: item.rev, by: 'ai', note: byNote || '签名' });
  }
  // 签完结 = 回盒：归档出板占计数，工位空出当场推归拢
  if (sig.status === 'done' && !item.archived) {
    try { store.archive(item.id, { by: 'ai', note: '签名完结回盒' }); } catch { /* 已归档 */ }
    const wsId = laneOfRef(item.source && item.source.ref);
    if (wsId) reconcileLane(store, wsId, null, null);
  }
  return { ok: true, item: publicItem(store.get(item.id)) };
}

/**
 * 发卡官一调三出：api 型（function）同步签；host 型（'host'）案情落
 * pending-judges 等宿主回签；缺岗（null）机械草稿就是终值。
 */
async function signCard(store, workspaceId, f, judge, pre) {
  const ref = workspaceId + '/' + f.matter.id;
  const fresh = (f.ledger || []).slice(-10)
    .map(tip => (tip.state || 'note').toUpperCase() + ' | ' + (tip.title || '')
      + ' | ' + String(tip.content || tip.text || '').slice(0, 160)).join(LF);
  const mechTitle = String(f.fold.cardTitle || f.matter.title || '');
  if (judge === 'host') {
    appendJudge(store.dataDir, ref, {
      workspaceId, matterId: f.matter.id, cardTitle: mechTitle,
      mechStatus: f.fold.status, task: String(f.fold.task || ''),
      freshTips: fresh, verdicts: pre ? pre.verdicts : ''
    });
    return;
  }
  if (typeof judge !== 'function') return;
  try {
    const out = await judge({
      system: CARD_SIGN_PROMPT,
      user: 'MATTER: ' + f.matter.title
        + '\nMECH NAME: ' + mechTitle
        + '\nMECH STATUS: ' + f.fold.status
        + '\nMECH TASK: ' + (f.fold.task || '(none)')
        + '\n\nRECENT LEDGER:\n' + fresh
        + '\n\nPAST VERDICTS:\n' + (pre ? pre.verdicts : '(none)')
    });
    applySignature(store, ref, parseCardSign(out && out.text), '签名（api）');
  } catch { /* 签不上就留机械草稿 */ }
}

/**
 * 拉动补位：工位空出来才进卡——不是工单被产出来就上板，
 * 是板上有位置了把最相关的工单拉进来。进板前先撞殷鉴。
 */
async function pullQueue(store, workspaceId, result, judge) {
  try {
    let slots = WIP_LIMIT - wipCount(store, workspaceId);
    if (slots <= 0) return;
    for (const c of rankQueue(store, workspaceId, queueCandidates(store, workspaceId))) {
      if (slots <= 0) break;
      const pre = precedentScan(store, c);
      const last = c.ledger && c.ledger.length ? c.ledger[c.ledger.length - 1] : null;
      const body = String(c.fold.task || (last && (last.content || last.text)) || '').slice(0, 1800)
        + (pre ? LF + LF + '⚠ 鉴注：' + pre.stub : '');
      const fields = {
        title: c.fold.cardTitle || c.matter.title, kind: 'task',
        status: c.fold.status === 'backlog' ? 'backlog' : c.fold.status,
        scope: c.matter.title,
        body,
        source: { type: 'matter', ref: workspaceId + '/' + c.matter.id }
      };
      // 接回原链尾：同一篇纪事本末，卡是它的页。前任是活卡 → supersede 硬链；
      // 前任已回盒（归档体不许再取代）→ 新卡 source.prev 软链指回去
      const ref = workspaceId + '/' + c.matter.id;
      const prev = [...store.items.values()]
        .filter(i => i.source && i.source.ref === ref && !i.supersededBy)
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))[0];
      const note = pre ? '拉动补位（带鉴注）' : '拉动补位';
      // 前任签过名/人改过名 → 门牌传给新卡，不拿机械名重新起
      if (prev && store.history(prev.id).some(h =>
        /^签名/.test(h.note || '') || (h.by === 'human' && h.changes && 'title' in h.changes))) {
        fields.title = prev.title;
      }
      if (prev && !prev.archived) {
        store.supersede(prev.id, fields, { by: 'ai', note, expectedRev: prev.rev });
      } else {
        if (prev) fields.source.prev = prev.id;
        store.record(fields, { by: 'ai', note });
      }
      if (result && result.cards) result.cards.issued += 1;
      if (result && pre) result.precedents = (result.precedents || 0) + 1;
      // 发卡官：一调三出（名/态/鉴注）——host 递案情，api 当场签
      await signCard(store, workspaceId, c, judge, pre);
      slots -= 1;
    }
  } catch { /* 补位失败不拖垮收纳——下次再补 */ }
}

/**
 * 归拢一道：把「板面 = 排名前 WIP_LIMIT 的可排队目」这个不变量修回来。
 * 每个改变等式的事件（贴士落账、工位空出、手动改卡）当场推一次——
 * 没有守护、没有轮询、不攒包。同车间内串行，防并发归拢重发同一目。
 */
const laneReconcile = new Map();
export function reconcileLane(store, workspaceId, result, judge) {
  const prev = laneReconcile.get(workspaceId) || Promise.resolve();
  const next = prev.then(async () => {
    const folded = foldedMatters(store, workspaceId);
    if (result) result.folded = folded.length;
    for (const f of folded) {
      // 活卡被草稿改动 → 同案递发卡官精修（跟新发卡同一条路）
      if (issueCard(store, workspaceId, f.matter, f.fold, result)) {
        await signCard(store, workspaceId, f, judge, precedentScan(store, f));
      }
    }
    await pullQueue(store, workspaceId, result, judge);
  }).catch(() => { /* 归拢失败不拖垮上游——台账在，下回事件再修 */ });
  laneReconcile.set(workspaceId, next);
  return next;
}

/**
 * 宿主签名回写：agent 领走案情（pending-judges.json）签完递 {name,status,warn}
 * 回来——名/态/鉴注一并补写进卡，案情清档。status 不碰 done，判三在人。
 */
export function applyJudgment(store, { cardRef, cardId, warn, name, status }) {
  const judges = readJudges(store.dataDir);
  const ref = cardRef || Object.keys(judges).find(k => k === cardId) || cardId;
  if (!ref) return { ok: false, error: '缺 cardRef/cardId' };
  const out = applySignature(store, ref, {
    name: String(name || '').trim(),
    status: String(status || '').trim(),
    warn: String(warn || '').trim()
  }, '签名（host）');
  if (out.ok) clearJudge(store.dataDir, ref);
  return out;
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

/**
 * 发卡器：看折叠产物机械执行，不判断。
 * 有活卡 → 标题/任务/状态变了才动；没活卡 → 可排队的目进排队区；
 * 折叠出 backlog → 活卡挪搁架。完结不发——完结只能人点（判三在人）。
 */
function issueCard(store, workspaceId, matter, fold, result) {
  try {
    const live = liveCardFor(store, workspaceId, matter.id);
    if (!live) {
      const queueable = fold.status === 'in_review' || fold.status === 'blocked'
        || (fold.task && fold.status !== 'backlog');
      if (queueable) result.cards.queued += 1;
      return false;
    }
    const patch = {};
    const body = String(fold.task || '').slice(0, 1800);
    const wantStatus = fold.status;
    // 搁架只认 backlog；待评审的任务本来就是空的，不能拿空 body 当搁架判据
    if (wantStatus === 'backlog') {
      if (live.status !== 'backlog') patch.status = 'backlog';
    } else if (wantStatus !== 'done' && live.status !== wantStatus) {
      patch.status = wantStatus;
    }
    // 卡名是门牌：判官签过名（修订史有「签名」）或人改过名的卡，
    // 折叠不许再拿末贴标题磨它；没签过的机械名才许跟随折叠
    const titleSigned = store.history(live.id).some(h =>
      /^签名/.test(h.note || '') || (h.by === 'human' && h.changes && 'title' in h.changes));
    const title = fold.cardTitle || matter.title;
    if (!titleSigned && title && live.title !== title) patch.title = title;
    // scope 是「这卡归哪件事」的锚——跟目名走，不冻在建卡那一刻
    if (matter.title && live.scope !== matter.title) patch.scope = matter.title;
    // body 空就不动：待评审时留着最后的任务文给人看
    if (body && live.body !== body) patch.body = body;
    if (Object.keys(patch).length) {
      store.update(live.id, patch, { expectedRev: live.rev, by: 'ai', note: '跟随折叠' });
      result.cards.revised += 1;
      return true;
    }
  } catch { /* 发卡失败不拖垮收纳——台账在，下回再补 */ }
  return false;
}

/**
 * 配方变了就废稿重修：把这个车间的衍生账清掉，底料（会话文件）不动。
 * 清的：贴士、事目、事稿、挂接、包账、覆盖段、沾边名单；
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
  filterLedger('matters.jsonl', rec => rec.workspaceId !== wsId);
  filterLedger('manuscripts.jsonl', rec => rec.workspaceId !== wsId);
  filterLedger('index.jsonl', rec => rec.workspaceId !== wsId);
  filterLedger('packs.jsonl', rec => rec.workspaceId !== wsId);

  const covered = readCovered(store.dataDir);
  for (const sid of sessions) delete covered[sid];
  const curFile = cursorsFile(store.dataDir);
  fs.writeFileSync(curFile + '.tmp', JSON.stringify({ v: 1, covered }), 'utf8');
  fs.renameSync(curFile + '.tmp', curFile);

  saveRelated(store.dataDir, wsId, []);

  for (const item of store.items.values()) {
    const ref = item && item.source && item.source.ref;
    if (item.archived || !ref || !String(ref).startsWith(wsId + '/')) continue;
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

/** 目号的数字部分：e12 → 12。并目保留小号——大号是后生的。 */
function matterNo(id) {
  const match = /^e(\d+)$/i.exec(String(id || ''));
  return match ? Number(match[1]) : 0;
}

/**
 * ① 并目：论文查重那个家族的活——标题 grams 的 Jaccard，
 * 过线就连边，传递闭包滚成簇（雪球：并起来的簇签名变厚，下一个更容易吸进来）。
 * 单阈值，零 token；并错交给删削的拆目兜着（并错便宜，拆错贵）。
 */
const MERGE_J = 0.35;

function mergeMatters(store, workspaceId) {
  const rows = readMatters(store.dataDir);
  const catalog = mattersOfWorkspace(rows, workspaceId);
  if (catalog.length < 2) return [];
  const sets = catalog.map(m => new Set(grams(m.title)));
  const parent = catalog.map((_, i) => i);
  const find = i => parent[i] === i ? i : (parent[i] = find(parent[i]));
  for (let i = 0; i < catalog.length; i += 1) {
    for (let j = i + 1; j < catalog.length; j += 1) {
      const a = sets[i], b = sets[j];
      if (!a.size || !b.size) continue;
      let inter = 0;
      for (const g of a) if (b.has(g)) inter += 1;
      if (inter / (a.size + b.size - inter) >= MERGE_J) parent[find(i)] = find(j);
    }
  }
  const clusters = new Map();
  catalog.forEach((m, i) => {
    const root = find(i);
    const group = clusters.get(root) || [];
    group.push(m);
    clusters.set(root, group);
  });
  const merges = [];
  const tips = readTips(store.dataDir);
  for (const group of clusters.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => matterNo(a.id) - matterNo(b.id));
    const keep = group[0];
    for (const drop of group.slice(1)) {
      const marked = markMatterMerged(store.dataDir, rows, drop.id, keep.id);
      if (!marked) continue;
      rows.push(marked);
      merges.push({ keep: keep.id, drop: drop.id });
      // 挂接改签：指针行和老贴士的 mu 都改到并入方——料跟着线走，台账不劈不删
      retagLinks(store.dataDir, drop.id, keep.id);
      retagTips(store.dataDir, tips.filter(tip => tip.mu === drop.id).map(tip => tip.id), keep.id);
      for (const tip of tips) if (tip.mu === drop.id) tip.mu = keep.id;
      const live = liveCardFor(store, workspaceId, drop.id);
      if (live) {
        try { store.archive(live.id, { by: 'ai', note: '并目回盒' }); } catch { /* 单张失败不阻塞 */ }
      }
    }
  }
  return merges;
}

/**
 * 收纳 = 全机械四步：并目(查重) → 折叠(seq 覆盖) → 发卡/拉动 → 殷鉴撞库。
 * 零模型；殷鉴判官只在命中时才调——拿不到 key 也照收（鉴注空着）。
 */
async function consolidateInner(ctx, store, args, settings) {
  const sessionId = typeof args.sessionId === 'string' ? args.sessionId : '';
  if (!sessionId) throw new BoardError('NO_SESSION', '缺少会话 id');
  const print = workspaceFingerprint(ctx, sessionId, store);
  const workspace = resolveWorkspace(store.dataDir, sessionId, print.hash, print.hint);
  if (!workspace) throw new BoardError('NO_WORKSPACE', '没有这个工作区');

  const matters = mattersOfWorkspace(readMatters(store.dataDir), workspace.id);
  const tips = tipsOfWorkspace(readTips(store.dataDir), workspace.id, workspace.sessions);
  if (!matters.length && !tips.length) throw new BoardError('NO_TIPS', '没有可收的贴士');

  // 判官只在撞库命中时用；没 key 不是拦路理由
  let call = null;
  const useModel = !settings || settings.workspaceSummaryModel !== false;
  if (useModel) {
    try {
      const credentials = ctx.get('credentials');
      const resolved = credentials && typeof credentials.resolve === 'function'
        ? await credentials.resolve('DEEPSEEK_API_KEY') : null;
      const key = resolved && resolved.value ? String(resolved.value) : '';
      if (key) {
        const base = (settings && settings.workspaceSummaryBaseUrl) || 'https://api.deepseek.com';
        const model = (settings && settings.workspaceSummaryModelName) || 'deepseek-chat';
        call = input => callModel({
          base, model, key, timeoutMs: 120000, maxTokens: 2000,
          messages: [{ role: 'system', content: input.system }, { role: 'user', content: input.user }]
        });
      }
    } catch { call = null; }
  }

  const pack = newPackId();
  const result = {
    pack, merged: [], folded: 0, precedents: 0,
    cards: { issued: 0, revised: 0, queued: 0 }
  };
  packState.set(sessionId, { stage: '收纳中', at: new Date().toISOString() });

  // ① 并目：查重算法，零 token
  try { result.merged = mergeMatters(store, workspace.id); } catch { /* 不阻塞 */ }

  // ② 折叠：每条线的台账按 seq 折出状态/任务/卡名
  const folded = foldedMatters(store, workspace.id);
  result.folded = folded.length;
  packState.set(sessionId, { stage: '折叠 ' + folded.length + ' 线', at: new Date().toISOString() });

  // ③④ 发卡+拉动：跟事件归拢同一条 reconcileLane——收纳是推的大号版
  await reconcileLane(store, workspace.id, result, call);
  packState.set(sessionId, { stage: '发卡 ' + result.cards.issued + ' 张', at: new Date().toISOString() });

  // 包账：监工台「最近一包」的数据源
  appendPack(store.dataDir, {
    pack, workspaceId: workspace.id,
    merged: result.merged, folded: result.folded,
    precedents: result.precedents, cards: result.cards
  });
  return result;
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
    try { return await consolidateInner(ctx, store, { sessionId }, settings); }
    catch (error) { return error && error.code === 'NO_TIPS' ? null : { error: error && error.message }; }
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
 * 攒够一包就自动收纳这一包。
 *
 * 「攒够」按没被收走的贴士总量算：到 5000 就是一包。正常对话里，聊着聊着自然就满了；
 * 手动刷新走的是同一条路，只是它会把积压的全部收完。
 *
 * 不阻塞对话：收纳要跑几个来回，出结果了前端下次拉工作区就能看见。
 */
export function autoConsolidate(ctx, store, settings, sessionId) {
  if (!sessionId) return null;
  if (!settings || settings.workspaceSummaryModel === false) return null;
  const workspace = workspaceForSession(store.dataDir, sessionId);
  if (!workspace) return null;
  const tips = tipsOfWorkspace(readTips(store.dataDir), workspace.id, workspace.sessions);
  if (!tips.length) return null;
  const total = tips.reduce((sum, tip) => sum + estimateTokens(tip.content || tip.text || ''), 0);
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
export async function harvestTurn(store, { workspaceId, sessionId, pair, startedAt }, call, trace) {
  trace = trace || (() => {});
  const user = String((pair && pair.user) || '').trim();
  const assistant = String((pair && pair.assistant) || '').trim();
  if (!user) { trace('skip', { why: 'no-user' }); return null; }
  if (!workspaceId) { trace('skip', { why: 'no-workspace' }); return null; }
  if (typeof call !== 'function') { trace('skip', { why: 'no-call' }); return null; }

  const out = await call({
    system: TIP_PROMPT,
    user: [
      '【这一回合里助手和工具的输出】', assistant || '（这是第一轮，还没有助手的回复）', '',
      '【这一轮用户说的】', user
    ].join(LF)
  });
  if (!out || !out.text) { trace('skip', { why: 'empty-model', reason: out && out.reason }); return null; }

  const tips = parseTips(out.text);
  // 模型说「没有」也是收过了——水位线照样往前推，下轮不重复收
  if (!tips.length) { trace('skip', { why: 'parse-empty' }); return []; }
  return settleTips(store, { workspaceId, sessionId, pair, startedAt }, tips, trace, call);
}

/**
 * 贴士落台账的纯脚本段（宿主无关）：解析好的贴士 → 归卷 → 本体+挂接行。
 * Devin 自蒸馏路径直接调它——模型那步在宿主侧被 Devin 自己顶掉了，零 API。
 */
export function settleTips(store, { workspaceId, sessionId, pair, startedAt }, tips, trace, call) {
  trace = trace || (() => {});
  const filed = fileTips(store, workspaceId, tips);
  const turnStartedAt = new Date(startedAt || Date.now()).toISOString();
  const idOf = new Map();
  const linkRows = [];
  const texts = [];
  for (const f of filed) {
    // 贴士本体只存一次——多挂就多几行指针，料不复制
    if (!idOf.has(f.tip)) {
      const rec = appendTip(store.dataDir, {
        title: f.tip.title, content: f.tip.content, state: f.tip.state,
        workspaceId, time: new Date().toISOString(),
        source: { sessionId, turnStartedAt, seqLo: pair.seqLo ?? null, seqHi: pair.seqHi ?? null }
      });
      if (!rec) continue;
      idOf.set(f.tip, rec.id);
    }
    linkRows.push({
      matterId: f.mu, workspaceId, pack: '',
      sessionId, seqLo: pair.seqLo ?? null, seqHi: pair.seqHi ?? null,
      tipId: idOf.get(f.tip), tipTitle: f.tip.title || ''
    });
    const label = (f.tip.title || '') + ' ' + (f.tip.content || '');
    if (!texts.includes(label)) texts.push(label);
  }
  if (linkRows.length) {
    appendLinks(store.dataDir, linkRows);
    // 事件推归拢：贴士落账当场修「板面=前 WIP_LIMIT 可排队目」——
    // 不攒包、不等守护。call 是接入侧装配的判官，没有就挂原判词。
    reconcileLane(store, workspaceId, null, call || null);
  }
  trace('done', { tips: idOf.size, links: linkRows.length });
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
    source: item.source || null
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
