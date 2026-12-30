/**
 * 两两打分：回放台账里每个 closed 会的案情文本，对当时已存在的每张卡
 * 逐一算 BM25 分——看正确对与错误对的分值分布，判阈值可行性。
 * 运行：node test/pairwise.mjs
 */
import fs from 'node:fs';
import { CardIndex, VOTE_FLOOR } from '../lib/collide.mjs';

const DIR = 'C:/Users/a/AppData/Local/Temp/saibo-hail-real';
const read = f => fs.readFileSync(`${DIR}/${f}`, 'utf8').trim().split('\n').map(JSON.parse);

// 终态卡（按出生序）
const cards = [];
const seen = new Map();
for (const r of read('records.jsonl')) if (r.item) seen.set(r.id, r.item);
for (const c of seen.values()) cards.push(c);
const cardMeet = new Map(cards.map(c => [c.id, c.source && c.source.meetingId]));

// 会：open/close + tipIds；贴：id→content
const tips = new Map(read('tips.jsonl').map(t => [t.id, t]));
const meetings = new Map();
for (const ev of read('meetings.jsonl')) {
  if (ev.type === 'open') meetings.set(ev.id, { id: ev.id, topic: ev.topic, seqLo: ev.seq, tipIds: [] });
  else if (ev.type === 'tip' && meetings.has(ev.meetingId)) meetings.get(ev.meetingId).tipIds.push(ev.tipId);
}
const order = [...meetings.values()];

// 判官标的"真前驱"（语义认定）：会序→该续的卡id；null=该独立
const C = i => cards[i].id;
const TRUTH = new Map([
  [2, C(1)],  // m3 约课改造 续 m2 调查卡（调查问过约课架构承载）
  [3, C(0)],  // m4 界面重跑 续 m1 界面改动
  [4, C(1)],  // m5 调查重查 续 m2 调查
  [5, C(2)],  // m6 约课重跑 续 m3 约课
  [6, C(5)],  // m7 页面排查——手机号变更bug源于m6的活
  [7, C(6)],  // m8 售卡文案/规格删除 续 m7 排查（排查问过规格删不掉）
  [8, null],  // m9 权益调查——新事
  [9, C(8)],  // m10 权益实施 续 m9 调查
  [10, C(6)], // m11 手机号修复 续 m7 排查（bug就是排查里报的）
]);

const idx = new CardIndex();
for (const c of cards) idx.add(c.id, c.title + '\n' + (c.body || ''));

const short = id => 'C' + cards.findIndex(c => c.id === id);
console.log('会序  会题                        | 撞分（卡:分）降序  ▲实际接 ★判官认为该接');
for (const [mi, m] of order.entries()) {
  const born = cards.filter(c => {
    const cm = order.findIndex(o => o.id === cardMeet.get(c.id));
    return cm >= 0 && cm < mi;
  });
  if (!born.length) continue;
  const bundle = m.topic + '\n' + m.tipIds.map(id => (tips.get(id) || {}).content || '').join('\n');
  const hits = idx.query(bundle, { limit: 20, threshold: 0 })
    .filter(h => born.some(c => c.id === h.cardId));
  const actual = cards.find(c => cardMeet.get(c.id) === m.id);
  const actPrev = actual && actual.source && actual.source.prevCard;
  const truth = TRUTH.get(mi);
  const cells = hits.slice(0, 6).map(h => {
    const mark = (h.cardId === actPrev ? '▲' : '') + (h.cardId === truth ? '★' : '');
    return `${short(h.cardId)}${mark}:${h.score.toFixed(1)}`;
  }).join(' ');
  console.log(`m${mi + 1}\t${m.topic.padEnd(12)}\t| ${cells}${truth === null ? '（判官：该独立）' : ''}`);
}
console.log('\n卡名册：');
cards.forEach((c, i) => console.log(`  C${i} [${c.status}] ${c.title.slice(0, 40)}`));
console.log(`\n计票地板 VOTE_FLOOR=${VOTE_FLOOR}`);
