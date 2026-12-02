import fs from 'node:fs';
import path from 'node:path';

const LF = String.fromCharCode(10);

/**
 * DSH 压缩器那条提示词，一个字不改。
 * 它能产出「这个人到底要干什么」的结构化摘要，我们复刻的就是这个能力。
 */
export const COMPACT_PROMPT = [
  'You are now acting as a compaction engine for this AI coding assistant. Condense the conversation ABOVE into a structured checkpoint that lets another model resume the work with no loss of essential context.',
  '',
  'Output EXACTLY the Markdown structure below: keep every section, in order. Use terse bullets, not prose paragraphs. Write "(none)" for an empty section — never drop a section.',
  '',
  '## Primary Request and Intent',
  "- [the user's original and evolving goals; quote verbatim where the exact wording matters]",
  '## Key Technical Concepts',
  '## Files and Code',
  '## Errors and Fixes',
  '## Pending Jobs',
  '## Current Work',
  '## Next Step',
  '## Critical Context',
  '- [decisions and their rationale, constraints, user preferences, open questions, data needed to continue]',
  '',
  'Rules:',
  '- Write concise English engineering prose. Preserve exact file paths, commands, error strings, identifiers, numeric values, function signatures, and syntax fragments.',
  '- Capture user feedback and explicit instructions faithfully, especially corrections.',
  '- Do NOT mention this summarization request or that the context was compacted.',
  '- Output only the checkpoint text: do not call any tool or take any other action.',
  '- If the conversation already contains a <compacted-summary> block, it is a PRIOR checkpoint. Do not copy it forward verbatim: preserve still-true facts, drop stale ones, and merge newer information into a single consolidated summary under the same structure.',
].join(LF);

/**
 * 摘要交回去的编排，同样原样照抄 DSH：
 * 一句声明 + <compacted-summary> 包起来的整份摘要。
 * 那句声明的意思是「这是既成背景，在此基础上继续，不要复述」。
 */
export const CHECKPOINT_PREAMBLE = 'This is an automatically generated checkpoint condensing an earlier span of the conversation to free up context. Treat the captured context as established background and build on it without restating it. Continue the task directly from the messages that follow, without acknowledging this checkpoint.';

export const SUMMARY_OPEN_TAG = '<compacted-summary>';
export const SUMMARY_CLOSE_TAG = '</compacted-summary>';

/** 和 DSH 的 frameSummary 一样：声明 + 整份摘要，一个字不裁。 */
export function frameCheckpoint(summary) {
  const body = String(summary == null ? '' : summary);
  return [
    CHECKPOINT_PREAMBLE,
    '',
    SUMMARY_OPEN_TAG,
    body,
    SUMMARY_CLOSE_TAG,
  ].join(LF);
}

export const SUMMARY_SECTIONS = [
  'Primary Request and Intent',
  'Key Technical Concepts',
  'Files and Code',
  'Errors and Fixes',
  'Pending Jobs',
  'Current Work',
  'Next Step',
  'Critical Context',
];

const DEFAULT_MAX_CHARS = 200000;

function summariesDir(dataDir) {
  return path.join(dataDir, 'session_summary');
}

function safeName(sessionId) {
  const id = String(sessionId || '').trim();
  if (!id) return '';
  return id.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120);
}

export function summaryPath(dataDir, sessionId) {
  const name = safeName(sessionId);
  if (!name) return '';
  return path.join(summariesDir(dataDir), name + '.json');
}

/** 读这个会话已经存下的东西；没有就返回 null。0.9.6 之前存的是 summary，之后存的是 anchor。 */
export function readSummary(dataDir, sessionId) {
  const file = summaryPath(dataDir, sessionId);
  if (!file) return null;
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const hasSummary = typeof parsed.summary === 'string' && parsed.summary.trim();
    const hasAnchor = typeof parsed.anchor === 'string' && parsed.anchor.trim();
    if (!hasSummary && !hasAnchor) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** 写回：先写临时文件再改名，半截文件不会顶掉好的那一版。 */
export function writeSummary(dataDir, sessionId, record) {
  const file = summaryPath(dataDir, sessionId);
  if (!file) throw new Error('compact: 会话 id 不能为空');
  fs.mkdirSync(summariesDir(dataDir), { recursive: true });
  const body = JSON.stringify({ ...record, sessionId, updatedAt: new Date().toISOString() });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, body, 'utf8');
  fs.renameSync(tmp, file);
  return file;
}

export function listSummaries(dataDir) {
  const dir = summariesDir(dataDir);
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      if (parsed && parsed.sessionId) out.push(parsed);
    } catch { /* 坏文件跳过 */ }
  }
  return out;
}

/**
 * 一次压缩调用的消息数组，形状照 DSH：
 *   1. 有上一份摘要，就先放一条 user 消息：声明 + <compacted-summary> 包住它
 *   2. 这一段对话本身，保持 role 交替
 *   3. 最后追加一条独立的 user 消息，内容就是那条指令
 * DSH 原话是 "Condense the conversation ABOVE"，指的就是第 2 步那些消息。
 */
export function buildCompactMessages(prior, messages) {
  const out = [];
  if (prior && String(prior).trim()) {
    out.push({ role: 'user', content: frameCheckpoint(prior) });
  }
  for (const message of messages || []) {
    if (!message || !message.text) continue;
    out.push({ role: message.role === 'assistant' ? 'assistant' : 'user', content: message.text });
  }
  out.push({ role: 'user', content: COMPACT_PROMPT });
  return out;
}

