/**
 * 语料回放：mammoth-teacher 12 轮真实对话原文 → 自蒸馏路全流程。
 * 贴士/判词/签名由人（当时的判官）手填，机械管线全真跑——看内容对不对。
 * 运行：node test/replay.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../store.js';
import { normalizeKinds } from '../core.js';
import { parseTips, readTips } from '../lib/tips.js';
import { recordTurnBoundary, meetingsOfWorkspace } from '../lib/meetings.mjs';
import { appendWorkspace } from '../lib/workspaces.js';
import { readJudges } from '../lib/judges.mjs';
import {
  settleTips, emitMeetingCards, applyJudgment, pendingJudges,
  recallContext, boardView
} from '../index.js';

const WS = 'w-replay';
const SID = 'mammoth-teacher';
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'saibo-replay-'));
appendWorkspace(dataDir, { v: 1, id: WS, title: '回放间', sessions: [SID], state: 'draft', rev: 1 });
const store = new Store({ dataDir, kinds: normalizeKinds(null) }).load();

/** 每轮 = { seq, tips 文本, boundary, sign }——判词/签名是回放时人当判官填的。 */
const TURNS = [
  { seq: 99, boundary: { topic: '审查设计文档和代码' }, tips: `
NOTE | 用户让助手审查 saibo_kanban 的 DESIGN.md 并通读代码，找出代码与设计不符之处，再给出按设计实现的做法` },
  { seq: 145, boundary: {}, tips: `
NOTE | 用户定调：前版 harness 把设计意图都理解了但编排任务时出岔子，当前最核心工作是设计对齐和重构而不是修 bug，一切以设计为准
NOTE | 贴士被定位成书面奏折：编史时能用的进史书、不能用的删掉，原始聊天记录在磁盘里兜底不怕误删
NOTE | 设计演进回顾：因不知什么该进看板改修史思路，修史部分解决问题后仍缺该不该进看板的标准，用拐点暂代` },
  { seq: 149, boundary: {}, tips: `
RULE | 贴士不是奏折是丛目——原始语料才是奏折和历史事件，贴士是总结出的索引性产物，要把贴士改成丛目的功能
NOTE | 修史参照是全过程而非司马光一朝：修前朝史对应历史会话刷新，修当代史对应自动或手动收纳` },
  { seq: 153, boundary: {}, tips: `
NOTE | 用户质疑贴士挂到封闭事目表要不要调模型——相对史学家的优势是可以用索引和指针直接调数据
NOTE | 类比修正：改朝换代对应中心卡更换而非换年号；每5000条一次或手动收纳只是换年号级别
RULE | 收纳和刷新是同一功能的不同批量：刷新对所有对话，收纳对当前5000或当前工作区，处理思路一致只是参数不同` },
  { seq: 157, boundary: {}, tips: `
NOTE | 悬案：哪几条贴士算同一件事存疑——丛目是不是就是事件、用户和助手谁理解有误待辨` },
  { seq: 161, boundary: {}, tips: `
NOTE | 用户要求举例同一事目被多轮贴士反复指到，并问十年跨度的事在史书里是起点全讲还是逐年讲
RULE | 贴士逻辑不对就重构贴士逻辑，不迁就之前做法
NOTE | 编年体长编怎么存是关键问题，涉及调用和上下文成本` },
  { seq: 165, boundary: {}, tips: `
RULE | 看板是纪事本末体的产物不是编年体的产物
NOTE | 两悬案待答：开头怎么判断丛目、编年体的长编拿来做什么用` },
  { seq: 169, boundary: {}, tips: `
NOTE | 贴士颗粒度判断要参考修史：事目定太大等于没定，史学家怎么判断重启新目还是沿用旧目
NOTE | 长编存储问题关键：涉及调用和上下文成本，都是钱` },
  { seq: 173, boundary: {}, tips: `
RULE | 一事一卡用流转替代拐点：一件事一张看板卡、新增内容靠卡的流转（丰田式回收再发放），不再需要拐点；看板拆成可拆解任务时才用拐点切
NOTE | 长编销毁后索引存哪是漏洞：索引本身也占存储，否则还得重新调模型` },
  { seq: 177, boundary: { closed: true }, tips: `
DONE | 设计文档定稿更新：用户拍板更新吧，并规定该文档不进 git`,
    sign: { name: '对齐看板设计：贴士改丛目、一事一卡靠流转', status: 'done' } },
  { seq: 196, boundary: { topic: '实施两步走' }, tips: `
NOTE | 实施定两步走：第一步清理旧代码——AI 清理能力弱、不敢删会把代码拖得又臭又长；第二步做贴士，动手前还要再讨论` },
  { seq: 278, boundary: {}, tips: `
NOTE | 按新设计划线清理旧管线：凡是不在新管线上的整块拆，设计没提的旧特性不留` },
];

