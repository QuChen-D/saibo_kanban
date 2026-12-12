/**
 * 收纳管线端到端：贴士 → 挂接台账 → 长编 → 删削 → 事稿 → 发卡 → 销毁。
 * 模型全部用假 fetch；原文从盘上会话文件物化。
 * 运行：node test/consolidate.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { consolidateWorkspace } from '../index.js';
import { appendWorkspace, workspaceForSession } from '../lib/workspaces.js';
import { appendMatter, mattersOfWorkspace, readMatters } from '../lib/matters.js';
import { appendTip, readTips } from '../lib/tips.js';
import { readLinks } from '../lib/linklog.js';
import { manuscriptOf, readManuscripts } from '../lib/manuscripts.js';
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
      ok: true, status: 200,
      text: async () => JSON.stringify({
        choices: [{ message: { content: reply }, finish_reason: 'stop' }]
      })
    };
  };
  return { restore: () => { globalThis.fetch = original; } };
}

/** 假宿主：credentials 给 key，sessions 用不上（收纳靠工作区认领）。 */
const ctx = {
  get(name) {
    if (name === 'credentials') return { resolve: async () => ({ value: 'sk-test' }) };
    return null;
  }
};

/**
 * 搭一个工作区：tmpdir/data 是数据目录，tmpdir/sessions/g1/s1/ 是会话文件。
 * 会话内容按行号(seq)摆好，贴士的 src 指针往里指。
 */
function mk(messages) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'saibo-kanban-con-'));
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const store = new Store({ dataDir, kinds: normalizeKinds(['task', 'decision', 'pitfall', 'design']) }).load();
  // 会话文件：单帧 zstd，跟真盘一个格式
  const lines = messages.map((m, i) => JSON.stringify({
    seq: i + 1,
    type: m.role === 'user' ? 'user/message' : 'assistant/message',
    data: { message: { content: [{ type: 'text', text: m.text }] } }
  })).join(LF);
  const sdir = path.join(root, 'sessions', 'g1', 's1');
  fs.mkdirSync(sdir, { recursive: true });
  fs.writeFileSync(path.join(sdir, 'session.v4.jsonl.zstd'), zlib.zstdCompressSync(lines));
  const now = new Date().toISOString();
  appendWorkspace(dataDir, {
    v: 1, id: 'w-x', title: 'x', what: 'x', state: 'draft',
    sessions: ['s1'], rev: 1, createdAt: now, updatedAt: now
  });
  return { root, dataDir, store, ws: workspaceForSession(dataDir, 's1') };
}

const seedMessages = [
  { role: 'user', text: '做个看板插件' },
  { role: 'assistant', text: '先立事目再收料' },
  { role: 'user', text: '收纳怎么走' },
  { role: 'assistant', text: '逐目一调，别整包' }
];

await ok('全流程：贴士进长编 → 事稿落盘 → 挂接行落盘 → 卡发出 → 贴士销毁', async () => {
  const { dataDir, store, ws } = mk(seedMessages);
  appendMatter(dataDir, { workspaceId: ws.id, title: '收纳管线' });
  appendTip(dataDir, {
    text: '定了逐目一调', mu: 'e1', workspaceId: ws.id,
    source: { sessionId: 's1', seqLo: 2, seqHi: 3 }
  });
  appendTip(dataDir, {
    text: '辅助判断不并发', mu: 'e1', workspaceId: ws.id,
    source: { sessionId: 's1', seqLo: 3, seqHi: 4 }
  });
  const stub = stubFetch(['现状：定了走逐目一调\n任务：写删削调用\n状态：在推进']);
  try {
    const out = await consolidateWorkspace(ctx, store, { sessionId: 's1' }, {});
    assert.equal(out.revised.join(','), 'e1', 'e1 要收进稿，实际 ' + JSON.stringify(out));
    const ms = manuscriptOf(readManuscripts(dataDir), ws.id, 'e1');
    assert.ok(ms, '事稿要落盘');
    assert.equal(ms.summary, '定了走逐目一调');
    assert.equal(ms.task, '写删削调用');
    assert.equal(ms.status, '在推进');
    assert.ok(ms.pack, '要带包戳');
    assert.equal(readLinks(dataDir).length, 2, '两条贴士各落一行挂接');
    assert.equal(readTips(dataDir).length, 0, '进了长编的贴士销毁');
    assert.equal(out.destroyed, 2);
    assert.equal(out.cards.issued, 1, '有稿就该发卡');
    const card = [...store.items.values()].find(i => i.source && i.source.ref === ws.id + '/e1');
    assert.ok(card, '卡要挂在事目上');
    assert.equal(card.status, 'in_progress', '料说在推进，卡就在进行中');
    assert.equal(card.body, '写删削调用');
  } finally { stub.restore(); }
});

