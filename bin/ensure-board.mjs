#!/usr/bin/env node
/**
 * ensure-board — Devin 生命周期钩子递进来的扳机（hooks.json: UserPromptSubmit /
 * SessionStart）。stdin 里宿主直接给 session_id——身份不用查库猜，
 * 扳机不经过 agent，这是"发消息就有板"的确定性链路：
 *
 *   用户发消息 → 钩子跑本脚本 → 板服务在不在（不在就拉起来）
 *   → 本项目的观看桶为 0 → devin-open 开进 IDE 内置浏览器
 *
 * 幂等：观看桶有主就退；60s marker 防连发消息重复开。CLI/无 Devin 环境
 * findExtensionHosts 返空，天然静默退出。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sessionProject, activeSession } from '../lib/host-session.mjs';
import { devinBoardOpen } from '../lib/devin-open.mjs';
import { ensureServer } from '../lib/ensure-server.mjs';
import { defaultDataDir } from '../store.js';

const here = path.dirname(fileURLToPath(import.meta.url));

/** 台账目录：env > 插件布局推导（plugins_cache/data/<source-id>）> 用户默认。 */
function dataDirOf() {
  if (process.env.SAIBO_DATA_DIR) return process.env.SAIBO_DATA_DIR;
  const pluginRoot = path.dirname(here);          // .../cache/<source-id>/<sha>
  const sourceId = path.basename(path.dirname(pluginRoot));
  const cacheDir = path.dirname(path.dirname(pluginRoot));
  if (path.basename(cacheDir) === 'cache') {
    return path.join(path.dirname(cacheDir), 'data', sourceId);
  }
  return defaultDataDir();
}

const dataDir = dataDirOf();
// 开关：SAIBO_NO_WATCH=1 或台账目录丢 .board-off 文件，整链静默
if (process.env.SAIBO_NO_WATCH === '1') process.exit(0);
try { if (fs.existsSync(path.join(dataDir, '.board-off'))) process.exit(0); } catch { /* 继续 */ }

function readStdin(ms = 1500) {
  return new Promise(resolve => {
    let body = '';
    const timer = setTimeout(() => resolve(body), ms);
    process.stdin.on('data', c => { body += c; if (body.length > 65536) resolve(body); });
    process.stdin.on('end', () => { clearTimeout(timer); resolve(body); });
    process.stdin.on('error', () => { clearTimeout(timer); resolve(body); });
    if (process.stdin.isTTY) { clearTimeout(timer); resolve(body); }
  });
}

const input = await readStdin();
let sessionId = '';
try { sessionId = String(JSON.parse(input).session_id || ''); } catch { /* 空 stdin */ }
if (!sessionId) sessionId = (activeSession() || {}).id || '';

const hit = await ensureServer({ dataDir, spawnPath: path.join(here, 'serve.mjs') });
if (!hit) process.exit(0);

// 观看桶键跟 openSse 同式：sessionProject(sid) || sid——同一项目共一桶
const proj = sessionProject(sessionId) || sessionId;
if ((hit.ping.viewers || {})[proj] > 0) process.exit(0);

const marker = path.join(dataDir, `.last-board-open-${Buffer.from(proj).toString('hex').slice(0, 16)}`);
try { if (Date.now() - fs.statSync(marker).mtimeMs < 60_000) process.exit(0); } catch { /* 没开过 */ }

const opened = await devinBoardOpen(
  `http://localhost:${hit.port}/?sessionId=${encodeURIComponent(sessionId)}`,
  proj === sessionId ? '' : proj);
if (opened) { try { fs.writeFileSync(marker, String(Date.now())); } catch { /* 最好努力 */ } }
