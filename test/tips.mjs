/**
 * 贴士自测：存储、解析、打分切圈。不调模型。
 * 运行：node test/tips.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_THRESHOLD, appendDismiss, appendTip, buildCircle, parseTips, readDismiss, readTips, scoreTips
} from '../lib/tips.js';

const LF = String.fromCharCode(10);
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

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'saibo-kanban-tips-'));

await ok('贴士单独存，append-only', () => {
  const dir = tmp();
  const a = appendTip(dir, { text: '看板是任务管理，贴士是记忆碎片', source: { sessionId: 's1' } });
  const b = appendTip(dir, { text: '收口时才产生看板条目' });
  assert.ok(a.id && b.id && a.id !== b.id);
  const list = readTips(dir);
  assert.equal(list.length, 2, '两条都在');
  assert.equal(list[0].text, '看板是任务管理，贴士是记忆碎片');
  assert.equal(appendTip(dir, { text: '   ' }), null, '空内容不落盘');
});

await ok('解析：一行一条，去掉行首符号，「没有」就是没产出', () => {
  assert.deepEqual(parseTips('- 一' + LF + '- 二'), ['一', '二']);
  assert.deepEqual(parseTips('没有'), []);
  assert.deepEqual(parseTips('没有。'), []);
  assert.deepEqual(parseTips(''), []);
  assert.deepEqual(parseTips('* 星号也行'), ['星号也行']);
});

await ok('叉掉只是排除，不销毁贴士', () => {
  const dir = tmp();
  const tip = appendTip(dir, { text: '一条贴士' });
  appendDismiss(dir, { tipId: tip.id, workspaceId: 'w1', sessionId: 's1' });
  appendDismiss(dir, { tipId: tip.id, workspaceId: 'w2', sessionId: 's2' });
  assert.equal(readTips(dir).length, 1, '贴士还在');
  assert.equal(readDismiss(dir).length, 2, '叉掉次数要能累加，将来人工销毁有依据');
});

await ok('打分：相关的分高，不相关的分低，归一化到 0..1', () => {
  const tips = [
    { id: 'a', text: '看板是任务管理，只在收口时产生条目' },
    { id: 'b', text: '今天天气不错适合散步' }
  ];
  const { items } = scoreTips(tips, '看板 任务管理 收口');
  const hit = items.find(item => item.id === 'a');
  const miss = items.find(item => item.id === 'b');
  assert.ok(hit.score > miss.score, '相关的要高于不相关的');
  assert.ok(hit.score <= 1 && hit.score >= 0, '归一化');
});

await ok('圈：最近一轮不管分值都在，其余按分值切，数量不设上限', () => {
  const tips = [
    { id: 'r', text: '完全不相关的一句话', source: { turnStartedAt: 't9' } },
    { id: 'x', text: '看板 任务管理 收口', source: { turnStartedAt: 't1' } },
    { id: 'y', text: '今天天气不错适合散步', source: { turnStartedAt: 't1' } }
  ];
  const circle = buildCircle(tips, '看板 任务管理 收口', { recentIds: ['r'], threshold: 0.5 });
  assert.ok(circle.inCircle.some(item => item.id === 'r'), '最近一轮必须进圈');
  assert.equal(circle.inCircle[0].id, 'r', '最近一轮排最前');
  assert.ok(circle.inCircle.some(item => item.id === 'x'), '高分的要进圈');
  assert.ok(circle.outer.some(item => item.id === 'y'), '低分的出圈');
  assert.equal(circle.threshold, 0.5);
  assert.equal(circle.total, 3);
});

await ok('阈值调大，圈变小；调小，圈变大', () => {
  const tips = [
    { id: 'x', text: '看板 任务管理 收口', source: { turnStartedAt: 't1' } },
    { id: 'y', text: '看板 任务 有一点关系', source: { turnStartedAt: 't1' } }
  ];
  const wide = buildCircle(tips, '看板 任务管理 收口', { recentIds: [], threshold: 0.1 });
  const narrow = buildCircle(tips, '看板 任务管理 收口', { recentIds: [], threshold: 0.9 });
  assert.ok(wide.inCircle.length >= narrow.inCircle.length, '阈值越小圈越大');
  assert.equal(DEFAULT_THRESHOLD, 0.35);
});

await ok('没有贴士：不报错，返回空圈', () => {
  const circle = buildCircle([], '随便什么', { recentIds: [] });
  assert.equal(circle.total, 0);
  assert.equal(circle.inCircle.length, 0);
});

if (failures.length) {
  console.error(LF + failures.length + ' 项失败');
  process.exit(1);
}
console.log(LF + '全部通过：' + passed + ' 项');
