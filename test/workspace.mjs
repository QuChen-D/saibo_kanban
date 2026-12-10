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
  workspaceView, summarizeWorkspace, saveWorkspace
} from '../index.js';
import { workspaceForSession, appendWorkspace, readWorkspaces } from '../lib/workspaces.js';
import { appendTip } from '../lib/tips.js';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saibo-kanban-ws-'));
const kinds = normalizeKinds(['task', 'decision', 'pitfall', 'design']);
const store = new Store({ dataDir: dir, kinds }).load();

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

const turnState = new Map([['s1', { startTime: 0 }]]);

let passed = 0;
const ok = async (name, fn) => {
  await fn();
  passed += 1;
  console.log('  ok', name);
};

await ok('工作区返回话题；贴士圈初始是空的', () => {
  const out = workspaceView(ctx, store, turnState, { sessionId: 's1' }, {});
  assert.equal(out.sessionId, 's1');
  assert.ok(out.topic.length > 0, '话题不能为空');
  assert.equal(out.tips.length, 0, '这个会话还没收过贴士，圈应该是空的');
  assert.ok(out.tipStats, '要把圈子统计交出来');
  assert.equal(typeof out.tipStats.total, 'number');
  assert.ok(out.focus && out.focus.id, '第一次看就要有草稿');
});

await ok('收了贴士之后，圈上就是贴士', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saibo-kanban-tips-'));
  const store2 = new Store({ dataDir: dir, kinds }).load();
  const first = workspaceView(ctx, store2, turnState, { sessionId: 's1' }, {});
  const ws = workspaceForSession(dir, 's1');
  assert.ok(ws, '第一次看工作区就要有草稿');
  appendTip(dir, { text: '看板是任务管理，贴士是记忆碎片，混在一起两边都会脏', workspaceId: first.focus.id, time: '2026-12-02T01:00:00.000Z', source: { sessionId: 's1', turnStartedAt: '2026-12-02T01:00:00.000Z' } });
  appendTip(dir, { text: '今天的天气不错，适合出门散步', workspaceId: first.focus.id, time: '2026-12-02T02:00:00.000Z', source: { sessionId: 's1', turnStartedAt: '2026-12-02T02:00:00.000Z' } });
  const out = workspaceView(ctx, store2, turnState, { sessionId: 's1' }, {});
  assert.equal(out.tips.length, 2, '两条贴士都要上圈');
  assert.ok(out.tips.every(tip => tip.kind === 'tip'), '圈上只放贴士');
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

await ok('跳过运行时上下文，不把它当话题', () => {
  const out = workspaceView(ctx, store, turnState, { sessionId: 's1' }, {});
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
  assert.deepEqual(out.tips, []);
});

await ok('刷新：落一条草稿，门面拿第一句用户话', async () => {
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'saibo-kanban-draft-'));
  const store2 = new Store({ dataDir: dir2, kinds }).load();
  const out = await summarizeWorkspace(ctx, store2, new Map(), { sessionId: 's1' }, {});
  assert.ok(out.what.length > 0, '至少要有一句 what');
  assert.equal(typeof out.content, 'string');
  const ws = workspaceForSession(dir2, 's1');
  assert.ok(ws, '要落一条工作区');
  assert.equal(ws.state, 'draft');
  assert.equal(ws.what, out.what, '台账里存的是 what');
});

await ok('手改中心卡：标题和内容都写进台账', () => {
  const dir3 = fs.mkdtempSync(path.join(os.tmpdir(), 'saibo-kanban-save-'));
  const store3 = new Store({ dataDir: dir3, kinds }).load();
  const now = new Date().toISOString();
  appendWorkspace(dir3, {
    v: 1, id: 'w-test', title: '旧标题', summary: '旧摘要', state: 'draft',
    sessions: ['s1'], rev: 1, createdAt: now, updatedAt: now
  });
  const saved = saveWorkspace(ctx, store3, { id: 'w-test', what: '改过的北极星', content: '改过的内容' });
  assert.equal(saved.what, '改过的北极星');
  const ws = workspaceForSession(dir3, 's1');
  assert.equal(ws.what, '改过的北极星');
  assert.equal(ws.content, '改过的内容');
  assert.equal(ws.rev, 2, '改一次要涨修订号');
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

await ok('台账里已有门面：刷新沿用它，不拿兜底句覆盖', async () => {
  const dir7 = fs.mkdtempSync(path.join(os.tmpdir(), 'saibo-kanban-cache-'));
  const store7 = new Store({ dataDir: dir7, kinds }).load();
  const now = new Date().toISOString();
  appendWorkspace(dir7, {
    v: 1, id: 'w-keep', title: '做一个赛博看板插件', what: '做一个赛博看板插件',
    content: '跨对话的记忆', state: 'draft', sessions: ['s1'], rev: 1,
    createdAt: now, updatedAt: now
  });
  const out = await summarizeWorkspace(ctx, store7, new Map(), { sessionId: 's1' }, {});
  assert.equal(out.id, 'w-keep');
  assert.equal(out.what, '做一个赛博看板插件', '已有的门面不能被冲掉，实际：' + out.what);
});

console.log(passed + ' 项通过 · 数据目录 ' + dir);
