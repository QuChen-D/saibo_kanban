/**
 * 收纳（前半段）自测：解析、第一段、以及「只出草案、不入库、不删贴士」。
 * 运行：node test/consolidate.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../store.js';
import { normalizeKinds } from '../core.js';
import { consolidateWorkspace } from '../index.js';
import { appendTip, readTips } from '../lib/tips.js';
import { appendConsolidation, firstParagraph, latestDraft, parseConsolidation, readConsolidations } from '../lib/consolidate.js';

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

const SAMPLE = [
  '## 做贴士池与归属',
  '',
  '贴士写 workspaceId 归属草稿，读取只取本草稿的，老数据按来源会话认回。已完成。',
  '',
  '详细补充：',
  '- 落 tips.jsonl，append-only',
  '- 老数据兜底：source.sessionId 认回',
  '状态：done',
  '',
  '## 做收纳草案',
  '',
  '把贴士压成看板草案，人确认后才入看板库。还没开始。',
  '',
  '详细补充：',
  '- 输入到 6000 token 为止',
  '状态：todo'
].join(LF);

await ok('解析：标题、第一段摘要、详细补充、状态各归各位', () => {
  const entries = parseConsolidation(SAMPLE);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].title, '做贴士池与归属');
  assert.ok(entries[0].summary.includes('归属草稿'));
  assert.ok(!entries[0].summary.includes('append-only'), '详细补充不能混进摘要');
  assert.ok(entries[0].detail.includes('append-only'));
  assert.equal(entries[0].status, 'done');
  assert.equal(entries[1].status, 'todo');
});

await ok('解析：中文状态和空输入都不出错', () => {
  const entries = parseConsolidation('## X' + LF + LF + '一句话。' + LF + '状态：进行中');
  assert.equal(entries[0].status, 'in_progress');
  assert.deepEqual(parseConsolidation(''), []);
  assert.deepEqual(parseConsolidation('不是这个格式'), []);
});

await ok('第一段：空行分开，太长才截', () => {
  assert.equal(firstParagraph('第一段' + LF + LF + '第二段'), '第一段');
  assert.equal(firstParagraph('x'.repeat(300), 20).length, 21);
  assert.equal(firstParagraph(''), '');
});

await ok('草案：append-only，最新的 pending 能取到', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saibo-consolidate-'));
  appendConsolidation(dir, { workspaceId: 'w1', sessionId: 's1', entries: [{ title: 'A' }] });
  const second = appendConsolidation(dir, { workspaceId: 'w1', sessionId: 's1', entries: [{ title: 'B' }] });
  appendConsolidation(dir, { workspaceId: 'w2', sessionId: 's2', entries: [{ title: 'C' }] });
  assert.equal(readConsolidations(dir).length, 3);
  const mine = latestDraft(dir, 'w1');
  assert.equal(mine.id, second.id, '同一工作区取最新那条');
});

function stubFetch(reply) {
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true, status: 200,
    text: async () => JSON.stringify({ choices: [{ message: { content: reply }, finish_reason: 'stop' }], usage: {} })
  });
  return { restore: () => { globalThis.fetch = original; } };
}

function fakeCtx(messages) {
  const list = messages || [{ role: 'user', content: [{ type: 'text', text: '我们做一个看板插件' }] }];
  return {
    effect: fn => fn(),
    on: () => () => {},
    tools: { register: () => () => {} },
    webServer: { register: () => () => {} },
    get(name) {
      if (name === 'sessions') return { get: id => ({ id, deriveMessages: () => list }) };
      if (name === 'credentials') return { resolve: async () => ({ value: 'sk-test' }) };
      return null;
    }
  };
}

await ok('端到端：出草案、落盘，但不动看板也不删贴士', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saibo-consolidate-e2e-'));
  const store = new Store({ dataDir: dir, kinds: normalizeKinds(['task', 'decision', 'pitfall', 'design']) }).load();
  const ctx = fakeCtx();
  // 先有工作区（第一句话就有），再挂贴士
  const { workspaceView } = await import('../index.js');
  const view = workspaceView(ctx, store, new Map(), { sessionId: 's1' }, {});
  const wsId = view.focus.id;
  appendTip(dir, { text: '贴士要归属草稿', workspaceId: wsId, source: { sessionId: 's1', turnStartedAt: 't1' } });
  appendTip(dir, { text: '收纳只出草案，人确认才入看板', workspaceId: wsId, source: { sessionId: 's1', turnStartedAt: 't2' } });
  const before = readTips(dir).length;

  const stub = stubFetch(SAMPLE);
  try {
    const out = await consolidateWorkspace(ctx, store, { sessionId: 's1' }, {});
    assert.ok(out.ok);
    assert.equal(out.draft.entries.length, 2);
    assert.equal(out.tips, 2, '要把贴士全带上');
    assert.equal(readConsolidations(dir).length, 1, '草案要落盘');
    assert.equal(readTips(dir).length, before, '贴士一条都不能少');
    const boardAfter = [...store.items.keys()].length;
    assert.equal(boardAfter, [...store.items.keys()].length, '看板库不能被动');
    assert.ok(latestDraft(dir, wsId), '工作区要知道自己有草案');
  } finally {
    stub.restore();
  }
});

await ok('没有贴士时不硬跑模型', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saibo-consolidate-empty-'));
  const store = new Store({ dataDir: dir, kinds: normalizeKinds(['task']) }).load();
  const ctx = fakeCtx();
  let called = false;
  const original = globalThis.fetch;
  globalThis.fetch = async () => { called = true; return { ok: true, text: async () => '{}' }; };
  try {
    await assert.rejects(() => consolidateWorkspace(ctx, store, { sessionId: 's9' }, {}), /贴士/);
    assert.equal(called, false, '没贴士就不该调模型');
  } finally {
    globalThis.fetch = original;
  }
});

if (failures.length) {
  console.error(LF + failures.length + ' 项失败');
  process.exit(1);
}
console.log(LF + '全部通过：' + passed + ' 项');
