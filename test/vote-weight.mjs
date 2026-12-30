/**
 * 加权票实验：同一票箱四种权制——
 *   n   同票同权
 *   Σs  票权=撞分
 *   Σs² 票权=分²（强票压弱票，股权制）
 *   ≥2  质量地板：低于2分的命中不记票
 * 运行：node test/vote-weight.mjs
 */
import fs from 'node:fs';
import { CardIndex } from '../lib/collide.mjs';

const DIR = 'C:/Users/a/AppData/Local/Temp/saibo-hail-real';
const read = f => fs.readFileSync(`${DIR}/${f}`, 'utf8').trim().split('\n').map(JSON.parse);

const seen = new Map();
for (const r of read('records.jsonl')) if (r.item) seen.set(r.id, r.item);
const cards = [...seen.values()];
const cardMeet = new Map(cards.map(c => [c.id, c.source && c.source.meetingId]));
const cardIdx = new Map(cards.map((c, i) => [c.id, i]));
const tips = new Map(read('tips.jsonl').map(t => [t.id, t]));
const meetings = new Map();
for (const ev of read('meetings.jsonl')) {
  if (ev.type === 'open') meetings.set(ev.id, { id: ev.id, topic: ev.topic, seqLo: ev.seq, tipIds: [] });
  else if (ev.type === 'tip' && meetings.has(ev.meetingId)) meetings.get(ev.meetingId).tipIds.push(ev.tipId);
}
const order = [...meetings.values()];

const C = i => cards[i].id;
const TRUTH = new Map([
  [2, C(1)], [3, C(0)], [4, C(1)], [5, C(2)], [6, C(5)],
  [7, C(6)], [8, null], [9, C(8)], [10, C(6)],
]);
const idx = new CardIndex();
for (const c of cards) idx.add(c.id, c.title + '\n' + (c.body || ''));

for (const [mi, m] of order.entries()) {
  const born = new Set(cards.filter(c => order.findIndex(o => o.id === cardMeet.get(c.id)) >= 0
    && order.findIndex(o => o.id === cardMeet.get(c.id)) < mi).map(c => c.id));
  if (!born.size) continue;
  const hits = new Map();  // cardId -> [scores]
  for (const tid of m.tipIds) {
    const t = tips.get(tid);
    if (!t) continue;
    for (const h of idx.query(t.content || '', { limit: 8, threshold: 0.5 })) {
      if (!born.has(h.cardId)) continue;
      (hits.get(h.cardId) || hits.set(h.cardId, []).get(h.cardId)).push(h.score);
    }
  }
  const truth = TRUTH.get(mi);
  const row = (label, scoreFn) => {
    const top = [...hits.entries()].map(([id, ss]) => [id, scoreFn(ss), ss.length])
      .sort((a, b) => b[1] - a[1])[0];
    if (!top) return `${label}: 无票`;
    const ok = top[0] === truth ? '✓' : (truth === null ? '✗(该独立)' : '✗');
    return `${label}: C${cardIdx.get(top[0])}${top[0] === truth ? '★' : ''} ${top[1].toFixed(1)}(${top[2]}票) ${ok}`;
  };
  console.log(`m${mi + 1} ${m.topic.slice(0, 8).padEnd(8)} | `
    + row('n  ', ss => ss.length)
    + ' | ' + row('Σs ', ss => ss.reduce((a, b) => a + b, 0))
    + ' | ' + row('Σs²', ss => ss.reduce((a, b) => a + b * b, 0))
    + ' | ' + row('≥2 ', ss => ss.filter(s => s >= 2).reduce((a, b) => a + b, 0)));
}
