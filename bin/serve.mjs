#!/usr/bin/env node
/**
 * saibo-serve — 赛博看板的独立页面接入侧（DSH/Devin 都不依赖）。
 * HTTP 面在 lib/board-http.mjs，bin/saibo-mcp.mjs 也内嵌同一份。
 *
 * 跑法：
 *   SAIBO_DATA_DIR=<台账目录> node bin/serve.mjs        # 默认 3210 端口起探
 *   SAIBO_SERVE_PORT=8080 node bin/serve.mjs
 *   node bin/serve.mjs --open                           # 起完顺手开浏览器
 */
import { Store, defaultDataDir } from '../store.js';
import { normalizeKinds } from '../core.js';
import { startBoardServer } from '../lib/board-http.mjs';
import { installAutostart, uninstallAutostart } from '../lib/autostart.mjs';
import { fileURLToPath } from 'node:url';

const dataDir = process.env.SAIBO_DATA_DIR || defaultDataDir();

// --install / --uninstall：把「常跑服务」装进系统自启，任何用户一行就行
if (process.argv.includes('--install') || process.argv.includes('--uninstall')) {
  if (process.argv.includes('--uninstall')) {
    const removed = uninstallAutostart();
    console.log(removed.length ? `已卸：${removed.join('、')}` : '没找到自启入口');
  } else {
    const r = installAutostart({
      dataDir,
      script: fileURLToPath(import.meta.url),
      port: Number(process.env.SAIBO_SERVE_PORT || 3210)
    });
    console.log(`常跑服务已装：${r.file}\n看板地址：http://localhost:${process.env.SAIBO_SERVE_PORT || 3210}（开机自起，现在也已起了一份）`);
  }
  process.exit(0);
}
const port = Number(process.env.SAIBO_SERVE_PORT || process.argv.find((_, i, a) => a[i - 1] === '--port') || 3210);
const apiKey = process.env.SAIBO_DEEPSEEK_KEY || process.env.DEEPSEEK_API_KEY || '';

const store = new Store({ dataDir, kinds: normalizeKinds(null) }).load();
const { url } = await startBoardServer({ store, dataDir, apiKey, port });

if (url) {
  console.log(`赛博看板：${url}  （台账 ${dataDir}）`);
  if (process.argv.includes('--open')) {
    const { exec } = await import('node:child_process');
    exec(process.platform === 'win32' ? `start "" "${url}"` : `open "${url}"`);
  }
} else {
  console.error('没有可用端口，看板页没起来');
  process.exit(1);
}
