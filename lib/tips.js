/**
 * 贴士：无主的记忆碎片。
 *
 * 跟看板的分工：看板是任务管理（只在收口时产生），贴士是过程中冒出来的想法、判断、设计、坑。
 * 贴士不归属任何工作区；工作区只是「引用」它，叉掉也不销毁它。
 * 销毁的时机是收口——那之前，贴士只是原材料。
 */
import fs from 'node:fs';
import path from 'node:path';

const LF = String.fromCharCode(10);

/**
 * 只负责「记」，不负责「判断」。
 *
 * 这一层只看到一轮，没有资格决定哪句重要；什么值得留、什么已经过时，
 * 交给收纳那一步——它有 5000 token 的视野。
 *
 * 所以这里不写：负面清单、长度限制、语气要求、状态格式。
 * 只留三件事：用户那句话怎么读、单位是什么、写出来给谁看。
 */
export const TIP_PROMPT = [
  '下面是一轮对话：先给助手上一轮的回复，再给用户这一轮的回复。',
  '',
  '用户这句话是他的看法：明确否掉、要求改掉的，就是他不认的；没有提到的，就是他认同的。',
  '',
  '把这一轮记成贴士，一条一个事项。这一轮谈到几件事就记几条，没谈到新的就回「没有」。',
  '',
  '每条要单独读得懂：只看这一条，能知道这件事是怎么回事、最后定成了什么。',
  '',
  '不要复述过程，直接记内容。',
].join(LF);

export const DEFAULT_THRESHOLD = 0.35;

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

/** 把模型那一坨输出拆成贴士。行首「- 」开头；「没有」就是没产出。 */
export function parseTips(text) {
  const body = String(text == null ? '' : text).trim();
  if (!body) return [];
  if (/^没有[。！.!]?$/.test(body)) return [];
  const out = [];
  for (const line of body.split(LF)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    // 去掉行首的项目符号，也去掉编号——用户常把一轮说成「1. 2. 3.」，模型会跟着编号
    const bullet = trimmed
      .replace(/^[-*•]\s*/, '')
      .replace(/^\d+\s*[.、)）]\s*/, '')
      .replace(/^[（(]\d+[）)]\s*/, '')
      .trim();
    if (!bullet) continue;
    if (/^没有[。！.!]?$/.test(bullet)) continue;
    out.push(bullet);
  }
  return out;
}

// ---------- 打分：TF-IDF 余弦 ----------

const STOP = new Set(['的', '了', '是', '在', '和', '就', '都', '也', '不', '有', '我', '你', '他', '这', '那', '个', '上', '下', '要', '会', '把', '被', '对', '从', '到', '而', '又', '还', '但', '就', '很', '再', '说', '做']);

/** 中文按二元切，英文按词切；去掉高频虚词。 */
export function terms(text) {
  const s = String(text || '').toLowerCase();
  const out = [];
  for (const m of s.matchAll(/[a-z][a-z0-9_+#.-]{1,}/g)) out.push(m[0]);
  const cjk = s.replace(/[^\u4e00-\u9fff]+/g, ' ').trim();
  for (const run of cjk.split(/\s+/)) {
    if (!run) continue;
    if (run.length === 1) { if (!STOP.has(run)) out.push(run); continue; }
    for (let i = 0; i + 2 <= run.length; i += 1) {
      const bigram = run.slice(i, i + 2);
      if (!STOP.has(bigram)) out.push(bigram);
    }
  }
  return out;
}

function termCounts(text) {
  const counts = new Map();
  for (const t of terms(text)) counts.set(t, (counts.get(t) || 0) + 1);
  return counts;
}

/**
 * 给每条贴士打分：跟查询包的 TF-IDF 余弦，归一化到 0~1。
 * 分值不是贴士的属性，每次用新的查询包重算——上一轮的满分到下一轮自然掉下来。
 */
export function scoreTips(tips, query, options) {
  const list = Array.isArray(tips) ? tips : [];
  const threshold = options && Number.isFinite(options.threshold) ? options.threshold : DEFAULT_THRESHOLD;
  const recentIds = new Set((options && options.recentIds) || []);
  if (!list.length) return { items: [], threshold, max: 0 };

  const queryTerms = termCounts(query);
  if (!queryTerms.size) {
    return {
      items: list.map(tip => ({ ...tip, score: 0, inCircle: recentIds.has(tip.id) || true, recent: recentIds.has(tip.id) })),
      threshold, max: 0,
    };
  }

  const docs = list.map(tip => termCounts(tip.text));
  const df = new Map();
  for (const counts of docs) for (const t of counts.keys()) df.set(t, (df.get(t) || 0) + 1);
  const total = list.length;
  const idf = t => Math.log(1 + total / (1 + (df.get(t) || 0)));

  const raw = list.map((tip, i) => {
    let dot = 0;
    let norm = 0;
    for (const [t, c] of docs[i]) {
      norm += (c * idf(t)) ** 2;
      if (queryTerms.has(t)) dot += (c * idf(t)) * idf(t);
    }
    let qnorm = 0;
    for (const t of queryTerms.keys()) qnorm += idf(t) ** 2;
    const score = norm > 0 && qnorm > 0 ? dot / (Math.sqrt(norm) * Math.sqrt(qnorm)) : 0;
    return score;
  });

  const max = raw.reduce((m, v) => (v > m ? v : m), 0);
  const items = list.map((tip, i) => {
    const norm = max > 0 ? raw[i] / max : 0;
    const recent = recentIds.has(tip.id);
    return { ...tip, score: Number(norm.toFixed(3)), recent, inCircle: recent || norm >= threshold };
  });
  return { items, threshold, max };
}

/**
 * 圈：最近一轮的贴士不管分值都在圈内；其余按分值过阈值。
 * 圈内不设数量上限——关联多就多，关联少就少。
 */
export function buildCircle(tips, query, options) {
  const result = scoreTips(tips, query, options);
  const inCircle = result.items.filter(item => item.inCircle);
  const outer = result.items.filter(item => !item.inCircle);
  inCircle.sort((a, b) => (b.recent - a.recent) || (b.score - a.score));
  return { inCircle, outer, threshold: result.threshold, total: result.items.length };
}
