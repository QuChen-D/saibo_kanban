/**
 * 贴士自测：存储、解析、归属、态。不调模型。
 * v4：贴士是永久档案——本体只存一次，挂接走 index 指针，永不销毁。
 * 运行：node test/tips.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  appendDismiss, appendTip, estimateTokens, parseTips, readDismiss, readTips,
  removeTips, retagTips, tipsOfWorkspace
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

await ok('贴士单独存，append-only，带标题和态', () => {
  const dir = tmp();
  const a = appendTip(dir, {
    title: '看板定位', content: '看板是任务管理，贴士是记忆碎片',
    state: 'note', source: { sessionId: 's1' }
  });
  const b = appendTip(dir, { title: '收口', content: '收口时才产生看板条目', state: 'rule' });
  assert.ok(a.id && b.id && a.id !== b.id);
  const list = readTips(dir);
  assert.equal(list.length, 2, '两条都在');
  assert.equal(list[0].title, '看板定位');
  assert.equal(list[0].state, 'note');
  assert.equal(list[1].state, 'rule');
  assert.equal(list[0].text, '看板是任务管理，贴士是记忆碎片', 'text 镜像 content 兼容老读法');
  assert.equal(appendTip(dir, { content: '   ' }), null, '空内容不落盘');
  assert.equal(appendTip(dir, { title: 'x' }), null, '没内容不落盘');
});

await ok('没态默认 note；怪态名回落 note', () => {
  const dir = tmp();
  appendTip(dir, { content: '普通一句' });
  appendTip(dir, { content: '怪态', state: 'flying' });
  const list = readTips(dir);
  assert.equal(list[0].state, 'note');
  assert.equal(list[1].state, 'note');
});

await ok('解析：STATE | TITLE | CONTENT 管道格式', () => {
  assert.deepEqual(
    parseTips('NOTE | 看板设计 | 定了贴士带态').map(t => [t.state, t.title, t.content]),
    [['note', '看板设计', '定了贴士带态']]);
  const rows = parseTips(
    'TASK | 收纳管线 | 先把折叠写完' + LF
    + 'DONE | 发版 | 0.9.16 已发布' + LF
    + 'RULE | 原则 | 不要打补丁');
  assert.deepEqual(rows.map(t => t.state), ['task', 'done', 'rule']);
  assert.equal(rows[1].title, '发版');
  assert.equal(rows[2].content, '不要打补丁');
});

await ok('解析：中文态名和别名也认；裸行当 note', () => {
  assert.equal(parseTips('任务 | 跑收纳 | 现在跑').at(0).state, 'task');
  assert.equal(parseTips('搁 | 旧方案 | 整体搁置').at(0).state, 'shelved');
  assert.equal(parseTips('卡 | 凭证 | 等审批').at(0).state, 'blocked');
  assert.equal(parseTips('断代定了').at(0).state, 'note');
  assert.equal(parseTips('断代定了').at(0).content, '断代定了');
});

await ok('解析：NONE 和排版残片不收', () => {
  assert.deepEqual(parseTips('NONE'), []);
  assert.deepEqual(parseTips('没有'), []);
  assert.deepEqual(parseTips('none.'), []);
  assert.deepEqual(parseTips('``` src/'), []);
  assert.deepEqual(parseTips(''), []);
  // 内容里带竖线不当新字段切
  const one = parseTips('NOTE | t | a | b');
  assert.equal(one.length, 1);
  assert.equal(one[0].content, 'a | b');
});

await ok('叉掉只是排除，不销毁贴士', () => {
  const dir = tmp();
  const tip = appendTip(dir, { content: '一条贴士' });
  appendDismiss(dir, { tipId: tip.id, workspaceId: 'w1', sessionId: 's1' });
  appendDismiss(dir, { tipId: tip.id, workspaceId: 'w2', sessionId: 's2' });
  assert.equal(readTips(dir).length, 1, '贴士还在');
  assert.equal(readDismiss(dir).length, 2, '叉掉次数要能累加，将来人工销毁有依据');
});

await ok('归属：先按 workspaceId，老贴士退回按来源会话认', () => {
  const dir = tmp();
  appendTip(dir, { content: '新贴士', workspaceId: 'w1', source: { sessionId: 's1' } });
  appendTip(dir, { content: '别人的', workspaceId: 'w2', source: { sessionId: 's1' } });
  appendTip(dir, { content: '老贴士', source: { sessionId: 's1' } });
  appendTip(dir, { content: '别会话的老贴士', source: { sessionId: 's9' } });
  const mine = tipsOfWorkspace(readTips(dir), 'w1', ['s1']);
  assert.deepEqual(mine.map(t => t.content).sort(), ['新贴士', '老贴士'].sort());
});

await ok('改签：老贴士的 mu 字段指到新目（兼容路，新贴士走挂接指针）', () => {
  const dir = tmp();
  const a = appendTip(dir, { content: '老料', source: { sessionId: 's1' } });
  // 老数据带 mu——手工补一行模拟旧格式
  const file = path.join(dir, 'tips.jsonl');
  const raw = JSON.parse(fs.readFileSync(file, 'utf8').trim());
  raw.mu = 'e-old';
  fs.writeFileSync(file, JSON.stringify(raw) + LF);
  retagTips(dir, [a.id], 'e-new');
  assert.equal(readTips(dir)[0].mu, 'e-new');
});

await ok('销毁：函数还在（人工兜底用），没命中的不算删', () => {
  const dir = tmp();
  const a = appendTip(dir, { content: '一' });
  const b = appendTip(dir, { content: '二' });
  appendTip(dir, { content: '三' });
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
