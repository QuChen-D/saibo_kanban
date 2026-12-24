/**
 * 贴士：节略条目——链式架构版。
 *
 * 贴士是档案不是原料：读奏折那一刻顺手写下的摘要，append-only 永不销毁。
 * 归属零计算：贴属于它出生的那段会；会散贴束成卡，卡名由起名判官另起——
 * 贴级没有标题。seq 指针（source.seqLo/seqHi）是查原文的审计链，永存。
 */
import fs from 'node:fs';
import path from 'node:path';

const LF = String.fromCharCode(10);

/**
 * 收贴士+判边界的提示词。英文：DSH 原生提示词全是英文（成案在先），
 * STATE 值天然是英文枚举，解析不用再翻译中文态名。
 *
 * 一次调用三样产出：TOPIC（当前题换没换）、CLOSED（这段会散没散）、贴士行。
 * 判据：只看用户消息——换话题或肯定收口=散会，其余=续会。
 */
export const TIP_PROMPT = [
  'You keep minutes for a work kanban. Given one conversation turn — everything',
  'the assistant did and said since the previous user message, plus this user',
  'message — write ledger notes and say whether the discussion is still open.',
  '',
  'BOUNDARY — look at the user message only. A different topic, or an affirmative',
  'answer on the current one (agreeing, approving, giving the go-ahead), ends the',
  'discussion. Output two lines:',
  '',
  '  TOPIC  | unchanged | <the new topic — a short noun phrase>',
  '  CLOSED | yes | no',
  '',
  'NOTES — one per line: STATE | CONTENT',
  '',
  '- Record only what got settled: decisions, plans, requirements; what the user',
  '  approved or rejected — rejected approaches too, they explain why the',
  '  current path exists',
  '- Record what the assistant PROPOSED, not its explanations, examples,',
  '  pleasantries; record the content, never the process of discussing it',
  '- Open questions with no conclusion are not records — fold their intent',
  '  into the content of a related note instead',
  '- CONTENT: describe what was settled so a reader who never saw this',
  '  turn understands it. Answer the 5W1H the event actually has — who',
  '  did or decided what, when, where, why, how — whichever apply; never',
  '  force missing elements in. Write it as sentences told to a person,',
  '  not notation.',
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
  '           ("don\'t patch", "approach Y was vetoed")'
].join(LF);

/** 态值表：模型输出词 → 内部码。宽松认大小写和同义词，认不出的按「记」。 */
const STATE_OF = {
  note: 'note', '记': 'note',
  task: 'task', todo: 'task', '任务': 'task',
  done: 'done', '毕': 'done',
  shelved: 'shelved', shelf: 'shelved', '搁': 'shelved',
  blocked: 'blocked', '卡': 'blocked',
  rule: 'rule', '戒': 'rule'
};
const TIP_STATES = ['note', 'task', 'done', 'shelved', 'blocked', 'rule'];

function stateOf(word) {
  return STATE_OF[String(word || '').trim().toLowerCase()] || 'note';
}

function tipsFile(dataDir) {
  return path.join(dataDir, 'tips.jsonl');
}

function newId() {
  return 't-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

/**
 * 追加一条贴士。新格式没有 title——归属=出生的会，卡名另起；
 * 老数据带 title 的照收。text 字段保留为 content 别名，兼容存量读法。
 */
export function appendTip(dataDir, tip) {
  const content = String(tip.content != null ? tip.content : tip.text || '').trim();
  const record = {
    v: 1,
    id: tip.id || newId(),
    time: tip.time || new Date().toISOString(),
    workspaceId: String(tip.workspaceId || ''),
    content,
    text: content,
    state: TIP_STATES.includes(tip.state) ? tip.state : 'note',
    source: tip.source || {}
  };
  if (tip.title) record.title = String(tip.title).trim();
  if (!record.content) return null;
  fs.mkdirSync(dataDir, { recursive: true });
  fs.appendFileSync(tipsFile(dataDir), JSON.stringify(record) + '\n', 'utf8');
  return record;
}

/**
 * 只取这个车间的贴士。
 * 老数据（归属字段还没加的时候写的）没有 workspaceId，按来源会话认回来。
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
  // append-only：迁移/修订会追加同 id 的新行，末行盖前行
  const byId = new Map();
  for (const line of raw.split(LF)) {
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line);
      if (rec && rec.id && (rec.content || rec.text)) {
        if (!rec.content && rec.text) rec.content = rec.text;
        if (!rec.text && rec.content) rec.text = rec.content;
        if (!rec.state) rec.state = 'note';
        // 下游 38 处读 tip.title——新贴没标题就取内容头，读法全不用改
        if (!rec.title) rec.title = String(rec.content).slice(0, 40);
        byId.set(rec.id, { ...(byId.get(rec.id) || {}), ...rec });
      }
    } catch { /* 坏行跳过 */ }
  }
  return [...byId.values()];
}

/**
 * 把模型输出拆成贴士。新格式 `STATE | CONTENT` 一行一条；
 * 老格式 `STATE | TITLE | CONTENT` 的三段行照收（title 留着当显示名）。
 * 「NONE」「没有」和排版残片直接弃；没有管道符的行按「记」收。
 */
export function parseTips(text) {
  const body = String(text == null ? '' : text).trim();
  if (!body) return [];
  if (/^(none|没有)[.。!！]?$/i.test(body)) return [];
  const out = [];
  const isState = s => /^(note|task|todo|done|shelved|shelf|blocked|rule|记|任务|毕|搁|卡|戒)$/i.test(s);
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
    if (/^(topic|closed)\s*\|/i.test(bullet)) continue; // 判词行不是贴士
    const parts = bullet.split('|').map(p => p.trim());
    if (parts.length >= 3 && isState(parts[0])) {
      // 老格式三段：STATE | TITLE | CONTENT
      const content = parts.slice(2).join(' | ').trim();
      if (content) out.push({ state: stateOf(parts[0]), title: parts[1], content });
      continue;
    }
    if (parts.length >= 2 && isState(parts[0])) {
      // 新格式两段：STATE | CONTENT——title 从内容头合成，喂还活着的旧读法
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

/**
 * 拆边界判词：`TOPIC | unchanged|新题` 和 `CLOSED | yes|no` 两行。
 * topic=null 表示 unchanged；closed=null 表示这轮没判。
 */
export function parseBoundary(text) {
  const out = { topic: null, closed: null };
  for (const line of String(text == null ? '' : text).split(LF)) {
    const m = line.trim().match(/^(topic|closed)\s*\|\s*(.+)$/i);
    if (!m) continue;
    const val = m[2].trim();
    if (m[1].toLowerCase() === 'topic') {
      if (!/^(unchanged|same|不变|同题)[.。]?$/i.test(val)) out.topic = val;
    } else {
      out.closed = /^(yes|是|true|闭|散)/i.test(val) ? true
        : /^(no|否|false|续|开)/i.test(val) ? false : null;
    }
  }
  return out;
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
