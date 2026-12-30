/**
 * 撞库索引自测：分词、倒排、BM25。
 * 夹具 = amusing-swing 50 轮实测产出的 8 张卡——链A门禁系该互撞，链B选品系该互撞，跨链不该撞。
 * 运行：node test/collide.mjs
 */
import assert from 'node:assert/strict';
import { CardIndex, tokenize, collideBallot, VOTE_FLOOR } from '../lib/collide.mjs';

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

// 8 张实验卡：卡①-⑤ 门禁线，卡⑥-⑧ 选品线
const CARDS = [
  ['c1', '扣减按权益一天一次 门禁约课统一口径 定了多卡会员扫中哪条权益扣哪条，一天最多扣一次，只看权益不看订单和人'],
  ['c2', '门禁数据迁移方案 11-6号之后所有门禁数据按新逻辑一天不重复扣做整体迁移，先出迁移方案再动真数据'],
  ['c3', '扣穿谜底与权益互斥改法 扣穿不是bug是用户超进，逻辑改成有一个权益没了就不能做另一个'],
  ['c4', '门禁服务器故障定位 服务器门禁系统坏了查下来是代码问题不是设备问题'],
  ['c5', '清理无用脚本提交代码 把没脚本给我删了代码梳理一下准备提交'],
  ['c6', '早期选品为何漏出分析 最早测试选的电瓶奶瓶等商品没出现在这次的分析里，要找对话内容不是翻库'],
  ['c7', '好日子店组合拳起店 南通家纺加晾衣架加纸尿裤加收纳作为组合拳，先保证过审过关，母婴在马来西亚是过日子的市场'],
  ['c8', '成本收益与佣金价位测算 平台15%佣金，搜到的几个商品价格、床品件套成本款宝宝款、物流头程费用']
];

await ok('分词：中文出 bigram，英文出整词，孤立字出 unigram', () => {
  const t = tokenize('门禁扣减 BM25 卡');
  assert.ok(t.includes('门禁') && t.includes('禁扣') && t.includes('扣减'), 'bigram 要在');
  assert.ok(t.includes('bm25'), '拉丁词要在');
  assert.ok(t.includes('卡'), '孤立 CJK 字 unigram 要在');
});

await ok('倒排：add/remove/query 基本运转', () => {
  const ix = new CardIndex();
  ix.add('a', '门禁扣减按权益');
  ix.add('b', '跨境选品奶瓶');
  assert.equal(ix.size(), 2);
  const hits = ix.query('门禁系统');
  assert.equal(hits[0].cardId, 'a');
  ix.remove('a');
  assert.equal(ix.query('门禁系统').length, 0);
});

await ok('同链互撞：门禁系新卡 top1 撞回门禁系', () => {
  const ix = new CardIndex();
  for (const [id, text] of CARDS) ix.add(id, text);
  // 卡③的姊妹章：又一场讨论门禁权益逻辑
  const hits = ix.query('权益扣减逻辑又出问题：一张卡没了次数门禁还放人进来');
  assert.ok(['c1', 'c3', 'c4'].includes(hits[0].cardId), 'top1 该在门禁系，实际 ' + hits[0].cardId);
});

await ok('同链互撞：选品系新卡 top1 撞回选品系', () => {
  const ix = new CardIndex();
  for (const [id, text] of CARDS) ix.add(id, text);
  const hits = ix.query('纸尿裤佣金测算：马来西亚客单价和母婴品类利润率再核一遍');
  assert.ok(['c7', 'c8', 'c6'].includes(hits[0].cardId), 'top1 该在选品系，实际 ' + hits[0].cardId);
});

await ok('跨链不撞：门禁文去撞选品系分数该低', () => {
  const ix = new CardIndex();
  for (const [id, text] of CARDS) ix.add(id, text);
  const gate = ix.query('门禁权益互斥扣穿排查').find(h => ['c1', 'c3', 'c4'].includes(h.cardId));
  const shop = ix.query('门禁权益互斥扣穿排查').find(h => ['c6', 'c7', 'c8'].includes(h.cardId));
  assert.ok(gate.score > (shop ? shop.score : 0), '门禁文撞门禁卡的分该高于撞选品卡');
});

await ok('无关文本返回空或低分', () => {
  const ix = new CardIndex();
  for (const [id, text] of CARDS) ix.add(id, text);
  const hits = ix.query('午饭吃什么');
  assert.ok(hits.length === 0 || hits[0].score < 1, '不相干的不该撞出高分');
});

// —— 贴士票箱：每贴独立撞卡计票，票多者先，同票比总分 ——
// 桩索引按查询文本返命中名单，计票逻辑跟 BM25 打分解耦测
const stubIndex = hitsByText => ({ query: text => hitsByText[text] || [] });

await ok('票箱：多张贴指同一卡压过单贴撞中的别卡', () => {
  // 三贴都摸到 a1（弱分），只有一贴撞中 b1（高分）→ 证人一致胜出
  const ix = stubIndex({
    t1: [{ cardId: 'a1', score: 1.2 }],
    t2: [{ cardId: 'a1', score: 1.1 }],
    t3: [{ cardId: 'a1', score: 1.0 }, { cardId: 'b1', score: 1.4 }]
  });
  const hit = collideBallot(ix, ['t1', 't2', 't3'], { floor: 0 });
  assert.equal(hit.cardId, 'a1', '三票证人该赢过一票高声');
  assert.equal(hit.votes, 3);
  assert.ok(Math.abs(hit.score - 3.3) < 1e-9);
});

await ok('票箱：同票比总分；票箱空返回 null；单贴对同卡多次命中只记一票', () => {
  const ix = stubIndex({
    t1: [{ cardId: 'a1', score: 2.0 }],
    t2: [{ cardId: 'b1', score: 3.0 }]
  });
  const hit = collideBallot(ix, ['t1', 't2'], { floor: 0 });
  assert.equal(hit.cardId, 'b1', '1:1 平票时总分高的接');
  assert.equal(collideBallot(ix, ['none'], { floor: 0 }), null);
  const multi = stubIndex({ t: [{ cardId: 'a1', score: 2.0 }, { cardId: 'a1', score: 1.0 }] });
  const h2 = collideBallot(multi, ['t'], { floor: 0 });
  assert.equal(h2.votes, 1, '一贴对一卡至多一票');
  assert.ok(Math.abs(h2.score - 2.0) < 1e-9, '取最高命中分');
});

if (failures.length) {
  console.error('\n' + failures.length + ' 项失败');
  process.exit(1);
}
console.log('\n全部通过：' + passed + ' 项');
