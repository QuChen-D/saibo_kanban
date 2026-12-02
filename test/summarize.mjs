/**
 * 定锚端到端：不满 10 条用户消息时也要能定出中心卡；已经定过的不要重定。
 * 运行：node test/summarize.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply, summarizeWorkspace } from '../index.js';
import { readSummary } from '../lib/compact.js';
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

function stubFetch(replies) {
  const original = globalThis.fetch;
  let index = 0;
  globalThis.fetch = async () => {
    const reply = replies[Math.min(index, replies.length - 1)];
    index += 1;
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        choices: [{ message: { content: reply }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 5 }
      })
    };
  };
  return { restore: () => { globalThis.fetch = original; } };
}

function fakeCtx(messages) {
  return {
    effect(fn) { return fn(); },
    on() { return () => {}; },
    tools: { register() { return () => {}; } },
    webServer: { register() { return () => {}; } },
    get(name) {
      if (name === 'sessions') return { get: id => ({ id, deriveMessages: () => messages }) };
      if (name === 'credentials') return { resolve: async () => ({ value: 'sk-test', source: 'test' }) };
      return null;
    }
  };
}

const mk = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saibo-kanban-sum-'));
  return { dir, store: new Store({ dataDir: dir, kinds: normalizeKinds(['task', 'decision', 'pitfall', 'design']) }).load() };
};

await ok('只有 3 条用户消息也要能定出中心卡', async () => {
  const { dir, store } = mk();
  const messages = [
    { role: 'user', content: [{ type: 'text', text: '我们做一个看板插件吧' }] },
    { role: 'assistant', content: [{ type: 'text', text: '好' }] },
    { role: 'user', content: [{ type: 'text', text: '先做静态 demo' }] }
  ];
  const stub = stubFetch(['标题：做一个开源看板插件' + LF + '内容：AI 和人共用一块看板，收口时才进看板。']);
  try {
    const out = await summarizeWorkspace(fakeCtx(messages), store, new Map(), { sessionId: 's1' }, {});
    assert.equal(out.what, '做一个开源看板插件', '不满 10 条也得定出锚，实际：' + out.what);
    assert.equal(out.card, 'model');
    assert.ok(readSummary(dir, 's1').anchor.includes('开源看板插件'), '锚要落盘');
  } finally {
    stub.restore();
  }
});

await ok('已定过的锚：没有新片就不重定，提示要说得清楚', async () => {
  const { store } = mk();
  const messages = [{ role: 'user', content: [{ type: 'text', text: '继续做' }] }];
  const stub = stubFetch(['标题：不该被调用' + LF + '内容：x']);
  try {
    const ctx = fakeCtx(messages);
    const first = await summarizeWorkspace(ctx, store, new Map(), { sessionId: 's1' }, {});
    assert.equal(first.card, 'model');
    // 再刷一次：消息没变，不该重新定
    const second = await summarizeWorkspace(ctx, store, new Map(), { sessionId: 's1' }, {});
    assert.equal(second.card, 'cache', '没有新内容就该复用，实际 ' + second.card);
    assert.equal(second.what, first.what, '锚不能被冲掉');
  } finally {
    stub.restore();
  }
});

await ok('盘上存着「没变」当锚：要作废重定', async () => {
  const { dir, store } = mk();
  fs.mkdirSync(path.join(dir, 'session_summary'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'session_summary', 's1.json'), JSON.stringify({
    sessionId: 's1', source: 'context', cursorSeq: 0,
    anchor: '标题：没变' + LF + '内容：目标仍是做一个看板插件'
  }), 'utf8');
  const messages = [{ role: 'user', content: [{ type: 'text', text: '继续' }] }];
  const stub = stubFetch(['标题：做一个开源看板插件' + LF + '内容：正确定出来的锚']);
  try {
    const out = await summarizeWorkspace(fakeCtx(messages), store, new Map(), { sessionId: 's1' }, {});
    assert.notEqual(out.what, '没变', '不能在「没变」上继续');
    assert.equal(out.what, '做一个开源看板插件');
  } finally {
    stub.restore();
  }
});

await ok('拿不到模型时，沿用盘上的锚，不拿垃圾覆盖', async () => {
  const { store } = mk();
  const messages = [{ role: 'user', content: [{ type: 'text', text: '把看板改成别的样子' }] }];
  const stub = stubFetch(['标题：做一个开源看板插件' + LF + '内容：AI 和人共用']);
  const ctx = fakeCtx(messages);
  try {
    const first = await summarizeWorkspace(ctx, store, new Map(), { sessionId: 's1' }, {});
    assert.ok(first.what);
    const bad = { ...ctx, get: (name) => name === 'credentials' ? { resolve: async () => null } : ctx.get(name) };
    const out = await summarizeWorkspace(bad, store, new Map(), { sessionId: 's1' }, {});
    assert.equal(out.what, first.what, '旧中心卡不能被覆盖，实际：' + out.what);
    assert.equal(out.card, 'cache', '走的是盘上那份锚');
    assert.equal(out.reason, 'no-credential-record', '要说清楚为什么没重新定');
  } finally {
    stub.restore();
  }
});

if (failures.length) {
  console.error(LF + failures.length + ' 项失败');
  process.exit(1);
}
console.log(LF + '全部通过：' + passed + ' 项');
