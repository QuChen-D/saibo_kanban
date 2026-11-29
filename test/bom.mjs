/**
 * 发布前的编码检查。
 * DSH 安装时会读 package.json；带 UTF-8 BOM 的文件 JSON.parse 直接失败，
 * 整个安装会被回滚，报「装了与所请求不同的包或版本」。0.8.6 就是这么挂的。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const manifestPath = path.join(root, 'package.json');
const raw = fs.readFileSync(manifestPath, 'utf8');
let manifest;
try {
  manifest = JSON.parse(raw);
} catch (error) {
  console.error('  package.json 解析失败：' + error.message);
  process.exit(1);
}

const files = [];
const walk = dir => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else files.push(full);
  }
};
walk(root);

let bad = 0;
for (const file of files) {
  if (file.endsWith('.tgz')) continue;
  const buf = fs.readFileSync(file);
  if (buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) {
    console.log('  BOM ' + path.relative(root, file));
    bad += 1;
  }
}

if (bad > 0) {
  console.error(bad + ' 个文件带 UTF-8 BOM —— 装不上，先转成无 BOM 的 UTF-8');
  process.exit(1);
}

console.log('  ok 无 BOM · ' + files.length + ' 个文件 · 版本 ' + manifest.version);
