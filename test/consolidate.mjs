/**
 * 收纳管线端到端（v4）：贴士台账 → 并目查重 → seq 折叠 → 发卡/拉动 → 殷鉴撞库。
 * 全管线零模型；只有殷鉴判官命中时才调——用假 fetch 验那一次。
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
import { appendLinks, readLinks } from '../lib/linklog.js';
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
  return { restore: () => { globalThis.fetch = original; }, calls: () => index };
}

/** 假宿主：credentials 给 key（殷鉴判官要）；会话文件有就认指纹。 */
const ctx = {
  get(name) {
    if (name === 'credentials') return { resolve: async () => ({ value: 'sk-test' }) };
    return null;
  }
};

/**
 * 搭一个工作区：tmpdir/data 是数据目录，tmpdir/sessions/g1/s1/ 是会话文件。
 */
function mk(messages) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'saibo-kanban-con-'));
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const store = new Store({ dataDir, kinds: normalizeKinds(['task', 'decision', 'pitfall', 'design']) }).load();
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
  { role: 'assistant', text: '先立事目再收料' }
];

/** 收一条贴士并挂到目上——模拟归卷落地之后的样子。 */
function seedTip(dataDir, wsId, matterId, { title, content, state, seq }) {
  const rec = appendTip(dataDir, {
    title, content, state, workspaceId: wsId,
    source: { sessionId: 's1', seqLo: seq, seqHi: seq + 1 }
  });
  appendLinks(dataDir, [{
    matterId, workspaceId: wsId, pack: '',
    sessionId: 's1', seqLo: seq, seqHi: seq + 1,
    tipId: rec.id, tipTitle: title
  }]);
  return rec;
}

const cards = (store, wsId, matterId) =>
  [...store.items.values()].filter(i => i.source && i.source.ref === wsId + '/' + matterId
    && !i.archived && !i.supersededBy && !i.mergedInto);

await ok('任务贴士折叠发卡：todo 列，卡面是任务内容', async () => {
  const { dataDir, store, ws } = mk(seedMessages);
  appendMatter(dataDir, { workspaceId: ws.id, title: '收纳管线' });
  seedTip(dataDir, ws.id, 'e1', {
    title: '折叠引擎', content: '先把折叠写完再接发卡', state: 'task', seq: 2
  });
  const out = await consolidateWorkspace(ctx, store, { sessionId: 's1' }, {});
  assert.equal(out.folded, 1);
  assert.equal(out.cards.issued, 1, '有活就该发卡');
  const card = cards(store, ws.id, 'e1')[0];
  assert.ok(card, '卡要挂在事目上');
  assert.equal(card.status, 'todo');
  assert.equal(card.title, '折叠引擎', '卡名用贴士标题');
  assert.equal(card.body, '先把折叠写完再接发卡');
  assert.equal(readTips(dataDir).length, 1, '贴士永不销毁');
  assert.equal(readLinks(dataDir).length, 1);
});

await ok('后文覆盖前文：新任务贴士覆盖旧任务', async () => {
  const { dataDir, store, ws } = mk(seedMessages);
  appendMatter(dataDir, { workspaceId: ws.id, title: '收纳管线' });
  seedTip(dataDir, ws.id, 'e1', {
    title: '收纳管线', content: '先写删削调用', state: 'task', seq: 2
  });
  seedTip(dataDir, ws.id, 'e1', {
    title: '收纳管线', content: '删削不写了，先写删削之后的发卡', state: 'task', seq: 4
  });
  await consolidateWorkspace(ctx, store, { sessionId: 's1' }, {});
  const card = cards(store, ws.id, 'e1')[0];
  assert.ok(card);
  assert.equal(card.body, '删削不写了，先写删削之后的发卡', '后文任务覆盖前文任务');
});

await ok('任务之后的记贴士推进行中', async () => {
  const { dataDir, store, ws } = mk(seedMessages);
  appendMatter(dataDir, { workspaceId: ws.id, title: '收纳管线' });
  seedTip(dataDir, ws.id, 'e1', { title: '收纳管线', content: '写折叠引擎', state: 'task', seq: 2 });
  seedTip(dataDir, ws.id, 'e1', { title: '折叠进度', content: '折叠写了一半', state: 'note', seq: 4 });
  await consolidateWorkspace(ctx, store, { sessionId: 's1' }, {});
  assert.equal(cards(store, ws.id, 'e1')[0].status, 'in_progress');
});

