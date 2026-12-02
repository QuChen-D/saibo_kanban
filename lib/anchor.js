/**
 * 中心卡（北极星）的生成：先定目标，再逐片问「变没变」。
 *
 * 为什么不一次性压：一次性丢进去，材料里最近说的那些具体指令会把结论带走
 * （实测：60 条一片喂进去，得到的是「砍掉归档并调整表头」）。切成 10 条一片，
 * 第一片的第一个句子就是这个人要做的东西，段尾没有机会抢戏。
 *
 * 两条提示词各管一件事：
 *   SEED —— 只回答「这个人要做什么东西」，不许说他在改哪个功能。
 *   STEP —— 只判断「要做的东西变了没有」；新要求、砍功能、做到哪一步都不算变。
 */
const LF = String.fromCharCode(10);

export const SEED_PROMPT = [
  '下面是这段对话最开头的内容。',
  '只回答一个问题：这个人要做什么东西。不要说他在改哪个功能、提了哪些要求。',
  '输出两行文字，不要别的：',
  '标题：一句话，说清要做成什么',
  '内容：一段话，讲清为什么做、谁用、怎么用',
].join(LF);

export const STEP_PROMPT = [
  '只判断一件事：这个人要做的东西，变了没有。',
  '新加的规矩、新的要求、做到哪一步了、砍掉某个功能——这些都不算变，照样输出「没变」。',
  '真的换了目标，才输出改后的两行。',
  '要改的时候输出两行，不要别的：',
  '标题：一句话',
  '内容：一段话',
].join(LF);

/** 每片多少条用户消息。10 条是实测出来的：再多，段尾的具体指令就会盖住开头那句。 */
export const SLICE_USERS = 10;

/** 按「多少条用户消息一片」切。尾巴不满一片的先留着，等下次有新消息再一起算。 */
export function sliceByUsers(messages, perSlice) {
  const size = Number.isFinite(perSlice) && perSlice > 0 ? perSlice : SLICE_USERS;
  const out = [];
  let current = [];
  let users = 0;
  for (const message of messages || []) {
    if (!message || !message.text) continue;
    current.push(message);
    if (message.role === 'user') users += 1;
    if (users >= size) { out.push(current); current = []; users = 0; }
  }
  return { slices: out, rest: current };
}

export function renderSlice(messages) {
  return (messages || [])
    .map(line => '[' + line.turn + '] ' + (line.role === 'user' ? '用户：' : '助手：') + line.text)
    .join(LF);
}

/** 模型有时候会写成「标题：没变」，这也是没变，不能当成新锚。 */
function saysUnchanged(text) {
  const body = String(text || '').trim();
  if (!body) return true;
  const bare = body.replace(/^[#*\-\s]+/, '');
  if (/^没变/.test(bare)) return true;
  const title = body.split(LF).map(line => line.trim()).find(line => /^[#*\-\s]*标题[:：]/.test(line));
  if (title) {
    const value = title.replace(/^[#*\-\s]*标题[:：]\s*/, '').replace(/^[#*\-\s]+/, '').trim();
    if (/^(没变|未变|不变|unchanged|no change)/i.test(value)) return true;
  }
  return false;
}

/** 给外面用：这段文本是不是「没变」或者压根不是一个锚。 */
export function isUnchangedText(text) {
  return saysUnchanged(text);
}

/**
 * 折叠：没有锚就用 SEED 定一个，有锚就逐片问变没变。
 * call({ system, user }) -> { text, reason }
 */
export async function foldAnchor(options) {
  const slices = Array.isArray(options && options.slices) ? options.slices : [];
  const call = options && options.call;
  if (typeof call !== 'function') throw new Error('anchor: 缺 call');
  let anchor = options.prior ? String(options.prior).trim() : '';
  const steps = [];
  let reason = '';

  for (let index = 0; index < slices.length; index += 1) {
    const body = renderSlice(slices[index]);
    if (!anchor) {
      const out = await call({ system: SEED_PROMPT, user: body });
      const text = out && typeof out.text === 'string' ? out.text.trim() : '';
      if (!text) { reason = (out && out.reason) || 'empty-seed'; return { ok: false, anchor: '', steps, reason, seeded: false }; }
      anchor = text;
      steps.push({ slice: index + 1, changed: true, kind: 'seed' });
      continue;
    }
    const user = ['当前中心卡：', anchor, '', '下面是后来的一段：', body].join(LF);
    const out = await call({ system: STEP_PROMPT, user });
    const text = out && typeof out.text === 'string' ? out.text.trim() : '';
    if (!text) { reason = (out && out.reason) || 'empty-step'; return { ok: false, anchor, steps, reason, seeded: true }; }
    const unchanged = saysUnchanged(text);
    steps.push({ slice: index + 1, changed: !unchanged, kind: unchanged ? 'keep' : 'change' });
    if (!unchanged) anchor = text;
  }

  return { ok: Boolean(anchor), anchor, steps, reason: anchor ? '' : 'empty-anchor', seeded: steps.some(s => s.kind === 'seed') };
}
