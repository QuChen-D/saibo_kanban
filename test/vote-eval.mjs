/**
 * 票箱评测（多语料）：每个散会出的卡，回看它会散时的贴撞卡面票箱，
 * 对比 票王 vs 实际prevCard vs 判官真值，统计准确率。
 * 真值规则：同名题的最新前会出的卡=自动真值；TRUTH_EXTRA 手工补跨题链。
 * 运行：node test/vote-eval.mjs
 */
import fs from 'node:fs';
import { CardIndex } from '../lib/collide.mjs';

const BASE = 'C:/Users/a/AppData/Local/Temp/saibo-corpus';
const FLOOR = 0.5;
const read = (d, f) => fs.existsSync(`${d}/${f}`)
  ? fs.readFileSync(`${d}/${f}`, 'utf8').trim().split('\n').map(JSON.parse) : [];

// 手工真值：跨题续章（同题续章自动判）。键=会题|会序 消歧
const TRUTH_EXTRA = {
  'w-hail': {
    '调查快照回滚与约课架构|1': null,               // 首场调查独立
    '约课与快照改造|1': '调查快照回滚与约课架构',     // 调查喂实施
    '页面问题排查|1': '约课与快照改造',              // bug源于约课改造的手机号变更
    '售卡文案与规格删除|1': '页面问题排查',          // 排查问过规格删不掉
    '权益扣减调查|1': null,                         // 新事
    '权益扣减实施|1': '权益扣减调查',
    '手机号变更下拉残留修复|1': '页面问题排查',       // bug就是排查里报的
    '手机号变更入口改造|1': '手机号变更下拉残留修复', // 同一对象继续改
    '商城文案通用化|1': '售卡文案与规格删除',        // 同一片文案继续换
    '手机号人员与显示名调查|1': null,
    '员工页权限弹窗加姓名|1': '手机号人员与显示名调查', // 显示名调查直接引出
    'user_services表调查|1': null,
  },
  'w-pickled': {
    '售卡按钮与Icon修复|1': '售卡按钮与Icon风格调查',
    '权限改造盘点调查|1': '权限体系调查',
    '权限体系重构|1': '权限改造盘点调查',
    '权益底层重构|1': null,
    '退款流程日志容错|1': '权益底层重构',
    '死代码删除影响面调查|1': '死代码调查',
  },
};

