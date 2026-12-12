/**
 * 事稿：一件事一卷滚动稿。
 *
 * 每卷 = {现状, 任务段, 状态, 拐点链}。现状随收纳整段重写（覆盖只发生在「现在」这层），
 * 拐点链只增不改。append-only 带 rev，旧稿不删——回滚、查演变都靠它。
 */
import fs from 'node:fs';
import path from 'node:path';

const LF = String.fromCharCode(10);
const FILE = 'manuscripts.jsonl';

function manuscriptsFile(dataDir) {
  return path.join(dataDir, FILE);
}

/** 全部版本按目去重，只留最新一版。 */
export function readManuscripts(dataDir) {
  let raw = '';
  try { raw = fs.readFileSync(manuscriptsFile(dataDir), 'utf8'); } catch { return []; }
  const byId = new Map();
  for (const line of raw.split(LF)) {
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line);
      if (!rec || !rec.matterId) continue;
      const prev = byId.get(rec.matterId);
      if (!prev || (Number(rec.rev) || 0) >= (Number(prev.rev) || 0)) byId.set(rec.matterId, rec);
    } catch { /* 坏行跳过 */ }
  }
  return [...byId.values()];
}

/** 这个目当前那版稿，没有就是 null。 */
export function manuscriptOf(rows, workspaceId, matterId) {
  return (Array.isArray(rows) ? rows : [])
    .find(row => row.matterId === matterId && row.workspaceId === workspaceId) || null;
}

/** 落一版新稿。rev = 旧版 + 1；turns 是整条拐点链（旧链 + 这次新增）。 */
export function appendManuscript(dataDir, entry) {
  const matterId = String(entry && entry.matterId || '');
  if (!matterId) return null;
  const record = {
    v: 1,
    matterId,
    workspaceId: String(entry.workspaceId || ''),
    rev: Number(entry.rev) || 1,
    summary: String(entry.summary || ''),
    task: String(entry.task || ''),
    status: String(entry.status || ''),
    turns: Array.isArray(entry.turns) ? entry.turns.map(t => String(t)) : [],
    pack: String(entry.pack || ''),
    time: entry.time || new Date().toISOString(),
    by: entry.by || 'consolidate'
  };
  fs.mkdirSync(dataDir, { recursive: true });
  fs.appendFileSync(manuscriptsFile(dataDir), JSON.stringify(record) + LF, 'utf8');
  return record;
}

// ---------- 删削：旧稿 + 本目新长编 → 新稿 ----------

export const REVISE_PROMPT = [
  '你在维护一件事的稿子。给你旧稿和这次新到的材料（按时间排的原文摘录），把稿子改写成最新版。',
  '',
  '【输出格式】每段一个抬头，按顺序：',
  '现状：这件事现在走到哪、为什么走这条（整段重写，别照旧稿抄）',
  '任务：接下来要干什么，一句话（这句会印在卡片上）；这事没下文了就写「无」',
  '状态：在推进 / 待动手 / 搁置 / 卡住 / 完结（只写其中一个词）',
  '拐点：原来A → 后来B，因为什么（方向没变就不写这段；一段拐点一行，可有多行）',
  '拆目：新目标题｜seq区间（只有材料里明明是两股不相干的线拧在一起、写不出一段连贯现状时才写；可有多行）',
  '',
  '【状态判据】',
  '- 完结 = 材料显示这事当场办完、收了尾、有了最终结论；不是「最近没人提」',
  '- 卡住 = 明说有东西挡着过不去',
  '- 搁置 = 主动决定先放一放',
  '- 待动手 = 料里说了「接着就做」但还没动手',
  '- 死而复活：材料里这事又回来了/有新动作，就算旧稿写完结也写「在推进」',
  '',
  '【规矩】',
  '- 状态照材料写实，不许因为稿子年轻就一律写待动手',
  '- 任务段不许硬编：材料里这事没有要干的活就写「无」',
  '- 现状整段重写：以前写的全不算数，被否掉的路不写进现状',
  '- 拐点只往后加：旧稿里的拐点原样保留，这次新发现的往后排',
  '- 不写原文里没有的东西',
  '- 拆目时把属于那股新线的材料用 seq 区间指认出来（材料段前都标着 seq 号）',
].join(LF);

