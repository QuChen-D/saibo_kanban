/**
 * 刷新端到端：工作区第一次刷新就出生，门面拿第一句用户话顶上；
 * 收纳没开放也要交代清楚，不许装作成功。
 * 运行：node test/summarize.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { summarizeWorkspace } from '../index.js';
import { workspaceForSession, appendWorkspace } from '../lib/workspaces.js';
import { Store } from '../store.js';
import { normalizeKinds } from '../core.js';

const LF = String.fromCharCode(10);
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

function fakeCtx(messages) {
  return {
    get(name) {
      if (name === 'sessions') return { get: id => ({ id, deriveMessages: () => messages }) };
      return null;
    }
  };
}

const mk = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saibo-kanban-sum-'));
  return { dir, store: new Store({ dataDir: dir, kinds: normalizeKinds(['task', 'decision', 'pitfall', 'design']) }).load() };
};

const messages = [
  { role: 'user', content: [{ type: 'text', text: '我们做一个看板插件吧' }] },
  { role: 'assistant', content: [{ type: 'text', text: '好' }] },
  { role: 'user', content: [{ type: 'text', text: '先做静态 demo' }] }
];

await ok('第一次刷新：工作区出生，门面是第一句用户话，不调模型', async () => {
  const { dir, store } = mk();
  const out = await summarizeWorkspace(fakeCtx(messages), store, new Map(), { sessionId: 's1' }, {});
  assert.equal(out.ok, true);
  assert.ok(out.id, '要有工作区 id');
  assert.equal(out.what, '我们做一个看板插件吧', '门面拿第一句用户话，实际：' + out.what);
  const ws = workspaceForSession(dir, 's1');
  assert.ok(ws, '台账里要落一份工作区');
  assert.equal(ws.what, out.what);
});

await ok('没贴士可收：正常情况不算失败', async () => {
  const { store } = mk();
  const out = await summarizeWorkspace(fakeCtx(messages), store, new Map(), { sessionId: 's1' }, {});
  assert.equal(out.ok, true, '刷新本身要成');
  assert.equal(out.consolidated, null, '没贴士时收纳该是空结果，不是报错');
});

await ok('人填过的标题：刷新不许拿兜底句覆盖', async () => {
  const { dir, store } = mk();
  const now = new Date().toISOString();
  appendWorkspace(dir, {
    v: 1, id: 'w-x', title: '人写的标题', what: '人写的标题', content: '', state: 'draft',
    sessions: ['s1'], rev: 1, createdAt: now, updatedAt: now
  });
  const out = await summarizeWorkspace(fakeCtx(messages), store, new Map(), { sessionId: 's1' }, {});
  assert.equal(out.what, '人写的标题', '人写的门面不能被覆盖，实际：' + out.what);
});

if (failures.length) {
  console.error(LF + failures.length + ' 项失败');
  process.exit(1);
}
console.log(LF + '全部通过：' + passed + ' 项');
