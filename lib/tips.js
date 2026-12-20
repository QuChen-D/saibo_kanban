/**
 * 贴士：节略条目。
 *
 * 贴士不是索引、不是原料——它就是档案本身：读奏折那一刻顺手写下的摘要，
 * 台账 append-only 永不销毁，看板由它折叠生成。seq 指针回得去原文，那是审计链。
 */
import fs from 'node:fs';
import path from 'node:path';

const LF = String.fromCharCode(10);

/**
 * 收贴士的提示词。英文：DSH 原生提示词全是英文（中心卡期照抄成案在先），
 * 且 STATE 值天然是英文枚举，解析不用再翻译中文态名。
 *
 * 产出格式一行一条 `STATE | TITLE | CONTENT`——行解析最稳，
 * 模型组织段落就容易漏段，管道符给它一条死格式。
 */
export const TIP_PROMPT = [
  'You are the clerk of a kanban plugin. Distill this conversation turn into ledger notes.',
  '',
  'A turn = everything after the previous user message up to and including this user',
  'message (assistant replies, tool results), plus this user message itself.',
  '',
  'WHAT TO RECORD — only what got settled this turn:',
  '- Decisions made, plans proposed, requirements stated',
  '- What the user approved, rejected, or newly asked for',
  '- Rejected approaches too — they explain why the current path exists',
  '- Record what the assistant PROPOSED, not its explanations, examples, pleasantries',
  '- Record the content, never the process of discussing it',
  '- Open questions with no conclusion are not records — fold their intent into',
  '  the content of a related note instead',
  '',
  'FORMAT — one note per line, pipe-separated:',
  '  STATE | TITLE | CONTENT',
  '',
  '- TITLE: a short name for the thing (noun phrase, not a sentence)',
  '- CONTENT: write for a reader who never saw this turn — a colleague joining',
  '  the project next week. Plain sentences: what happened, what was decided,',
  '  and why. Use full names for schemes/files/things; unpack jargon on first',
  '  use. 1–3 sentences of information-dense readable prose — never telegraph',
  '  fragments or identifier soup. Test: read the line alone — if it cannot be',
  '  understood without this conversation, it is not written enough.',
  '  Name the scheme, the numbers, the error, who decided what.',
  '- One note per settled thing; several things = several lines',
  '- The same passage can feed several notes',
  '- Definitions, explanations, quoted text are not events — skip them',
  '- Nothing settled → output exactly: NONE',
  '',
  'STATE — pick exactly one:',
  '  NOTE     a settled fact (default — most lines)',
  '  TASK     an explicit next action was assigned (who does what).',
  '           "Discussed X" is never a task',
  '  DONE     a deliverable finished: version published, bug fixed, feature shipped.',
  '           "Figured it out" is not DONE',
  '  SHELVED  this whole line of work was shelved or abandoned.',
  '           A rejected *option* is not SHELVED — record it as NOTE in content',
  '  BLOCKED  explicitly stuck on something external: credentials, approval, a bug',
  '  RULE     a standing principle or a rejected path worth remembering',
  '           ("don\'t patch", "approach Y was vetoed"). Goes to the precedent',
  '           ledger, never onto the board'
].join(LF);

/**
 * 殷鉴判官的提示词：卡上板前撞出旧判词了，调一次看它是不是重蹈覆辙。
 * 只做提醒不做裁决——判三在人，它给的只是一条鉴注。
 */
export const PRECEDENT_PROMPT = [
  'You are the precedent judge of a kanban plugin. A work item is about to go on the board.',
  '',
  'You are given the new item and a list of past verdicts — shelved directions,',
  'rejected approaches, standing principles.',
  '',
  'Question: is the new item repeating something already tried-and-rejected,',
  'or violating a standing principle?',
  '',
  'Answer with exactly one line:',
  '- "CLEAR" if the item is unrelated or legitimately new',
  '- "WARN: <one sentence citing which precedent applies and why>" if it repeats',
  '  a known failure or violates a recorded principle',
  '',
  'Be conservative: only warn when the overlap is real, not merely topical.'
].join(LF);

/** 收纳容量：本工作区贴士总量的上限（token）。到 80% 提示，到 100% 该收纳了。 */
export const TIP_BUDGET = 6000;

