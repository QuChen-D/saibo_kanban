#!/usr/bin/env node
/**
 * saibo-serve — 赛博看板的独立页面接入侧（DSH/Devin 都不依赖）。
 *
 * 起一个本地 HTTP server：
 *   GET /                → 看板页面（React 走 CDN，壳里复用 client.js 整只前端）
 *   GET /client.js       → 前端本体（跟 DSH 里跑的是同一份）
 *   POST /saibo-kanban/api → dispatch 子集（没会话服务的 workspace.* 有桩）
 *
 * 跑法：
 *   SAIBO_DATA_DIR=<台账目录> node bin/serve.mjs        # 默认 3210 端口
 *   SAIBO_SERVE_PORT=8080 node bin/serve.mjs
 *   node bin/serve.mjs --open                           # 起完顺手开浏览器
 */
import http from 'node:http';
import fs from 'node:fs';
import { Store, defaultDataDir } from '../store.js';
import { normalizeKinds } from '../core.js';
import { dispatch, packState } from '../index.js';
import { readWorkspaces, workspaceForSession } from '../lib/workspaces.js';

const dataDir = process.env.SAIBO_DATA_DIR || defaultDataDir();
const port = Number(process.env.SAIBO_SERVE_PORT || process.argv.find((_, i, a) => a[i - 1] === '--port') || 3210);
const apiKey = process.env.SAIBO_DEEPSEEK_KEY || process.env.DEEPSEEK_API_KEY || '';

const store = new Store({ dataDir, kinds: normalizeKinds(null) }).load();
const turnState = new Map();

/** 假宿主：credentials 从环境变量喂；没有会话服务。 */
const fakeCtx = {
  get(name) {
    if (name === 'credentials') return { resolve: async () => ({ value: apiKey }) };
    if (name === 'sessions') return { get: () => null };
    return null;
  }
};

/** 车间列表：页面顶上的车间选择器数据源。 */
function workspacesApi() {
  return {
    items: readWorkspaces(dataDir)
      .map(ws => ({
        id: ws.id,
        title: ws.what || ws.title || ws.id,
        updatedAt: ws.updatedAt || '',
        sessionId: (ws.sessions || [])[0] || ''
      }))
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
  };
}

/** 'workspace' 桩：原实现要会话消息服务，这里只交页面要的门面字段。 */
function workspaceApi(args) {
  const sessionId = typeof args.sessionId === 'string' ? args.sessionId : '';
  const ws = sessionId ? workspaceForSession(dataDir, sessionId) : null;
  return {
    sessionId,
    topic: '',
    workspace: ws ? { id: ws.id, title: ws.what || ws.title || '', updatedAt: ws.updatedAt || '' } : null,
    sweep: null,
    pack: sessionId ? (packState.get(sessionId) || null) : null
  };
}

async function handleApi(req, res) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const send = (code, obj) => {
    res.writeHead(code, { 'content-type': 'application/json' });
    res.end(JSON.stringify(obj));
  };
  let payload;
  try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {
    return send(400, { ok: false, error: 'bad json' });
  }
  const { method, args = {} } = payload || {};
  try {
    if (method === 'workspaces') return send(200, { ok: true, result: workspacesApi() });
    if (method === 'workspace') return send(200, { ok: true, result: workspaceApi(args) });
    if (method === 'workspace.summarize') {
      return send(200, { ok: false, error: '独立页面没有会话消息服务，摘要在宿主里跑' });
    }
    const result = await dispatch(fakeCtx, store, {}, turnState, method, args);
    send(200, { ok: true, result });
  } catch (error) {
    send(200, {
      ok: false,
      error: error && error.message ? error.message : 'unknown error',
      code: error && error.code ? error.code : undefined
    });
  }
}

/**
 * 壳页：把 client.js 当模块工厂跑——垫 __ModuleLoader__ 和 slots，
 * 抓到 TurnWorkspaceTail 之后挂进根节点。React 18 UMD 走 CDN。
 */
