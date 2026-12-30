/**
 * 撞库索引：卡×卡的全文检索。
 *
 * 内存倒排：词项 → {卡id: 词频}。中文走 bigram、英文走整词；
 * 打分 BM25——稀有词贡献大、长卡自动降权。
 * 全量建一遍是秒级（一万张卡也就 20MB 文本），随卡 save 增量；
 * 不落盘，启动重建，零状态可丢。
 *
 * 复杂度：O(查询词命中的卡数)，不是 O(卡总数)。
 */
const CJK = /[㐀-鿿豈-﫿]/;
const LATIN = /[A-Za-z0-9_.-]/;

/** 分词：CJK bigram（孤立单字发 unigram）+ 拉丁整词。 */
export function tokenize(text) {
  const terms = [];
  const s = String(text || '');
  let cjkRun = '';
  let latin = '';
  const flushCjk = () => {
    if (!cjkRun) return;
    if (cjkRun.length === 1) terms.push(cjkRun);
    else for (let i = 0; i < cjkRun.length - 1; i += 1) terms.push(cjkRun.slice(i, i + 2));
    cjkRun = '';
  };
  const flushLatin = () => {
    if (latin.length > 1) terms.push(latin.toLowerCase());
    latin = '';
  };
  for (const ch of s) {
    if (CJK.test(ch)) { flushLatin(); cjkRun += ch; continue; }
    if (LATIN.test(ch)) { flushCjk(); latin += ch; continue; }
    flushCjk(); flushLatin();
  }
  flushCjk(); flushLatin();
  return terms;
}

/** 卡属于哪个车间：新卡 source.workspaceId；workspace 型卡 ref 就是车间号；老卡 source.ref 的头段（ws/matterId）。 */
export function workspaceOfItem(item) {
  const src = item && item.source;
  if (!src) return '';
  if (src.workspaceId) return src.workspaceId;
  if (src.type === 'workspace' && src.ref) return String(src.ref);
  const ref = String(src.ref || '');
  return ref.includes('/') ? ref.split('/')[0] : '';
}

/**
 * 拿 store.items 建当次撞库索引。不缓存——会散才撞一次，重建毫秒级，
 * 换来永远不过期：别的口动的卡下一轮自动在库里。
 */
export function indexOfWorkspace(items, workspaceId) {
  const cards = [];
  for (const i of items) {
    if (workspaceOfItem(i) === workspaceId) cards.push(i);
  }
  const index = new CardIndex();
  const byId = new Map();
  for (const c of cards) {
    byId.set(c.id, c);
    index.add(c.id, String(c.title || '') + '\n' + String(c.body || c.content || ''));
  }
  return { cards, index, byId };
}

/** 计票地板：单张贴对单卡命中低于此分不算举手。 */
export const VOTE_FLOOR = 0.5;

/**
 * 贴士票箱：一场会的每张贴各自独立撞卡——同一会的贴是同场讨论的
 * 多名目击证人，一次命中可能是眼花，几个证人指同一张卡才是证词。
 * 每贴对它命中的每张卡各记一票（同卡多次命中取最高分）；
 * 票王 = 票数最多者，同票比总分。prevCard 直接指票王那张卡——
 * 撞分和落点用同一个单位，链不再当计分池：prevCard 只是叙事指针，
 * 指错了不污染任何索引，relink 修的是笔误不是传染病。
 * 返回 {cardId, votes, score, box} 或 null（票箱空）。
 */
export function collideBallot(index, tipTexts, { limit = 10, floor = VOTE_FLOOR } = {}) {
  const box = new Map();   // cardId -> {votes, score}
  for (const text of tipTexts) {
    const per = new Map();
    for (const h of index.query(text, { limit, threshold: floor })) {
      if (!per.has(h.cardId) || h.score > per.get(h.cardId)) per.set(h.cardId, h.score);
    }
    for (const [cardId, score] of per) {
      const v = box.get(cardId) || { votes: 0, score: 0 };
      v.votes += 1; v.score += score;
      box.set(cardId, v);
    }
  }
  if (!box.size) return null;
  const rank = [...box.entries()]
    .sort((a, b) => b[1].votes - a[1].votes || b[1].score - a[1].score);
  const [cardId, v] = rank[0];
  return { cardId, votes: v.votes, score: v.score, box: rank };
}

export class CardIndex {
  constructor() {
    this.posting = new Map(); // term -> Map<cardId, tf>
    this.docLen = new Map();  // cardId -> term count
    this.totalLen = 0;
  }

  size() { return this.docLen.size; }
  avgLen() { return this.docLen.size ? this.totalLen / this.docLen.size : 0; }

  add(cardId, text) {
    if (this.docLen.has(cardId)) this.remove(cardId);
    const tf = new Map();
    for (const t of tokenize(text)) tf.set(t, (tf.get(t) || 0) + 1);
    let len = 0;
    for (const [term, n] of tf) {
      let post = this.posting.get(term);
      if (!post) { post = new Map(); this.posting.set(term, post); }
      post.set(cardId, n);
      len += n;
    }
    this.docLen.set(cardId, len);
    this.totalLen += len;
  }

  remove(cardId) {
    if (!this.docLen.has(cardId)) return;
    for (const post of this.posting.values()) post.delete(cardId);
    this.totalLen -= this.docLen.get(cardId);
    this.docLen.delete(cardId);
  }

  update(cardId, text) { this.add(cardId, text); }

  /**
   * 撞：拿一段文本撞全量卡。
   * 返回 [{cardId, score}] 按分降序。limit 截断，threshold 以下不返回。
   */
  query(text, { limit = 5, threshold = 0 } = {}) {
    const qTerms = [...new Set(tokenize(text))];
    if (!qTerms.length || !this.docLen.size) return [];
    const N = this.docLen.size;
    const avg = this.avgLen() || 1;
    const k1 = 1.2, b = 0.75;
    const scores = new Map();
    for (const term of qTerms) {
      const post = this.posting.get(term);
      if (!post) continue;
      const df = post.size;
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
      for (const [cardId, tf] of post) {
        const dl = this.docLen.get(cardId) || 1;
        const denom = tf + k1 * (1 - b + b * dl / avg);
        scores.set(cardId, (scores.get(cardId) || 0) + idf * (tf * (k1 + 1)) / denom);
      }
    }
    return [...scores.entries()]
      .filter(([, s]) => s >= threshold)
      .sort((a, b2) => b2[1] - a[1])
      .slice(0, limit)
      .map(([cardId, score]) => ({ cardId, score }));
  }
}
