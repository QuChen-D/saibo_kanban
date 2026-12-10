/**
 * 看板主视图 + 跨区关联自测：不依赖 DSH。
 * 运行：node test/board.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { Store } from '../store.js';
import { normalizeKinds } from '../core.js';
import { boardView, mattersLink, mattersSearch } from '../index.js';
import { appendWorkspace, readWorkspaces } from '../lib/workspaces.js';
import { appendMatter, readMatters, mattersOfWorkspace } from '../lib/matters.js';
import { appendManuscript } from '../lib/manuscripts.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saibo-kanban-board-'));
const dataDir = path.join(dir, 'data');
fs.mkdirSync(dataDir, { recursive: true });
const kinds = normalizeKinds(['task', 'decision', 'pitfall', 'design']);
const store = new Store({ dataDir, kinds }).load();

let passed = 0;
const ok = async (name, fn) => {
  await fn();
  passed += 1;
  console.log('  ok', name);
};

appendWorkspace(dataDir, {
  v: 1, id: 'w-a', title: '看板插件', sessions: ['s1'], state: 'draft',
  rev: 1, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z'
});
appendWorkspace(dataDir, {
  v: 1, id: 'w-b', title: '导入管线', sessions: ['s2'], state: 'draft',
  rev: 1, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z'
});

const e1 = appendMatter(dataDir, { workspaceId: 'w-a', title: '收纳管线怎么做' });
const e2 = appendMatter(dataDir, { workspaceId: 'w-b', title: 'xlsx 导入的列映射' });
const e3 = appendMatter(dataDir, { workspaceId: 'w-b', title: '贴士池的 token 估算' });

appendManuscript(dataDir, {
  matterId: e1.id, workspaceId: 'w-a', rev: 1,
  summary: '定了线性管线：贴士带签、长编物化、逐目删削',
  task: '写挂料脚本', status: '在推进', turns: ['原来聚合切成点 → 出生带签，因为批量判归属全碎']
});
appendManuscript(dataDir, {
  matterId: e2.id, workspaceId: 'w-b', rev: 1,
  summary: '列映射按表头认，认不出的让人挑',
  task: '补兜底列', status: '待动手', turns: []
});

await ok('主视图：活卡按工作区分道，回盒的不进板', () => {
  store.record({ title: '活着的卡', kind: 'task', status: 'in_progress', scope: '收纳管线怎么做', source: { type: 'matter', ref: 'w-a/' + e1.id } }, { by: 'ai', note: '发卡' });
  store.record({ title: '搁着的卡', kind: 'task', status: 'backlog', scope: '贴士池', source: { type: 'matter', ref: 'w-b/' + e3.id } }, { by: 'ai', note: '发卡' });
  store.record({ title: '手工卡', kind: 'task', status: 'todo' }, { by: 'human', note: '快加' });
  const done = store.record({ title: '办完的回盒', kind: 'task', status: 'done' }, { by: 'ai', note: '发卡' });
  store.archive(done.id, { by: 'ai', note: '完结回盒' });

  const view = boardView(store, {});
  assert.equal(view.items.length, 3, '回盒的不上板');
  const wa = view.items.find(i => i.lane === 'w-a');
  const wb = view.items.find(i => i.lane === 'w-b');
  const orphan = view.items.find(i => i.lane === '');
  assert.ok(wa && wa.title === '活着的卡', '挂 e1 的卡归 w-a 道');
  assert.ok(wb && wb.title === '搁着的卡', '挂 e3 的卡归 w-b 道');
  assert.ok(orphan && orphan.title === '手工卡', '没挂目的进未挂区');
  assert.equal(view.stats.doneTotal, 1, '回盒的计数');
  assert.ok(view.workspaces.length >= 2, '泳道名单交得出来');
});

await ok('人挪到 done：自动回盒出板', async () => {
  const card = store.record({ title: '快办完的卡', kind: 'task', status: 'in_progress' }, { by: 'human' });
  store.update(card.id, { status: 'done' }, { by: 'human', expectedRev: card.rev });
  // dispatch 里的回盒是 API 层的约定；直接调 store 的得自己再归档——这里模拟 API 层
  store.archive(card.id, { by: 'human', note: '完结回盒' });
  const view = boardView(store, {});
  assert.ok(!view.items.find(i => i.id === card.id), 'done 回盒后不进板');
  assert.equal(view.stats.doneTotal, 2);
});

await ok('关联：两个区的目互记 related，双向可查', () => {
  const okLink = mattersLink(store, {
    workspaceId: 'w-a', matterId: e1.id,
    otherWorkspaceId: 'w-b', otherMatterId: e2.id
  }, true);
  assert.ok(okLink);
  const rows = readMatters(dataDir);
  // 目号按工作区各自发——两个区可能都是 e1，得按 区+号 找
  const a = rows.find(r => r.id === e1.id && r.workspaceId === 'w-a');
  const b = rows.find(r => r.id === e2.id && r.workspaceId === 'w-b');
  assert.ok(a.related.some(r => r.ws === 'w-b' && r.matter === e2.id), 'a 记着 b');
  assert.ok(b.related.some(r => r.ws === 'w-a' && r.matter === e1.id), 'b 记着 a');
});

await ok('摘掉关联：两边都清', () => {
  mattersLink(store, {
    workspaceId: 'w-a', matterId: e1.id,
    otherWorkspaceId: 'w-b', otherMatterId: e2.id
  }, false);
  const rows = readMatters(dataDir);
  assert.ok(!rows.find(r => r.id === e1.id && r.workspaceId === 'w-a').related.length, 'a 摘干净了');
  assert.ok(!rows.find(r => r.id === e2.id && r.workspaceId === 'w-b').related.length, 'b 摘干净了');
});

await ok('关联候选：TF-IDF 跨区搜事稿', () => {
  const out = mattersSearch(store, { query: '收纳 贴士 管线' });
  assert.ok(out.candidates.length > 0, '要搜到沾边的目');
  const hit = out.candidates.find(c => c.matter === e1.id);
  assert.ok(hit, '「收纳管线怎么做」该被搜出来');
  assert.equal(hit.ws, 'w-a');
});

await ok('关联候选排除自己', () => {
  const out = mattersSearch(store, { query: '收纳管线', exclude: 'w-a/' + e1.id });
  assert.ok(!out.candidates.find(c => c.matter === e1.id), '不能把自己列成候选');
});

console.log('\n' + passed + ' 项通过 · 数据目录 ' + dir);
