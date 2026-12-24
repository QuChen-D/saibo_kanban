/**
 * 车间看板自测：本道+沾边道、链尾投影、done 回盒、检索名单。不依赖 DSH。
 * 运行：node test/board.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { Store } from '../store.js';
import { normalizeKinds } from '../core.js';
import { boardView, refreshRelated } from '../index.js';
import { appendWorkspace } from '../lib/workspaces.js';
import { relatedOf } from '../lib/related.js';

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
  v: 1, id: 'w-b', title: '贴士池', sessions: ['s2'], state: 'draft',
  rev: 1, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z'
});
appendWorkspace(dataDir, {
  v: 1, id: 'w-c', title: '搬家清单', sessions: ['s3'], state: 'draft',
  rev: 1, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z'
});

const wsrc = ws => ({ type: 'workspace', ref: ws });

await ok('本道在前：本车间的道排第一个，卡归对道', () => {
  store.record({ title: '活着的卡', kind: 'task', status: 'in_progress', source: wsrc('w-a') }, { by: 'ai', note: '发卡' });
  const view = boardView(store, { sessionId: 's1' });
  assert.equal(view.lanes[0].id, 'w-a', 's1 的车间是 w-a，本道排第一');
  assert.equal(view.lanes[0].kind, 'own');
  const card = view.items.find(i => i.lane === 'w-a');
  assert.ok(card && card.title === '活着的卡', '挂 w-a 的卡归本道');
});

await ok('不相干的不上板：没挂工作区的卡、没在名单里的道，都没有位置', () => {
  store.record({ title: '遗留旧卡', kind: 'task', status: 'todo' }, { by: 'human' });
  store.record({ title: '别车间的卡', kind: 'task', status: 'todo', source: wsrc('w-c') }, { by: 'ai' });
  const view = boardView(store, { sessionId: 's1' });
  assert.ok(!view.items.find(i => i.title === '遗留旧卡'), '没挂道的卡不上板');
  assert.ok(!view.items.find(i => i.title === '别车间的卡'), 'w-c 不在名单里，它的卡不上板');
  assert.ok(!view.lanes.find(l => l.id === 'w-c'), '不相干的道不出现');
});

await ok('链尾投影：被 prevCard 指着的章不上板，只挂链尾', () => {
  const c1 = store.record({ title: '门禁扣减第一章', kind: 'task', status: 'in_progress', source: wsrc('w-a') }, { by: 'ai' });
  const c2 = store.record({
    title: '门禁扣减第二章', kind: 'task', status: 'todo',
    source: { type: 'workspace', ref: 'w-a', prevCard: c1.id }
  }, { by: 'ai' });
  const view = boardView(store, { sessionId: 's1' });
  assert.ok(!view.items.find(i => i.id === c1.id), '前一章被指着，不上板');
  assert.ok(view.items.find(i => i.id === c2.id), '链尾上板');
});

await ok('检索落名单：沾边的别车间卡进沾边名单', () => {
  const seeded = store.record({
    title: '贴士池的 token 估算', kind: 'task', status: 'in_progress',
    body: '贴士按 token 估算攒包，攒满了自动收一包，收完水位线往前推',
    source: wsrc('w-b')
  }, { by: 'ai' });
  refreshRelated(store, 'w-a', ['贴士攒满之后估算 token 收包']);
  const hits = relatedOf(dataDir, 'w-a');
  assert.ok(hits.length > 0, '要有沾边命中');
  assert.ok(hits.some(h => h.ws === 'w-b' && h.card === seeded.id), '「贴士池的 token 估算」那张卡该被搜出来，实际 ' + JSON.stringify(hits));
  assert.ok(!hits.some(h => h.ws === 'w-a'), '不能把自己列成沾边');
});

await ok('沾边道上板：名单里的车间以 related 道出现', () => {
  const view = boardView(store, { sessionId: 's1' });
  const rel = view.lanes.find(l => l.kind === 'related');
  assert.ok(rel && rel.id === 'w-b', 'w-b 是沾边道');
  assert.ok(view.lanes[0].id === 'w-a', '本道还是排第一');
});

await ok('完结回盒：done 不上板只计数', () => {
  const done = store.record({ title: '办完的回盒', kind: 'task', status: 'done', source: wsrc('w-a') }, { by: 'ai', note: '发卡' });
  store.archive(done.id, { by: 'ai', note: '完结回盒' });
  const view = boardView(store, { sessionId: 's1' });
  assert.ok(!view.items.find(i => i.id === done.id), '回盒的卡不进板');
  assert.equal(view.stats.doneTotal, 1, '计数照算');
});

console.log('\n' + passed + ' 项通过 · 数据目录 ' + dir);
