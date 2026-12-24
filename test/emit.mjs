/**
 * 成卡链自测：会散 → 贴束 → 撞库机械放指针 → 案情递签 → 落卡。
 * 覆盖：host 案情 → 签名落卡（prevCard=null 开新链）；同题续会 → 撞中接链尾；
 * 无关会 → 不撞开新链；api 路（judge=function）当场签；幂等（同会不重复出卡）。
 * 运行：node test/emit.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../store.js';
import { normalizeKinds } from '../core.js';
import { appendTip } from '../lib/tips.js';
import { recordTurnBoundary } from '../lib/meetings.mjs';
import { readJudges } from '../lib/judges.mjs';
import { emitMeetingCards, applyJudgment } from '../index.js';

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

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'saibo-kanban-emit-'));
const WS = 'w-test';

function newStore(dir) {
  return new Store({ dataDir: dir, kinds: normalizeKinds(null) }).load();
}

function tip(dir, content, state = 'note') {
  return appendTip(dir, { content, state, workspaceId: WS, time: new Date().toISOString() });
}

/** 开一场会、塞贴、散会，返回散了的会。 */
function meeting(dir, seq0, tipIds, topic, closeSeq) {
  recordTurnBoundary(dir, {
    workspaceId: WS, seq: seq0, boundary: { topic }, tipIds, fallbackTopic: topic
  });
  return recordTurnBoundary(dir, {
    workspaceId: WS, seq: closeSeq, boundary: { closed: true }, tipIds: []
  }).closed;
}

await ok('会散→host 案情：零贴不出卡、案情带贴束+无指针', async () => {
  const dir = tmp();
  const store = newStore(dir);
  // 零贴的会：开了就散——不出案情
  const empty = recordTurnBoundary(dir, {
    workspaceId: WS, seq: 1, boundary: { topic: '闲聊' }, tipIds: []
  });
  recordTurnBoundary(dir, { workspaceId: WS, seq: 2, boundary: { closed: true }, tipIds: [] });
  await emitMeetingCards(store, WS, [{ ...empty.current, tipIds: [], state: 'closed' }].filter(m => m.id), 'host');
  assert.equal(Object.keys(readJudges(dir)).length, 0, '零贴的会不该有案情');

  const t1 = tip(dir, '定了多卡会员扫中哪条权益扣哪条，一天最多扣一次，只看权益不看订单');
  const t2 = tip(dir, '门禁系统对接考勤的字段确认了，下周出联调环境', 'task');
  const closed = meeting(dir, 10, [t1.id, t2.id], '门禁扣减', 12);
  assert.equal(closed.length, 1);
  await emitMeetingCards(store, WS, closed, 'host');
  const judges = readJudges(dir);
  const ref = Object.keys(judges).find(k => judges[k].meetingId === closed[0].id);
  assert.ok(ref, '案情该挂上');
  assert.equal(judges[ref].prevCard, null, '第一张卡没前驱');
  assert.ok(judges[ref].bundle.includes('门禁'), '案情该带贴束');
  assert.equal([...store.items.values()].length, 0, '没签的卡不上板');
});

