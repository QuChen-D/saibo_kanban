/**
 * devin-open — 不经过 agent、确定性把看板开进 Devin 内部浏览器。
 *
 * 机制：Devin（Electron）的扩展宿主进程开着 node inspector 调试口。
 * 脚本连进去 eval 一行——用被 patch 过的 Module.createRequire 拿 'vscode' API，
 * 再 executeCommand('simpleBrowser.api.open', …)——就是工作台给 agent 兜底用的
 * 同一条 IDE 内置浏览器通道（windsurf 扩展文档里的 BrowserTarget.IDE_BROWSER）。
 *
 * 多窗口：每个 Devin 窗口一个扩展宿主。preferDir（会话的 working_directory）
 * 能匹配上哪个宿主的 workspaceFolders，就开进哪个窗口——一个项目一块板。
 * 匹配不上就不开（宁可下次重开，不把甲项目的板塞进乙项目的窗）。
 */
import { execFile } from 'node:child_process';
import http from 'node:http';

const BOOTSTRAP = 'bootstrap-fork.js';
const evalPayload = (pageUrl) => `(async()=>{
  try {
    const M = process.getBuiltinModule('module');
    const req = M.createRequire(String((process.argv||[])[1]));
    const v = req('vscode');
    if (!v || !v.commands) return 'no vscode api';
    await v.commands.executeCommand('simpleBrowser.api.open',
      v.Uri.parse(${JSON.stringify(pageUrl)}), { viewColumn: 'Beside' });
    return 'opened';
  } catch (e) { return 'ERR: ' + String(e && e.message || e).slice(0, 120); }
})()`;

const probeExpr = `(function(){
  const a = process.argv || [];
  if (!String(a[1] || '').endsWith('${BOOTSTRAP}')) return JSON.stringify({ ext: false });
  try {
    const M = process.getBuiltinModule('module');
    const v = M.createRequire(String(a[1]))('vscode');
    const ws = (v.workspace && v.workspace.workspaceFolders || []).map(f => f.uri && f.uri.fsPath || '');
    return JSON.stringify({ ext: true, folders: ws });
  } catch (e) { return JSON.stringify({ ext: true, folders: [], err: String(e && e.message || e).slice(0, 80) }); }
})()`;

/** Devin 桌面进程占的所有本地监听口（三平台各一套枚举法）。 */
function devinPorts() {
  return new Promise(resolve => {
    if (process.platform === 'win32') {
      const ps = `Get-NetTCPConnection -State Listen | ForEach-Object { $p = Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue; if ($p -and $p.Name -eq 'Devin') { $_.LocalPort } }`;
      execFile('powershell', ['-NoProfile', '-Command', ps], { timeout: 8000 }, (err, stdout) => {
        if (err) return resolve([]);
        resolve(String(stdout).split(/\s+/).map(Number).filter(n => n > 0));
      });
      return;
    }
    // darwin/linux：lsof 列 TCP 监听 → 按进程名过滤 Devin → 抠端口
    execFile('lsof', ['-iTCP', '-sTCP:LISTEN', '-nP'], { timeout: 8000 }, (err, stdout) => {
      if (err) return resolve([]);
      const ports = String(stdout).split('\n')
        .filter(l => /\bDevin\b/i.test(l))
        .map(l => { const m = l.match(/:(\d+)\s*\(LISTEN\)/); return m ? Number(m[1]) : 0; })
        .filter(Boolean);
      resolve([...new Set(ports)]);
    });
  });
}

function getJson(url, ms = 1200) {
  return new Promise(resolve => {
    const req = http.get(url, res => {
      let body = '';
      res.on('data', c => { body += c; });
      res.on('end', () => { try { resolve(JSON.parse(body)); } catch { resolve(null); } });
    });
    req.on('error', () => resolve(null));
    req.setTimeout(ms, () => { req.destroy(); resolve(null); });
  });
}

/** inspector 口上 Runtime.evaluate 一行。 */
async function inspectorEval(port, expression, ms = 6000) {
  const list = await getJson(`http://127.0.0.1:${port}/json/list`);
  const target = Array.isArray(list) && list.find(t => t.type === 'node' && t.webSocketDebuggerUrl);
  if (!target || typeof WebSocket !== 'function') return null;
  try {
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; setTimeout(rej, 2000); });
    const out = await new Promise((res) => {
      const timer = setTimeout(() => res(null), ms);
      ws.onmessage = e => {
        const m = JSON.parse(e.data);
        if (m.id === 1) { clearTimeout(timer); res(m.result || null); ws.close(); }
      };
      ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate',
        params: { expression, returnByValue: true, awaitPromise: true } }));
    });
    if (out && out.exceptionDetails) return null;
    return out && out.result ? out.result.value : null;
  } catch { return null; }
}

/** 找出所有扩展宿主：{port, folders:[工作区目录]}。 */
export async function findExtensionHosts() {
  const ports = await devinPorts();
  const hosts = [];
  for (const port of ports) {
    const ver = await getJson(`http://127.0.0.1:${port}/json/version`, 800);
    if (!ver || !String(ver.Browser || '').startsWith('node.js')) continue;
    const probe = await inspectorEval(port, probeExpr, 5000);
    if (!probe) continue;
    try {
      const j = JSON.parse(probe);
      if (j.ext) hosts.push({ port, folders: j.folders || [] });
    } catch { /* 非 json */ }
  }
  return hosts;
}

const normDir = d => String(d || '').replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase();

/**
 * 挑落点窗。preferDir = 会话 working_directory：给了项目却没匹配宿主
 * （那个窗口在重启/没开）→ null。刻错门牌比不开糟，钩子下条消息会重探；
 * 无 preferDir 才允许随手落 hosts[0]。
 */
export async function pickBoardHost(preferDir = '') {
  const hosts = await findExtensionHosts();
  if (!hosts.length) return null;
  const want = normDir(preferDir);
  return want ? (hosts.find(h => h.folders.some(f => normDir(f) === want)) || null) : hosts[0];
}

/** 往指定宿主开页。返回 'opened' 或 ''（没开成）。 */
export async function openIntoHost(pageUrl, host) {
  const r = await inspectorEval(host.port, evalPayload(pageUrl), 8000);
  return r === 'opened' ? 'opened' : '';
}

/** 挑窗+开页一把梭（简便入口；要拿落点章的走 pickBoardHost+openIntoHost）。 */
export async function devinBoardOpen(pageUrl, preferDir = '') {
  const hit = await pickBoardHost(preferDir);
  return hit ? openIntoHost(pageUrl, hit) : '';
}
