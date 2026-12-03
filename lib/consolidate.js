/**
 * 收纳（前半段）：把本工作区的贴士压缩梳理成看板草案。
 *
 * 这一步只生成草案、落成待确认的草稿；不写入看板库、不删除贴士。
 * 草案的每一条都要能独立读懂：第一段是摘要（以后被关联、被注入时取的就是它），
 * 后面才是详细补充。
 */
import fs from 'node:fs';
import path from 'node:path';

const LF = String.fromCharCode(10);

/** 收纳时喂给模型的材料上限（token）。到这儿就该收纳了。 */
export const CONSOLIDATE_BUDGET = 6000;

export const CONSOLIDATE_PROMPT = [
  '下面是一个工作区的全部贴士、这个工作区在做什么（中心卡），以及跟它相关的已有看板。',
  '',
  '先读懂贴士：它们是这个工作区里发生过的想法、判断、被否掉的方案、踩到的坑。',
  '',
  '然后回答一个问题：要把中心卡说的这件事做成，需要哪几件「可以单独落地」的工作？',
  '',
  '「可以单独落地」，四条全中才算：',
  '- 能单独交给一个人去做，不需要再拆',
  '- 能单独判断做完了没有',
  '- 有明确的产出，或者状态上能看见变化',
  '- 现在就能开始，不用等别的先完成',
  '',
  '拆的分寸：',
  '- 拆到「能单独落地」就停',
  '- 一条记录里塞了两件能分开推进的事，说明该拆',
  '- 但拆出来的某一条，如果正文只能写成「继续做 X」「处理 X 剩下的部分」，那是硬拆，并回去',
  '- 拆出来的某一条，如果凑不出「做什么、为什么、到什么程度」，太薄，并回去',
  '- 贴士只够描述一件工作，就只输出 1 条',
  '',
  '正文格式（重要）：',
  '- 第一段单独成段，只写「这件事是什么、现在到什么程度」，一两句话，能独立读懂。',
  '  以后别的看板关联到它、或者它被塞进上下文，取的就是这一段。',
  '- 空一行，写「详细补充：」，后面再写具体决定、被否掉的方案、验收标准、实现要点。',
  '- 不要写「我们讨论了」「试了 A 不行」这类过程废话。',
  '',
  '状态：设计阶段就已经干完的 → done；正在做的 → in_progress；还没开始的 → todo。只看贴士里的事实，不猜。',
  '',
  '格式：',
  '## 标题（一句话，说清这件工作是什么）',
  '第一段摘要',
  '',
  '详细补充：',
  '- ……',
  '状态：done / in_progress / todo',
].join(LF);

function draftsFile(dataDir) {
  return path.join(dataDir, 'consolidations.jsonl');
}

function newId() {
  return 'c-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

/** 看板正文的第一段——关联/注入时只取这一段。 */
export function firstParagraph(text, limit) {
  const body = String(text || '').trim();
  if (!body) return '';
  const head = body.split(/\n\s*\n/)[0] || body;
  const one = head.replace(/\s+/g, ' ').trim();
  const max = Number.isFinite(limit) ? limit : 220;
  return one.length > max ? one.slice(0, max) + '…' : one;
}

/** 拼收纳的输入：中心卡 + 贴士 + 相关看板（只给第一段）。 */
export function buildConsolidateMaterial({ what, content, tips, related }) {
  const parts = [
    '【中心卡】',
    '标题：' + String(what || ''),
    '内容：' + String(content || ''),
    '',
    '【贴士】',
  ];
  (tips || []).forEach((tip, index) => parts.push((index + 1) + '. ' + String(tip.text || '')));
  parts.push('', '【相关看板（只给第一段）】');
  if (!related || !related.length) {
    parts.push('（无）');
  } else {
    for (const item of related) {
      parts.push('#' + item.id + ' [' + (item.status || '') + '] ' + String(item.title || ''));
      parts.push('  ' + firstParagraph(item.body));
    }
  }
  return parts.join(LF);
}

const STATUS_ALIASES = {
  done: 'done', 已完成: 'done', 完成: 'done',
  in_progress: 'in_progress', '进行中': 'in_progress', 在做: 'in_progress',
  todo: 'todo', 待办: 'todo', 未开始: 'todo',
};

/**
 * 把模型输出解析成草案条目。
 * 结构：## 标题 / 第一段摘要 / 详细补充 / 状态
 */
export function parseConsolidation(text) {
  const body = String(text == null ? '' : text).trim();
  if (!body) return [];
  const entries = [];
  let current = null;
  let mode = 'summary';
  for (const rawLine of body.split(LF)) {
    const line = rawLine.trim();
    if (line.startsWith('## ')) {
      if (current) entries.push(current);
      current = { title: line.slice(3).trim(), summary: '', detail: '', status: 'todo' };
      mode = 'summary';
      continue;
    }
    if (!current) continue;
    if (/^状态[:：]/.test(line)) {
      const value = line.replace(/^状态[:：]\s*/, '').trim().toLowerCase();
      current.status = STATUS_ALIASES[value] || (value.includes('done') ? 'done' : value.includes('progress') ? 'in_progress' : 'todo');
      continue;
    }
    if (/^详细补充[:：]?$/.test(line)) { mode = 'detail'; continue; }
    if (!line) continue;
    if (mode === 'summary') current.summary += (current.summary ? LF : '') + line;
    else current.detail += (current.detail ? LF : '') + line;
  }
  if (current) entries.push(current);
  return entries.filter(entry => entry.title && (entry.summary || entry.detail));
}

/** 落一条草案（append-only）。 */
export function appendConsolidation(dataDir, draft) {
  const record = {
    v: 1,
    id: draft.id || newId(),
    workspaceId: String(draft.workspaceId || ''),
    sessionId: String(draft.sessionId || ''),
    createdAt: draft.createdAt || new Date().toISOString(),
    status: draft.status || 'pending',
    source: draft.source || {},
    entries: Array.isArray(draft.entries) ? draft.entries : [],
  };
  fs.mkdirSync(dataDir, { recursive: true });
  fs.appendFileSync(draftsFile(dataDir), JSON.stringify(record) + LF, 'utf8');
  return record;
}

/** 读所有草案（后写的覆盖先写的同 id）。 */
export function readConsolidations(dataDir) {
  let raw = '';
  try { raw = fs.readFileSync(draftsFile(dataDir), 'utf8'); } catch { return []; }
  const byId = new Map();
  for (const line of raw.split(LF)) {
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line);
      if (rec && rec.id) byId.set(rec.id, rec);
    } catch { /* 坏行跳过 */ }
  }
  return [...byId.values()];
}

/** 这个工作区最新一条待确认草案。 */
export function latestDraft(dataDir, workspaceId) {
  if (!workspaceId) return null;
  const mine = readConsolidations(dataDir).filter(d => d.workspaceId === workspaceId && d.status === 'pending');
  if (!mine.length) return null;
  return mine.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
}
