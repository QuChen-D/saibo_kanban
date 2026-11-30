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
import { workspaceView } from '../index.js';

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

await ok('工作区返回话题和相关节点', () => {
  const out = workspaceView(ctx, store, turnState, { sessionId: 's1', messageId: 'm4' }, {});
  assert.equal(out.sessionId, 's1');
  assert.ok(out.topic.length > 0, '话题不能为空');
  assert.ok(out.nodes.length >= 2, '至少要有本轮改动 + 一条相关条目');
  assert.ok(JSON.stringify(out).length > 0);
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

await ok('本轮改动算满权并标 changed', () => {
  const out = workspaceView(ctx, store, turnState, { sessionId: 's1', messageId: 'm4' }, {});
  const hit = out.nodes.find(node => node.id === a.id);
  assert.ok(hit, '改动过的条目必须在图里');
  assert.equal(hit.changed, true);
  assert.equal(hit.w, 1);
  assert.equal(out.changes.length, 1);
});

await ok('不是最新那条助手消息时不给本轮改动', () => {
  const out = workspaceView(ctx, store, turnState, { sessionId: 's1', messageId: 'm2' }, {});
  assert.equal(out.changes.length, 0);
  assert.equal(out.nodes.some(node => node.changed), false);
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

console.log(passed + ' 项通过 · 数据目录 ' + dir);