const PAGE = `<!doctype html>
<html lang="zh">
<head>
<meta charset="utf-8">
<title>赛博看板</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  html,body { margin:0; padding:0; background:#0f1115; color:#d7dbe2; font:13px/1.5 -apple-system,'Segoe UI',system-ui,sans-serif; }
  #top { display:flex; gap:8px; align-items:center; padding:10px 14px; border-bottom:1px solid #23262e; position:sticky; top:0; background:#0f1115; z-index:9; }
  #top .brand { font-weight:700; letter-spacing:.5px; }
  #ws { flex:1; max-width:420px; background:#171a21; color:#d7dbe2; border:1px solid #2a2e38; border-radius:6px; padding:4px 8px; font:inherit; }
  #status { color:#8a93a5; font-size:12px; }
  #root { padding:12px; max-width:980px; margin:0 auto; }
  #err { color:#e5a17a; padding:20px; }
</style>
</head>
<body>
<div id="top">
  <span class="brand">赛博看板</span>
  <select id="ws"></select>
  <span id="status"></span>
</div>
<div id="root"></div>
<div id="err"></div>
<script crossorigin src="https://cdn.jsdelivr.net/npm/react@18.3.1/umd/react.production.min.js"></scr` + `ipt>
<script crossorigin src="https://cdn.jsdelivr.net/npm/react-dom@18.3.1/umd/react-dom.production.min.js"></scr` + `ipt>
<script>
(async function () {
  const err = t => { document.getElementById('err').textContent = t; };
  if (!window.React || !window.ReactDOM) { err('React CDN 没加载上——这个页面要联网取 react@18 UMD'); return; }

  // 垫宿主：client.js 是 cordis 前端模块，吃 __ModuleLoader__ 和 ctx.slots。
  let captured = null;
  window.__ModuleLoader__ = {
    load({ id, factory }) { window.__saiboFactory = factory; }
  };
  const src = await (await fetch('/client.js')).text();
  try { new Function(src)(); } catch (e) { err('client.js 没跑起来：' + e.message); return; }
  const plugin = window.__saiboFactory(name => name === 'react' ? window.React : undefined);
  const fakeSlots = {
    inject(name, thunk) { captured = thunk(); },
    register(meta, component) { return component; }
  };
  plugin.apply({ slots: fakeSlots });
  const Tail = captured;
  if (!Tail) { err('没抓到看板组件'); return; }

  async function api(method, args) {
    const res = await fetch('/saibo-kanban/api', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ method, args: args || {} })
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || 'unknown');
    return data.result;
  }

  const sel = document.getElementById('ws');
  const statusEl = document.getElementById('status');
  const root = ReactDOM.createRoot(document.getElementById('root'));
  let list = [];
  try { list = (await api('workspaces')).items; } catch (e) { err('车间列表读不到：' + e.message); return; }

  function mount(sessionId) {
    root.render(React.createElement(Tail, { sessionId, seq: 1 }));
  }
  if (!list.length) {
    statusEl.textContent = '还没有车间——让 agent 记几轮贴士，或换 SAIBO_DATA_DIR';
    return;
  }
  sel.innerHTML = '';
  for (const ws of list) {
    const opt = document.createElement('option');
    opt.value = ws.sessionId;
    opt.textContent = ws.title;
    opt.disabled = !ws.sessionId;
    sel.appendChild(opt);
  }
  const first = list.find(ws => ws.sessionId);
  if (first) { sel.value = first.sessionId; mount(first.sessionId); }
  else statusEl.textContent = '车间都没有挂会话，选不出来';
  sel.onchange = () => mount(sel.value);
})();
</scr` + `ipt>
</body>
</html>`;

const clientPath = new URL('../client.js', import.meta.url);

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'POST' && url.pathname === '/saibo-kanban/api') return handleApi(req, res);
  if (req.method === 'GET' && url.pathname === '/client.js') {
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
    return fs.createReadStream(clientPath).pipe(res);
  }
  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(PAGE);
  }
  res.writeHead(404).end();
});

server.listen(port, () => {
  const url = `http://localhost:${port}`;
  console.log(`赛博看板：${url}  （台账 ${dataDir}）`);
  if (process.argv.includes('--open')) {
    import('node:child_process').then(({ exec }) => {
      exec(process.platform === 'win32' ? `start "" "${url}"` : `open "${url}"`);
    });
  }
});