await ok('毕查重对上任务：未结清零 → 待评审；完结不归算法发', async () => {
  const { dataDir, store, ws } = mk(seedMessages);
  appendMatter(dataDir, { workspaceId: ws.id, title: '发布链路' });
  seedTip(dataDir, ws.id, 'e1', { title: '发版', content: '发布 0.9.16 到 npm', state: 'task', seq: 2 });
  seedTip(dataDir, ws.id, 'e1', { title: '发版', content: '已发布 0.9.16 到 npm，latest 生效', state: 'done', seq: 5 });
  const out = await consolidateWorkspace(ctx, store, { sessionId: 's1' }, {});
  const card = cards(store, ws.id, 'e1')[0];
  assert.ok(card);
  assert.equal(card.status, 'in_review', '毕对上任务 → 待评审');
  assert.notEqual(card.status, 'done', '完结只能人点，算法不发');
  assert.equal(out.cards.issued, 1);
});

await ok('毕对不上任务：谁都不踩，任务悬着不关', async () => {
  const { dataDir, store, ws } = mk(seedMessages);
  appendMatter(dataDir, { workspaceId: ws.id, title: '双轨' });
  seedTip(dataDir, ws.id, 'e1', { title: '指纹修复', content: '修指纹比对的分串 bug', state: 'task', seq: 2 });
  seedTip(dataDir, ws.id, 'e1', { title: '发版', content: '0.9.16 已发布到 npm', state: 'done', seq: 5 });
  await consolidateWorkspace(ctx, store, { sessionId: 's1' }, {});
  const card = cards(store, ws.id, 'e1')[0];
  assert.equal(card.status, 'in_progress', '没对上的毕不关任务，卡还在干');
  assert.match(card.body, /指纹/);
});

await ok('搁：活卡挪搁架；没卡的不上板', async () => {
  const { dataDir, store, ws } = mk(seedMessages);
  appendMatter(dataDir, { workspaceId: ws.id, title: '被否的方向' });
  seedTip(dataDir, ws.id, 'e1', { title: 'A 方案', content: 'A 方案整个搁置', state: 'shelved', seq: 3 });
  store.record({
    title: '被否的方向', kind: 'task', status: 'in_progress',
    scope: '被否的方向', body: '推 A 方案',
    source: { type: 'matter', ref: ws.id + '/e1' }
  }, { by: 'ai' });
  const out = await consolidateWorkspace(ctx, store, { sessionId: 's1' }, {});
  assert.equal(out.cards.issued, 0, '搁置不发新卡');
  const all = [...store.items.values()].filter(i => i.source && i.source.ref === ws.id + '/e1');
  assert.equal(all.length, 1, '卡没归档，还在架上');
  assert.equal(all[0].status, 'backlog', '进了搁架');
  assert.equal(all[0].archived, false);
});

await ok('并目：字面查重自动并，挂接指针改签，料跟着线走', async () => {
  const { dataDir, store, ws } = mk(seedMessages);
  appendMatter(dataDir, { workspaceId: ws.id, title: '收纳管线重构' });
  appendMatter(dataDir, { workspaceId: ws.id, title: '收纳管线' });
  seedTip(dataDir, ws.id, 'e2', { title: '收纳管线', content: '并目阈值定 0.35', state: 'note', seq: 2 });
  seedTip(dataDir, ws.id, 'e2', { title: '收纳管线', content: '跑一版收纳实跑', state: 'task', seq: 4 });
  const out = await consolidateWorkspace(ctx, store, { sessionId: 's1' }, {});
  assert.deepEqual(out.merged, [{ keep: 'e1', drop: 'e2' }]);
  const live = mattersOfWorkspace(readMatters(dataDir), ws.id);
  assert.equal(live.length, 1);
  assert.equal(readLinks(dataDir)[0].matterId, 'e1', '挂接行改签给并入方');
  const card = cards(store, ws.id, 'e1')[0];
  assert.ok(card, '并完的线发卡');
  assert.match(card.body, /收纳实跑/);
});