await ok('签名落卡：卡带 source.prevCard，同题续会撞中接链尾', async () => {
  const dir = tmp();
  const store = newStore(dir);
  const t1 = tip(dir, '定了多卡会员扫中哪条权益扣哪条，一天最多扣一次');
  const c1 = meeting(dir, 10, [t1.id], '门禁扣减', 12);
  await emitMeetingCards(store, WS, c1, 'host');
  const ref1 = WS + '/' + c1[0].id;
  const r1 = applyJudgment(store, { cardRef: ref1, name: '门禁扣减按权益一天一次', status: 'todo' });
  assert.ok(r1.ok, '签名该成功');
  const card1 = [...store.items.values()][0];
  assert.equal(card1.title, '门禁扣减按权益一天一次');
  assert.equal(card1.source.meetingId, c1[0].id);
  assert.equal(card1.source.prevCard, null);
  assert.equal(Object.keys(readJudges(dir)).length, 0, '签完案情清档');

  // 同题续会：内容像 → 撞中 card1 → 指针机械接链尾
  const t2 = tip(dir, '门禁扣减的迁移方案定了：11-6号之后所有门禁数据按新逻辑一天不重复扣做整体迁移');
  const c2 = meeting(dir, 20, [t2.id], '门禁扣减迁移', 22);
  await emitMeetingCards(store, WS, c2, 'host');
  const judges = readJudges(dir);
  const ref2 = Object.keys(judges).find(k => judges[k].meetingId === c2[0].id);
  assert.ok(ref2, '续会案情该挂上');
  assert.equal(judges[ref2].prevCard, card1.id, '指针该机械指到前卡');
  assert.equal(judges[ref2].prevCardName, '门禁扣减按权益一天一次');
  const r2 = applyJudgment(store, { cardRef: ref2, name: '门禁扣减迁移方案', status: 'in_progress' });
  assert.ok(r2.ok);
  const card2 = [...store.items.values()].find(i => i.source.meetingId === c2[0].id);
  assert.equal(card2.source.prevCard, card1.id, '链指针落账');
});

await ok('无关会不撞：开新链', async () => {
  const dir = tmp();
  const store = newStore(dir);
  const t1 = tip(dir, '定了多卡会员扫中哪条权益扣哪条，一天最多扣一次');
  const c1 = meeting(dir, 10, [t1.id], '门禁扣减', 12);
  await emitMeetingCards(store, WS, c1, 'host');
  applyJudgment(store, { cardRef: WS + '/' + c1[0].id, name: '门禁扣减', status: 'todo' });

  const t2 = tip(dir, '马来西亚跨境选品定了家纺加晾衣架的组合拳，先保证过审');
  const c2 = meeting(dir, 20, [t2.id], '跨境选品', 22);
  await emitMeetingCards(store, WS, c2, 'host');
  const judges = readJudges(dir);
  const ref2 = Object.keys(judges).find(k => judges[k].meetingId === c2[0].id);
  assert.equal(judges[ref2].prevCard, null, '无关的会不该有指针');
});

await ok('api 路当场签：judge=function 直接落卡不进案情', async () => {
  const dir = tmp();
  const store = newStore(dir);
  const t1 = tip(dir, '报表导出功能验收通过，明天上线');
  const c1 = meeting(dir, 10, [t1.id], '报表上线', 12);
  const judge = async ({ system, user }) => {
    assert.ok(system.includes('NAME'), '签名提示词要在');
    assert.ok(user.includes('PREV CARD: none'));
    assert.ok(user.includes('报表导出'), '案情该带贴束');
    return { text: 'NAME: 报表导出上线\nSTATUS: in_review' };
  };
  await emitMeetingCards(store, WS, c1, judge);
  assert.equal(Object.keys(readJudges(dir)).length, 0, '签上了不该挂案情');
  const card = [...store.items.values()][0];
  assert.equal(card.title, '报表导出上线');
  assert.equal(card.status, 'in_review');
});

await ok('幂等+done 回盒：同会重放不重复出卡；签 done 当场归档', async () => {
  const dir = tmp();
  const store = newStore(dir);
  const t1 = tip(dir, '清理脚本删完了代码已提交');
  const c1 = meeting(dir, 10, [t1.id], '清理提交', 12);
  await emitMeetingCards(store, WS, c1, async () => ({ text: 'NAME: 清理脚本提交\nSTATUS: done' }));
  const card = [...store.items.values()][0];
  assert.equal(card.archived, true, 'done 卡该回盒');
  // 同会再 emit 一遍——已出过卡的会跳过
  await emitMeetingCards(store, WS, c1, 'host');
  assert.equal([...store.items.values()].length, 1);
  assert.equal(Object.keys(readJudges(dir)).length, 0);
});

console.log(`\n${passed} 过 ${failures.length} 挂`);
if (failures.length) process.exit(1);