for (const ws of ['w-hail', 'w-pickled']) {
  const DIR = `${BASE}/run-${ws}`;
  const cards = [];
  const seen = new Map();
  for (const r of read(DIR, 'records.jsonl')) if (r.item) seen.set(r.id, r.item);
  for (const c of seen.values()) cards.push(c);
  const cardMeet = new Map(cards.map(c => [c.id, c.source && c.source.meetingId]));
  const tips = new Map(read(DIR, 'tips.jsonl').map(t => [t.id, t]));
  const meetings = new Map();
  for (const ev of read(DIR, 'meetings.jsonl')) {
    if (ev.type === 'open') meetings.set(ev.id, { id: ev.id, topic: ev.topic, seqLo: ev.seq, tipIds: [] });
    else if (ev.type === 'tip' && meetings.has(ev.meetingId)) meetings.get(ev.meetingId).tipIds.push(ev.tipId);
  }
  const order = [...meetings.values()];
  const topicCount = new Map();
  const topicCard = new Map();  // topic -> 最近同题会的卡

  // 贴→卡 索引
  const idx = new CardIndex();
  for (const c of cards) idx.add(c.id, c.title + '\n' + (c.body || ''));
  // 贴→贴 索引：文档单位是贴，命中贴归属其会出的卡
  const tipIdx = new CardIndex();
  const tipCard = new Map();  // tipId -> cardId（它那场会出的卡）
  for (const [mi2, mm] of order.entries()) {
    const bornCard = cards.find(c => cardMeet.get(c.id) === mm.id);
    for (const tid of mm.tipIds) {
      const t = tips.get(tid);
      if (!t) continue;
      tipIdx.add(tid, (t.state || '') + ' ' + (t.content || ''));
      if (bornCard) tipCard.set(tid, bornCard.id);
    }
  }

  console.log(`\n########## ${ws} ##########`);
  let ok = 0, bad = 0, skip = 0, oldOk = 0, oldBad = 0;
  let ok2 = 0, bad2 = 0;
  for (const [mi, m] of order.entries()) {
    const born = cards.filter(c => {
      const cm = order.findIndex(o => o.id === cardMeet.get(c.id));
      return cm >= 0 && cm < mi;
    });
    topicCount.set(m.topic, (topicCount.get(m.topic) || 0) + 1);
    const tc = topicCount.get(m.topic);
    // 真值
    let truth;
    if (tc > 1 && topicCard.has(m.topic)) truth = topicCard.get(m.topic);
    else {
      const ex = TRUTH_EXTRA[ws] && TRUTH_EXTRA[ws][`${m.topic}|${tc}`];
      truth = ex === undefined ? 'UNLABELED' : ex;
    }
    if (!born.length) { topicCard.set(m.topic, cards.find(c => cardMeet.get(c.id) === m.id)?.id); continue; }

    const bornSet = new Set(born.map(c => c.id));
    const voterTipIds = new Set(m.tipIds);
    const votes = new Map(), votes2 = new Map();
    for (const tid of m.tipIds) {
      const t = tips.get(tid);
      if (!t) continue;
      // 模式A：贴撞卡面
      const per = new Map();
      for (const h of idx.query(t.content || '', { limit: 10, threshold: FLOOR })) {
        if (!bornSet.has(h.cardId)) continue;
        if (!per.has(h.cardId) || h.score > per.get(h.cardId)) per.set(h.cardId, h.score);
      }
      for (const [cid, s] of per) {
        const v = votes.get(cid) || { n: 0, sum: 0 };
        v.n += 1; v.sum += s; votes.set(cid, v);
      }
      // 模式B：贴撞贴（只撞更早会的贴）
      const per2 = new Map();
      for (const h of tipIdx.query(t.content || '', { limit: 15, threshold: FLOOR })) {
        if (voterTipIds.has(h.cardId)) continue;
        const cid = tipCard.get(h.cardId);
        if (!cid || !bornSet.has(cid)) continue;
        if (!per2.has(cid) || h.score > per2.get(cid)) per2.set(cid, h.score);
      }
      for (const [cid, s] of per2) {
        const v = votes2.get(cid) || { n: 0, sum: 0 };
        v.n += 1; v.sum += s; votes2.set(cid, v);
      }
    }
    const rank = [...votes.entries()].sort((a, b) => b[1].n - a[1].n || b[1].sum - a[1].sum);
    const rank2 = [...votes2.entries()].sort((a, b) => b[1].n - a[1].n || b[1].sum - a[1].sum);
    const top = rank[0], top2 = rank2[0];
    const actual = cards.find(c => cardMeet.get(c.id) === m.id);
    const actPrev = actual && actual.source && actual.source.prevCard;
    const tcard = truth && truth !== 'UNLABELED'
      ? cards.find(c => c.source && c.source.meetingId === meetings && false) : null;
    // truth 存的是 topic 名或同题卡 id——统一解成卡 id
    let truthCard = null;
    if (truth === null) truthCard = null;
    else if (typeof truth === 'string' && !truth.startsWith('b-')) {
      // 同名题：该题最近一次出的卡
      const tm = [...order.entries()].reverse().find(([j, x]) => x.topic === truth && j < mi);
      truthCard = tm ? (cards.find(c => cardMeet.get(c.id) === tm[1].id) || {}).id : undefined;
    } else truthCard = truth;

    const cN = id => 'C' + cards.findIndex(c => c.id === id);
    const mark = truthCard === undefined ? '?' : (top && top[0] === truthCard ? '✓' : (truthCard === null && !top ? '✓' : '✗'));
    const mark2 = truthCard === undefined ? '?' : (top2 && top2[0] === truthCard ? '✓' : (truthCard === null && !top2 ? '✓' : '✗'));
    if (truthCard === undefined) skip++; else { if (mark === '✓') ok++; else bad++; if (mark2 === '✓') ok2++; else bad2++; }
    const cells = rank.slice(0, 3).map(([id, v]) =>
      `C${cards.findIndex(c => c.id === id)}${id === truthCard ? '★' : ''}:${v.n}票${v.sum.toFixed(0)}`).join(' ');
    const cells2 = rank2.slice(0, 3).map(([id, v]) =>
      `C${cards.findIndex(c => c.id === id)}${id === truthCard ? '★' : ''}:${v.n}票${v.sum.toFixed(0)}`).join(' ');
    console.log(`m${mi + 1} ${m.topic.slice(0, 12).padEnd(12)} | 撞卡 ${cells || '（无票）'} ${mark} | 撞贴 ${cells2 || '（无票）'} ${mark2} | 真值${truthCard ? cN(truthCard) : truthCard === null ? '独立' : '?'}`);
    topicCard.set(m.topic, actual && actual.id);
  }
  console.log(`== ${ws}: 贴撞卡 ${ok} 对 ${bad} 错 ｜ 贴撞贴 ${ok2} 对 ${bad2} 错 ｜ 未标 ${skip}`);
}
