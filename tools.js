/**
 * tools.js — 暴露给模型的工具。
 *
 * AI 只拿只读工具：看板是任务管理，条目由流程发卡、由人流转。
 * 写能力不在 AI 手里，就不存在「它会不会去写」这个问题。
 */
import { DEFAULT_KINDS, STATUSES, BoardError } from './core.js';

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
      description: '检索看板条目：按关键词、状态、类型、范围过滤，返回紧凑列表。',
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
