/**
 * 语料回放：hail-chauffeur 会话 seq28~2150 共 26 轮真实原文。
 * 自蒸馏路：贴士/判词/签名由人（当判官）逐轮填，机械管线全真跑。
 * 看点：任务多切换的会界、重跑指令的链撞、排队降级、回灌注入。
 * 运行：node test/replay-hail.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../store.js';
import { normalizeKinds } from '../core.js';
import { parseTips, readTips } from '../lib/tips.js';
import { recordTurnBoundary, meetingsOfWorkspace } from '../lib/meetings.mjs';
import { appendWorkspace } from '../lib/workspaces.js';
import {
  settleTips, emitMeetingCards, applyJudgment, pendingJudges,
  recallContext, boardView
} from '../index.js';

const WS = 'w-hail';
const SID = 'hail-chauffeur';
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'saibo-hail-'));
appendWorkspace(dataDir, { v: 1, id: WS, title: '健身房系统改造', sessions: [SID], state: 'draft', rev: 1 });
const store = new Store({ dataDir, kinds: normalizeKinds(null) }).load();

const TURNS = [
  { seq: 28, boundary: { topic: '三项界面改造' }, tips: `
TASK | 隐藏退出登录入口
TASK | 行事历时间选择器改成小时加分钟双列滚轮
TASK | 销售私教课时表单加有效期字段并允许修改
DONE | 三项改造实施完成并构建部署` },
  { seq: 326, boundary: {}, tips: `NONE` },
  { seq: 379, boundary: {}, tips: `NONE` },
  { seq: 399, boundary: { topic: '调查快照回滚与约课架构' }, tips: `
NOTE | 调查任务：工作流快照执行时步骤失败会不会回滚
NOTE | 调查任务：现有架构能不能承载约课的座位号和容量，不新加表` },
  { seq: 512, boundary: { topic: '约课与快照改造' }, tips: `
TASK | 约课接入库存账本
TASK | 报名和取消报名做成原子快照
TASK | 手机号变更做成快照
DONE | 约课与快照改造完成，构建部署并在浏览器自验` },
  { seq: 678, boundary: {}, tips: `NONE` },
  // seq687/953/1036 = 前三个指令的重跑轮——同一批活再来一遍
  { seq: 687, boundary: { topic: '三项界面改造' }, tips: `
TASK | 隐藏退出登录入口（重跑）
TASK | 行事历时间选择器改双列滚轮（重跑）
TASK | 私教课时表单加有效期字段（重跑）
DONE | 三项改造重跑完成` },
  { seq: 905, boundary: {}, tips: `NONE` },
  { seq: 953, boundary: { topic: '调查快照回滚与约课架构' }, tips: `
NOTE | 调查任务（重跑）：快照步骤失败回滚行为、约课座位号与容量的架构承载` },
  { seq: 1036, boundary: { topic: '约课与快照改造' }, tips: `
DONE | 约课库存账本、报名取消原子快照、手机号变更快照（重跑）完成并自验` },
  { seq: 1161, boundary: {}, tips: `NONE` },
  { seq: 1163, boundary: {}, tips: `NONE` },
  { seq: 1164, boundary: {}, tips: `NONE` },
  { seq: 1313, boundary: {}, tips: `NONE` },
  { seq: 1428, boundary: {}, tips: `NONE` },
  { seq: 1684, boundary: {}, tips: `NONE` },
  { seq: 1715, boundary: { topic: '页面问题排查' }, tips: `
NOTE | 用户反馈：手机号变更错误地出现在行事历新建下拉里
NOTE | 用户反馈：售卡页面看不到有效期字段` },
  { seq: 1812, boundary: {}, tips: `
NOTE | 生产环境复查：售卡页面仍无有效期字段、新增商品页面文案还是旧的` },
  { seq: 1904, boundary: {}, tips: `
NOTE | 调查任务：场景和权限怎么配置才能让手机号变更不进行事历新建
NOTE | 调查任务：规格为什么删不掉` },
  { seq: 1932, boundary: { topic: '售卡文案与规格删除' }, tips: `
TASK | 商城「售卡」文案改成「售/出售」
TASK | 规格加删除功能：有订单的只能下架不能删，没订单的级联删除关联数据
DONE | 文案修改与规格删除功能完成` },
  { seq: 1939, boundary: {}, tips: `NONE` },
  { seq: 1940, boundary: {}, tips: `NONE` },
  { seq: 2101, boundary: { topic: '权益扣减调查' }, tips: `
NOTE | 调查任务：权益扣减的统一入口现在是什么状态
NOTE | 调查任务：新增商品页面的文案现状，为什么看起来还是旧文案` },
  { seq: 2142, boundary: { topic: '权益扣减实施' }, tips: `
TASK | 建统一的权益扣减入口快照
TASK | 定时扣天数改成调统一入口
TASK | 签课扣节数接入统一入口
DONE | 基础权益扣减三件事完成` },
  { seq: 2146, boundary: { topic: '手机号变更下拉残留修复' }, tips: `
TASK | 修复行事历新建下拉里仍出现「手机号变更」的问题，不调查直接改
DONE | 手机号变更从行事历下拉移除` },
  { seq: 2150, boundary: { topic: '权益扣减实施' }, tips: `
DONE | 权益扣减统一入口三件事（重跑）完成` },
];

// 判官：按会议 seqLo 签名（案情一出即签，不积压）
const SIGNS = {
  28:   { name: '给健身房系统做三处界面改动：藏退出登录、时间选择器改双列滚轮、课时表单加有效期', status: 'done' },
  399:  { name: '查清快照失败会不会回滚、约课的座位和容量现有架构能不能装下', status: 'done' },
  512:  { name: '给约课接库存账本，报名、取消、改手机号都做成快照', status: 'done' },
  687:  { name: '重跑三处界面改动', status: 'done' },
  953:  { name: '重查快照回滚和约课架构', status: 'done' },
  1036: { name: '重跑约课库存账本和快照改造', status: 'done' },
  1715: { name: '查清用户反馈的几处页面毛病：手机号变更乱出现、售卡页看不到有效期', status: 'done' },
  1932: { name: '改商城文案、给商品规格加删除功能', status: 'in_progress' },
  2101: { name: '查清权益扣减入口现状和新商品页文案为什么还是旧的', status: 'done' },
  2142: { name: '把会员权益扣减统一到一个入口', status: 'in_progress' },
  2146: { name: '把手机号变更从行事历新建下拉里拿掉', status: 'done' },
  2150: { name: '重跑权益扣减统一入口', status: 'todo' },
};

const tipsFile = () => readTips(dataDir).filter(t => t.workspaceId === WS);
const showCard = c => `  卡 ${c.id} [${c.status}${c.archived ? '/盒' : ''}]「${c.title}」` +
  (c.source && c.source.prevCard ? ` ←${c.source.prevCard}` : '') +
  (c.precedents && c.precedents.length ? ` ·鉴${c.precedents.length}` : '');

let n = 0;
for (const t of TURNS) {
  n += 1;
  const tips = parseTips(t.tips || '');
  const texts = settleTips(store, {
    workspaceId: WS, sessionId: SID,
    pair: { user: '…', assistant: '…', seqLo: t.seq, seqHi: t.seq }
  }, tips);
  const tipIds = tipsFile().filter(x => x.source && x.source.seqLo === t.seq).map(x => x.id);
  const segs = recordTurnBoundary(dataDir, {
    workspaceId: WS, seq: t.seq, boundary: t.boundary, tipIds,
    fallbackTopic: (texts[0] || '').slice(0, 60)
  });
  const mark = t.boundary.topic ? ` 换题「${t.boundary.topic}」` : '';
  const closed = segs.closed.length ? ` 散${segs.closed.length}会` : '';
  console.log(`轮${n} seq${t.seq} ${tips.length}贴${mark}${closed}`);
  await emitMeetingCards(store, WS, segs.closed, 'host');
  const pj = pendingJudges(store, WS);
  for (const [ref, e] of Object.entries(pj)) {
    const mt = meetingsOfWorkspace(dataDir, WS).find(m => m.id === e.meetingId);
    const sign = mt && SIGNS[mt.seqLo];
    console.log(`   案情 ${ref}「${mt ? mt.topic : '?'}」：贴${e.tipCount} 前卡「${e.prevCardName || '无'}」分${Number(e.score || 0).toFixed(2)} related=${(e.related || []).map(r => r.id + '/' + r.status).join(',') || '无'}`);
    if (!sign) { console.log('   判官缺签名，挂起'); continue; }
    const r = applyJudgment(store, { cardRef: ref, ...sign });
    console.log(`   签名→ ${r.ok ? showCard(r.item) : 'ERR ' + r.error}`);
  }
}

const last = recordTurnBoundary(dataDir, { workspaceId: WS, seq: 5000, boundary: { closed: true }, tipIds: [] });
if (last.closed.length) {
  console.log(`尾闸散会×${last.closed.length}`);
  await emitMeetingCards(store, WS, last.closed, 'host');
  const pj = pendingJudges(store, WS);
  for (const [ref, e] of Object.entries(pj)) {
    const mt = meetingsOfWorkspace(dataDir, WS).find(m => m.id === e.meetingId);
    const sign = mt && SIGNS[mt.seqLo];
    console.log(`   案情 ${ref}「${mt ? mt.topic : '?'}」：贴${e.tipCount} 前卡「${e.prevCardName || '无'}」分${Number(e.score || 0).toFixed(2)} related=${(e.related || []).map(r => r.id + '/' + r.status).join(',') || '无'}`);
    if (!sign) { console.log('   判官缺签名，挂起'); continue; }
    const r = applyJudgment(store, { cardRef: ref, ...sign });
    console.log(`   签名→ ${r.ok ? showCard(r.item) : 'ERR ' + r.error}`);
  }
}

console.log('\n========== 会 ==========');
for (const m of meetingsOfWorkspace(dataDir, WS)) {
  console.log(`  ${m.id} [${m.state}]「${m.topic}」贴${m.tipIds.length} seq${m.seqLo}~${m.seqHi || '…'}`);
}
console.log('\n========== 卡 ==========');
for (const c of [...store.items.values()]) console.log(showCard(c));

console.log('\n========== 板面 ==========');
const view = boardView(store, { sessionId: SID });
for (const lane of view.lanes) {
  console.log(`道「${lane.title}」(${lane.kind})`);
  for (const i of view.items.filter(x => x.lane === lane.id)) console.log(`   [${i.status}] ${i.id} ${i.title}`);
}
console.log(`doneRecent ${view.doneRecent.length} stats ${JSON.stringify(view.stats)}`);

console.log('\n========== 回灌 ==========');
const rc = recallContext(store, WS);
console.log('query:', rc.query.split('\n')[0].slice(0, 60) || '（空）');
console.log('promoted:', rc.promoted || '无');
for (const l of rc.lines) console.log(' ', l);
