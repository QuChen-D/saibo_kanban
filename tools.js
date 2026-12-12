/**
 * tools.js — 暴露给模型的工具。
 *
 * AI 只拿只读工具：看板是任务管理，条目由流程发卡、由人流转。
 * 写能力不在 AI 手里，就不存在「它会不会去写」这个问题。
 */
import { DEFAULT_KINDS, STATUSES, BoardError } from './core.js';
import { readMatters, mattersOfWorkspace, resolveMatterId } from './lib/matters.js';
import { readLinks } from './lib/linklog.js';
import { readTips } from './lib/tips.js';
import { readWorkspaces } from './lib/workspaces.js';
import { buildIndex, searchIndex } from './lib/recall.js';

const text = value => [{ type: 'text', text: value }];

function fail(error) {
  if (error instanceof BoardError) {
    const err = new Error(`${error.code}: ${error.message}`);
    err.code = error.code;
    throw err;
  }
  throw error;
}

function wrap(fn) {
  return async (args, exec) => {
    try {
      return await fn(args || {}, exec);
    } catch (error) {
      fail(error);
    }
  };
}

export function createTools(store, options = {}) {
  const kinds = options.kinds || DEFAULT_KINDS;
  const kindIds = kinds.map(k => k.id);
  const statusIds = STATUSES.map(s => s.id);
  const maxBriefChars = options.maxBriefChars ?? 4000;

  return [
    {
      name: 'board_brief',
      description: '读取看板简报：按状态列出全部条目。只读，不修改数据。',
      parameters: {
        type: 'object',
        properties: {
          scope: { type: 'string', description: '只保留这个范围的条目，例如“看板插件”；省略表示全部' },
          maxChars: { type: 'number', description: '返回文本上限，默认取插件配置' }
        },
        additionalProperties: false
      },
      output: {
        schema: {
          type: 'object',
          properties: { markdown: { type: 'string' }, stats: { type: 'object' } },
          required: ['markdown', 'stats']
        },
        render: (_args, value) => text(value.markdown)
      },
      execute: wrap(async args => {
        const items = [...store.items.values()];
        const scoped = args.scope ? items.filter(i => i.scope === args.scope) : items;
        const markdown = store.brief({
          maxChars: Number.isFinite(args.maxChars) ? args.maxChars : maxBriefChars
        });
        const stats = { ...store.stats(), inScope: scoped.length };
        return {
          markdown: args.scope
            ? markdown + `\n\n（范围 ${args.scope}：${scoped.length} 条）`
            : markdown,
          stats
        };
      })
    },
    {
      name: 'board_search',
      description: '检索看板条目：按关键词、状态、类型、范围过滤，返回紧凑列表。只查本板卡，跨对话找旧事用 board_recall。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '关键词，匹配标题/正文/范围/id' },
          status: { type: 'string', enum: statusIds },
          kind: { type: 'string', enum: kindIds },
          scope: { type: 'string' },
          limit: { type: 'number', description: '最多返回条数，默认 20，上限 200' }
        },
        additionalProperties: false
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            total: { type: 'number' }, truncated: { type: 'boolean' },
            items: { type: 'array', items: { type: 'object' } }
          },
          required: ['total', 'items']
        },
        render: (_args, value) => text(value.items.length === 0
          ? '没有匹配的条目'
          : value.items.map(i => `- ${i.id} ${i.title}（${i.status}${i.scope ? ' · ' + i.scope : ''}）`).join('\n'))
      },
      execute: wrap(async args => {
        const result = store.list({
          query: args.query,
          status: args.status,
          kind: args.kind,
          scope: args.scope,
          limit: Math.min(Math.max(args.limit || 20, 1), 200)
        });
        return {
          total: result.total,
          truncated: result.truncated,
          items: result.items.map(publicItem)
        };
      })
    },
    {
      name: 'board_recall',
      description: '跨对话召回：翻所有工作区的事稿，找以前聊过的相关的事。只读，不修改数据。借鉴用——找到了可以看它的现状和拐点。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '想找的事，一句话或几个词' },
          limit: { type: 'number', description: '最多返回几条，默认 5，上限 10' }
        },
        additionalProperties: false
      },
      output: {
        schema: {
          type: 'object',
          properties: { hits: { type: 'array', items: { type: 'object' } } },
          required: ['hits']
        },
        render: (_args, value) => text(value.hits.length === 0
          ? '以前没聊过相关的事'
          : value.hits.map(hit => `- ${hit.matter}@${hit.wsTitle}｜${hit.title}${hit.summary ? '｜' + hit.summary.slice(0, 80) : ''}`).join('\n'))
      },
      execute: wrap(async args => {
        const dataDir = options.dataDir;
        if (!dataDir) return { hits: [] };
        const matterRows = readMatters(dataDir);
        const linkRows = readLinks(dataDir);
        const tipRows = readTips(dataDir);
        const workspaces = readWorkspaces(dataDir);
        const wsTitle = new Map(workspaces.map(ws => [ws.id, ws.what || ws.title || ws.id]));
        // 目的检索签名：目名 + 挂着贴士的标题（挂接指针为主，老贴士 mu 兜底）
        const titlesOf = new Map();
        const pushTitle = (matterId, label) => {
          const mu = resolveMatterId(matterRows, matterId);
          if (!mu || !label) return;
          const list = titlesOf.get(mu) || [];
          list.push(label);
          titlesOf.set(mu, list);
        };
        for (const row of linkRows) pushTitle(row.matterId, row.tipTitle);
        for (const tip of tipRows) {
          if (tip.mu) pushTitle(tip.mu, tip.title || tip.content || tip.text || '');
        }
        const items = new Map();
        for (const ws of workspaces) {
          if (ws.state === 'merged') continue;
          for (const m of mattersOfWorkspace(matterRows, ws.id)) {
            const key = ws.id + '/' + m.id;
            items.set(key, {
              id: key,
              title: m.title,
              body: (titlesOf.get(m.id) || []).slice(-30).join('\n'),
              updatedAt: m.time
            });
          }
        }
        if (!items.size) return { hits: [] };
        const index = buildIndex(items);
        const hits = searchIndex(index, items, [{ text: args.query || '', weight: 1 }], {
          limit: Math.min(Math.max(args.limit || 5, 1), 10), threshold: 2, minIdf: 0.3
        });
        return {
          hits: hits
            .filter(hit => hit.reason !== '低分')
            .map(hit => {
              const [ws, matter] = hit.item.id.split('/');
              return {
                ws, wsTitle: wsTitle.get(ws) || ws, matter,
                title: hit.item.title,
                summary: String(hit.item.body || '').slice(0, 300),
                score: Number(hit.score.toFixed(2))
              };
            })
        };
      })
    }
  ];
}

function publicItem(item) {
  return {
    id: item.id,
    title: item.title,
    kind: item.kind,
    status: item.status,
    scope: item.scope,
    body: item.body,
    verified: item.verified,
    archived: item.archived,
    rev: item.rev,
    updatedAt: item.updatedAt,
    supersededBy: item.supersededBy,
    mergedInto: item.mergedInto
  };
}
