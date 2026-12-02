/**
 * 锚逻辑自测：不调模型，用假的 call 看它有没有按「定目标 → 问变没变」走。
 * 运行：node test/anchor.mjs
 */
import assert from 'node:assert/strict';
import {
  SEED_PROMPT, SLICE_USERS, STEP_PROMPT, foldAnchor, renderSlice, sliceByUsers
} from '../lib/anchor.js';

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

const users = n => Array.from({ length: n }, (_, i) => ({ seq: i + 1, turn: i + 1, role: 'user', text: 'u' + i }));

await ok('两条提示词各管一件事', () => {
  assert.ok(SEED_PROMPT.includes('只回答一个问题：这个人要做什么东西'), '定目标时不许说在改哪个功能');
  assert.ok(STEP_PROMPT.includes('只判断一件事'), '判变化只问一件事');
  assert.ok(STEP_PROMPT.includes('不算变'), '新要求/砍功能都不算变');
  assert.equal(SLICE_USERS, 10, '每片 10 条用户消息是实测出来的值');
});

await ok('切片：每 10 条用户消息一片，不满的尾巴单独交回来', () => {
  const { slices, rest } = sliceByUsers(users(25), 10);
  assert.equal(slices.length, 2);
  assert.equal(rest.length, 5, '尾巴不能丢，要交回去留着下次算');
  assert.equal(sliceByUsers(users(20), 10).slices.length, 2);
  assert.equal(sliceByUsers(users(9), 10).slices.length, 0, '不满一片不处理');
});

await ok('渲染：用户/助手都带轮次', () => {
  const text = renderSlice([{ turn: 3, role: 'user', text: '做看板' }, { turn: 3, role: 'assistant', text: '好' }]);
  assert.equal(text, '[3] 用户：做看板' + LF + '[3] 助手：好');
});

await ok('第一片用 SEED 定锚，之后只问变没变', async () => {
  const seen = [];
  const call = async input => {
    seen.push(input.system);
    return { text: seen.length === 1 ? '标题：做看板' + LF + '内容：人机共用' : '没变' };
  };
  const out = await foldAnchor({ slices: [users(10), users(10), users(10)], call });
  assert.ok(out.ok);
  assert.equal(out.anchor, '标题：做看板' + LF + '内容：人机共用');
  assert.equal(seen[0], SEED_PROMPT, '第一次必须是 SEED');
  assert.ok(seen.slice(1).every(s => s === STEP_PROMPT), '之后每次都是 STEP');
  assert.deepEqual(out.steps.map(s => s.kind), ['seed', 'keep', 'keep']);
});

await ok('判了「变了」才改锚', async () => {
  let n = 0;
  const call = async () => {
    n += 1;
    if (n === 1) return { text: '标题：做看板' + LF + '内容：人机共用' };
    if (n === 2) return { text: '没变' };
    return { text: '标题：改做会议纪要工具' + LF + '内容：自动整理对话' };
  };
  const out = await foldAnchor({ slices: [users(10), users(10), users(10)], call });
  assert.ok(out.anchor.includes('会议纪要'), '第三片判了变了，锚要跟着改');
  assert.deepEqual(out.steps.map(s => s.kind), ['seed', 'keep', 'change']);
});

await ok('带着已有的锚继续跑：第一片也走 STEP，不重新定锚', async () => {
  const seen = [];
  const call = async input => { seen.push(input.system); return { text: '没变' }; };
  const out = await foldAnchor({ prior: '标题：做看板' + LF + '内容：人机共用', slices: [users(10)], call });
  assert.equal(out.anchor, '标题：做看板' + LF + '内容：人机共用', '没变就原样');
  assert.equal(seen[0], STEP_PROMPT, '有锚时不该再用 SEED');
});

await ok('模型不给东西就报错，锚不丢', async () => {
  const out = await foldAnchor({ prior: '标题：做看板', slices: [users(10)], call: async () => ({ text: '' }) });
  assert.equal(out.ok, false);
  assert.equal(out.anchor, '标题：做看板', '失败也要把原来的锚交回来');
  assert.ok(out.reason);
});

await ok('什么都没给：不会假装成功', async () => {
  const out = await foldAnchor({ slices: [], call: async () => ({ text: '' }) });
  assert.equal(out.ok, false);
  assert.equal(out.anchor, '');
});

if (failures.length) {
  console.error(LF + failures.length + ' 项失败');
  process.exit(1);
}
console.log(LF + '全部通过：' + passed + ' 项');
