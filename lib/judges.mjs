/**
 * judges — 宿主判官的案情暂存：会散出卡而判官是 host 型（Devin agent）
 * 时，案情（贴束全文+前卡名+撞分）先落盘，agent 在工具响应里看到案情 →
 * 调 judge 回签名（NAME|STATUS）→ 引擎这一刻才落卡。
 * 同一个 call 接口的宿主实现，不是第二套系统。
 */
import fs from 'node:fs';
import path from 'node:path';

function file(dataDir) { return path.join(dataDir, 'pending-judges.json'); }

export function readJudges(dataDir) {
  try {
    const j = JSON.parse(fs.readFileSync(file(dataDir), 'utf8'));
    return j && typeof j === 'object' ? j : {};
  } catch { return {}; }
}

export function appendJudge(dataDir, cardId, entry) {
  try {
    const all = readJudges(dataDir);
    all[cardId] = { ...entry, at: new Date().toISOString() };
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = file(dataDir) + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(all), 'utf8');
    fs.renameSync(tmp, file(dataDir));
  } catch { /* 案情落不下，卡上已有待判标记 */ }
}

export function clearJudge(dataDir, cardId) {
  try {
    const all = readJudges(dataDir);
    if (!(cardId in all)) return;
    delete all[cardId];
    const tmp = file(dataDir) + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(all), 'utf8');
    fs.renameSync(tmp, file(dataDir));
  } catch { /* */ }
}