await ok('复活：待评审的目来了新任务贴士，卡自己回板', async () => {
  const { dataDir, store, ws } = mk(seedMessages);
  appendMatter(dataDir, { workspaceId: ws.id, title: '发版' });
  seedTip(dataDir, ws.id, 'e1', { title: '发版', content: '0.9.16 发布了', state: 'done', seq: 2 });
  await consolidateWorkspace(ctx, store, { sessionId: 's1' }, {});
  assert.equal(cards(store, ws.id, 'e1')[0].status, 'in_review');
  seedTip(dataDir, ws.id, 'e1', { title: '发版', content: '0.9.17 再发一版', state: 'task', seq: 5 });
  await consolidateWorkspace(ctx, store, { sessionId: 's1' }, {});
  assert.equal(cards(store, ws.id, 'e1')[0].status, 'todo', '新任务把卡拉回待办');
});

await ok('殷鉴：任务撞上被否路径，判官一句话挂鉴注', async () => {
  const { dataDir, store, ws } = mk(seedMessages);
  appendMatter(dataDir, { workspaceId: ws.id, title: '旧事' });
  appendMatter(dataDir, { workspaceId: ws.id, title: '当下' });
  seedTip(dataDir, ws.id, 'e1', {
    title: '元编程修补', content: '不要打补丁式的元编程修补，方案已被否决',
    state: 'rule', seq: 2
  });
  seedTip(dataDir, ws.id, 'e2', {
    title: '补丁修补', content: '用打补丁式的元编程修补方案修这个缺口',
    state: 'task', seq: 4
  });
  const stub = stubFetch(['WARN: 元编程打补丁的方案之前被否决过，确认这次不同']);
  try {
    const out = await consolidateWorkspace(ctx, store, { sessionId: 's1' }, {});
    assert.ok(stub.calls() >= 1, '撞上了要调判官，实际 ' + stub.calls());
    assert.equal(out.precedents, 1);
    const card = cards(store, ws.id, 'e2')[0];
    assert.match(card.body, /鉴注/, '卡面要挂鉴注');
    assert.match(card.body, /被否决/);
  } finally { stub.restore(); }
});

await ok('殷鉴：判官说 CLEAR 就放行，没 key 也照收', async () => {
  const { dataDir, store, ws } = mk(seedMessages);
  appendMatter(dataDir, { workspaceId: ws.id, title: '旧事' });
  appendMatter(dataDir, { workspaceId: ws.id, title: '当下' });
  seedTip(dataDir, ws.id, 'e1', {
    title: '元编程修补', content: '不要打补丁式的元编程修补，方案已被否决',
    state: 'rule', seq: 2
  });
  seedTip(dataDir, ws.id, 'e2', {
    title: '补丁修补', content: '用打补丁式的元编程修补方案修这个缺口',
    state: 'task', seq: 4
  });
  const stub = stubFetch(['CLEAR: 这次是真需求，不是老坑']);
  try {
    const out = await consolidateWorkspace(ctx, store, { sessionId: 's1' }, {});
    assert.equal(out.precedents, 0, 'CLEAR 不挂注');
    const card = cards(store, ws.id, 'e2')[0];
    assert.ok(card);
    assert.ok(!/鉴注/.test(card.body));
  } finally { stub.restore(); }
});

await ok('空车间收不了：没目没贴士明说', async () => {
  const { store } = mk(seedMessages);
  await assert.rejects(
    () => consolidateWorkspace(ctx, store, { sessionId: 's1' }, {}),
    err => err.code === 'NO_TIPS'
  );
});

await ok('没贴士但目还在也能收：折叠照旧跑，不判 NO_TIPS', async () => {
  const { dataDir, store, ws } = mk(seedMessages);
  appendMatter(dataDir, { workspaceId: ws.id, title: '光杆目' });
  const out = await consolidateWorkspace(ctx, store, { sessionId: 's1' }, {});
  assert.equal(out.folded, 1);
  assert.equal(out.cards.issued, 0, '光杆目没料不发卡');
});

if (failures.length) {
  console.error(LF + failures.length + ' 项失败');
  process.exit(1);
}
console.log(LF + '全部通过：' + passed + ' 项');