const tipsFile = () => readTips(dataDir).filter(t => t.workspaceId === WS);
const cardList = () => [...store.items.values()];
const showCard = c => `  卡 ${c.id} [${c.status}${c.archived ? '/盒' : ''}]「${c.title}」` +
  (c.source && c.source.prevCard ? ` ←链${c.source.prevCard}` : '') +
  (c.precedents && c.precedents.length ? ` ·鉴${c.precedents.length}` : '');

let turnN = 0;
for (const t of TURNS) {
  turnN += 1;
  const tips = parseTips(t.tips || '');
  const texts = settleTips(store, {
    workspaceId: WS, sessionId: SID,
    pair: { user: '…', assistant: '…', seqLo: t.seq, seqHi: t.seq }
  }, tips);
  const tipIds = tipsFile()
    .filter(x => x.source && x.source.seqLo === t.seq)
    .map(x => x.id);
  const segs = recordTurnBoundary(dataDir, {
    workspaceId: WS, seq: t.seq, boundary: t.boundary, tipIds,
    fallbackTopic: (texts[0] || '').slice(0, 60)
  });
  console.log(`\n=== 轮${turnN} seq${t.seq} | ${tips.length}贴` +
    (t.boundary.topic ? ` | 换题→${t.boundary.topic}` : '') +
    (t.boundary.closed ? ' | 散会' : '') +
    (segs.closed.length ? ` → 散会×${segs.closed.length}` : ''));
  await emitMeetingCards(store, WS, segs.closed, 'host');
  // 递签：案情挂上 → 人（回放判官）递回签名
  const pj = pendingJudges(store, WS);
  for (const [ref, e] of Object.entries(pj)) {
    if (!t.sign) { console.log(`  案情待签 ${ref}（贴${e.tipCount}条，前卡「${e.prevCardName || '无'}」，相关${(e.related || []).length}）`); continue; }
    console.log(`  案情 ${ref}：贴${e.tipCount}条 | 前卡「${e.prevCardName || '无'}」分${e.score} | related=${(e.related || []).map(r => r.id + '/' + r.status).join(',') || '无'}`);
    const r = applyJudgment(store, { cardRef: ref, ...t.sign });
    console.log(`  签名→ ${r.ok ? showCard(r.item) : 'ERR ' + r.error}`);
  }
}

// 尾闸：还在开着的会手动散掉——回放要看到第二章卡出来
const last = recordTurnBoundary(dataDir, { workspaceId: WS, seq: 300, boundary: { closed: true }, tipIds: [] });
if (last.closed.length) {
  console.log(`\n=== 尾闸：手动散尾会 → 散会×${last.closed.length}`);
  await emitMeetingCards(store, WS, last.closed, 'host');
  const pj = pendingJudges(store, WS);
  for (const [ref, e] of Object.entries(pj)) {
    console.log(`  案情 ${ref}：贴${e.tipCount}条 | 前卡「${e.prevCardName || '无'}」分${e.score} | related=${(e.related || []).map(r => r.id + '/' + r.status).join(',') || '无'}`);
    const r = applyJudgment(store, { cardRef: ref, name: '清理旧管线代码并按新设计重构', status: 'in_progress' });
    console.log(`  签名→ ${r.ok ? showCard(r.item) : 'ERR ' + r.error}`);
  }
}

console.log('\n\n========== 台账 ==========');
console.log(`贴士 ${tipsFile().length} 条：`);
for (const t of tipsFile()) console.log(`  [${t.state}] seq${t.source.seqLo} ${t.content}`);
console.log(`\n会 ${meetingsOfWorkspace(dataDir, WS).length} 场：`);
for (const m of meetingsOfWorkspace(dataDir, WS)) {
  console.log(`  ${m.id} [${m.state}] 「${m.topic}」贴${m.tipIds.length} seq${m.seqLo}~${m.seqHi || '…'}`);
}
console.log(`\n卡 ${cardList().length} 张：`);
for (const c of cardList()) console.log(showCard(c));

console.log('\n========== 板面 ==========');
const view = boardView(store, { sessionId: SID });
for (const lane of view.lanes) {
  console.log(`道 ${lane.id}「${lane.title}」(${lane.kind})`);
  for (const i of view.items.filter(x => x.lane === lane.id)) {
    console.log(`   [${i.status}] ${i.id} ${i.title}`);
  }
}
console.log(`doneRecent ${view.doneRecent.length} | stats ${JSON.stringify(view.stats)}`);

console.log('\n========== 回灌（此刻模型看到的板面注入） ==========');
const rc = recallContext(store, WS);
console.log('query:', rc.query ? rc.query.split('\n').map(s => s.slice(0, 50)).join(' / ') : '（无上轮贴）');
console.log('promoted:', rc.promoted || '无');
for (const l of rc.lines) console.log(' ', l);