await ok('模型回话解析不出：贴士一条不删，下包重收', async () => {
  const { dataDir, store, ws } = mk(seedMessages);
  appendMatter(dataDir, { workspaceId: ws.id, title: '收纳管线' });
  appendTip(dataDir, {
    text: '定了逐目一调', mu: 'e1', workspaceId: ws.id,
    source: { sessionId: 's1', seqLo: 2, seqHi: 3 }
  });
  const stub = stubFetch(['我看不懂你在说什么，没有任何格式。'.repeat(3)]);
  try {
    const out = await consolidateWorkspace(ctx, store, { sessionId: 's1' }, {});
    assert.equal(out.revised.length, 0);
    assert.equal(out.failed.length, 1, '要交代哪个目坏了');
    assert.equal(readTips(dataDir).length, 1, '失败的贴士不许删');
    assert.equal(readLinks(dataDir).length, 0, '没成的目不落挂接行');
    assert.equal(readManuscripts(dataDir).length, 0);
  } finally { stub.restore(); }
});

await ok('拆目：被指认的 seq 段分去新目，两股线各写各的稿', async () => {
  const { dataDir, store, ws } = mk(seedMessages);
  appendMatter(dataDir, { workspaceId: ws.id, title: '项目走向' });
  appendTip(dataDir, {
    text: '核心成员离职，项目卡壳', mu: 'e1', workspaceId: ws.id,
    source: { sessionId: 's1', seqLo: 1, seqHi: 2 }
  });
  appendTip(dataDir, {
    text: '关键文档跟着丢了', mu: 'e1', workspaceId: ws.id,
    source: { sessionId: 's1', seqLo: 3, seqHi: 4 }
  });
  const stub = stubFetch([
    '现状：这目里其实是两股线\n拆目：文档遗失线｜3-4',
    '现状：文档没了，知识断代\n任务：记到失传线\n状态：搁置'
  ]);
  try {
    const out = await consolidateWorkspace(ctx, store, { sessionId: 's1' }, {});
    assert.equal(out.splits.length, 1, '要拆出一股线');
    const catalog = mattersOfWorkspace(readMatters(dataDir), ws.id);
    assert.equal(catalog.length, 2, '台账里要多一个目');
    const manuscripts = readManuscripts(dataDir);
    assert.equal(manuscripts.length, 2, '两股线各有一卷稿');
    const links = readLinks(dataDir);
    const splitLinks = links.filter(l => l.matterId === out.splits[0].to);
    assert.equal(splitLinks.length, 1, '分出去的料挂到新目');
    assert.equal(readTips(dataDir).length, 0, '两股线的贴士都销');
  } finally { stub.restore(); }
});

await ok('拐点换卡：方向变了旧卡收回，新卡接在同一根链上', async () => {
  const { dataDir, store, ws } = mk(seedMessages);
  appendMatter(dataDir, { workspaceId: ws.id, title: '收纳管线' });
  appendTip(dataDir, {
    text: '不用anchorRev了，改epoch', mu: 'e1', workspaceId: ws.id,
    source: { sessionId: 's1', seqLo: 2, seqHi: 3 }
  });
  store.record({
    title: '收纳管线', kind: 'task', status: 'in_progress',
    scope: '收纳管线', body: '走anchorRev方案',
    source: { type: 'matter', ref: ws.id + '/e1' }
  }, { by: 'ai' });
  const stub = stubFetch([
    '现状：改走epoch断代\n任务：写epoch断代\n状态：在推进\n拐点：原来用anchorRev挂版本 → 后来改用epoch断代，因为挂版本只是视图层处理'
  ]);
  try {
    const out = await consolidateWorkspace(ctx, store, { sessionId: 's1' }, {});
    assert.equal(out.cards.superseded, 1, '有拐点就得换卡');
    const old = [...store.items.values()].find(i => i.supersededBy);
    assert.ok(old, '旧卡要被标记取代');
    const fresh = store.get(old.supersededBy);
    assert.equal(fresh.body, '写epoch断代', '新卡正文是新任务段');
    assert.equal(fresh.status, 'in_progress');
    assert.equal(fresh.source.ref, ws.id + '/e1', '新卡还挂在这个目上——链没断');
  } finally { stub.restore(); }
});