/** 态值表：模型输出词 → 内部码。宽松认大小写和同义词，认不出的按「记」。 */
const STATE_OF = {
  note: 'note', '记': 'note',
  task: 'task', todo: 'task', '任务': 'task',
  done: 'done', '毕': 'done',
  shelved: 'shelved', shelf: 'shelved', '搁': 'shelved',
  blocked: 'blocked', '卡': 'blocked',
  rule: 'rule', '戒': 'rule'
};
export const TIP_STATES = ['note', 'task', 'done', 'shelved', 'blocked', 'rule'];

function stateOf(word) {
  return STATE_OF[String(word || '').trim().toLowerCase()] || 'note';
}

function tipsFile(dataDir) {
  return path.join(dataDir, 'tips.jsonl');
}

export function dismissFile(dataDir) {
  return path.join(dataDir, 'dismiss.jsonl');
}

function newId() {
  return 't-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

/**
 * 追加一条贴士。贴士归属草稿（workspaceId），草稿归属对话。
 * 本体只存一次：{id, title, content, state, source}——挂接走 index.jsonl
 * 指针，多挂不复制本体。text 字段保留为 content 的别名，兼容存量读法。
 */
export function appendTip(dataDir, tip) {
  const content = String(tip.content != null ? tip.content : tip.text || '').trim();
  const record = {
    v: 1,
    id: tip.id || newId(),
    time: tip.time || new Date().toISOString(),
    workspaceId: String(tip.workspaceId || ''),
    title: String(tip.title || '').trim(),
    content,
    text: content,
    state: TIP_STATES.includes(tip.state) ? tip.state : 'note',
    source: tip.source || {}
  };
  if (!record.content) return null;
  if (!record.title) record.title = content.slice(0, 40);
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
  // append-only：迁移/修订会追加同 id 的新行，末行盖前行——不折叠的话
  // 下游按 id 去重也拦不住多行（流水/折叠产物会凭空翻倍）。
  const byId = new Map();
  for (const line of raw.split(LF)) {
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line);
      if (rec && rec.id && (rec.content || rec.text)) {
        if (!rec.content && rec.text) rec.content = rec.text;
        if (!rec.text && rec.content) rec.text = rec.content;
        if (!rec.state) rec.state = 'note';
        if (!rec.title) rec.title = String(rec.content).slice(0, 40);
        byId.set(rec.id, { ...(byId.get(rec.id) || {}), ...rec });
      }
    } catch { /* 坏行跳过 */ }
  }
  return [...byId.values()];
}

/**
 * 销毁一批贴士：只留给旧格式清理（没有 seq 指针的贴士不可用）。
 * 正常管线永不销毁——贴士就是档案。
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

/** 改签：把一批贴士的事目标签改成 toMu（老格式贴士的 mu 字段，并目兜底用）。 */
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

/** 叉掉：只是这个工作区不想看，不销毁。累加次数给将来人工销毁当依据。 */
export function appendDismiss(dataDir, entry) {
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
 * 把模型输出拆成贴士：`STATE | TITLE | CONTENT` 一行一条。
 * 没有管道符的行按「记」收（CONTENT=整行）——宽松解析，收得到比收得齐重要。
 * 「NONE」「没有」和排版残片（围栏、目录树、标记符开头的行）直接弃。
 */
export function parseTips(text) {
  const body = String(text == null ? '' : text).trim();
  if (!body) return [];
  if (/^(none|没有)[.。!！]?$/i.test(body)) return [];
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
    if (/^(none|没有)[.。!！]?$/i.test(bullet)) continue;
    if (isFragmentLine(bullet)) continue;
    const parts = bullet.split('|').map(p => p.trim());
    if (parts.length >= 3 && /^(note|task|todo|done|shelved|shelf|blocked|rule|记|任务|毕|搁|卡|戒)$/i.test(parts[0])) {
      const content = parts.slice(2).join(' | ').trim();
      if (content) out.push({ state: stateOf(parts[0]), title: parts[1] || content.slice(0, 40), content });
      continue;
    }
    if (parts.length >= 2 && /^(note|task|todo|done|shelved|shelf|blocked|rule)$/i.test(parts[0])) {
      const content = parts.slice(1).join(' | ').trim();
      if (content) out.push({ state: stateOf(parts[0]), title: content.slice(0, 40), content });
      continue;
    }
    out.push({ state: 'note', title: bullet.slice(0, 40), content: bullet });
  }
  return out;
}

export function isFragmentLine(line) {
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
