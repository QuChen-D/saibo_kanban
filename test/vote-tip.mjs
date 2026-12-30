/**
 * 按贴投票实验：每个会的每张贴独立撞卡（BM25），
 * 每卡计票数+总分——对比 捆束撞分/真对/假撞 的分布。
 * 运行：node test/vote-tip.mjs
 */
import fs from 'node:fs';
import { CardIndex, VOTE_FLOOR } from '../lib/collide.mjs';

const DIR = 'C:/Users/a/AppData/Local/Temp/saibo-hail-real';
const FLOOR = 0.5;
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

console.log('会   | 每卡的票箱：票/总分        ▲实际接 ★真对');
for (const [mi, m] of order.entries()) {
  const born = cards.filter(c => {
    const cm = order.findIndex(o => o.id === cardMeet.get(c.id));
    return cm >= 0 && cm < mi;
  });
  if (!born.length) continue;
  const bornSet = new Set(born.map(c => c.id));
  const votes = new Map();   // cardId -> {n, sum}
  for (const tid of m.tipIds) {
    const t = tips.get(tid);
    if (!t) continue;
    for (const h of idx.query(t.content || '', { limit: 8, threshold: FLOOR })) {
      if (!bornSet.has(h.cardId)) continue;
      const v = votes.get(h.cardId) || { n: 0, sum: 0 };
      v.n += 1; v.sum += h.score;
      votes.set(h.cardId, v);
    }
  }
  const actual = cards.find(c => cardMeet.get(c.id) === m.id);
  const actPrev = actual && actual.source && actual.source.prevCard;
  const truth = TRUTH.get(mi);
  const rank = [...votes.entries()].sort((a, b) => b[1].n - a[1].n || b[1].sum - a[1].sum);
  const cells = rank.slice(0, 6).map(([id, v]) =>
    `C${cardIdx.get(id)}${id === actPrev ? '▲' : ''}${id === truth ? '★' : ''} ${v.n}票/${v.sum.toFixed(1)}`).join('  ');
  console.log(`m${mi + 1} ${m.topic.slice(0, 10).padEnd(10)} | ${cells || '（无票）'}`);
}
console.log('\n卡名册：');
cards.forEach((c, i) => console.log(`  C${i} ${c.title.slice(0, 38)}`));
