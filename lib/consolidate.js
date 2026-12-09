/**
 * 收纳：一包贴士 → 归属到事件 → 长编 → 拐点 + 摘要。
 *
 * 三段的顺序不能换：
 *   1 聚合   模型只做归位：这条贴士属于哪件事。不判断重要性。
 *   2 长编   纯脚本：按归属分组、组内按时间排、原文一字不改。不花模型。
 *   3 总结   模型看长编：方向变了的地方记成拐点，其余压成这件事的现状。
 *
 * 为什么长编不交给模型：它是一个排版动作。交给模型，它会顺手改写，还会把全文
 * 再吐一遍——钱和内容都白花。
 *
 * 为什么拐点只增不改：拐点记的是方向变过的地方，是历史。旧的一条被新的一条覆盖，
 * 以后就再也拦不住「这个方案我们试过」。
 */
import fs from 'node:fs';
import path from 'node:path';
import { timeStamp } from './events.js';

const LF = String.fromCharCode(10);

/** 一包的容量（token）。到这儿就切一刀，跟朝代断代一样，是人定的。 */
export const PACK_BUDGET = 5000;

/** 贴士的时间标记：拿不到原始时间就退回落盘顺序号，保证每条都有个能指认的坐标。 */
export function stampOf(tip, fallback) {
  const at = timeStamp(tip && tip.time);
  if (at) return at;
  return '#' + (Number.isFinite(fallback) ? fallback + 1 : 0);
}

/** 聚合：只归位，不判断。 */
export const ASSIGN_PROMPT = [
  '下面是一个工作区已经有的事件，和这一包新的贴士（带编号和时间，按时间先后）。',
  '',
  '把每一条贴士归到事件上。',
  '',
  '- 属于已有事件的，写它的编号（e1、e2……）。',
  '- 不属于任何一件的，新开一个事件，写成：新：<一句话说清这是什么>',
  '',
  '判据：同一件事。同一件事的做法、判断、踩过的坑，都算同一件。',
  '只是相关、但改了一件不影响另一件的，是两件事。',
  '',
  '输出，一行一条，不要别的话：',
  '1 e3',
  '2 e3',
  '3 新：……',
].join(LF);

/** 总结：从长编里找新增拐点，重写现状摘要。 */
export const SUMMARY_PROMPT = [
  '下面是一个工作区已经记下的事件（每件的摘要和拐点），和这一包的长编。',
  '长编已经按事件分好组、组内按时间排好。',
  '',
  '逐件事处理。',
  '',
  '一、找新增的拐点。方向变了才算拐点，方向变只有这四种：',
  '  换了方案 / 否掉了原来要走的路 / 目标变了 / 又走回以前走过的路。',
  '  只是推进进度、补充细节、在同一个方向下做下一步——都不算方向变，不要记成拐点。',
  '',
  '二、每条拐点写成一段话，把两段都讲清楚：',
  '  A：原来那段在干什么、为什么走这条路',
  '  B：后来因为什么变了、变成什么、现在走到哪',
  '  不要抄贴士原文。开头用材料里给的那个时间，写成 [时间]。',
  '',
  '三、写摘要：这件事现在走的是哪条路、为什么走这条。简明扼要。',
  '',
  '四、以前的拐点不要重写、不要复述，只输出这一包新出现的。',
  '',
  '输出每件事（一件事一段，没新增拐点就写「无」）：',
  '',
  '## e1',
  '摘要：……',
  '新拐点：',
  '- [09-12 15:03] ……',
  '## e2',
  '摘要：……',
  '新拐点：无',
].join(LF);

/** 按预算把贴士切成若干包。一包就是一个收纳单元。 */
export function planPacks(tips, budget, measure) {
  const size = Number.isFinite(budget) ? budget : PACK_BUDGET;
  const weigh = typeof measure === 'function' ? measure : text => String(text || '').length;
  const list = Array.isArray(tips) ? tips : [];
  const packs = [];
  let cur = [];
  let used = 0;
  for (const tip of list) {
    const n = Math.max(1, weigh(tip.text));
    if (used + n > size && cur.length) {
      packs.push({ tips: cur, tokens: used });
      cur = [];
      used = 0;
    }
    cur.push(tip);
    used += n;
  }
  if (cur.length) packs.push({ tips: cur, tokens: used });
  return packs;
}

/**
 * 聚合的材料：中心卡（纲）+ 已有事件 + 这一包的贴士。
 *
 * 中心卡要带上：没有它，模型判「这是不是同一件事」只能靠贴士字面，
 * 事件颗粒度就飘——同一件事会被拆成好几件，也会把不相干的两件并成一件。
 *
 * 已有事件只给编号和标题，不给摘要：这一步只判断归属，不需要知道每件写到哪了。
 */
