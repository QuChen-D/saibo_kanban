/**
 * 看板页面的 HTTP 面——bin/serve.mjs（独立跑）和 bin/saibo-mcp.mjs
 * （内嵌在 MCP 进程里）共用。Devin 没有 UI 挂载点，浏览器标签页就是
 * 「边对话边看看板」的落点。
 *
 * GET /                → 壳页：垫 __ModuleLoader__+slots，复用 client.js
 * GET /client.js       → 前端本体（跟 DSH 里跑的是同一份）
 * POST /saibo-kanban/api → dispatch 子集（没会话服务的 workspace.* 有桩）
 */
import http from 'node:http';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dispatch, packState } from '../index.js';
import { readWorkspaces, workspaceForSession, displayOf } from './workspaces.js';
import { hostSession, activeSession, sessionProject, devinSessionsDb } from './host-session.mjs';
import path from 'node:path';

/** 页面一个车间：当前会话是谁。MCP 每调一次工具就报一次，没报过就问宿主库。 */
let currentSession = '';
export function setCurrentSession(id) { if (id) currentSession = String(id); }

/** 车间列表：页面顶上的车间选择器数据源。 */
function workspacesApi(dataDir) {
  return {
    items: readWorkspaces(dataDir)
      .filter(ws => (ws.state || 'draft') !== 'merged')
      .map(ws => ({
        id: ws.id,
        title: ws.what || ws.title || ws.id,
        name: displayOf(ws),
        scope: ws.scope || '',
        updatedAt: ws.updatedAt || '',
        sessionId: (ws.sessions || [])[0] || ''
      }))
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
  };
}

