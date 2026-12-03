/**
 * 工作区自测：不依赖 DSH，直接给 workspaceView 一个假会话。
 * 运行：node test/workspace.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { Store } from '../store.js';
import { normalizeKinds } from '../core.js';
import {
  workspaceView, closeWorkspace, listDocs, getDoc, saveDocBody, summarizeWorkspace, saveWorkspace, timelineFor, chunkLines, parseNorthStar
} from '../index.js';
import { workspaceForSession, appendWorkspace, readWorkspaces } from '../lib/workspaces.js';
import { pendingMessages, writeSummary } from '../lib/compact.js';
import { appendTip } from '../lib/tips.js';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saibo-kanban-ws-'));
const kinds = normalizeKinds(['task', 'decision', 'pitfall', 'design']);
const store = new Store({ dataDir: dir, kinds }).load();

const a = store.record({
  title: '图谱里强弱要看得见：大小和距离都编码强度',
  kind: 'design',
  scope: '看板插件',
  body: '节点大小按关联分，远的弱。',
  status: 'in_review'
}, { by: 'ai', note: '开工' });
store.record({
  title: '工作区落对话右侧浮层',
  kind: 'design',
  scope: '看板插件',
  body: '右栏进不去，走 shell.overlay。',
  status: 'in_review'
}, { by: 'ai', note: '开工' });
store.record({
  title: '导入 xlsx 时按范围和标题去重',
  kind: 'task',
  scope: '导入',
  body: '零依赖读取。',
  status: 'done'
}, { by: 'human', note: '收工' });

const messages = [
  { role: 'user', content: [{ type: 'text', text: '图谱里节点大小和距离怎么定？' }] },
  { role: 'assistant', content: [{ type: 'text', text: '按关联分归一化。' }] },
  // 真人消息后面会粘一段 system-reminder，不该进话题
  {
    role: 'user',
    content: [{
      type: 'text',
      text: '工作区放哪儿？\n\n<system-reminder>\n当前是工作模式：可以使用项目与长期记忆\nCurrent working directory: C:\\work\n</system-reminder>'
    }]
  },
  { role: 'assistant', content: [{ type: 'text', text: '对话右侧浮层。' }] },
  // 整条都是运行时上下文的，直接跳过
  {
    role: 'user',
    content: [{
      type: 'text',
      text: 'Time sampled while preparing turn 137, step 1: 2026-11-29T22:35:46+08:00[Asia/Shanghai]\nCurrent working directory: C:\\work'
    }]
  }
];

const ctx = {
  get(name) {
    if (name !== 'sessions') return null;
    return { get: id => (id === 's1' ? { id: 's1', deriveMessages: () => messages } : null) };
  }
};

const turnState = new Map([['s1', {
  startTime: 0,
  lastAssistantId: 'm4',
  changes: [{
    id: a.id, title: a.title, kind: a.kind, scope: a.scope, status: a.status,
    statusLabel: '待验收', rev: a.rev, body: a.body, created: true, previousRev: null
  }]
}]]);

let passed = 0;
const ok = async (name, fn) => {
  await fn();
  passed += 1;
  console.log('  ok', name);
};

await ok('工作区返回话题；圈上现在放的是贴士，不是看板条目', () => {
  const out = workspaceView(ctx, store, turnState, { sessionId: 's1', messageId: 'm4' }, {});
  assert.equal(out.sessionId, 's1');
  assert.ok(out.topic.length > 0, '话题不能为空');
  assert.equal(out.nodes.length, 0, '这个会话还没收过贴士，圈应该是空的');
  assert.ok(out.tipStats, '要把圈子统计交出来');
  assert.equal(typeof out.tipStats.total, 'number');
  assert.ok(JSON.stringify(out).length > 0);
});

await ok('收了贴士之后，圈上就是贴士，按分值切', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saibo-kanban-tips-'));
  const store2 = new Store({ dataDir: dir, kinds }).load();
  // 先让工作区存在（草稿在第一句话就该有），再挂贴士上去
  const first = workspaceView(ctx, store2, turnState, { sessionId: 's1' }, {});
  const ws = workspaceForSession(dir, 's1');
  assert.ok(ws, '第一次看工作区就要有草稿');
  appendTip(dir, { text: '看板是任务管理，贴士是记忆碎片，混在一起两边都会脏', workspaceId: first.focus.id, time: '2026-12-02T01:00:00.000Z', source: { sessionId: 's1', turnStartedAt: '2026-12-02T01:00:00.000Z' } });
  appendTip(dir, { text: '今天的天气不错，适合出门散步', workspaceId: first.focus.id, time: '2026-12-02T02:00:00.000Z', source: { sessionId: 's1', turnStartedAt: '2026-12-02T02:00:00.000Z' } });
  const out = workspaceView(ctx, store2, turnState, { sessionId: 's1' }, {});
  assert.ok(out.tips.length >= 1, '至少要把最近一轮的贴士带进圈');
  assert.ok(out.tips.every(tip => tip.kind === 'tip'), '圈上只放贴士');
  const recent = out.tips.filter(tip => tip.recent);
  assert.ok(recent.length >= 1, '最近一轮的贴士不管分值都要在圈内');
  assert.equal(out.tipStats.total, 2);
});

await ok('老贴士（没有归属字段）按来源会话认回来，升级后不会全空', () => {
  const dirL = fs.mkdtempSync(path.join(os.tmpdir(), 'saibo-kanban-legacy-'));
  const store5 = new Store({ dataDir: dirL, kinds }).load();
  const ws = workspaceView(ctx, store5, turnState, { sessionId: 's1' }, {});
  // 模拟 0.9.12 之前写的数据：没有 workspaceId
  appendTip(dirL, { text: '老贴士：升级前的数据', source: { sessionId: 's1', turnStartedAt: 't1' } });
  appendTip(dirL, { text: '别人的老贴士', source: { sessionId: 's9', turnStartedAt: 't1' } });
  const out = workspaceView(ctx, store5, turnState, { sessionId: 's1' }, {});
  assert.equal(out.tipStats.total, 1, '同会话的老贴士要认回来，实际 ' + out.tipStats.total);
  assert.ok(out.tips[0].body.includes('升级前'));
  assert.ok(ws.focus && ws.focus.id, '第一次看就要有草稿');
});

await ok('别的草稿的贴士不会混进来', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saibo-kanban-own-'));
  const store3 = new Store({ dataDir: dir, kinds }).load();
  const mine = workspaceView(ctx, store3, turnState, { sessionId: 's1' }, {});
  appendTip(dir, { text: '属于 s1 的贴士', workspaceId: mine.focus.id, source: { sessionId: 's1', turnStartedAt: 't1' } });
  appendTip(dir, { text: '不属于这里', workspaceId: 'w-别的草稿', source: { sessionId: 's2', turnStartedAt: 't1' } });
  const out = workspaceView(ctx, store3, turnState, { sessionId: 's1' }, {});
  assert.equal(out.tipStats.total, 1, '只能看到自己草稿的贴士，实际 ' + out.tipStats.total);
  assert.ok(out.tips.every(tip => tip.body === '属于 s1 的贴士'));
});

await ok('进度条：按 token 算占用，贴士全部上圈不按阈值切', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saibo-kanban-bar-'));
  const store4 = new Store({ dataDir: dir, kinds }).load();
  const ws = workspaceView(ctx, store4, turnState, { sessionId: 's1' }, {});
  for (let i = 0; i < 5; i += 1) {
    appendTip(dir, {
      text: '第 ' + i + ' 条贴士：看板是任务管理，贴士是记忆碎片',
      workspaceId: ws.focus.id,
      source: { sessionId: 's1', turnStartedAt: 't' + i }
    });
  }
  const out = workspaceView(ctx, store4, turnState, { sessionId: 's1' }, {});
  assert.equal(out.tipStats.total, 5);
  assert.equal(out.tips.length, 5, '全部上圈，不再按阈值筛');
  assert.equal(out.tipStats.budget, 6000, '收纳容量 6000 token');
  assert.ok(out.tipStats.tokens > 0, '要算出 token 占用');
  assert.ok(out.tipStats.ratio > 0 && out.tipStats.ratio < 1, '占比在 0..1 之间，实际 ' + out.tipStats.ratio);
});

await ok('节点按权重降序，权重落在 0..1', () => {
  const out = workspaceView(ctx, store, turnState, { sessionId: 's1', messageId: 'm4' }, {});
  for (let i = 1; i < out.nodes.length; i += 1) {
    assert.ok(out.nodes[i - 1].w >= out.nodes[i].w, '必须按权重降序');
  }
  for (const node of out.nodes) {
    assert.ok(node.w >= 0 && node.w <= 1, '权重必须在 0..1：' + node.w);
    assert.equal(typeof node.statusLabel, 'string');
    assert.ok(['backlog', 'todo', 'in_progress', 'in_review', 'done', 'blocked'].includes(node.status));
  }
});

await ok('本轮改动还在 changes 里，但不再挂到圈上', () => {
  const out = workspaceView(ctx, store, turnState, { sessionId: 's1', messageId: 'm4' }, {});
  assert.equal(out.changes.length, 1, '本轮改动要照旧交出来');
  assert.equal(out.nodes.some(node => node.id === a.id), false, '圈上只放贴士，不放看板条目');
});

await ok('不是最新那条助手消息时不给本轮改动', () => {
  const out = workspaceView(ctx, store, turnState, { sessionId: 's1', messageId: 'm2' }, {});
  assert.equal(out.changes.length, 0);
  assert.equal(out.nodes.some(node => node.changed && node.kind !== 'tip'), false);
});

await ok('跳过运行时上下文，不把它当话题', () => {
  const out = workspaceView(ctx, store, turnState, { sessionId: 's1', messageId: 'm4' }, {});
  assert.ok(!/Time sampled/i.test(out.topic), '话题不能是运行时那行：' + out.topic);
  assert.equal(out.topic, '工作区放哪儿？');
});

await ok('没有会话消息时返回空工作区', () => {
  const empty = {
    get(name) {
      if (name !== 'sessions') return null;
      return { get: () => ({ id: 's2', deriveMessages: () => [] }) };
    }
  };
  const out = workspaceView(empty, store, new Map(), { sessionId: 's2' }, {});
  assert.deepEqual(out.nodes, []);
});

await ok('搁置：存成一篇 md 文档', () => {
  const out = closeWorkspace(ctx, store, turnState, { sessionId: 's1', mode: 'shelve' }, {});
  assert.equal(out.mode, 'shelve');
  assert.match(out.doc.id, /^d-[a-z0-9]+$/);
  const list = listDocs(store.dataDir);
  assert.ok(list.some(doc => doc.id === out.doc.id), '索引里要有这篇');
  const doc = getDoc(store.dataDir, out.doc.id);
  assert.ok(doc.body.startsWith('# '), 'md 以标题开头');
  assert.ok(doc.body.includes('## 相关的看板条目'));
  assert.ok(doc.body.includes('搁置'), '要写明这是搁置');
});

await ok('文档能改、能落盘', () => {
  const first = listDocs(store.dataDir)[0];
  saveDocBody(store.dataDir, first.id, '# 改过的标题\n\n正文改过了');
  const doc = getDoc(store.dataDir, first.id);
  assert.equal(doc.title, '改过的标题');
  assert.ok(doc.body.includes('正文改过了'));
});

await ok('完结：写一条已完成记录，正文带关联', () => {
  const out = closeWorkspace(ctx, store, turnState, { sessionId: 's1', mode: 'done' }, {});
  assert.equal(out.mode, 'done');
  assert.equal(out.item.status, 'done');
  const stored = store.get(out.item.id);
  assert.ok(stored.body.includes('关联：'), '正文要有关联');
  assert.ok(JSON.parse(JSON.stringify(out)) !== null, '必须能序列化');
});

await ok('转待办：写一条待办记录', () => {
  const out = closeWorkspace(ctx, store, turnState, { sessionId: 's1', mode: 'todo' }, {});
  assert.equal(out.mode, 'todo');
  assert.equal(out.item.status, 'todo');
});

await ok('时间线按时间从早到晚，且只取这件事的范围', () => {
  const view = workspaceView(ctx, store, turnState, { sessionId: 's1', messageId: 'm4' }, { workspaceLimit: 30 });
  const cards = timelineFor(store, view, { id: 'w-none', state: 'draft' });
  assert.ok(cards.length > 0, '时间线不能空');
  for (let i = 1; i < cards.length; i += 1) {
    assert.ok(
      String(cards[i - 1].createdAt || '') <= String(cards[i].createdAt || ''),
      '必须从最早排到最晚'
    );
  }
  // 本轮改动落在「看板插件」，导进来的那条不该混进时间线
  assert.ok(cards.every(card => (card.scope || '') === '看板插件'), '混进了别的范围：' + cards.map(card => card.scope).join(','));
});

await ok('分段：每 40 条用户消息一段，尾巴 也收进来', () => {
  const lines = [];
  for (let i = 0; i < 85; i += 1) lines.push({ role: 'user', text: 'u' + i });
  const chunks = chunkLines(lines, 40);
  assert.equal(chunks.length, 3);
  assert.equal(chunks[2].length, 5);
  assert.deepEqual(chunkLines([], 40), [[]], '空对话也要给一段空段，方便走同一条链路');
});

await ok('解析：读标题和内容，内容可以多行', () => {
  const card = parseNorthStar([
    '标题：做一个赛博看板插件',
    '内容：第一行是这件事要做什么。',
    '第二行补一句为什么。'
  ].join(String.fromCharCode(10)));
  assert.equal(card.what, '做一个赛博看板插件');
  assert.ok(card.content.includes('第一行'), '内容要收进来');
  assert.ok(card.content.includes('第二行'), '多行内容要保留');
  assert.equal(parseNorthStar('没有格式的一段话').what, '');
});

await ok('刷新：没有模型时退回一句话，并落一条草稿', async () => {
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'saibo-kanban-draft-'));
  const store2 = new Store({ dataDir: dir2, kinds }).load();
  const out = await summarizeWorkspace(ctx, store2, new Map(), { sessionId: 's1' }, { workspaceSummaryModel: false });
  assert.equal(out.via, 'local');
  assert.ok(out.what.length > 0, '至少要有一句 what');
  assert.equal(typeof out.content, 'string');
  const ws = workspaceForSession(dir2, 's1');
  assert.ok(ws, '要落一条工作区');
  assert.equal(ws.state, 'draft');
  assert.ok(ws.docId, '草稿要有 md');
  assert.equal(ws.what, out.what, '台账里存的是 what');
  const doc = getDoc(dir2, ws.docId);
  assert.ok(doc.body.includes(out.what), 'md 标题就是 what');
});

await ok('手改中心卡：标题和内容都写进台账和 md', () => {
  const dir3 = fs.mkdtempSync(path.join(os.tmpdir(), 'saibo-kanban-save-'));
  const store3 = new Store({ dataDir: dir3, kinds }).load();
  const now = new Date().toISOString();
  appendWorkspace(dir3, {
    v: 1, id: 'w-test', title: '旧标题', summary: '旧摘要', state: 'draft',
    sessions: ['s1'], docId: 'd-test', rev: 1, createdAt: now, updatedAt: now
  });
  const saved = saveWorkspace(ctx, store3, { id: 'w-test', what: '改过的北极星', content: '改过的内容' });
  assert.equal(saved.what, '改过的北极星');
  const ws = workspaceForSession(dir3, 's1');
  assert.equal(ws.what, '改过的北极星');
  assert.equal(ws.content, '改过的内容');
  assert.equal(ws.rev, 2, '改一次要涨修订号');
  const doc = getDoc(dir3, ws.docId);
  assert.ok(doc.body.includes('# 改过的北极星'), 'md 标题跟着改');
  assert.ok(doc.body.includes('改过的内容'), 'md 正文跟着改');
  assert.throws(() => saveWorkspace(ctx, store3, { id: 'w-nope', what: 'x' }), /没有这个工作区/);
});

await ok('会话换了 id：按指纹认回同一份草稿，不新建', async () => {
  const dir5 = fs.mkdtempSync(path.join(os.tmpdir(), 'saibo-kanban-claim-'));
  const store5 = new Store({ dataDir: dir5, kinds }).load();
  const anySession = {
    get(name) {
      if (name !== 'sessions') return null;
      // 同一段对话，换了 id：消息完全一样
      return { get: id => ({ id, deriveMessages: () => messages }) };
    }
  };
  const first = await summarizeWorkspace(anySession, store5, new Map(), { sessionId: 's-first' }, { workspaceSummaryModel: false });
  const again = await summarizeWorkspace(anySession, store5, new Map(), { sessionId: 's-after-restart' }, { workspaceSummaryModel: false });
  assert.equal(again.id, first.id, '换 id 后必须还是同一份工作区');
  const ws = workspaceForSession(dir5, 's-after-restart');
  assert.equal(ws.id, first.id, '新会话要能按指纹认领');
  assert.equal(ws.docId, workspaceForSession(dir5, 's-first').docId, 'docId 不能变');
  const drafts = readWorkspaces(dir5).filter(w => (w.state || 'draft') === 'draft');
  assert.equal(drafts.length, 1, '不能多出第二份草稿');
});

await ok('不同的对话（开头不同）不会被认到别人的草稿', async () => {
  const dir6 = fs.mkdtempSync(path.join(os.tmpdir(), 'saibo-kanban-claim2-'));
  const store6 = new Store({ dataDir: dir6, kinds }).load();
  const anyCtx = {
    get(name) {
      if (name !== 'sessions') return null;
      return { get: id => ({ id, deriveMessages: () => messages }) };
    }
  };
  const other = [{ role: 'user', content: [{ type: 'text', text: '另一件事：统计上周的下载量' }] }];
  const otherCtx = {
    get(name) {
      if (name !== 'sessions') return null;
      return { get: id => ({ id, deriveMessages: () => other }) };
    }
  };
  const a = await summarizeWorkspace(anyCtx, store6, new Map(), { sessionId: 'a' }, { workspaceSummaryModel: false });
  const b = await summarizeWorkspace(otherCtx, store6, new Map(), { sessionId: 'b' }, { workspaceSummaryModel: false });
  assert.notEqual(b.id, a.id, '不同的对话必须是不同的草稿');
});

await ok('盘上已经有锚：直接用它当中心卡，不再调模型', async () => {
  const dir7 = fs.mkdtempSync(path.join(os.tmpdir(), 'saibo-kanban-cache-'));
  const store7 = new Store({ dataDir: dir7, kinds }).load();
  const anchor = [
    '标题：做一个 AI 与人共用的赛博看板插件',
    '内容：跨对话的记忆，AI 写、人改，每次改动可回滚。'
  ].join(String.fromCharCode(10));
  writeSummary(dir7, 's1', { cursorSeq: 4, source: 'context', anchor, steps: [{ slice: 1, changed: true, kind: 'seed' }] });

  const out = await summarizeWorkspace(ctx, store7, new Map(), { sessionId: 's1' }, { workspaceSummaryModel: false });
  assert.equal(out.via, 'cache', '走了缓存就该说走了缓存');
  assert.ok(out.what.includes('赛博看板'), '标题要用盘上的锚，实际：' + out.what);
  assert.ok(out.content.includes('跨对话'), '内容要用盘上的锚');
});

await ok('增量：只把游标后面的新话拿去压，旧的不重发', () => {
  const cached = { cursorSeq: 3, source: 'disk' };
  const all = [
    { seq: 1, role: 'user', text: '旧' },
    { seq: 3, role: 'user', text: '也旧' },
    { seq: 4, role: 'user', text: '新的' }
  ];
  const fresh = pendingMessages(cached, 'disk', all);
  assert.equal(fresh.length, 1);
  assert.equal(fresh[0].text, '新的');
  assert.equal(pendingMessages(cached, 'context', all).length, 3, '来源不同时游标不算数，宁可重压一次');
  assert.equal(pendingMessages(null, 'disk', all).length, 3, '没有缓存就全量');
});

console.log(passed + ' 项通过 · 数据目录 ' + dir);
