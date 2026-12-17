/**
 * ensure-server — 板服务的「发现 + 出处对账 + 过期换血」，所有接入侧共用：
 *
 *   Devin 钩子（ensure-board.mjs，每条消息）→ 本模块
 *   MCP 每次工具调用（saibo-mcp.mjs，节流）   → 本模块
 *
 * 判据：ping 回报的 root（serve 进程的插件根）≠ 调用方的插件根 → 该服务是
 * 旧版残留（plugins update 后缓存目录换 hash，路径本身就是版本号）→
 * 杀旧进程、从调用方的插件根 respawn。发送就是扳机，不设常驻、不轮询。
 *
 * 老进程没有 root/pid 字段 = 定义上的旧版 → 同样换血（杀不动就让它占着）。
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';

export const normDir = d => String(d || '').replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase();

export function ping(port, ms = 800) {
  return new Promise(resolve => {
    const req = http.get(`http://localhost:${port}/saibo-kanban/ping`, res => {
      let body = '';
      res.on('data', c => { body += c; });
      res.on('end', () => { try { resolve(JSON.parse(body)); } catch { resolve(null); } });
    });
    req.on('error', () => resolve(null));
    req.setTimeout(ms, () => { req.destroy(); resolve(null); });
  });
}

/** 找挂着本台账的板服务：先读 board-port 指针文件，没有再扫口。 */
export async function findServer(dataDir) {
  try {
    const p = Number(fs.readFileSync(path.join(dataDir, 'board-port'), 'utf8'));
    const j = p && await ping(p);
    if (j && j.name === 'saibo-kanban' && normDir(j.dataDir) === normDir(dataDir)) return { port: p, ping: j };
  } catch { /* 指针文件没写/过期就扫口 */ }
  for (let p = 3210; p < 3260; p += 1) {
    const j = await ping(p);
    if (j && j.name === 'saibo-kanban' && normDir(j.dataDir) === normDir(dataDir)) return { port: p, ping: j };
  }
  return null;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

function spawnServer(spawnPath, dataDir) {
  try {
    spawn(process.execPath, [spawnPath], {
      env: { ...process.env, SAIBO_DATA_DIR: dataDir },
      detached: true,
      stdio: 'ignore'
    }).unref();
    return true;
  } catch { return false; }
}

/**
 * 确保本台账的板服务在跑、且跑的是 spawnPath 所在插件根的码。
 * spawnPath = 调用方的 bin/serve.mjs；其上一级目录即插件根。
 * 过期（root 缺失/不符）→ kill(pid) → 等死 → 重拉。幂等、即发即走。
 */
export async function ensureServer({ dataDir, spawnPath }) {
  const myRoot = path.resolve(path.dirname(spawnPath), '..');
  let hit = await findServer(dataDir);
  if (hit) {
    const stale = !hit.ping.root || normDir(hit.ping.root) !== normDir(myRoot);
    if (!stale) return hit;
    if (hit.ping.pid) {
      try { process.kill(hit.ping.pid); } catch { /* 已经死了 */ }
      for (let i = 0; i < 10; i += 1) {
        await sleep(300);
        const j = await ping(hit.port, 300);
        if (!j || j.pid !== hit.ping.pid) break;   // 口空了或换了人
      }
    } else {
      return hit;   // 杀不动的旧版，先凑合用
    }
    hit = null;
  }
  if (!spawnServer(spawnPath, dataDir)) return null;
  for (let i = 0; i < 16; i += 1) {
    await sleep(500);
    hit = await findServer(dataDir);
    if (hit) return hit;
  }
  return null;
}
