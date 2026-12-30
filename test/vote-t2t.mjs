/**
 * 贴撞贴实验：新会的贴独立撞【旧会的贴】（+可选原文块），
 * 撞中的贴把票过给它的会→该会出的卡。
 * MODE=t2t 纯贴撞贴 / MODE=t2tr 贴+原文混池
 * 运行：MODE=t2t node test/vote-t2t.mjs
 */
import fs from 'node:fs';
import { CardIndex } from '../lib/collide.mjs';

const DIR = 'C:/Users/a/AppData/Local/Temp/saibo-hail-real';
const MODE = process.env.MODE || 't2t';
const FLOOR = 0.5;
const read = f => fs.readFileSync(`${DIR}/${f}`, 'utf8').trim().split('\n').map(JSON.parse);

const seen = new Map();
for (const r of read('records.jsonl')) if (r.item) seen.set(r.id, r.item);
const cards = [...seen.values()];
const cardMeet = new Map(cards.map(c => [c.id, c.source && c.source.meetingId]));
const cardIdx = new Map(cards.map((c, i) => [c.id, i]));
const meetCard = new Map(cards.map(c => [c.source.meetingId, c.id]));
const tips = new Map(read('tips.jsonl').map(t => [t.id, t]));

const meetings = new Map();
for (const ev of read('meetings.jsonl')) {
  if (ev.type === 'open') meetings.set(ev.id, { id: ev.id, topic: ev.topic, seqLo: ev.seq, seqHi: ev.seq, tipIds: [] });
  else if (ev.type === 'tip' && meetings.has(ev.meetingId)) meetings.get(ev.meetingId).tipIds.push(ev.tipId);
  else if (ev.type === 'close' && meetings.has(ev.meetingId)) meetings.get(ev.meetingId).seqHi = ev.seq;
}
const order = [...meetings.values()];
const meetOfSeq = s => order.find(m => s >= m.seqLo && s <= (m.seqHi || 9999));
const tipMeet = new Map();  // tipId -> meetingId
for (const m of order) for (const tid of m.tipIds) tipMeet.set(tid, m.id);

// 原文块（混池模式才用）
const raws = [];
if (MODE === 't2tr') {
  for (const l of read('transcripts/hail-replay.jsonl')) {
    const m = meetOfSeq(l.seq);
    if (m) raws.push({ meetId: m.id, text: String(l.text || '').slice(0, 8000) });
  }
}

const C = i => cards[i].id;
const TRUTH = new Map([
  [2, C(1)], [3, C(0)], [4, C(1)], [5, C(2)], [6, C(5)],
  [7, C(6)], [8, null], [9, C(8)], [10, C(6)], [11, C(9)],
]);

const idx = new CardIndex();
for (const t of tips.values()) {
  const m = tipMeet.get(t.id);
  idx.add('tip:' + t.id, String(t.content || ''));
}
for (const [i, r] of raws.entries()) idx.add('raw:' + r.meetId + ':' + i, r.text);
const docCard = docId => {
  const mid = docId.startsWith('tip:') ? tipMeet.get(docId.slice(4)) : docId.split(':')[1];
  return mid && meetCard.get(mid);
};

console.log(`模式 ${MODE}：`);
for (const [mi, m] of order.entries()) {
  const born = new Set(cards.filter(c => {
    const cm = order.findIndex(o => o.id === cardMeet.get(c.id));
    return cm >= 0 && cm < mi;
  }).map(c => c.id));
  if (!born.size) continue;
  const votes = new Map();
  for (const tid of m.tipIds) {
    const t = tips.get(tid);
    if (!t) continue;
    const votedFor = new Map();  // 本贴内每卡只记一票
    for (const h of idx.query(t.content || '', { limit: 10, threshold: FLOOR })) {
      if (h.cardId === 'tip:' + tid) continue;           // 自撞不算
      const cid = docCard(h.cardId);
      if (!cid || !born.has(cid)) continue;
      if (!votedFor.has(cid) || h.score > votedFor.get(cid)) votedFor.set(cid, h.score);
    }
    for (const [cid, s] of votedFor) {
      const v = votes.get(cid) || { n: 0, sum: 0 };
      v.n += 1; v.sum += s;
      votes.set(cid, v);
    }
  }
  const truth = TRUTH.get(mi);
  const rank = [...votes.entries()].sort((a, b) => b[1].n - a[1].n || b[1].sum - a[1].sum);
  const cells = rank.slice(0, 5).map(([id, v]) =>
    `C${cardIdx.get(id)}${id === truth ? '★' : ''} ${v.n}票/${v.sum.toFixed(1)}`).join('  ');
  const ok = rank[0] && rank[0][0] === truth ? '✓' : '✗';
  console.log(`m${mi + 1} ${m.topic.slice(0, 8).padEnd(8)} | ${cells || '（无票）'} ${ok}`);
}
