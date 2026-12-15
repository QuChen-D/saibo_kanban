/**
 * 看板常跑服务的安装/卸载——三平台一件：写自启入口 + 立即起一份。
 * MCP 进程拿 PLUGIN_ROOT/PLUGIN_DATA（宿主注入），CLI 拿环境变量——
 * 路径全部自解析，用户不用填任何东西。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const NAME = 'saibo-board';

function startupDir() {
  return path.join(os.homedir(), 'AppData', 'Roaming',
    'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
}

/** Windows：Startup 文件夹一个 .cmd（最朴素、最透明、删了就卸）。 */
function winEntry({ nodeBin, script, env }) {
  const file = path.join(startupDir(), NAME + '.cmd');
  const lines = [
    '@echo off',
    `set SAIBO_DATA_DIR=${env.SAIBO_DATA_DIR}`,
    `set SAIBO_SERVE_PORT=${env.SAIBO_SERVE_PORT}`,
    `start "" /min "${nodeBin}" "${script}"`
  ];
  fs.mkdirSync(startupDir(), { recursive: true });
  fs.writeFileSync(file, lines.join('\r\n') + '\r\n');
  return {
    file,
    startNow: () => spawn('cmd', ['/c', 'start', '', '/min', file], { detached: true, stdio: 'ignore' }).unref()
  };
}

/** macOS：LaunchAgent plist，RunAtLoad+KeepAlive。 */
function macEntry({ nodeBin, script, env }) {
  const dir = path.join(os.homedir(), 'Library', 'LaunchAgents');
  const file = path.join(dir, 'ai.saibo.board.plist');
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>ai.saibo.board</string>
<key>ProgramArguments</key><array><string>${nodeBin}</string><string>${script}</string></array>
<key>EnvironmentVariables</key><dict>
<key>SAIBO_DATA_DIR</key><string>${env.SAIBO_DATA_DIR}</string>
<key>SAIBO_SERVE_PORT</key><string>${env.SAIBO_SERVE_PORT}</string>
</dict>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
</dict></plist>
`;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, plist);
  return {
    file,
    startNow: () => spawn('launchctl', ['load', '-w', file], { stdio: 'ignore' }).unref()
  };
}

/** Linux：XDG autostart .desktop。 */
function linuxEntry({ nodeBin, script, env }) {
  const dir = path.join(os.homedir(), '.config', 'autostart');
  const file = path.join(dir, NAME + '.desktop');
  const desktop = `[Desktop Entry]
Type=Application
Name=Saibo Board
Exec=${nodeBin} ${script}
X-GNOME-Autostart-enabled=true
`;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, desktop);
  return {
    file,
    startNow: () => spawn(nodeBin, [script], {
      detached: true, stdio: 'ignore',
      env: { ...process.env, ...env }
    }).unref()
  };
}

const MAKERS = { win32: winEntry, darwin: macEntry, linux: linuxEntry };

function entryFiles() {
  const platform = process.platform;
  if (platform === 'win32') return [path.join(startupDir(), NAME + '.cmd')];
  if (platform === 'darwin') return [path.join(os.homedir(), 'Library', 'LaunchAgents', 'ai.saibo.board.plist')];
  return [path.join(os.homedir(), '.config', 'autostart', NAME + '.desktop')];
}

/**
 * @param {{dataDir:string, script:string, port:number}} opts
 * @returns {{file:string, started:boolean, hint:string}}
 */
export function installAutostart({ dataDir, script, port = 3210 }) {
  const make = MAKERS[process.platform];
  if (!make) throw new Error('不支持的平台 ' + process.platform);
  const entry = make({
    nodeBin: process.execPath,
    script,
    env: { SAIBO_DATA_DIR: dataDir, SAIBO_SERVE_PORT: String(port) }
  });
  try { entry.startNow(); } catch { /* 起了最好，起不来下次登录也会起 */ }
  return { file: entry.file, started: true };
}

export function uninstallAutostart() {
  const removed = [];
  for (const file of entryFiles()) {
    try { fs.unlinkSync(file); removed.push(file); } catch { /* 本来就没有 */ }
  }
  return removed;
}
