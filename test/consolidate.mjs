/**
 * 收纳自测：切包、归属、长编、拐点、事件落盘、销毁、草稿。
 * 运行：node test/consolidate.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../store.js';
import { normalizeKinds } from '../core.js';
import { consolidateWorkspace } from '../index.js';
import { appendTip, readTips, removeTips } from '../lib/tips.js';
import {
  appendConsolidation, buildAssignMaterial, buildSummaryMaterial, eventsToDraftEntries,
  firstParagraph, latestDraft, parseAssign, parseConsolidation, parseSummary, planAssignments,
  planPacks, readConsolidations
} from '../lib/consolidate.js';
import { appendEvent, mergeEvent, nextEventId, readEvents, timeStamp } from '../lib/events.js';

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

function tmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'saibo-' + prefix + '-'));
}

const weigh = text => Math.max(1, Math.ceil(String(text || '').length / 2));

// ---------- 切包 ----------

await ok('切包：按预算切，最后不足也成一包', () => {
  const tips = ['a'.repeat(10), 'b'.repeat(10), 'c'.repeat(10)].map((text, i) => ({ id: 't' + i, text }));
  const packs = planPacks(tips, 5, weigh);
  assert.equal(packs.length, 3);
  assert.equal(packs[0].tips.length, 1);
  const one = planPacks(tips, 100, weigh);
  assert.equal(one.length, 1);
  assert.equal(one[0].tips.length, 3);
  assert.deepEqual(planPacks([], 10, weigh), []);
  // 单条超过预算也要单独成包，不能丢
  const huge = planPacks([{ id: 'x', text: 'x'.repeat(100) }, { id: 'y', text: 'yy' }], 10, weigh);
  assert.equal(huge.length, 2);
  assert.equal(huge[0].tips[0].id, 'x');
});

// ---------- 归属表 ----------

await ok('归属表：三种写法都认', () => {
  const text = ['1 e3', '2 新：贴士池', '3 e1 新：收纳流程', '99 e1', '乱写'].join(LF);
  const map = parseAssign(text, 3);
  assert.equal(map.size, 3);
  assert.deepEqual(map.get(1), { id: 'e3', newTitle: '' });
  assert.deepEqual(map.get(2), { id: '', newTitle: '贴士池' });
  assert.deepEqual(map.get(3), { id: 'e1', newTitle: '收纳流程' });
  assert.equal(parseAssign('', 3).size, 0);
});

await ok('长编：新事件连续编号，同名只建一件，组内按时间排', () => {
  const tips = [
    { id: 'a', text: '第二件事先说', time: '2026-12-05T10:00:00.000Z' },
    { id: 'b', text: '先发生的', time: '2026-12-03T10:00:00.000Z' },
    { id: 'c', text: '另一件', time: '2026-12-04T10:00:00.000Z' },
  ];
  const assign = new Map([
    [1, { id: '', newTitle: '同一件' }],
    [2, { id: '', newTitle: '同一件' }],
    [3, { id: '', newTitle: '另一件' }],
  ]);
  const out = planAssignments(assign, tips, [], null);
  assert.equal(out.created.length, 2, '同名只建一件');
  assert.deepEqual(out.created.map(c => c.id), ['e1', 'e2']);
  const first = out.long.find(item => item.title === '同一件');
  assert.equal(first.tips.length, 2);
  assert.equal(first.tips[0].id, 'b', '组内先发生的在前');
  assert.equal(first.tips[1].id, 'a');
});

await ok('长编：已有事件照用，号从最大的往后发', () => {
  const existing = [{ id: 'e7', title: '老事件' }];
  const tips = [
    { id: 'a', text: '归老事件', time: '2026-12-05T10:00:00.000Z' },
    { id: 'b', text: '新的一件事', time: '2026-12-06T10:00:00.000Z' },
  ];
  const assign = new Map([
    [1, { id: 'e7', newTitle: '' }],
    [2, { id: '', newTitle: '新事' }],
  ]);
  const out = planAssignments(assign, tips, existing, null);
  assert.equal(out.created[0].id, 'e8');
  assert.equal(out.long.find(item => item.id === 'e7').tips.length, 1);
  assert.equal(nextEventId(existing), 'e8');
});

await ok('归属材料：给时间，不给摘要', () => {
  const material = buildAssignMaterial(
    [{ id: 'e1', title: '老事', summary: '这段摘要不该出现' }],
    [{ id: 't1', text: '一句话', time: '2026-12-05T10:00:00.000Z' }]
  );
  assert.ok(material.includes('e1 老事'));
  assert.ok(!material.includes('这段摘要不该出现'), '聚合这一步不需要摘要');
  assert.ok(/\d\d-\d\d \d\d:\d\d/.test(material), '贴士要带时间');
});

await ok('归属材料：带上中心卡（纲），归事才有边界', () => {
  const material = buildAssignMaterial(
    [],
    [{ id: 't1', text: '一句话', time: '2026-12-05T10:00:00.000Z' }],
    { what: '做一个看板插件', content: '面向 harness 社区，开源' }
  );
  assert.ok(material.includes('【这个工作区在做什么】'));
  assert.ok(material.includes('做一个看板插件'));
  assert.ok(material.includes('面向 harness 社区'));
  // 没给中心卡时不该凭空造一段
  const bare = buildAssignMaterial([], []);
  assert.ok(!bare.includes('【这个工作区在做什么】'));
});

// ---------- 拐点与摘要 ----------

await ok('拐点：带时间，无拐点的不硬凑', () => {
  const text = [
    '## e1',
    '摘要：现在走 A 这条路',
    '新拐点：',
    '- [12-05 10:00] 原来走 B，因为踩了坑改成 A',
    '## e2',
    '摘要：一直在走 C',
    '新拐点：无',
  ].join(LF);
  const map = parseSummary(text);
  assert.equal(map.get('e1').summary, '现在走 A 这条路');
  assert.equal(map.get('e1').turns.length, 1);
  assert.equal(map.get('e1').turns[0].when, '12-05 10:00');
  assert.ok(map.get('e1').turns[0].text.startsWith('原来走 B'));
  assert.equal(map.get('e2').turns.length, 0);
});

await ok('拐点材料：已有拐点原样摆出来，只让模型输出新增的', () => {
  const material = buildSummaryMaterial(
    [{ id: 'e1', title: '老事', summary: '现状', turns: [{ when: '12-01 09:00', text: '旧的拐点' }] }],
    [{ id: 'e1', title: '老事', tips: [{ when: '12-05 10:00', text: '新的材料' }] }]
  );
  assert.ok(material.includes('旧的拐点'));
  assert.ok(material.includes('新的材料'));
  assert.equal((material.match(/新的材料/g) || []).length, 1);
});

await ok('草稿：有拐点的才成条', () => {
  const entries = eventsToDraftEntries([
    { id: 'e1', title: '拐过弯的', summary: '现状一', turns: [{ when: '12-05 10:00', text: '拐点一' }] },
    { id: 'e2', title: '一直没变的', summary: '现状二', turns: [] },
  ]);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].title, '拐过弯的');
  assert.ok(entries[0].detail.includes('拐点一'));
  assert.ok(entries[0].detail.includes('12-05 10:00'));
});

// ---------- 事件台账 ----------

await ok('事件：取最后一条版本，按建立序排', () => {
  const dir = tmp('events');
  appendEvent(dir, { workspaceId: 'w1', id: 'e1', order: 1, title: '第一件', summary: '初版', turns: [], rev: 1 });
  appendEvent(dir, { workspaceId: 'w1', id: 'e1', order: 1, title: '第一件', summary: '改过', turns: [], rev: 2 });
  appendEvent(dir, { workspaceId: 'w1', id: 'e2', order: 2, title: '第二件', summary: '另一件', turns: [], rev: 1 });
  appendEvent(dir, { workspaceId: 'w2', id: 'e1', order: 1, title: '别人的', summary: '', turns: [], rev: 1 });
  const mine = readEvents(dir, 'w1');
  assert.equal(mine.length, 2);
  assert.equal(mine[0].summary, '改过', '同一 id 取最新版本');
  assert.equal(mine[1].id, 'e2');
  assert.equal(readEvents(dir, 'w2').length, 1);
  assert.deepEqual(readEvents(dir, 'w9'), []);
});

await ok('事件：接拐点，旧的按原样留着', () => {
  const current = { id: 'e1', order: 1, title: '老事', summary: '旧摘要', turns: [{ when: '12-01 09:00', text: '拐点一' }], rev: 3 };
  const merged = mergeEvent(current, {
    id: 'e1',
    summary: '新摘要',
    turns: [
      { when: '12-01 09:00', text: '拐点一' },
      { when: '12-05 10:00', text: '拐点二' },
    ],
  });
  assert.equal(merged.turns.length, 2, '同一条不重复接');
  assert.equal(merged.turns[0].text, '拐点一');
  assert.equal(merged.summary, '新摘要');
  assert.equal(merged.rev, 4);
  assert.equal(merged.order, 1, '身份不变');
});

await ok('断代：换朝之后只读当前这一代，旧朝不串过来', () => {
  const dir = tmp('epoch');
  appendEvent(dir, { workspaceId: 'w1', epoch: 1, id: 'e1', order: 1, title: '旧朝第一件', summary: '旧', turns: [], rev: 1 });
  appendEvent(dir, { workspaceId: 'w1', epoch: 2, id: 'e1', order: 1, title: '新朝第一件', summary: '新', turns: [], rev: 1 });
  appendEvent(dir, { workspaceId: 'w1', epoch: 2, id: 'e2', order: 2, title: '新朝第二件', summary: '新二', turns: [], rev: 1 });

  const current = readEvents(dir, 'w1', { epoch: 2 });
  assert.equal(current.length, 2, '只读新朝');
  assert.deepEqual(current.map(e => e.title), ['新朝第一件', '新朝第二件']);

  const old = readEvents(dir, 'w1', { epoch: 1 });
  assert.equal(old.length, 1);
  assert.equal(old[0].title, '旧朝第一件');

  const all = readEvents(dir, 'w1');
  assert.equal(all.length, 3, '两代同名 id 不能被当成同一条');
});

await ok('时间戳：ISO 转 MM-DD HH:MM，坏的给空', () => {
  assert.match(timeStamp('2026-12-05T10:00:00.000Z'), /^\d\d-\d\d \d\d:\d\d$/);
  assert.equal(timeStamp(''), '');
  assert.equal(timeStamp('不是时间'), '');
});

// ---------- 销毁 ----------

await ok('销毁：只删点名的，剩下的不动', () => {
  const dir = tmp('remove');
  appendTip(dir, { id: 't1', text: '第一条', workspaceId: 'w1' });
  appendTip(dir, { id: 't2', text: '第二条', workspaceId: 'w1' });
  appendTip(dir, { id: 't3', text: '第三条', workspaceId: 'w2' });
  const killed = removeTips(dir, ['t1', 't3']);
  assert.equal(killed, 2);
  const left = readTips(dir);
  assert.equal(left.length, 1);
  assert.equal(left[0].id, 't2');
  assert.equal(removeTips(dir, []), 0);
  assert.equal(removeTips(dir, ['没有这条']), 0);
});

// ---------- 端到端 ----------

function stubSequence(replies) {
  const original = globalThis.fetch;
  let index = 0;
  globalThis.fetch = async () => {
    const reply = replies[Math.min(index, replies.length - 1)];
    index += 1;
    return {
      ok: true, status: 200,
      text: async () => JSON.stringify({
        choices: [{ message: { content: reply }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 5 }
      })
    };
  };
  return { restore: () => { globalThis.fetch = original; }, calls: () => index };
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

const ASSIGN_REPLY = ['1 新：贴士池与归属', '2 新：收纳流程', '3 新：贴士池与归属'].join(LF);
const SUMMARY_REPLY = [
  '## e1',
  '摘要：贴士归属草稿，草稿归属对话',
  '新拐点：',
  '- [12-05 10:00] 原来贴士无主，后来改成归属草稿——因为要能按对话收口',
  '## e2',
  '摘要：收纳只出草案，人确认才入看板',
  '新拐点：无',
].join(LF);

await ok('端到端：事件落盘、有拐点的成草案、贴士销毁、看板库不动', async () => {
  const dir = tmp('e2e');
  const store = new Store({ dataDir: dir, kinds: normalizeKinds(['task', 'decision', 'pitfall', 'design']) }).load();
  const ctx = fakeCtx();
  const { workspaceView } = await import('../index.js');
  const view = workspaceView(ctx, store, new Map(), { sessionId: 's1' }, {});
  const wsId = view.focus.id;
  appendTip(dir, { text: '贴士要归属草稿', workspaceId: wsId, time: '2026-12-05T02:00:00.000Z', source: { sessionId: 's1' } });
  appendTip(dir, { text: '收纳只出草案', workspaceId: wsId, time: '2026-12-05T02:01:00.000Z', source: { sessionId: 's1' } });
  appendTip(dir, { text: '贴士池先记后收', workspaceId: wsId, time: '2026-12-05T02:02:00.000Z', source: { sessionId: 's1' } });
  const boardBefore = store.items.size;

  const stub = stubSequence([ASSIGN_REPLY, SUMMARY_REPLY]);
  try {
    const out = await consolidateWorkspace(ctx, store, { sessionId: 's1' }, {});
    assert.ok(out.ok);
    assert.equal(out.packs.length, 1, '三条贴士一包就够');
    assert.equal(out.packs[0].assigned, 3, '一条都不能漏');
    assert.equal(out.events, 2, '两件事');

    const events = readEvents(dir, wsId);
    assert.equal(events.length, 2);
    const first = events.find(event => event.id === 'e1');
    assert.equal(first.turns.length, 1);
    assert.equal(first.turns[0].when, '12-05 10:00');
    assert.ok(first.summary.includes('归属草稿'));

    assert.equal(out.entries, 1, '只有拐过弯的那件事成草案');
    const draft = latestDraft(dir, wsId);
    assert.ok(draft);
    assert.equal(draft.entries[0].title, '贴士池与归属');

    assert.equal(readTips(dir).length, 0, '收完这一包的贴士要销毁');
    assert.equal(out.removed, 3);
    assert.equal(store.items.size, boardBefore, '看板库不能被动');
    assert.equal(stub.calls(), 2, '一包两次调用：聚合 + 总结');
  } finally {
    stub.restore();
  }
});

await ok('端到端：模型没回话时，贴士一条都不删', async () => {
  const dir = tmp('e2e-fail');
  const store = new Store({ dataDir: dir, kinds: normalizeKinds(['task']) }).load();
  const ctx = fakeCtx();
  const { workspaceView } = await import('../index.js');
  const view = workspaceView(ctx, store, new Map(), { sessionId: 's2' }, {});
  appendTip(dir, { text: '留着的贴士', workspaceId: view.focus.id, time: '2026-12-05T02:00:00.000Z', source: { sessionId: 's2' } });
  const stub = stubSequence(['']);
  try {
    await assert.rejects(() => consolidateWorkspace(ctx, store, { sessionId: 's2' }, {}));
    assert.equal(readTips(dir).length, 1, '失败时不能销毁');
    assert.deepEqual(readEvents(dir, view.focus.id), []);
  } finally {
    stub.restore();
  }
});

await ok('没有贴士时不硬跑模型', async () => {
  const dir = tmp('empty');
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

// ---------- 老格式还得能读 ----------

await ok('老草稿格式照样解析，第一段照样截断', () => {
  const sample = ['## 做贴士池', '', '贴士要归属草稿。', '', '详细补充：', '- append-only', '状态：进行中'].join(LF);
  const entries = parseConsolidation(sample);
  assert.equal(entries.length, 1);
  assert.ok(!entries[0].summary.includes('append-only'));
  assert.equal(entries[0].status, 'in_progress');
  assert.equal(firstParagraph('第一段' + LF + LF + '第二段'), '第一段');
  const dir = tmp('draft');
  const one = appendConsolidation(dir, { workspaceId: 'w1', sessionId: 's1', entries: [{ title: 'A' }] });
  const two = appendConsolidation(dir, { workspaceId: 'w1', sessionId: 's1', entries: [{ title: 'B' }] });
  assert.equal(readConsolidations(dir).length, 2);
  assert.equal(latestDraft(dir, 'w1').id, two.id);
  assert.ok(one.id !== two.id);
});

if (failures.length) {
  console.error(LF + failures.length + ' 项失败');
  for (const failure of failures) console.error('  ' + failure.name + ': ' + (failure.error && failure.error.stack || failure.error));
  process.exit(1);
}
console.log(LF + '全部通过：' + passed + ' 项');