/** 'workspace' 桩：原实现要会话消息服务，这里只交页面要的门面字段。 */
function workspaceApi(dataDir, args) {
  const sessionId = typeof args.sessionId === 'string' ? args.sessionId : '';
  const wsId = typeof args.workspaceId === 'string' ? args.workspaceId : '';
  // workspaceId 直查（用户手动切车间）；否则按会话归属解
  const ws = wsId
    ? readWorkspaces(dataDir).find(w => w.id === wsId && w.state !== 'merged') || null
    : sessionId ? workspaceForSession(dataDir, sessionId) : null;
  return {
    sessionId,
    topic: '',
    workspace: ws ? { id: ws.id, title: ws.what || ws.title || '', name: displayOf(ws), updatedAt: ws.updatedAt || '' } : null,
    sweep: null,
    pack: sessionId ? (packState.get(sessionId) || null) : null
  };
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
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
  #ws { flex:1; max-width:420px; color:#d7dbe2; font:inherit; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  #status { color:#8a93a5; font-size:12px; }
  #root { padding:12px; max-width:980px; margin:0 auto; }
  #err { color:#e5a17a; padding:20px; }
</style>
</head>
<body>
<div id="top">
  <span class="brand">赛博看板</span>
  <select id="ws" class="wsname"></select>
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

  const wsSel = document.getElementById('ws');
  const statusEl = document.getElementById('status');
  const root = ReactDOM.createRoot(document.getElementById('root'));
  let list = [];
  try { list = (await api('workspaces')).items; } catch (e) { err('车间列表读不到：' + e.message); return; }

  // 顶栏 = 车间切换器：默认"跟随会话"，手动选了 pinned 车间后跟随让位
  function fillSelect() {
    const cur = wsSel.value;
    wsSel.innerHTML = '';
    const follow = document.createElement('option');
    follow.value = ''; follow.textContent = '跟随会话';
    wsSel.appendChild(follow);
    for (const ws of list) {
      const o = document.createElement('option');
      o.value = ws.id;
      o.textContent = (ws.name || ws.title || ws.id) + (ws.title && ws.title !== ws.name ? ' · ' + ws.title : '');
      wsSel.appendChild(o);
    }
    wsSel.value = pinned || cur;
    if (![...wsSel.options].some(o => o.value === wsSel.value)) wsSel.value = '';
  }
  let pinned = new URLSearchParams(location.search).get('workspace') || '';
  // 统一的挑车间口：顶栏下拉和工作区栏下拉都走它——钉住/放开跟随
  function pick(id) {
    pinned = id || '';
    wsSel.value = pinned;
    try { history.replaceState(null, '', pinned ? '?workspace=' + encodeURIComponent(pinned) : location.pathname); } catch (e) { /* file:// 之类不给改 */ }
    mount();
  }
  wsSel.onchange = () => pick(wsSel.value);
  fillSelect();

  let ver = 0;
  let sid = '';
  function mount() {
    // key 绑挂点——换车间/换会话才重挂（清 UI 态）；数据推送只过 pulse，原地刷新不清板
    root.render(React.createElement(Tail, {
      sessionId: sid, workspaceId: pinned, seq: 1, pulse: ver, key: pinned || sid,
      wsList: list, onPickWorkspace: pick
    }));
  }
  // 页面就一个车间：URL 带了用它，否则当前会话（宿主解析/MCP 上报），再不然最近活跃
  const want = new URLSearchParams(location.search).get('sessionId') || '';
  let cur = null;
  try { cur = await api('current'); } catch (e) { /* 取不到就按下一条 */ }
  sid = want || (cur && cur.sessionId) || '';
  let def = sid ? list.find(ws => ws.sessionId === sid) : null;
  if (!def) def = list.filter(ws => ws.sessionId)
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))[0] || null;
  if (def) sid = def.sessionId;

  // 台账一动就重挂——轮询是兜底，推送是主路；sessionId 上连，
  // 服务按会话数观看者（没看板就开一个的值守靠它）
  try {
    const es = new EventSource('/saibo-kanban/events?sessionId=' + encodeURIComponent(sid));
    es.onmessage = () => { ver += 1; if (sid) mount(); };
    // 会话切换：服务端推的 session 事件 → 页面跟到那个会话的车间（手动钉过车间就不跟）
    es.addEventListener('session', async e => {
      try {
        const c = JSON.parse(e.data);
        const ns = c.sessionId || '';
        if (!ns || ns === sid) return;
        try { list = (await api('workspaces')).items; fillSelect(); } catch { /* 名单取旧的就先按旧显 */ }
        if (pinned) return;
        sid = ns;
        mount();
      } catch (err) { /* 下条再说 */ }
    });
  } catch (e) { /* 不支持就退回轮询 */ }

  if (def || pinned) { mount(); }
  else if (!list.length) statusEl.textContent = '还没有车间——让 agent 记几轮贴士，或换 SAIBO_DATA_DIR';
  else statusEl.textContent = '车间都没有挂会话';

  // 会话切换不走轮询——服务端 watch sessions.db，活跃换人主动 SSE 推下来
})();
</scr` + `ipt>
</body>
</html>`;

const CLIENT_PATH = new URL('../client.js', import.meta.url);
/** 服务出处：lib 的上一层就是插件根——换血判据（出处≠当前插件根=过期）。 */
const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 变更推送：台账一动就通知所有开着的页面，不等轮询。 */
const sseClients = new Set();
let boardVersion = 0;

/** 记贴士/收纳/任何写操作之后调一次——页面秒级跟上。 */
export function notifyBoard() {
  boardVersion += 1;
  for (const res of sseClients) {
    try { res.write(`data: ${boardVersion}\n\n`); } catch { sseClients.delete(res); }
  }
}

/**
 * 会话切换推播：watch sessions.db 目录——sqlite 一写 WAL 就是用户发了消息，
 * 活跃领头换人立刻 SSE 推给所有观看者，页面即时切车间（事件驱动，不轮询）。
 */
let lastLeader = '';
function pushSessionChange() {
  const a = activeSession(Number.MAX_SAFE_INTEGER);
  const id = a && a.id || '';
  if (!id || id === lastLeader) return;
  lastLeader = id;
  const frame = `event: session\ndata: ${JSON.stringify({ sessionId: id, title: a.title || '' })}\n\n`;
  for (const res of sseClients) {
    try { res.write(frame); } catch { /* 断了 */ }
  }
}
try {
  const dbDir = path.dirname(devinSessionsDb());
  let debounce = null;
  fs.watch(dbDir, (_ev, file) => {
    if (!String(file || '').startsWith('sessions.db')) return;
    clearTimeout(debounce);
    debounce = setTimeout(pushSessionChange, 300);
  });
} catch { /* 没宿主库就不推 */ }

/** 写类方法成功一次就推一次。 */
const MUTATING = new Set(['update', 'create', 'delete', 'rollback', 'import.apply',
  'workspace.consolidate', 'workspace.save', 'record_turn', 'consolidate']);

/** 按会话数观看者：page 的 SSE 连上时带 ?sessionId=，断连即减。 */
const viewers = new Map();

function viewerCounts() {
  const out = {};
  for (const [sid, set] of viewers) if (set.size) out[sid] = set.size;
  return out;
}

function openSse(req, res) {
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive'
  });
  res.write(`data: ${boardVersion}\n\n`);
  sseClients.add(res);
  const sid = new URL(req.url, 'http://x').searchParams.get('sessionId') || '';
  // 观看桶按项目算：sessionId 翻成工作目录（翻不到就退回它本身）——
  // 同一项目几个会话共一桶，一个项目一块板
  const key = sessionProject(sid) || sid;
  if (!viewers.has(key)) viewers.set(key, new Set());
  viewers.get(key).add(res);
  const beat = setInterval(() => {
    try { res.write(': ping\n\n'); } catch { /* 断了 */ }
  }, 25000);
  req.on('close', () => {
    clearInterval(beat);
    sseClients.delete(res);
    const set = viewers.get(key);
    if (set) { set.delete(res); if (!set.size) viewers.delete(key); }
  });
}

/**
 * records.jsonl 是唯一缓在内存里的账（其他 JSONL 每次现读）。
 * 台账在盘上、进程谁都能写——每次 api 进来前看文件变了就重载，
 * 别人的写入才不会隐身。
 */
function freshStore(store) {
  let lastLoad = Date.now();
  return () => {
    try {
      const st = fs.statSync(store.file);
      if (st.mtimeMs > lastLoad) { store.load(); lastLoad = Date.now(); }
    } catch { /* 文件还没生 */ }
  };
}

/** 路径归一化再比——同一台账两种写法（斜杠/大小写）也得认亲。 */
function samePath(a, b) {
  const norm = p => path.resolve(String(p || '')).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return norm(a) === norm(b);
}

/** 这个端口上跑的是谁：{same:同一份台账, pid, root}——没活着/不是看板就 null。 */
function probeWho(port, dataDir) {
  return new Promise(resolve => {
    const req = http.get(`http://127.0.0.1:${port}/saibo-kanban/ping`, res => {
      let body = '';
      res.on('data', c => { body += c; });
      res.on('end', () => {
        try {
          const j = JSON.parse(body);
          resolve(j && j.dataDir
            ? { same: samePath(j.dataDir, dataDir), pid: j.pid, root: j.root }
            : null);
        } catch { resolve(null); }
      });
    });
    req.on('error', () => resolve(null));
    req.setTimeout(800, () => { req.destroy(); resolve(null); });
  });
}

