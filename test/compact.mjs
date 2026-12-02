import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CHECKPOINT_PREAMBLE, COMPACT_PROMPT, SUMMARY_CLOSE_TAG, SUMMARY_OPEN_TAG, SUMMARY_SECTIONS,
  buildCompactMessages, compactMessages, frameCheckpoint, intentSection,
  listSummaries, parseSummary, readSummary, segmentMessages, summaryPath, writeSummary
} from '../lib/compact.js';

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

const FULL = SUMMARY_SECTIONS.map(section => '## ' + section + LF + '- x').join(LF);

await ok('提示词是 DSH 那条原话，一个字没改', () => {
  assert.ok(COMPACT_PROMPT.startsWith('You are now acting as a compaction engine'), '开头不能动');
  assert.ok(COMPACT_PROMPT.includes('<compacted-summary>'), '要认出上一版摘要');
  assert.ok(COMPACT_PROMPT.includes('Do not copy it forward verbatim'), '增量合并的规则要在');
  assert.ok(COMPACT_PROMPT.includes('## Primary Request and Intent'), '八节结构要在');
  assert.ok(COMPACT_PROMPT.endsWith('under the same structure.'), '结尾不能被截断');
});

await ok('切段：按预算切，一个字都不少', () => {
  const messages = [];
  for (let i = 0; i < 12; i += 1) messages.push({ role: i % 2 ? 'assistant' : 'user', text: 'x'.repeat(300) });
  const segments = segmentMessages(messages, 1000);
  assert.ok(segments.length >= 4, '要切成好几段，实际 ' + segments.length);
  const joined = segments.map(seg => seg.map(item => item.text).join('')).join('');
  assert.equal(joined.length, messages.reduce((sum, item) => sum + item.text.length, 0), '内容不能丢');
});

await ok('单条超长消息硬切，不整段吞掉', () => {
  const segments = segmentMessages([{ role: 'user', text: 'a'.repeat(2500) }], 1000);
  assert.equal(segments.length, 3);
  assert.equal(segments[0][0].text.length, 1000);
});

await ok('第一次压：prior 是空串，不带上一版', () => {
  const messages = buildCompactMessages('', [{ role: 'user', text: '我要做一个看板' }]);
  assert.equal(messages.length, 2, '对话一条 + 指令一条');
  assert.equal(messages[0].role, 'user');
  assert.ok(!messages[0].content.includes('<compacted-summary>'), '第一次不该有旧摘要');
  assert.equal(messages[messages.length - 1].role, 'user', '指令是最后一条独立 user 消息');
  assert.equal(messages[messages.length - 1].content, COMPACT_PROMPT, '指令一个字不改');
});

await ok('第二次压：旧摘要按 <compacted-summary> 摆在第一条，角色保持交替', () => {
  const messages = buildCompactMessages('## Primary Request and Intent' + LF + '- 做看板', [
    { role: 'user', text: '再来一段' },
    { role: 'assistant', text: '好的' }
  ]);
  assert.ok(messages[0].content.startsWith(CHECKPOINT_PREAMBLE), '旧摘要要带 DSH 那句声明');
  assert.ok(messages[0].content.includes('<compacted-summary>'));
  assert.deepEqual(messages.map(item => item.role), ['user', 'user', 'assistant', 'user']);
  assert.equal(messages[1].content, '再来一段', '内容不能被改写');
  assert.equal(messages[2].content, '好的');
});

await ok('折叠：N=0 是一次，之后每次都是「旧摘要 + 增量」', async () => {
  const seen = [];
  const call = async input => {
    seen.push(input.messages);
    return { text: FULL };
  };
  const long = 'x'.repeat(600);
  const first = await compactMessages({ messages: [{ role: 'user', text: '第一段' + long }], call });
  assert.ok(first.ok, first.reason);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].length, 2, '第一次：对话 + 指令');
  const second = await compactMessages({ prior: first.summary, messages: [{ role: 'user', text: '第二段' + long }], call });
  assert.ok(second.ok, second.reason);
  assert.equal(seen.length, 2);
  assert.equal(seen[1].length, 3, '第二次：旧摘要 + 增量 + 指令');
  assert.ok(seen[1][0].content.includes('<compacted-summary>'), '第二次要把旧摘要带上');
  assert.ok(seen[1][1].content.startsWith('第二段'));
  assert.ok(!seen[1].some(item => item.content.startsWith('第一段')), '旧内容不必重发，成本才压得住');
  assert.equal(seen[1][2].content, COMPACT_PROMPT);
});

