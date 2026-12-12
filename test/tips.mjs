/**
 * 贴士自测：存储、解析、归属、销毁。不调模型。
 * 运行：node test/tips.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  appendDismiss, appendTip, estimateTokens, parseTips, readDismiss, readTips,
  removeTips, tipsOfWorkspace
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

await ok('解析：每行一句只记料；「没有」和排版残片不收', () => {
  assert.deepEqual(parseTips('断代定了'), [{ text: '断代定了' }]);
  assert.deepEqual(parseTips('- 带项目符号的'), [{ text: '带项目符号的' }]);
  assert.deepEqual(parseTips('1. 有序列表也行'), [{ text: '有序列表也行' }]);
  assert.deepEqual(parseTips('- 一' + LF + '- 二').map(t => t.text), ['一', '二']);
  assert.deepEqual(parseTips('``` src/'), [], '围栏残片不收');
  assert.deepEqual(parseTips('没有'), []);
  assert.deepEqual(parseTips('没有。'), []);
  assert.deepEqual(parseTips(''), []);
});

await ok('叉掉只是排除，不销毁贴士', () => {
  const dir = tmp();
  const tip = appendTip(dir, { text: '一条贴士' });
  appendDismiss(dir, { tipId: tip.id, workspaceId: 'w1', sessionId: 's1' });
  appendDismiss(dir, { tipId: tip.id, workspaceId: 'w2', sessionId: 's2' });
  assert.equal(readTips(dir).length, 1, '贴士还在');
  assert.equal(readDismiss(dir).length, 2, '叉掉次数要能累加，将来人工销毁有依据');
});

await ok('归属：先按 workspaceId，老贴士退回按来源会话认', () => {
  const dir = tmp();
  appendTip(dir, { text: '新贴士', workspaceId: 'w1', source: { sessionId: 's1' } });
  appendTip(dir, { text: '别人的', workspaceId: 'w2', source: { sessionId: 's1' } });
  appendTip(dir, { text: '老贴士', source: { sessionId: 's1' } });
  appendTip(dir, { text: '别会话的老贴士', source: { sessionId: 's9' } });
  const mine = tipsOfWorkspace(readTips(dir), 'w1', ['s1']);
  assert.deepEqual(mine.map(t => t.text).sort(), ['新贴士', '老贴士'].sort());
});

await ok('销毁：按 id 删，没命中的不算删', () => {
  const dir = tmp();
  const a = appendTip(dir, { text: '一' });
  const b = appendTip(dir, { text: '二' });
  appendTip(dir, { text: '三' });
  assert.equal(removeTips(dir, [a.id, b.id]), 2);
  assert.equal(readTips(dir).length, 1);
  assert.equal(removeTips(dir, []), 0);
  assert.equal(removeTips(dir, ['没有这条']), 0);
});

await ok('token 估算：中文按字算', () => {
  assert.ok(estimateTokens('看板是任务管理') > 0);
  assert.ok(estimateTokens('') === 0);
});

if (failures.length) {
  console.error(LF + failures.length + ' 项失败');
  process.exit(1);
}
console.log(LF + '全部通过：' + passed + ' 项');
