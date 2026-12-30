/**
 * 回灌自测：WIP 常驻行（链上非done章带态）+ 补位上岗 + 卡道摘片 + 鉴道碎片。
 * 查询=上一轮 seqLo 最新那批贴；零贴→卡道/鉴道空注 WIP 照出。
 * 运行：node test/recall.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../store.js';
import { normalizeKinds } from '../core.js';
import { appendTip } from '../lib/tips.js';
import { appendWorkspace } from '../lib/workspaces.js';
import { recallContext } from '../index.js';

let passed = 0;
const failures = [];
async function ok(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log('  ok ' + name);
  } catch (error) {
    failures.push({ name, error });
    console.log('  FAIL ' + name + ' —— ' + error.message);
  }
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'saibo-kanban-recall-'));
const WS = 'w-r';

function newStore(dir) {
  appendWorkspace(dir, { v: 1, id: WS, title: '回灌间', sessions: ['s1'], state: 'draft', rev: 1 });
  return new Store({ dataDir: dir, kinds: normalizeKinds(null) }).load();
}
const wsrc = () => ({ type: 'workspace', ref: WS });
const tip = (dir, content, state, seqLo) => appendTip(dir, {
  content, state, workspaceId: WS, time: new Date().toISOString(),
  source: { sessionId: 's1', seqLo, seqHi: seqLo + 1 }
});

await ok('WIP 常驻：在制卡带id+名，链上其余非done章带态，done章不列', async () => {
  const dir = tmp();
  const store = newStore(dir);
  const c1 = store.record({ title: '门禁扣减方案', kind: 'task', status: 'done', source: wsrc() }, { by: 'ai' });
  const c2 = store.record({ title: '门禁扣减对接考勤', kind: 'task', status: 'in_progress',
    source: { type: 'workspace', ref: WS, prevCard: c1.id } }, { by: 'ai' });
  const c3 = store.record({ title: '门禁扣减联调排期', kind: 'task', status: 'todo',
    source: { type: 'workspace', ref: WS, prevCard: c2.id } }, { by: 'ai' });
  const rc = recallContext(store, WS);
  const wip = rc.lines.find(l => l.startsWith('WIP ' + c2.id));
  assert.ok(wip, '在制行该有');
  assert.ok(wip.includes('"门禁扣减对接考勤"'), '带卡名');
  assert.ok(wip.includes('[todo] 门禁扣减联调排期'), '链上 todo 章带态列出');
  assert.ok(!wip.includes('第一章') && !wip.includes('门禁扣减方案"'), 'done 章不进常驻行');
});

await ok('补位：列空+查询撞得很像→自动上岗并进 WIP 行', async () => {
  const dir = tmp();
  const store = newStore(dir);
  const c = store.record({
    title: '门禁扣减对接考勤', kind: 'task', status: 'todo',
    body: 'NOTE | 门禁对接考勤的字段确认了\nTASK | 下周出联调环境',
    source: wsrc()
  }, { by: 'ai' });
  tip(dir, '门禁对接考勤的字段又改了，联调环境催一下', 'note', 10);
  const rc = recallContext(store, WS);
  assert.equal(store.get(c.id).status, 'in_progress', '该补位成 in_progress');
  assert.equal(rc.promoted, c.id);
  assert.ok(rc.lines.find(l => l.startsWith('WIP ' + c.id)), '补上的卡进 WIP 行');
});

await ok('卡道摘片+鉴道碎片：他卡命中切片带id，rule 贴碎片裸行', async () => {
  const dir = tmp();
  const store = newStore(dir);
  // 在制卡占列（防补位干扰断言）
  store.record({ title: '无关的在制卡', kind: 'task', status: 'in_progress', source: wsrc() }, { by: 'ai' });
  const old = store.record({
    title: '门禁补丁教训', kind: 'task', status: 'done',
    body: 'NOTE | 门禁发补丁前要清缓存\nNOTE | 跨境选品走家纺路线\nNOTE | 清缓存的脚本是 clean.sh',
    source: wsrc()
  }, { by: 'ai' });
  tip(dir, '门禁发补丁不顶用，先清缓存再发才稳', 'rule', 1);
  tip(dir, '门禁又出故障了，缓存可能还是脏的', 'note', 20);
  const rc = recallContext(store, WS);
  const rel = rc.lines.find(l => l.startsWith('RELATED '));
  assert.ok(rel && rel.includes(old.id), '他卡该行带 id');
  assert.ok(rel.includes('清缓存'), '摘片里该有缓存那行');
  const prec = rc.lines.find(l => l.startsWith('PREC '));
  assert.ok(prec && prec.includes('[rule]') && prec.includes('先清缓存'), '鉴碎片带签裸行');
});

await ok('零贴零注入：没贴照样出 WIP，卡道/鉴道不吠', async () => {
  const dir = tmp();
  const store = newStore(dir);
  store.record({ title: '在制卡', kind: 'task', status: 'in_progress', source: wsrc() }, { by: 'ai' });
  const rc = recallContext(store, WS);
  assert.ok(rc.lines.some(l => l.startsWith('WIP ')), 'WIP 常驻');
  assert.ok(!rc.lines.some(l => l.startsWith('RELATED') || l.startsWith('PREC')), '零贴不撞');
  assert.equal(rc.promoted, null);
});

console.log(`\n${passed} 过 ${failures.length} 挂`);
if (failures.length) process.exit(1);