await ok('摘要比原文大，就判失败，不拿它当结果', async () => {
  const out = await compactMessages({
    messages: [{ role: 'user', text: '短' }],
    call: async () => ({ text: FULL })
  });
  assert.equal(out.ok, false);
  assert.equal(out.summary, '');
  assert.ok(out.reason.startsWith('not-smaller'), out.reason);
});

await ok('模型不给摘要就报错，不拿空字符串当结果', async () => {
  const out = await compactMessages({ messages: [{ role: 'user', text: 'x' }], call: async () => ({ text: '' }) });
  assert.equal(out.ok, false);
  assert.equal(out.summary, '');
  assert.ok(out.reason);
});

await ok('解析：八节齐全才算齐，缺了记下来', () => {
  assert.deepEqual(parseSummary(FULL).missing, []);
  const half = parseSummary('## Primary Request and Intent' + LF + '- x');
  assert.equal(half.missing.length, 7);
  assert.equal(parseSummary('').ok, false);
});

await ok('取「这个人要什么」那一节', () => {
  const section = intentSection('## Primary Request and Intent' + LF + '- 第一句' + LF + '- 第二句' + LF + '## Next Step' + LF + '- 别拿这行');
  assert.ok(section.includes('第一句'));
  assert.ok(section.includes('第二句'));
  assert.ok(!section.includes('别拿这行'), '下一节的内容不能混进来');
});

await ok('缓存：写进去能读回来，坏文件当没有', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saibo-kanban-sum-'));
  assert.equal(readSummary(dir, 's1'), null, '没有就是 null');
  writeSummary(dir, 's1', { cursorSeq: 42, source: 'disk', summary: FULL });
  const back = readSummary(dir, 's1');
  assert.equal(back.cursorSeq, 42);
  assert.equal(back.source, 'disk');
  assert.ok(back.summary.includes('Primary Request and Intent'));
  assert.equal(listSummaries(dir).length, 1);
  fs.writeFileSync(summaryPath(dir, 's1'), '{坏掉的 json', 'utf8');
  assert.equal(readSummary(dir, 's1'), null, '坏文件不能把整条链路带崩');
});

await ok('缓存：同一个会话重复写还是只有一份', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saibo-kanban-sum2-'));
  writeSummary(dir, 's2', { cursorSeq: 1, source: 'disk', summary: 'a' });
  writeSummary(dir, 's2', { cursorSeq: 2, source: 'disk', summary: 'b' });
  assert.equal(listSummaries(dir).length, 1);
  assert.equal(readSummary(dir, 's2').cursorSeq, 2);
});

await ok('交回摘要的编排：DSH 那句声明 + <compacted-summary> 包住整份', () => {
  assert.ok(CHECKPOINT_PREAMBLE.startsWith('This is an automatically generated checkpoint'), '声明要原样');
  assert.ok(CHECKPOINT_PREAMBLE.includes('build on it without restating it'), '「不复述」是这句的用处');
  const framed = frameCheckpoint(FULL);
  assert.ok(framed.startsWith(CHECKPOINT_PREAMBLE), '声明在最前');
  assert.ok(framed.includes(SUMMARY_OPEN_TAG) && framed.endsWith(SUMMARY_CLOSE_TAG), '整份摘要包在标签里');
  assert.ok(framed.includes(FULL), '一个字都不能裁');
});

await ok('写卡的材料必须是整份摘要，不许挑节', async () => {
  const { renderCardMaterial } = await import('../index.js');
  const material = renderCardMaterial(FULL);
  for (const section of SUMMARY_SECTIONS) {
    assert.ok(material.includes('## ' + section), '少了这一节：' + section);
  }
  assert.ok(material.startsWith(CHECKPOINT_PREAMBLE), '要走 DSH 的编排，不是自己拼一段');
});

if (failures.length) {
  console.error(LF + failures.length + ' 项失败');
  process.exit(1);
}
console.log(LF + '全部通过：' + passed + ' 项');