/** 按「多少条用户消息一段」切——成功案例就是这么切的（每 60 条用户消息一段）。 */
export function chunkByUsers(messages, perChunk) {
  const size = Number.isFinite(perChunk) && perChunk > 0 ? perChunk : 60;
  const chunks = [];
  let current = [];
  let users = 0;
  for (const message of messages || []) {
    if (!message || !message.text) continue;
    current.push(message);
    if (message.role === 'user') users += 1;
    if (users >= size) { chunks.push(current); current = []; users = 0; }
  }
  if (current.length) chunks.push(current);
  return chunks;
}

/**
 * 按字符预算切段。太长的单条消息硬切成几块，不丢内容。
 * 预算按字符算，是因为这里不该依赖某一家 tokenizer；200k 字符约 55k token。
 */
export function segmentMessages(messages, maxChars) {
  const limit = Number.isFinite(maxChars) && maxChars > 0 ? maxChars : DEFAULT_MAX_CHARS;
  const segments = [];
  let current = [];
  let size = 0;
  const push = () => {
    if (current.length) { segments.push(current); current = []; size = 0; }
  };
  for (const message of messages) {
    if (!message || !message.text) continue;
    let text = message.text;
    while (text.length > limit) {
      push();
      segments.push([{ role: message.role, text: text.slice(0, limit) }]);
      text = text.slice(limit);
    }
    const cost = text.length + 8;
    if (size + cost > limit) push();
    current.push({ role: message.role, text });
    size += cost;
  }
  push();
  return segments;
}

/**
 * 只取缓存游标之后的那些话。
 * 游标只在同一来源下有效——盘上的 seq 和运行时的序号不是一个东西，不能混。
 */
export function pendingMessages(cached, source, messages) {
  const list = Array.isArray(messages) ? messages : [];
  const same = Boolean(cached && cached.source === source);
  const cursor = same && Number.isFinite(Number(cached.cursorSeq)) ? Number(cached.cursorSeq) : -1;
  return list.filter(message => (Number(message && message.seq) || 0) > cursor);
}

/** 从模型返回里取出那 8 节；返回第一节能用的位置，够判断形状就行。 */
export function parseSummary(text) {
  const body = String(text == null ? '' : text).trim();
  if (!body) return { ok: false, summary: '', missing: SUMMARY_SECTIONS.slice() };
  const missing = [];
  for (const section of SUMMARY_SECTIONS) {
    if (!new RegExp('^##\\s*' + section.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*$', 'm').test(body)) {
      missing.push(section);
    }
  }
  return { ok: missing.length === 0, summary: body, missing };
}

/**
 * 折叠：n=0 时 prior 是空串，退化成第一次压；之后每次都是「旧摘要 + 新增量」。
 * 调用方给一个 call({ messages, maxTokens, timeoutMs }) -> { text, reason }。
 *
 * 每次调用后按 DSH 的规矩校验一遍：摘要必须比被压的内容小，不然等于没压。
 */
export async function compactMessages(options) {
  const messages = Array.isArray(options && options.messages) ? options.messages : [];
  const call = options && options.call;
  if (typeof call !== 'function') throw new Error('compact: 缺 call');
  let prior = options.prior ? String(options.prior) : '';
  let segments = Number.isFinite(options.usersPerSegment) && options.usersPerSegment > 0
    ? chunkByUsers(messages, options.usersPerSegment)
    : segmentMessages(messages, options.maxChars);
  if (!segments.length) segments = [];

  const calls = [];
  const snapshots = [];
  let reason = '';
  let totalInputChars = 0;
  for (let index = 0; index < segments.length; index += 1) {
    const payload = buildCompactMessages(prior, segments[index]);
    const inputChars = segments[index].reduce((sum, item) => sum + item.text.length, 0);
    totalInputChars += inputChars;
    const out = await call({ messages: payload, maxTokens: options.maxTokens || 65536, timeoutMs: options.timeoutMs || 600000 });
    const text = out && typeof out.text === 'string' ? out.text.trim() : '';
    if (!text) { reason = (out && out.reason) || 'empty-summary'; break; }
    const parsed = parseSummary(text);
    if (!parsed.summary) { reason = 'shape:empty'; break; }
    prior = parsed.summary;
    snapshots.push(prior);
    calls.push({ chars: inputChars, missing: parsed.missing });
  }

  // DSH 那条校验：摘要必须比被压的内容小，不然等于没压。比的是总量，不是某一段——
  // 折叠时最后一段可能只有几百字，摘要当然比它大。
  if (calls.length === segments.length && prior && totalInputChars > 0 && prior.length >= totalInputChars) {
    reason = 'not-smaller:' + prior.length + '>=' + totalInputChars;
  }

  const ok = calls.length === segments.length && Boolean(prior) && !reason;
  return {
    ok,
    summary: ok ? prior : '',
    // 每一段压完时的那份摘要。折叠会让前面的内容被后面稀释，
    // 所以提炼的时候要把这几份一起用，不能只取最后一份。
    snapshots: ok ? snapshots : [],
    segments: segments.length,
    calls,
    reason: ok ? '' : (reason || 'empty-summary'),
  };
}

/** 摘要里某一节；没有就返回空串。 */
export function sectionText(summary, name) {
  const text = String(summary || '');
  const at = text.search(new RegExp('^##\\s*' + String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*$', 'm'));
  if (at < 0) return '';
  const rest = text.slice(at);
  const end = rest.slice(1).search(/^##\s/m);
  const body = end < 0 ? rest : rest.slice(0, end + 1);
  return body.replace(/^##[^\n]*\n?/, '').trim();
}

/** 摘要里「这个人要什么」那一节，中心卡的主料。 */
export function intentSection(summary) {
  return sectionText(summary, 'Primary Request and Intent');
}
