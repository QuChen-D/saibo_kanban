/**
 * 沾边名单：本车间每轮检索出的别车间事目清单。
 *
 * 是计算结果不是台账——每轮重算整体覆盖，不 append、不记历史。
 * 存 related.json：{ 工作区id: { at, hits: [{ws, matter, score}] } }
 */
import fs from 'node:fs';
import path from 'node:path';

const FILE = 'related.json';

function relatedFile(dataDir) {
  return path.join(dataDir, FILE);
}

export function readRelated(dataDir) {
  try {
    const raw = fs.readFileSync(relatedFile(dataDir), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function relatedOf(dataDir, workspaceId) {
  const all = readRelated(dataDir);
  const entry = all[workspaceId];
  return entry && Array.isArray(entry.hits) ? entry.hits : [];
}

export function saveRelated(dataDir, workspaceId, hits) {
  if (!workspaceId) return;
  const all = readRelated(dataDir);
  all[workspaceId] = { at: new Date().toISOString(), hits: Array.isArray(hits) ? hits : [] };
  fs.mkdirSync(dataDir, { recursive: true });
  const tmp = relatedFile(dataDir) + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(all, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, relatedFile(dataDir));
}
