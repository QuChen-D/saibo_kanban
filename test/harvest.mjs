/**
 * 收贴士端到端：假 ctx + 假会话 + 假模型，看它会不会真的写出 tips.jsonl。
 * 这个测试就是为「上一版从没写出一条贴士」那个 bug 补的。
 * 运行：node test/harvest.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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

function fakeCtx() {
  const handlers = [];
  const registered = [];
  return {
    handlers,
    registered,
    ctx: {
      effect(fn) { return fn(); },
      on(name, fn) { handlers.push({ name, fn }); return () => {}; },
      tools: { register(tool) { registered.push(tool.name); return () => {}; } },
      webServer: { register() { return () => {}; } },
      get(name) {
        if (name === 'sessions') return { get: () => null };
        if (name === 'credentials') return { resolve: async () => ({ value: 'sk-test', source: 'test' }) };
        return null;
      }
    }
  };
}

function stubFetch(reply) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), body: options && options.body ? String(options.body) : '' });
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        choices: [{ message: { content: reply, reasoning_content: '' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 100, completion_tokens: 50 }
      })
    };
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saibo-kanban-harvest-'));
const { ctx, handlers, registered } = fakeCtx();
apply(ctx, { dataDir: dir, kinds: ['task', 'decision', 'pitfall', 'design'] });

/**
 * 收到用户消息那一刻的真实样子：最后一条是刚到的用户消息，
 * 前面是上一段 AI 回复。收贴士取的是「上一段 AI + 这条用户话」。
 */
function sessionWith(pairs) {
  return {
    id: 's1',
    deriveMessages: () => pairs.flatMap(([user, assistant]) => [
      { role: 'user', content: [{ type: 'text', text: user }] },
      ...(assistant ? [{ role: 'assistant', content: [{ type: 'text', text: assistant }] }] : [])
    ])
  };
}

const session = sessionWith([
  ['第一句：我们做个看板插件。', '好，先做静态 demo。'],
  // 最后这一对只有用户那句——它刚到，AI 还没回
  ['我们把中心卡改成每十片定一次锚，后面的只判断变没变。', '']
]);

const emit = (type, data) => {
  for (const handler of handlers) {
    if (handler.name !== 'session/event') continue;
    handler.fn(session, { type, data });
  }
};

await ok('AI 只拿到只读工具', () => {
  assert.deepEqual(registered.slice().sort(), ['board_brief', 'board_recall', 'board_search']);
});

await ok('一轮结束会真的写出贴士', async () => {
  const stub = stubFetch('- 中心卡每十片定一次锚，后面只判断变没变' + LF + '- 被否掉：按段滚动重写，因为越叠越像项目回顾');
  try {
    emit('user/message', {});
    emit('assistant/message', {});
    emit('turn/end', {});
    for (let i = 0; i < 40; i += 1) {
      if (readTips(dir).length >= 2) break;
      await sleep(50);
    }
    const tips = readTips(dir);
    assert.equal(tips.length, 2, '应该写出两条贴士，实际 ' + tips.length);
    assert.ok(tips.some(tip => tip.text.includes('十片')), '第一条要在');
    assert.ok(tips.some(tip => tip.text.includes('被否掉')), '被否掉的方案也要记');
    assert.equal(tips[0].source.sessionId, 's1', '要记来源会话');
    assert.ok(tips[0].source.turnStartedAt, '要记来源轮次');
    assert.ok(stub.calls.length >= 1, '应该调过一次模型');
  } finally {
    stub.restore();
  }
});

await ok('贴士出生带签：旧目抄号，新目当场发号，写歪的也按新目收', async () => {
  const { readMatters, appendMatter } = await import('../lib/matters.js');
  const ws = readTips(dir)[0] && (await import('../lib/workspaces.js')).workspaceForSession(dir, 's1');
  const seeded = appendMatter(dir, { workspaceId: ws.id, title: '断代处理' });
  const stub = stubFetch(
    seeded.id + '|断代三条定案：标题变才算改朝' + LF
    + '新|队列机制|定纲收目排一条串行队' + LF
    + 'e99|目表上没这个号' + LF
    + '没带签也要收'
  );
  try {
    const before = readTips(dir).length;
    emit('user/message', {});
    emit('assistant/message', {});
    emit('turn/end', {});
    for (let i = 0; i < 40; i += 1) {
      if (readTips(dir).length >= before + 4) break;
      await sleep(50);
    }
    const tips = readTips(dir).slice(before);
    assert.equal(tips.length, 4, '四条都要落盘，实际 ' + tips.length);
    assert.equal(tips[0].mu, seeded.id, '旧目抄号');
    const matters = readMatters(dir);
    const issued = matters.filter(m => m.title === '队列机制');
    assert.equal(issued.length, 1, '新目要当场发号进台账');
    assert.equal(tips[1].mu, issued[0].id, '贴士签要写成发出来的号');
    assert.equal(tips[1].newMu, '队列机制', '原话留着备查');
    const stray = matters.find(m => m.title === '目表上没这个号');
    const bare = matters.find(m => m.title === '没带签也要收');
    assert.ok(stray, '写歪的号按新目立目，标题是那句话');
    assert.ok(bare, '没带签按新目立目');
    assert.equal(tips[2].mu, stray.id, '写歪的落在它自己的新目上');
    assert.equal(tips[3].mu, bare.id, '没带签落在它自己的新目上');
    assert.ok('seqLo' in tips[0].source, '要记 seq 指针（内存兜底时为 null）');
    assert.ok(stub.calls.length >= 1);
    assert.ok(stub.calls[0].body.includes(seeded.id + '  断代处理'), '事目表要进上下文，实际：' + stub.calls[0].body.slice(0, 400));
  } finally {
    stub.restore();
  }
});

await ok('模型说「没有」时不写脏数据', async () => {
  const before = readTips(dir).length;
  const stub = stubFetch('没有');
  try {
    emit('user/message', {});
    emit('assistant/message', {});
    emit('turn/end', {});
    await sleep(300);
    assert.equal(readTips(dir).length, before, '「没有」不该产生贴士');
  } finally {
    stub.restore();
  }
});

await ok('模型出错不崩、不影响对话', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false, status: 500, text: async () => 'boom' });
  try {
    emit('user/message', {});
    emit('assistant/message', {});
    emit('turn/end', {});
    await sleep(300);
    assert.ok(true, '没抛出去就是对的');
  } finally {
    globalThis.fetch = original;
  }
});

await ok('失败会留排查记录，不是装作没发生', () => {
  const debugPath = path.join(dir, 'tips-debug.jsonl');
  assert.ok(fs.existsSync(debugPath), '应该有 tips-debug.jsonl');
  const lines = fs.readFileSync(debugPath, 'utf8').split(LF).filter(Boolean).map(JSON.parse);
  assert.ok(lines.some(line => line.stage === 'done'), '成功那次要记 done');
  assert.ok(lines.some(line => line.stage === 'error' || line.stage === 'skip'), '失败也要留痕');
});

if (failures.length) {
  console.error(LF + failures.length + ' 项失败');
  process.exit(1);
}
console.log(LF + '全部通过：' + passed + ' 项');
