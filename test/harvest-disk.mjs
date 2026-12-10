/**
 * 贴士取材必须来自盘上的会话全文，而且只能是「上一轮」。
 *
 * 两个坑，都是踩过的：
 *   1. 内存里那份 `deriveMessages()` 是压缩后的窗口，助手原文会变成摘要 —— 要读盘。
 *   2. 事件到达时盘上通常已经有这句用户话，后面还跟着本轮正在产生的助手消息；
 *      那些属于「这一轮」，不能当成「上一轮」的素材。
 *
 * 运行：node test/harvest-disk.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { apply } from '../index.js';
import { readTips } from '../lib/tips.js';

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

const userMsg = (text, seq) => ({ type: 'user/message', seq, data: { content: [{ type: 'text', text }] } });
const asstMsg = (text, seq) => ({ type: 'assistant/message', seq, data: { message: { content: [{ type: 'text', text }] } } });

/**
 * 跑一次收贴士，返回发给模型的材料。
 * 每个用例用自己的临时 home，不互相影响。
 */
async function collect({ label, diskRecords, memoryMessages, eventText, reply }) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'saibo-kanban-disk-'));
  const dataDir = path.join(home, 'saibo_kanban');
  fs.mkdirSync(dataDir, { recursive: true });
  const sessionDir = path.join(home, 'sessions', 'grp', 's1');
  fs.mkdirSync(sessionDir, { recursive: true });
  const body = diskRecords.map(rec => JSON.stringify(rec)).join(LF) + LF;
  fs.writeFileSync(path.join(sessionDir, 'session.v4.jsonl.zstd'), zlib.zstdCompressSync(Buffer.from(body, 'utf8')));

  const session = {
    id: 's1',
    deriveMessages: () => memoryMessages.map(m => ({ role: m.role, content: [{ type: 'text', text: m.text }] }))
  };

  const handlers = [];
  const ctx = {
    effect(fn) { return fn(); },
    on(name, fn) { handlers.push({ name, fn }); return () => {}; },
    tools: { register() { return () => {}; } },
    webServer: { register() { return () => {}; } },
    get(name) {
      if (name === 'sessions') return { get: () => session };
      if (name === 'credentials') return { resolve: async () => ({ value: 'sk-test', source: 'test' }) };
      return null;
    }
  };
  apply(ctx, { dataDir, kinds: ['task', 'decision', 'pitfall', 'design'] });

  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    calls.push(JSON.parse(String(options.body)));
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        choices: [{ message: { content: reply || '- 记一条', reasoning_content: '' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 100, completion_tokens: 50 }
      })
    };
  };
  try {
    for (const handler of handlers) {
      if (handler.name !== 'session/event') continue;
      handler.fn(session, { type: 'user/message', data: { content: [{ type: 'text', text: eventText }] } });
    }
    for (let i = 0; i < 80 && !calls.length; i += 1) await new Promise(r => setTimeout(r, 50));
    assert.ok(calls.length >= 1, label + '：应该调过一次模型');
  } finally {
    globalThis.fetch = original;
  }
  return { material: calls[0].messages.map(m => String(m.content)).join(LF), dataDir };
}

const USER_NOW = '这一句刚到。';
const DISK_TAG = '上一轮盘上全文标记';
const MEMORY_SUMMARY = '内存里的压缩摘要：只改了指纹。';
const TURN_NARRATION = '本轮旁白标记，不该被当成上一轮。';

await ok('上一轮的助手原文从盘上来，不用内存里那句摘要', async () => {
  const { material } = await collect({
    label: '盘上全文',
    diskRecords: [
      userMsg('第一句：做个看板插件。'),
      asstMsg('盘上的上一轮回答，含 ' + DISK_TAG + '：指纹取会话文件第一句原话。')
    ],
    memoryMessages: [
      { role: 'user', text: '第一句：做个看板插件。' },
      { role: 'assistant', text: MEMORY_SUMMARY },
      { role: 'user', text: USER_NOW }
    ],
    eventText: USER_NOW
  });
  assert.ok(material.includes(DISK_TAG), '材料里要有盘上原文');
  assert.ok(!material.includes(MEMORY_SUMMARY), '不能拿内存里那句摘要当素材');
});

await ok('盘上已有这句用户话时，本轮自己的旁白不能当上一轮', async () => {
  const { material } = await collect({
    label: '本轮旁白',
    diskRecords: [
      userMsg('第一句：做个看板插件。'),
      asstMsg('盘上的上一轮回答，含 ' + DISK_TAG + '。'),
      userMsg(USER_NOW),
      asstMsg(TURN_NARRATION)
    ],
    memoryMessages: [
      { role: 'user', text: '第一句：做个看板插件。' },
      { role: 'assistant', text: MEMORY_SUMMARY },
      { role: 'user', text: USER_NOW }
    ],
    eventText: USER_NOW
  });
  assert.ok(material.includes(DISK_TAG), '材料里要有真正的上一轮');
  assert.ok(!material.includes(TURN_NARRATION), '本轮旁白不算上一轮');
});

await ok('用户这句话只出现一次，不重复追加', async () => {
  const { material } = await collect({
    label: '去重',
    diskRecords: [
      userMsg('第一句：我们做个看板插件。'),
      asstMsg('上一轮的完整回答，内容要够长才能过最小长度门槛。'),
      userMsg(USER_NOW)
    ],
    memoryMessages: [{ role: 'user', text: USER_NOW }],
    eventText: USER_NOW
  });
  const hits = material.split(USER_NOW).length - 1;
  assert.equal(hits, 1, '应该出现一次，实际 ' + hits + ' 次');
});

await ok('贴士照常落盘，seq 指针跟着进 source', async () => {
  const { dataDir } = await collect({
    label: '落盘',
    diskRecords: [
      userMsg('第一句：我们做个看板插件。', 10),
      asstMsg('上一轮的完整回答，内容要够长才能过最小长度门槛。', 11),
      asstMsg('同一轮的第二条助手消息。', 12),
      userMsg(USER_NOW, 13)
    ],
    memoryMessages: [{ role: 'user', text: USER_NOW }],
    eventText: USER_NOW,
    reply: '- 一条贴士'
  });
  const tips = readTips(dataDir);
  assert.ok(tips.length >= 1, '应该写出贴士');
  assert.equal(tips[0].source.seqLo, 11, 'seqLo 要是助手段开头');
  assert.equal(tips[0].source.seqHi, 13, 'seqHi 要是这句用户话');
});

if (failures.length) {
  console.error(LF + failures.length + ' 项失败');
  process.exit(1);
}
console.log(LF + '全部通过：' + passed + ' 项');
