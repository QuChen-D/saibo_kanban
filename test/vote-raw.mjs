/**
 * 贴撞原文实验：新会的贴独立撞【旧会原文块】(transcripts)，
 * 撞中的块把票过给它所属的会→该会出的卡。
 * 对比贴撞卡面的票箱结果。
 * 运行：node test/vote-raw.mjs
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
  if (ev.type === 'open') meetings.set(ev.id, { id: ev.id, topic: ev.topic, seqLo: ev.seq, seqHi: ev.seq, tipIds: [] });
  else if (ev.type === 'tip' && meetings.has(ev.meetingId)) meetings.get(ev.meetingId).tipIds.push(ev.tipId);
  else if (ev.type === 'close' && meetings.has(ev.meetingId)) meetings.get(ev.meetingId).seqHi = ev.seq;
}
const order = [...meetings.values()];
const meetCard = new Map(cards.map(c => [c.source.meetingId, c.id]));
const meetOfSeq = s => order.find(m => s >= m.seqLo && s <= (m.seqHi || 9999));

// 原文块：transcripts 里每条按 seq 归并成 会→块
const chunks = [];
for (const l of read('transcripts/hail-replay.jsonl')) {
  const m = meetOfSeq(l.seq);
  if (m) chunks.push({ meetId: m.id, text: String(l.text || '') });
}
// 按会合并成一块（会=文档单位），也可按轮分块——先试按会
const meetDocs = new Map();
for (const c of chunks) meetDocs.set(c.meetId, (meetDocs.get(c.meetId) || '') + '\n' + c.text.slice(0, 8000));

const MODE = process.env.MODE || 'meet';
const idx = new CardIndex();
if (MODE === 'meet') {
  for (const [mid, text] of meetDocs) idx.add('meet:' + mid, text);
} else {
  // 合体：卡文档 = 卡面 + 它那场会的原文
  for (const c of cards) {
    const raw = meetDocs.get(c.source && c.source.meetingId) || '';
    idx.add('meet:' + c.source.meetingId, c.title + '\n' + (c.body || '') + '\n' + raw);
  }
}

const C = i => cards[i].id;
const TRUTH = new Map([
  [2, C(1)], [3, C(0)], [4, C(1)], [5, C(2)], [6, C(5)],
  [7, C(6)], [8, null], [9, C(8)], [10, C(6)],
]);

console.log('贴撞原文块（会=文档），票过给该会出的卡：');
for (const [mi, m] of order.entries()) {
  const born = cards.filter(c => {
    const cm = order.findIndex(o => o.id === cardMeet.get(c.id));
    return cm >= 0 && cm < mi;
  });
  if (!born.length) continue;
  const bornMeet = new Map(born.map(c => ['meet:' + c.source.meetingId, c.id]));
  const votes = new Map();
  for (const tid of m.tipIds) {
    const t = tips.get(tid);
    if (!t) continue;
    for (const h of idx.query(t.content || '', { limit: 8, threshold: 0.5 })) {
      const cid = bornMeet.get(h.cardId);
      if (!cid) continue;
      const v = votes.get(cid) || { n: 0, sum: 0 };
      v.n += 1; v.sum += h.score;
      votes.set(cid, v);
    }
  }
  const truth = TRUTH.get(mi);
  const rank = [...votes.entries()].sort((a, b) => b[1].n - a[1].n || b[1].sum - a[1].sum);
  const cells = rank.slice(0, 5).map(([id, v]) =>
    `C${cardIdx.get(id)}${id === truth ? '★' : ''} ${v.n}票/${v.sum.toFixed(1)}`).join('  ');
  const top = rank[0];
  const ok = top && top[0] === truth ? '✓' : '✗';
  console.log(`m${mi + 1} ${m.topic.slice(0, 8).padEnd(8)} | ${cells || '（无票）'} ${ok}`);
}
