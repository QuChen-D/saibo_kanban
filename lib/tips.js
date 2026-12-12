/**
 * 贴士：一句话索引条目。
 *
 * 跟看板的分工：看板是任务管理，贴士是索引——一句话说清这一轮某件事有什么新说法，
 * 再写上它属于事目表上的哪一条。用完即弃：内容进事稿，指针进台账。
 */
import fs from 'node:fs';
import path from 'node:path';

const LF = String.fromCharCode(10);

/**
 * 只负责「记料」，不负责「判断归属」。
 *
 * 挂签是排架员的活：贴士落地后由脚本拿它的话去检索事目表，挂得上挂、
 * 挂不上开新——目表不进上下文，每轮成本恒定。
 */
export const TIP_PROMPT = [
  '把这一个回合里发生的事情记成小纸条。一个回合 = 上一轮用户发话之后，到这一轮用户发话之间的全部内容（助手的回复、工具的结果），加上这一轮用户的话。',
  '',
  '【记什么】只记这一回合落定的事：',
  '- 提了什么方案、给了什么结论',
  '- 用户认了什么、否了什么、新提了什么要求',
  '- 被否掉的方案也要记——它解释了为什么现在走这条路',
  '- 助手的话只占内容不占腔调：记它「提了什么」，不抄它的解释、举例、客套',
  '- 不要复述过程，直接记内容',
  '',
  '【怎么记】每行一条一句话，就说这件事这一回合有什么新说法：',
  '- 一条只记一件事；一回合谈到几件就记几行',
  '- 同一段话可以同时是几件事的素材：每件事各记一行',
  '- 名词、答案、解释、原文片段不是事，不记',
  '- 没什么可记的，输出：没有',
].join(LF);

/** 收纳容量：本工作区贴士总量的上限（token）。到 80% 提示，到 100% 该收纳了。 */
export const TIP_BUDGET = 6000;

function tipsFile(dataDir) {
  return path.join(dataDir, 'tips.jsonl');
}

export function dismissFile(dataDir) {
  return path.join(dataDir, 'dismiss.jsonl');
}

function newId() {
  return 't-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

/** 追加一条贴士。贴士归属草稿（workspaceId），草稿归属对话。 */
export function appendTip(dataDir, tip) {
  const record = {
    v: 1,
    id: tip.id || newId(),
    time: tip.time || new Date().toISOString(),
    workspaceId: String(tip.workspaceId || ''),
    text: String(tip.text || '').trim(),
    mu: String(tip.mu || ''),
    newMu: String(tip.newMu || ''),
    source: tip.source || {},
  };
  if (!record.text) return null;
  fs.mkdirSync(dataDir, { recursive: true });
  fs.appendFileSync(tipsFile(dataDir), JSON.stringify(record) + '\n', 'utf8');
  return record;
}

/**
 * 只取这个草稿的贴士。
 * 老数据（归属字段还没加的时候写的）没有 workspaceId，按来源会话认回来——
 * 否则升级一次，之前的贴士就全看不见了。
 */
export function tipsOfWorkspace(tips, workspaceId, sessionIds) {
  if (!workspaceId) return [];
  const mine = new Set((sessionIds || []).filter(Boolean));
  return (Array.isArray(tips) ? tips : []).filter(tip => {
    if (tip.workspaceId) return tip.workspaceId === workspaceId;
    const from = tip.source && tip.source.sessionId;
    return Boolean(from) && mine.has(from);
  });
}

export function readTips(dataDir) {
  let raw = '';
  try { raw = fs.readFileSync(tipsFile(dataDir), 'utf8'); } catch { return []; }
  const out = [];
  for (const line of raw.split(LF)) {
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line);
      if (rec && rec.id && rec.text) out.push(rec);
    } catch { /* 坏行跳过 */ }
  }
  return out;
}

/**
 * 销毁一批贴士：收完纳，这一包的原材料就该走了。
 *
 * 前提是收纳已经成功——内容已经进了事件和摘要，贴士留着只是占地方，还会被下一包
 * 再收一遍，等于把同一段历史反复压。
 *
 * 原始聊天记录不在这一步的射程里：它是底料，写坏了还能重刷。
 */