await ok('并目：字面查重自动并（不用模型），贴士改签', async () => {
  const { dataDir, store, ws } = mk(seedMessages);
  appendMatter(dataDir, { workspaceId: ws.id, title: '收纳管线重构' });
  appendMatter(dataDir, { workspaceId: ws.id, title: '收纳管线' });
  appendTip(dataDir, {
    text: '定了逐目一调', mu: 'e2', workspaceId: ws.id,
    source: { sessionId: 's1', seqLo: 2, seqHi: 3 }
  });
  const stub = stubFetch([
    '现状：定了走逐目一调\n任务：写删削\n状态：在推进'
  ]);
  try {
    const out = await consolidateWorkspace(ctx, store, { sessionId: 's1' }, {});
    assert.deepEqual(out.merged, [{ keep: 'e1', drop: 'e2' }]);
    const live = mattersOfWorkspace(readMatters(dataDir), ws.id);
    assert.equal(live.length, 1, '活目表只剩一个');
    const ms = manuscriptOf(readManuscripts(dataDir), ws.id, 'e1');
    assert.ok(ms, '稿要落在并后的目上');
    assert.equal(readLinks(dataDir)[0].matterId, 'e1', '挂接行归到并后的目');
  } finally { stub.restore(); }
});

await ok('任务写「无」：这事没下文不发卡，完结也不进排队区', async () => {
  const { dataDir, store, ws } = mk(seedMessages);
  appendMatter(dataDir, { workspaceId: ws.id, title: '收尾的事' });
  appendTip(dataDir, {
    text: '这事当场办完了', mu: 'e1', workspaceId: ws.id,
    source: { sessionId: 's1', seqLo: 2, seqHi: 3 }
  });
  const stub = stubFetch(['现状：这事当场办完收尾了\n任务：无\n状态：完结']);
  try {
    const out = await consolidateWorkspace(ctx, store, { sessionId: 's1' }, {});
    const ms = manuscriptOf(readManuscripts(dataDir), ws.id, 'e1');
    assert.equal(ms.task, '', '任务写无稿里就是空');
    assert.equal(ms.status, '完结');
    assert.equal(out.cards.issued, 0, '没活的事不发卡');
    assert.equal(out.cards.queued, 0, '完结也不进排队区');
    const card = [...store.items.values()].find(i => i.source && i.source.ref === ws.id + '/e1');
    assert.ok(!card, '板上不该有这张卡');
  } finally { stub.restore(); }
});

await ok('拉动补位：有稿有活没卡的目，工单进排队区后被拉上来', async () => {
  const { dataDir, store, ws } = mk(seedMessages);
  appendMatter(dataDir, { workspaceId: ws.id, title: '排队的活' });
  appendTip(dataDir, {
    text: '定了下一步要干的活', mu: 'e1', workspaceId: ws.id,
    source: { sessionId: 's1', seqLo: 2, seqHi: 3 }
  });
  const stub = stubFetch(['现状：在推进\n任务：把排队的活干完\n状态：待动手']);
  try {
    const out = await consolidateWorkspace(ctx, store, { sessionId: 's1' }, {});
    assert.equal(out.cards.issued, 1, '有空位工单被拉上来');
    const card = [...store.items.values()].find(i => i.source && i.source.ref === ws.id + '/e1');
    assert.ok(card, '卡拉上板了');
    assert.equal(card.status, 'todo', '待动手落在待办列');
    assert.equal(card.body, '把排队的活干完');
  } finally { stub.restore(); }
});

if (failures.length) {
  console.error(LF + failures.length + ' 项失败');
  process.exit(1);
}
console.log(LF + '全部通过：' + passed + ' 项');