export function buildAssignMaterial(events, tips, context) {
  const known = Array.isArray(events) ? events : [];
  const what = String((context && context.what) || '').trim();
  const content = String((context && context.content) || '').trim();
  const parts = [];
  if (what || content) {
    parts.push('【这个工作区在做什么】');
    if (what) parts.push(what);
    if (content) parts.push(content);
    parts.push('');
  }
  parts.push('【已有事件】');
  if (!known.length) parts.push('（还没有事件，全部新开）');
  else for (const event of known) parts.push(String(event.id) + ' ' + String(event.title || ''));
  parts.push('', '【这一包的贴士】');
  (tips || []).forEach((tip, index) => {
    parts.push((index + 1) + '. [' + stampOf(tip, index) + '] ' + String(tip.text || '').trim());
  });
  return parts.join(LF);
}

/**
 * 拆归属表。认三种写法：`1 e3`、`2 新：…`、`3 e1 新：…`
 * （模型给新事件顺手编号是常态，认不出来整包就白跑了。）
 */
export function parseAssign(text, count) {
  const map = new Map();
  for (const rawLine of String(text == null ? '' : text).split(LF)) {
    const m = rawLine.trim().match(/^(\d+)\s*[.、:：]?\s*([\s\S]+)$/);
    if (!m) continue;
    const no = Number(m[1]);
    if (!Number.isFinite(no) || no < 1 || no > count) continue;
    let rest = m[2].trim();
    const idMatch = rest.match(/^(e\d+)\s*/);
    const id = idMatch ? idMatch[1] : '';
    if (idMatch) rest = rest.slice(idMatch[0].length);
    const newMatch = rest.match(/新[:：]\s*(.+)$/);
    const newTitle = newMatch ? newMatch[1].trim() : '';
    if (!id && !newTitle) continue;
    map.set(no, { id, newTitle });
  }
  return map;
}

/**
 * 拼长编：按归属把贴士分到事件下，组内按轮次排。纯函数，不花模型。
 *
 * 新事件的号由这里发：模型给的号没被占用就用它的，否则顺序补。
 * 同名的新事件只建一件——模型爱把同一件事说好几遍。
 */
export function planAssignments(assign, tips, existing, nextIdOf) {
  const known = Array.isArray(existing) ? existing : [];
  const titleOfId = new Map(known.map(event => [event.id, event.title]));
  const idOfTitle = new Map(known.map(event => [event.title, event.id]));
  let seq = known.reduce((n, event) => Math.max(n, Number(String(event.id || '').slice(1)) || 0), 0);
  const nextId = typeof nextIdOf === 'function' ? nextIdOf : () => { seq += 1; return 'e' + seq; };

  const created = [];
  for (const [, target] of assign) {
    if (!target || !target.newTitle) continue;
    if (idOfTitle.has(target.newTitle)) continue;
    let id = target.id && !titleOfId.has(target.id) ? target.id : '';
    if (!id) id = nextId(known.concat(created.map(c => ({ id: c.id }))));
    if (!id) continue;
    idOfTitle.set(target.newTitle, id);
    titleOfId.set(id, target.newTitle);
    created.push({ id, title: target.newTitle });
  }

  const buckets = new Map();
  (tips || []).forEach((tip, index) => {
    const target = assign.get(index + 1);
    if (!target) return;
    let id = '';
    if (target.newTitle) id = idOfTitle.get(target.newTitle) || '';
    else if (titleOfId.has(target.id)) id = target.id;
    if (!id) return;
    if (!buckets.has(id)) buckets.set(id, []);
    buckets.get(id).push(tip);
  });

  const long = [...buckets.entries()].map(([id, list]) => ({
    id,
    title: titleOfId.get(id) || id,
    tips: list
      .map((tip, index) => ({ ...tip, when: stampOf(tip, index) }))
      .sort((a, b) => String(a.when).localeCompare(String(b.when))),
  }));
  return { long, created };
}

/** 总结的材料：已有事件给摘要和拐点链，后面接这一包的长编。 */
export function buildSummaryMaterial(events, long) {
  const known = Array.isArray(events) ? events : [];
  const parts = ['【已有事件】'];
  if (!known.length) parts.push('（无）');
  for (const event of known) {
    parts.push('## ' + event.id + ' ' + String(event.title || ''));
    parts.push('摘要：' + (String(event.summary || '').trim() || '（还没有摘要）'));
    parts.push('拐点：');
    const turns = event.turns || [];
    if (!turns.length) parts.push('- （无）');
    else for (const turn of turns) parts.push('- ' + (turn.when ? turn.when + ' ' : '') + turn.text);
    parts.push('');
  }
  parts.push('【这一包的长编】');
  for (const item of (long || [])) {
    parts.push('## 事件：' + String(item.title || ''));
    for (const tip of item.tips) {
      parts.push('- [' + (tip.when || '') + '] ' + String(tip.text || '').trim());
    }
    parts.push('');
  }
  return parts.join(LF).trim();
}