export function removeTips(dataDir, ids) {
  const drop = new Set((Array.isArray(ids) ? ids : []).filter(Boolean));
  if (!drop.size) return 0;
  const all = readTips(dataDir);
  if (!all.length) return 0;
  const keep = all.filter(tip => !drop.has(tip.id));
  if (keep.length === all.length) return 0;
  const file = tipsFile(dataDir);
  const tmp = file + '.tmp';
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(tmp, keep.map(rec => JSON.stringify(rec) + LF).join(''), 'utf8');
  fs.renameSync(tmp, file);
  return all.length - keep.length;
}

/** 改签：把一批贴士的事目标签改成 toMu（并目、拆目时用）。整文件重写，跟 removeTips 一个路子。 */
export function retagTips(dataDir, ids, toMu) {
  const targets = new Set((Array.isArray(ids) ? ids : []).filter(Boolean));
  if (!targets.size || !toMu) return 0;
  const all = readTips(dataDir);
  let touched = 0;
  for (const tip of all) {
    if (targets.has(tip.id)) { tip.mu = toMu; touched += 1; }
  }
  if (!touched) return 0;
  const file = tipsFile(dataDir);
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, all.map(rec => JSON.stringify(rec) + LF).join(''), 'utf8');
  fs.renameSync(tmp, file);
  return touched;
}

/** 叉掉：只是这个工作区不想看，不销毁。累加次数给将来人工销毁当依据。 */export function appendDismiss(dataDir, entry) {
  const record = {
    v: 1,
    tipId: String(entry.tipId || ''),
    workspaceId: String(entry.workspaceId || ''),
    sessionId: String(entry.sessionId || ''),
    time: entry.time || new Date().toISOString(),
  };
  if (!record.tipId) return null;
  fs.mkdirSync(dataDir, { recursive: true });
  fs.appendFileSync(dismissFile(dataDir), JSON.stringify(record) + '\n', 'utf8');
  return record;
}

export function readDismiss(dataDir) {
  let raw = '';
  try { raw = fs.readFileSync(dismissFile(dataDir), 'utf8'); } catch { return []; }
  const out = [];
  for (const line of raw.split(LF)) {
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line);
      if (rec && rec.tipId) out.push(rec);
    } catch { /* 坏行跳过 */ }
  }
  return out;
}

/**
 * 把模型输出拆成贴士：每行一句，只记料不带签。
 * 归卷是脚本的事——贴士落盘前由检索决定挂哪个目（见 index.js 的 fileTips）。
 * 排版残片（围栏、目录树、标记符开头的行）直接弃。
 */
export function parseTips(text) {
  const body = String(text == null ? '' : text).trim();
  if (!body) return [];
  if (/^没有[。！.!]?$/.test(body)) return [];
  const out = [];
  for (const line of body.split(LF)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const bullet = trimmed
      .replace(/^[-*•]\s*/, '')
      .replace(/^\d+\s*[.、)）]\s*/, '')
      .replace(/^[（(]\d+[）)]\s*/, '')
      .trim();
    if (!bullet) continue;
    if (/^没有[。！.!]?$/.test(bullet)) continue;
    if (isFragmentLine(bullet)) continue;
    out.push({ text: bullet });
  }
  return out;
}

function isFragmentLine(line) {
  const t = String(line || '').trim();
  return !t || /^[`#*>\-–—|│├└─<\/\\~]/.test(t);
}

// ---------- token 估算 ----------

/** 粗略 token 估算：中文按 1 字 1 token（保守），英文按 0.3 token/字符。 */
export function estimateTokens(text) {
  const s = String(text || '');
  if (!s.length) return 0;
  const cjk = (s.match(/[一-龥]/g) || []).length;
  const latin = (s.match(/[A-Za-z0-9_.-]/g) || []).length;
  const punctuation = Math.max(0, s.length - cjk - latin);
  return Math.ceil(cjk + latin * 0.3 + punctuation * 0.6);
}
