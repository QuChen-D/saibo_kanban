/**
 * Devin 接入侧端到端：真起 MCP server + 本地假模型，
 * record_turn → 收贴士 → 归卷 → 收纳 → 看板发卡，全链跑通。
 * 运行：node test/mcp.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { readTips } from '../lib/tips.js';
import { readMatters, mattersOfWorkspace } from '../lib/matters.js';
import { readLinks } from '../lib/linklog.js';
import { readWorkspaces, workspaceForSession } from '../lib/workspaces.js';

const LF = String.fromCharCode(10);
let passed = 0;
const failures = [];
async function ok(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log('  ok ' + name);
  } catch (error) {
    failures.push({ name, error });
    console.log('  FAIL ' + name + ' —— ' + error.message);
  }
}

/** 假 deepseek：/chat/completions 按调用序回预置的贴士文本。 */
function fakeModel(replies) {
  let index = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      const text = replies[Math.min(index, replies.length - 1)];
      index += 1;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{ message: { content: text }, finish_reason: 'stop' }]
      }));
    });
  });
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, calls: () => index }));
  });
}

/** 起 MCP server，发消息收回复的薄客户端。 */
function mcpClient(env) {
  const srv = spawn('node', ['bin/saibo-mcp.mjs'], { env });
  const pending = new Map();
  let seq = 0;
  let buf = '';
  srv.stdout.on('data', d => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.id !== undefined && pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
      }
    }
  });
  srv.stderr.on('data', () => {});
  const call = (method, params) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, resolve);
    srv.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + LF);
    setTimeout(() => reject(new Error('timeout: ' + method)), 20000);
  });
  const tool = async (name, args) => {
    const msg = await call('tools/call', { name, arguments: args });
    const text = msg.result && msg.result.content && msg.result.content[0]
      ? msg.result.content[0].text : '';
    if (msg.result && msg.result.isError) throw new Error(text);
    try { return JSON.parse(text); } catch { return text; }
  };
  return { call, tool, kill: () => srv.kill() };
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saibo-mcp-test-'));
const replies = [
  'TASK | 收纳管线 | 先把折叠写完再接发卡' + LF + 'NOTE | 看板设计 | 定了贴士带态，卡片名用贴士标题',
  'DONE | 收纳管线 | 把折叠写完再接进发卡，活干完了',
  'CLEAR: 没有相关判词'
];
const fake = await fakeModel(replies);
const client = mcpClient({
  ...process.env,
  SAIBO_DATA_DIR: dir,
  DEEPSEEK_API_KEY: 'sk-fake',
  SAIBO_BASE_URL: 'http://127.0.0.1:' + fake.port,
  SAIBO_MODEL: 'fake-chat'
});

try {
  await ok('initialize 握手 + tools/list 八个工具', async () => {
    const init = await client.call('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '0' } });
    assert.equal(init.result.serverInfo.name, 'saibo-kanban');
    client.call('notifications/initialized', {}).catch(() => {});
    const list = await client.call('tools/list', {});
    assert.equal(list.result.tools.length, 8);
  });

  await ok('record_turn：贴士落盘、工作区自立、seq 计数', async () => {
    const out = await client.tool('record_turn', {
      sessionId: 'dev-1', user: '收纳管线先写折叠', assistant: '好，先把折叠写完再接发卡'
    });
    assert.equal(out.ok, true);
    assert.ok(out.workspace, '要立出工作区');
    assert.equal(out.seq, 1);
    assert.equal(out.tips, 2, '这轮要收出两条贴士');
    const ws = workspaceForSession(dir, 'dev-1');
    assert.ok(ws, 'dev-1 要有工作区');
    const tips = readTips(dir);
    assert.equal(tips.length, 2);
    assert.equal(tips[0].state, 'task');
    assert.equal(tips[1].state, 'note');
    assert.ok(readLinks(dir).length >= 2, '挂接行要落');
    const matters = mattersOfWorkspace(readMatters(dir), ws.id);
    assert.ok(matters.length >= 1, '归卷该发出新目');
  });

  await ok('consolidate：折叠发卡上板', async () => {
    const out = await client.tool('consolidate', { sessionId: 'dev-1' });
    assert.equal(out.ok, true);
    assert.ok(out.folded >= 1);
    const view = await client.tool('board_view', { sessionId: 'dev-1' });
    assert.ok(view.items.length >= 1, '板上要有卡');
    assert.equal(view.items[0].status, 'todo');
  });

  await ok('第二轮回合：毕贴士对上任务 → 卡挪待评审', async () => {
    await client.tool('record_turn', {
      sessionId: 'dev-1', user: '折叠写完了吗', assistant: '折叠写完并接入发卡链路'
    });
    await client.tool('consolidate', { sessionId: 'dev-1' });
    const view = await client.tool('board_view', { sessionId: 'dev-1' });
    const card = view.items.find(i => i.source && i.source.ref && i.source.ref.startsWith(view.lanes[0].id + '/'));
    assert.ok(card, '卡还在板上');
    assert.equal(card.status, 'in_review', '毕对上任务 → 待评审');
  });

  await ok('自蒸馏路径：tips 参数直落台账，全程零 API', async () => {
    const out = await client.tool('record_turn', {
      sessionId: 'dev-2',
      tips: 'TASK | 殷鉴层 | 被否路径进鉴库当抗体' + LF + 'RULE | 实验脚本 | 脚本只验证思路不搬进产品'
    });
    assert.equal(out.ok, true);
    assert.equal(out.tips, 2);
    const tips = readTips(dir);
    assert.ok(tips.some(t => t.state === 'rule' && t.title === '实验脚本'), 'rule 态要落');
    const ws2 = workspaceForSession(dir, 'dev-2');
    assert.ok(ws2, 'dev-2 自立工作区');
  });

  await ok('card_show：折叠产物+贴士流水都带上', async () => {
    const view = await client.tool('board_view', { sessionId: 'dev-1' });
    const card = view.items[0];
    const out = await client.tool('card_show', { id: card.id });
    assert.ok(out.fold, '要回折叠产物');
    assert.ok(out.ledger && out.ledger.length >= 2, '贴士流水要在（任务+毕）');
    assert.ok(out.ledger.some(t => t.state === 'task'));
  });
} finally {
  client.kill();
  fake.server.close();
}

if (failures.length) {
  console.error(LF + failures.length + ' 项失败');
  process.exit(1);
}
console.log(LF + '全部通过：' + passed + ' 项');
