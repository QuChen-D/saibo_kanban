/**
 * 事件台账：收纳之后留下来的「事情」。
 *
 * 一件事 = 一条走势 + 一串拐点。
 *   title    一句话说清这是什么
 *   summary  现在走的是哪条路、为什么走这条
 *   turns    拐点链，每条带时间，只增不改
 *
 * 时间用的是贴士落盘的时间（MM-DD HH:MM），不是轮次：
 * 轮次只在一次对话里有意义，换一个会话就认不出来了。
 *
 * 为什么 append-only：拐点记的是方向变过的地方，是历史。历史可以被推翻，不能被改写。
 * 每次更新写一条新版本，读取时按 id 取最后一条——和看板条目一个路子。
 *
 * 事件不进看板库。它是这一篇草稿的东西：草稿引用它，别处引用不到。
 * 要进看板，得由人确认，走草稿那条路。
 */
import fs from 'node:fs';
import path from 'node:path';

const LF = String.fromCharCode(10);
const LEDGER = 'events.jsonl';

function ledgerPath(dataDir) {
  return path.join(dataDir, LEDGER);
}

/** 时间戳：MM-DD HH:MM。拐点靠它当上下文，比序号稳。 */
export function timeStamp(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) return '';
  const pad = n => String(n).padStart(2, '0');
  return pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes());
}

/** 下一个事件号。事件号在工作区内唯一。 */
export function nextEventId(events) {
  const max = (Array.isArray(events) ? events : [])
    .reduce((n, e) => Math.max(n, Number(String(e && e.id || '').slice(1)) || 0), 0);
  return 'e' + (max + 1);
}

/** 落一条版本。调用方负责给 rev（旧 rev + 1）。 */
export function appendEvent(dataDir, event) {
  const record = {
    v: 1,
    workspaceId: String(event.workspaceId || ''),
    epoch: Number.isFinite(event.epoch) ? event.epoch : 1,
    id: String(event.id || ''),
    order: Number.isFinite(event.order) ? event.order : 0,
    title: String(event.title || '').trim(),
    summary: String(event.summary || '').trim(),
    turns: (Array.isArray(event.turns) ? event.turns : []).map(turn => ({
      when: String(turn && turn.when || '').trim(),
      text: String(turn && turn.text || '').trim(),
    })).filter(turn => turn.text),
    rev: Number.isFinite(event.rev) ? event.rev : 1,
    time: event.time || new Date().toISOString(),
    by: event.by || 'consolidate',
  };
  if (!record.workspaceId || !record.id) return null;
  fs.mkdirSync(dataDir, { recursive: true });
  fs.appendFileSync(ledgerPath(dataDir), JSON.stringify(record) + LF, 'utf8');
  return record;
}

/**
 * 读这个工作区的事件，按 id 取最后一条，按建立序排。
 *
 * 给 epoch 就只读这一代。中心卡换了目标就是换朝，换朝之后前文不从这一代里读——
 * 旧朝的东西不删，但也不串到新朝里来。
 */
export function readEvents(dataDir, workspaceId, options) {
  const wantEpoch = options && Number.isFinite(options.epoch) ? options.epoch : null;
  let raw = '';
  try { raw = fs.readFileSync(ledgerPath(dataDir), 'utf8'); } catch { return []; }
  const byId = new Map();
  let seq = 0;
  for (const line of raw.split(LF)) {
    if (!line.trim()) continue;
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    if (!rec || !rec.id) continue;
    if (workspaceId && rec.workspaceId !== workspaceId) continue;
    if (wantEpoch !== null && (Number(rec.epoch) || 1) !== wantEpoch) continue;
    seq += 1;
    // 一代之内 id 唯一；换朝之后 id 从头发，所以按「代 + id」认一条
    const key = (Number(rec.epoch) || 1) + ':' + rec.id;
    const prev = byId.get(key);
    if (prev && (prev.rev || 0) > (rec.rev || 0)) continue;
    const order = Number.isFinite(rec.order) && rec.order ? rec.order : (prev ? prev.order : seq);
    byId.set(key, { ...rec, order });
  }
  return [...byId.values()].sort((a, b) => (a.order - b.order) || String(a.id).localeCompare(String(b.id)));
}

/** 这个工作区有没有事件。 */
export function hasEvents(dataDir, workspaceId) {
  return readEvents(dataDir, workspaceId).length > 0;
}

/**
 * 把这一包的结果并进一件事。
 *
 * 只做三件事：补摘要、接拐点、抬版本。
 * 拐点接在后面，旧的按原样留着——不重写、不排序、不去重（同样的两句话可能就是两次转折）。
 */
export function mergeEvent(current, patch) {
  const turns = (current && Array.isArray(current.turns) ? current.turns : []).map(turn => ({ ...turn }));
  for (const turn of (patch && patch.turns) || []) {
    const text = String(turn && turn.text || '').trim();
    if (!text) continue;
    const when = String(turn && turn.when || '').trim();
    if (turns.some(t => t.text === text && t.when === when)) continue;
    turns.push({ when, text });
  }
  return {
    id: current ? current.id : patch.id,
    order: current ? current.order : (patch.order || 0),
    title: String((patch && patch.title) || (current && current.title) || '').trim(),
    summary: String((patch && patch.summary) || (current && current.summary) || '').trim(),
    turns,
    rev: ((current && current.rev) || 0) + 1,
  };
}

/** 一件事的正文：摘要 + 拐点链。草稿条目用它当详细补充。 */
export function renderEventBody(event) {
  const parts = [];
  const summary = String(event && event.summary || '').trim();
  if (summary) parts.push(summary);
  const turns = (event && event.turns) || [];
  if (turns.length) {
    parts.push('');
    parts.push('经过：');
    for (const turn of turns) {
      const when = turn.when ? turn.when + ' ' : '';
      parts.push('- ' + when + turn.text);
    }
  }
  return parts.join(LF).trim();
}