/**
 * 起看板 HTTP 服务。不变量：一份台账一个服务。
 * 绑到哪口问哪口（一口一探，不预扫）：
 * - 同账同源在跑 → 复用那个 URL（端口固定 3210，书签不失效）
 * - 同账异源占位（旧版/仓库版）→ 杀掉，清完坐同一口
 * - 外人占口 → 顺延
 * @returns {Promise<{url:string, port:number, close:()=>void}>}
 */
export async function startBoardServer({ store, dataDir, apiKey = '', port = 3210, host = '127.0.0.1' }) {
  // 台账目录可能还没生，先确保在，不然 watch 会炸
  try { fs.mkdirSync(dataDir, { recursive: true }); } catch { /* 最好努力 */ }

  // board-port 指针文件：钩子脚本（bin/ensure-board.mjs）照它找口，不用扫
  const markPort = p => { try { fs.writeFileSync(path.join(dataDir, 'board-port'), String(p)); } catch { /* 最好努力 */ } };

  const turnState = new Map();
  const fakeCtx = {
    get(name) {
      if (name === 'credentials') return { resolve: async () => ({ value: apiKey }) };
      if (name === 'sessions') return { get: () => null };
      return null;
    }
  };
  const reload = freshStore(store);

  // 别的进程写台账（MCP 侧 record_turn、另一会话）也推——防抖合成一次
  let watchTimer = null;
  try {
    const watcher = fs.watch(dataDir, () => {
      clearTimeout(watchTimer);
      watchTimer = setTimeout(() => { reload(); notifyBoard(); }, 300);
    });
    watcher.on('error', () => {});
  } catch { /* watch 不上就退回轮询 */ }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const send = (code, obj) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    if (req.method === 'POST' && url.pathname === '/saibo-kanban/api') {
      let payload;
      try { payload = JSON.parse(await readBody(req)); } catch {
        return send(400, { ok: false, error: 'bad json' });
      }
      const { method, args = {} } = payload || {};
      try {
        reload(); // 别的进程刚写过账：读前先把内存追平
        if (method === 'current') {
          // 页面跟随用户活跃会话：最近活跃（120s 鲜度）> 工具调用认到的 > 宿主最近一次
          const active = activeSession(120_000);
          const host = active || hostSession();
          return send(200, { ok: true, result: {
            sessionId: (active && active.id) || currentSession || (host && host.id) || '',
            title: (host && host.title) || ''
          } });
        }
        if (method === 'workspaces') return send(200, { ok: true, result: workspacesApi(dataDir) });
        if (method === 'workspace') return send(200, { ok: true, result: workspaceApi(dataDir, args) });
        if (method === 'workspace.summarize') {
          return send(200, { ok: false, error: '独立页面没有会话消息服务，摘要在宿主里跑' });
        }
        const result = await dispatch(fakeCtx, store, {}, turnState, method, args);
        if (MUTATING.has(method)) notifyBoard();
        send(200, { ok: true, result });
      } catch (error) {
        send(200, {
          ok: false,
          error: error && error.message ? error.message : 'unknown error',
          code: error && error.code ? error.code : undefined
        });
      }
      return;
    }
    if (req.method === 'GET' && url.pathname === '/saibo-kanban/ping') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ name: 'saibo-kanban', dataDir, viewers: viewerCounts(), pid: process.pid, root: PLUGIN_ROOT }));
    }
    if (req.method === 'GET' && url.pathname === '/saibo-kanban/events') return openSse(req, res);
    if (req.method === 'GET' && url.pathname === '/client.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
      return fs.createReadStream(CLIENT_PATH).pipe(res);
    }
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(PAGE);
    }
    res.writeHead(404);
    res.end();
  });

  return new Promise((resolve) => {
    const tryListen = async p => {
      if (p >= port + 50) return resolve({ url: '', port: 0, close: () => {} });
      const who = await probeWho(p, dataDir);
      if (who && who.same) {
        if (samePath(who.root, PLUGIN_ROOT)) {
          markPort(p);
          return resolve({ url: `http://localhost:${p}`, port: p, reused: true, close: () => {} });
        }
        // 同账异源：旧尸占位——杀掉坐同一口，不养双头
        try { process.kill(who.pid); } catch { /* 已经死了最好 */ }
        return setTimeout(() => tryListen(p), 400);
      }
      server.once('error', err => {
        if (err && err.code === 'EADDRINUSE') tryListen(p + 1);
        else resolve({ url: '', port: 0, close: () => {} });
      });
      server.listen(p, host, () => {
        const actual = server.address().port;
        markPort(actual);
        resolve({ url: `http://localhost:${actual}`, port: actual, reused: false, close: () => server.close() });
      });
    };
    tryListen(port);
  });
}
