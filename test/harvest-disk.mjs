/**
 * 贴士取材必须来自盘上的会话全文，不是内存里那份压缩后的窗口。
 *
 * 长对话被压缩之后，`deriveMessages()` 里的助手消息会变成摘要；
 * 拿摘要做贴士，贴士就只剩结论、没有细节。盘上永远是真原文。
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

const DISK_TAG = '盘上全文标记';
const DISK_ASSISTANT = [
  '这一段的细节在盘上：修法是把指纹改成取会话文件里第一句用户原话，',
  '因为压缩之后 deriveMessages 的第一条会变成 checkpoint，指纹跟着变，',
  '换个会话 id 就认不回原来的工作区了。' + DISK_TAG + '。'
].join('');
const MEMORY_ASSISTANT = '内存里的压缩摘要：改了会话指纹。';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'saibo-kanban-harvest-disk-'));
const dataDir = path.join(home, 'saibo_kanban');
fs.mkdirSync(dataDir, { recursive: true });
const sessionDir = path.join(home, 'sessions', 'grp', 's1');
fs.mkdirSync(sessionDir, { recursive: true });

/** 会话文件是 zstd 多帧追加的，这里写一帧就够。 */
function writeSessionFile(records) {
  const body = records.map(rec => JSON.stringify(rec)).join(LF) + LF;
  fs.writeFileSync(
    path.join(sessionDir, 'session.v4.jsonl.zstd'),
    zlib.zstdCompressSync(Buffer.from(body, 'utf8'))
  );
}

const USER_NOW = '这一句刚到，还没落盘。';

writeSessionFile([
  { type: 'user/message', seq: 1, data: { content: [{ type: 'text', text: '第一句：做个看板插件。' }] } },
  { type: 'assistant/message', seq: 2, data: { message: { content: [{ type: 'text', text: DISK_ASSISTANT }] } } }
]);

/** 内存那份是压缩后的样子：助手只剩一句摘要。 */
const session = {
  id: 's1',
  deriveMessages: () => [
    { role: 'user', content: [{ type: 'text', text: '第一句：做个看板插件。' }] },
    { role: 'assistant', content: [{ type: 'text', text: MEMORY_ASSISTANT }] },
    { role: 'user', content: [{ type: 'text', text: USER_NOW }] }
  ]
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
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  calls.push({ body: options && options.body ? String(options.body) : '' });
  return {
    ok: true,
    status: 200,
    text: async () => JSON.stringify({
      choices: [{ message: { content: '- 指纹取会话文件第一句原话，别用 deriveMessages', reasoning_content: '' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 100, completion_tokens: 50 }
    })
  };
};

const emit = (type, data) => {
  for (const handler of handlers) {
    if (handler.name !== 'session/event') continue;
    handler.fn(session, { type, data });
  }
};

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

try {
  await ok('取材用盘上全文，不用内存摘要', async () => {
    calls.length = 0;
    emit('user/message', { content: [{ type: 'text', text: USER_NOW }] });
    for (let i = 0; i < 60 && !calls.length; i += 1) await sleep(50);
    assert.ok(calls.length >= 1, '应该调过一次模型');
    const body = calls[0].body;
    assert.ok(body.includes(DISK_TAG), '发给模型的材料里要有盘上原文');
    assert.ok(!body.includes(MEMORY_ASSISTANT), '不能拿内存里那句摘要当素材');
  });

  await ok('用户这一句从事件里取，不重复也不缺', async () => {
    const body = calls[0].body;
    const content = JSON.parse(body).messages.map(m => m.content).join(LF);
    const hits = content.split(USER_NOW).length - 1;
    assert.equal(hits, 1, '这句话应该出现一次，实际 ' + hits + ' 次');
  });

  await ok('贴士照常落盘', async () => {
    assert.ok(readTips(dataDir).length >= 1, '应该写出贴士');
  });
} finally {
  globalThis.fetch = originalFetch;
}

if (failures.length) {
  console.error(LF + failures.length + ' 项失败');
  process.exit(1);
}
console.log(LF + '全部通过：' + passed + ' 项');