/** 拼删削调用的 user 输入：这件事 + 旧稿 + 本目新长编。 */
export function reviseInput(matter, oldManuscript, material) {
  const old = oldManuscript
    ? [
      '现状：' + (oldManuscript.summary || '（空）'),
      '任务：' + (oldManuscript.task || '（空）'),
      '状态：' + (oldManuscript.status || '（空）'),
      '拐点：',
      ...(oldManuscript.turns && oldManuscript.turns.length
        ? oldManuscript.turns.map(t => '- ' + t)
        : ['（还没有）'])
    ].join(LF)
    : '（新目，还没有稿）';
  return [
    '【这件事】' + matter.id + '  ' + matter.title,
    '',
    '【旧稿】',
    old,
    '',
    '【这次新到的材料】',
    material
  ].join(LF);
}

/**
 * 解析删削输出。按抬头切段，多出的行当废话扔。
 * 返回 {ok, summary, task, status, turns:[新增拐点], splits:[{title, ranges:[[lo,hi]]}]}
 */
export function parseRevision(text) {
  const out = {
    ok: false, summary: '', task: '', status: '', turns: [], splits: [],
    touched: { summary: false, task: false, status: false }
  };
  const HEADS = { '现状': 'summary', '任务': 'task', '状态': 'status', '拐点': 'turn', '拆目': 'split' };
  let field = '';
  for (const raw of String(text || '').split(LF)) {
    const line = raw.trim();
    if (!line) continue;
    const cut = line.search(/[：:]/);
    const head = cut > 0 ? line.slice(0, cut).trim() : '';
    if (HEADS[head]) {
      field = HEADS[head];
      const body = line.slice(cut + 1).trim();
      if (field === 'turn' || field === 'split') { collect(field, body); }
      else {
        out.touched[field] = true;
        if (body && body !== '（空）' && body !== '无') out[field] = body;
      }
      continue;
    }
    const bullet = line.replace(/^[-*•]\s*/, '').trim();
    if (field === 'turn' || field === 'split') collect(field, bullet);
    else if (field && out[field]) out[field] += ' ' + bullet;
    else if (field) out[field] = bullet;
  }
  function collect(kind, body) {
    if (!body || /^(无|没有|（?空）?)$/.test(body)) return;
    if (kind === 'turn') { out.turns.push(body); return; }
    const cut = body.search(/[|｜：:]/);
    if (cut < 0) return;
    const title = body.slice(0, cut).trim();
    const ranges = [];
    for (const m of body.slice(cut).matchAll(/(\d+)\s*[-~—～]\s*(\d+)/g)) {
      ranges.push([Number(m[1]), Number(m[2])]);
    }
    if (title) out.splits.push({ title, ranges });
  }
  out.ok = Boolean(out.summary || out.task || out.splits.length);
  return out;
}

// ---------- 并目：只看目表 ----------

export const MERGE_PROMPT = [
  '你在整理一张事目表。看标题，把「叫法不同其实是同一件事」的并掉。',
  '判据：这件事换了做法，那件事受不受影响？受影响就是同一件事。',
  '',
  '【输出】每行一条「保留号|被并号」，例如：e3|e5 表示 e5 并进 e3',
  '没有可并的，输出：没有',
].join(LF);

/** 解析并目输出 → [{keep, drop}]。 */
export function parseMerge(text) {
  const out = [];
  for (const raw of String(text || '').split(LF)) {
    const line = raw.trim().replace(/^[-*•]\s*/, '');
    const m = line.match(/^([eE]\d+)\s*[|｜+＋]\s*([eE]\d+)/);
    if (m && m[1] !== m[2]) out.push({ keep: 'e' + m[1].slice(1), drop: 'e' + m[2].slice(1) });
  }
  return out;
}
