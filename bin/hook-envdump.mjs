// 探针：dump 插件 hook 的运行环境（env + cwd + stdin 头几行）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const out = path.join(os.tmpdir(), 'saibo-hook-env.json');
const data = { env: process.env, cwd: process.cwd(), argv: process.argv };
fs.writeFileSync(out, JSON.stringify(data, null, 2));
console.log('dumped to ' + out);