/** 拆总结：## eN / 摘要 / 新拐点。拐点带轮次。 */
export function parseSummary(text) {
  const out = new Map();
  let current = null;
  let mode = '';
  for (const rawLine of String(text == null ? '' : text).split(LF)) {
    const line = rawLine.trim();
    const head = line.match(/^#{1,4}\s*(e\d+)\b/);
    if (head) {
      current = { id: head[1], summary: '', turns: [] };
      out.set(current.id, current);
      mode = '';
      continue;
    }
    if (!current) continue;
    const sum = line.match(/^摘要[:：]\s*(.*)$/);
    if (sum) { current.summary = sum[1].trim(); mode = 'summary'; continue; }
    if (/^新拐点[:：]?/.test(line)) { mode = 'turns'; continue; }
    if (!line) continue;
    if (mode === 'turns') {
      const item = line.replace(/^[-*]\s*/, '').trim();
      if (!item || /^[（(]?无[）)]?$/.test(item)) continue;
      const when = item.match(/^\[([^\]]+)\]\s*/);
      const at = when ? when[1].trim() : '';
      const body = when ? item.slice(when[0].length).trim() : item;
      if (body) current.turns.push({ when: at, text: body });
      continue;
    }
    if (mode === 'summary') current.summary += line;
  }
  return out;
}

// ---------- 草稿：收纳产出的看板草案（待确认，不入看板库） ----------

/** 看板正文的第一段——关联/注入时只取这一段。 */
export function firstParagraph(text, limit) {
  const body = String(text || '').trim();
  if (!body) return '';
  const head = body.split(/\n\s*\n/)[0] || body;
  const one = head.replace(/\s+/g, ' ').trim();
  const max = Number.isFinite(limit) ? limit : 220;
  return one.length > max ? one.slice(0, max) + '…' : one;
}

function draftsFile(dataDir) {
  return path.join(dataDir, 'consolidations.jsonl');
}

let idSeq = 0;
function newId() {
  // 同一毫秒里连落两条时，光靠 Date.now + Math.random 有极小概率撞车；
  // 撞了就是「后写的盖掉先写的」，草稿会凭空少一条。加个自增兜住。
  idSeq = (idSeq + 1) % 1296;
  return 'c-' + Date.now().toString(36) + idSeq.toString(36) + Math.random().toString(36).slice(2, 6);
}

/**
 * 把模型输出解析成草案条目。
 * 结构：## 标题 / 第一段摘要 / 详细补充 / 状态
 *
 * 老格式，留着是为了还能读以前落的草稿。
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

const STATUS_ALIASES = {
  done: 'done', 已完成: 'done', 完成: 'done',
  in_progress: 'in_progress', '进行中': 'in_progress', 在做: 'in_progress',
  todo: 'todo', 待办: 'todo', 未开始: 'todo',
};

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

/** 读所有草案（后写的覆盖先写的同 id）。lineOrder 记落盘顺序，认「最新」用它。 */
export function readConsolidations(dataDir) {
  let raw = '';
  try { raw = fs.readFileSync(draftsFile(dataDir), 'utf8'); } catch { return []; }
  const byId = new Map();
  let line = 0;
  for (const text of raw.split(LF)) {
    if (!text.trim()) continue;
    try {
      const rec = JSON.parse(text);
      if (!rec || !rec.id) continue;
      line += 1;
      byId.set(rec.id, { ...rec, lineOrder: line });
    } catch { /* 坏行跳过 */ }
  }
  return [...byId.values()];
}

/** 这个工作区最新一条待确认草案。 */
export function latestDraft(dataDir, workspaceId) {
  if (!workspaceId) return null;
  const mine = readConsolidations(dataDir).filter(d => d.workspaceId === workspaceId && d.status === 'pending');
  if (!mine.length) return null;
  // 按落盘顺序认最新：同一毫秒里连落两条时，createdAt 分不出先后
  return mine.sort((a, b) => (b.lineOrder || 0) - (a.lineOrder || 0))[0];
}

/**
 * 事件 → 看板草案条目。
 *
 * 有拐点的才成条：这件事改过方向，就有值得摆上板的东西。
 * 没拐点的，它只是「还在走」，留在摘要里，不占一条。
 */
export function eventsToDraftEntries(events) {
  const list = Array.isArray(events) ? events : [];
  return list
    .filter(event => Array.isArray(event.turns) && event.turns.length)
    .map(event => ({
      title: String(event.title || '').trim(),
      summary: String(event.summary || '').trim(),
      detail: (event.turns || []).map(turn => '- ' + (turn.when ? turn.when + ' ' : '') + turn.text).join(LF),
      status: 'todo',
      eventId: event.id,
    }))
    .filter(entry => entry.title);
}
