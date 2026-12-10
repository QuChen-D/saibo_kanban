/**
 * 0.2.0 自测：不依赖 DSH，直接驱动 core/store/tools。
 * 运行：node test/run.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { Store } from '../store.js';
import { createTools } from '../tools.js';
import { normalizeKinds } from '../core.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saibo-kanban-'));
const kinds = normalizeKinds(['task', 'decision', 'pitfall', 'design']);
const store = new Store({ dataDir: dir, kinds }).load();
const tools = Object.fromEntries(createTools(store, { kinds, maxBriefChars: 2000 }).map(t => [t.name, t]));
const call = async (name, args) => {
  const out = await tools[name].execute(args, {});
  // DSH 要求工具返回值是 lossless JSON：任何 undefined / 函数 / 类实例都会被拒。
  assert.deepEqual(JSON.parse(JSON.stringify(out)), out, `${name} 的输出不是 lossless JSON`);
  return out;
};

let passed = 0;
function ok(name, fn) {
  return (async () => {
    await fn();
    passed += 1;
    console.log('  ✓', name);
  })();
}

console.log('数据目录', dir);

let rec;

await ok('store.record 写入条目', async () => {
  rec = store.record({ title: '用 JSONL 追加台账', kind: 'decision', scope: '存储' }, { by: 'ai' });
  assert.equal(rec.rev, 1);
  assert.equal(store.get(rec.id).title, '用 JSONL 追加台账');
});

await ok('board_brief 列出全部条目', async () => {
  const out = await call('board_brief', {});
  assert.match(out.markdown, /用 JSONL 追加台账/);
});

await ok('store.update 改标题 → 新修订', async () => {
  const out = store.update(rec.id, { title: '用 JSONL 追加台账（已定）' }, { by: 'ai', expectedRev: 1 });
  assert.equal(out.item.rev, 2);
  assert.equal(out.changed, true);
  assert.deepEqual(out.changes.title, { from: '用 JSONL 追加台账', to: '用 JSONL 追加台账（已定）' });
});

await ok('store.update 带错修订号 → STALE_REVISION', async () => {
  assert.throws(
    () => store.update(rec.id, { body: 'x' }, { by: 'ai', expectedRev: 1 }),
    err => err.code === 'STALE_REVISION'
  );
});

await ok('AI 可以把状态改成 done（权限对等）', async () => {
  const it = store.record({ title: '待验收的任务', kind: 'task', status: 'in_review' }, { by: 'ai' });
  const r = store.update(it.id, { status: 'done' }, { by: 'ai', expectedRev: it.rev });
  assert.equal(r.item.status, 'done');
});

await ok('store.rollback 回到旧修订（历史保留）', async () => {
  const before = store.get(rec.id);
  const out = store.rollback(rec.id, 1, { by: 'ai' });
  assert.equal(out.item.rev, before.rev + 1);
  assert.equal(store.get(rec.id).title, '用 JSONL 追加台账');
  const hist = store.history(rec.id);
  assert.ok(hist.length >= 3);
});

await ok('任意状态可互转（todo → done）', async () => {
  const cur = store.record({ title: '测试流转', kind: 'task' }, { by: 'ai' });
  const r = store.update(cur.id, { status: 'done' }, { by: 'ai', expectedRev: cur.rev });
  assert.equal(r.item.status, 'done');
});

await ok('store.supersede 保留旧条目并指向新条目', async () => {
  const old = store.record({ title: '旧结论', kind: 'decision' }, { by: 'ai' });
  const out = store.supersede(old.id, { title: '新结论', body: '旧结论作废' }, { by: 'ai', expectedRev: old.rev });
  assert.equal(store.get(old.id).supersededBy, out.created.id);
  assert.equal(store.get(out.created.id).rev, 1);
  assert.throws(() => store.update(old.id, { body: 'x' }, { by: 'ai', expectedRev: store.get(old.id).rev }),
    err => err.code === 'SUPERSEDED');
});

await ok('store.merge 合并两条并隐藏来源', async () => {
  const a = store.record({ title: '重复 A', kind: 'pitfall' }, { by: 'ai' });
  const b = store.record({ title: '重复 B', kind: 'pitfall' }, { by: 'ai' });
  const out = store.merge([a.id, b.id], { title: '合并后的一条' }, { by: 'ai' });
  assert.equal(store.get(a.id).mergedInto, out.created.id);
  assert.equal(store.get(b.id).mergedInto, out.created.id);
});

await ok('合并后的来源不出现在列表', async () => {
  const list = await call('board_search', {});
  assert.equal(list.items.some(i => i.title === '重复 A'), false);
});

await ok('done 条目出现在列表（不再归档）', async () => {
  const list = await call('board_search', { status: 'done' });
  assert.ok(list.items.length >= 1);
});

await ok('重新加载后状态一致（JSONL 可重放）', async () => {
  const before = [...store.items.values()].map(i => ({ id: i.id, rev: i.rev, title: i.title, archived: i.archived }));
  const reloaded = new Store({ dataDir: dir, kinds }).load();
  const after = [...reloaded.items.values()].map(i => ({ id: i.id, rev: i.rev, title: i.title, archived: i.archived }));
  assert.deepEqual(after, before);
  const lines = fs.readFileSync(path.join(dir, 'records.jsonl'), 'utf8').trim().split('\n').length;
  assert.equal(lines, reloaded.events);
  assert.equal(reloaded.badLines, 0);
});

await ok('每条记录只追加、历史修订号单调递增', async () => {
  const raw = fs.readFileSync(path.join(dir, 'records.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  const lastRev = new Map();
  for (const evt of raw) {
    const prev = lastRev.get(evt.id) || 0;
    assert.equal(evt.rev, prev + 1, `条目 ${evt.id} 的修订号跳了`);
    lastRev.set(evt.id, evt.rev);
  }
});

await ok('物理删除：记录从文件里消失，内存里也查不到', async () => {
  const it = store.record({ title: '误加的条目', kind: 'task' }, { by: 'ai' });
  store.update(it.id, { body: '错的内容' }, { by: 'ai', expectedRev: it.rev });
  const out = store.remove(it.id, { by: 'ai' });
  assert.equal(out.removed, 2);
  assert.throws(() => store.get(it.id), err => err.code === 'NOT_FOUND');
  const raw = fs.readFileSync(path.join(dir, 'records.jsonl'), 'utf8');
  assert.equal(raw.includes(it.id), false);
  const reloaded = new Store({ dataDir: dir, kinds }).load();
  assert.equal(reloaded.items.has(it.id), false);
  assert.equal(reloaded.badLines, 0);
});

await ok('删掉被取代的目标：旧条目的指向自动撤销', async () => {
  const oldItem = store.record({ title: '旧结论待撤', kind: 'decision' }, { by: 'ai' });
  const sup = store.supersede(oldItem.id, { title: '新结论待撤' }, { by: 'ai', expectedRev: oldItem.rev });
  store.remove(sup.created.id, { by: 'ai' });
  const after = store.get(oldItem.id);
  assert.equal(after.supersededBy, null);
});

await ok('删掉合并目标：来源条目恢复可见', async () => {
  const a = store.record({ title: '合并来源甲', kind: 'pitfall' }, { by: 'ai' });
  const b = store.record({ title: '合并来源乙', kind: 'pitfall' }, { by: 'ai' });
  const merged = store.merge([a.id, b.id], { title: '会被删的合并结果' }, { by: 'ai' });
  store.remove(merged.created.id, { by: 'ai' });
  const list = await call('board_search', { query: '合并来源' });
  assert.equal(list.items.length, 2);
  assert.equal(store.get(a.id).mergedInto, null);
  const lines = fs.readFileSync(path.join(dir, 'records.jsonl'), 'utf8').trim().split('\n').length;
  assert.equal(store.events, lines);
});

await ok('正文保留换行与结构，只做清理；只有病态超长才拒绝', async () => {
  const it = store.record({ title: '正文契约测试', body: '结论一行\n\n为什么：因为这样\n以后：下次注意' }, { by: 'ai' });
  assert.equal(store.get(it.id).body, '结论一行\n\n为什么：因为这样\n以后：下次注意');
  assert.throws(
    () => store.record({ title: '超长正文测试', body: '长'.repeat(2001) }, { by: 'ai' }),
    err => err.code === 'BODY_TOO_LONG'
  );
});

await ok('时间字段：可写入、可改、非法值拒绝', async () => {
  const it = store.record({ title: '时间字段测试', at: '2026-01-02' }, { by: 'ai' });
  assert.equal(store.get(it.id).at, '2026-01-02');
  const up = store.update(it.id, { at: '2026-03-04' }, { by: 'ai', expectedRev: it.rev });
  assert.equal(up.item.rev, 2);
  assert.equal(store.get(it.id).at, '2026-03-04');
  assert.throws(
    () => store.record({ title: '坏时间', at: '2026/1/2' }, { by: 'ai' }),
    err => err.code === 'INVALID_AT'
  );
});

console.log(`\n全部通过：${passed} 项`);
console.log('样例档案：');
console.log(fs.readFileSync(path.join(dir, 'records.jsonl'), 'utf8').split('\n').slice(0, 2).join('\n'));
