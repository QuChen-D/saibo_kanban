#!/usr/bin/env node
/**
 * migrate-scope — 手动跑一遍 scope 迁移（幂等，跑过就跳过）。
 * 正常不用跑：saibo-mcp 启动时自动 migrateScope。
 */
import { migrateScope } from '../lib/migrate.mjs';
import { defaultDataDir } from '../store.js';

const dataDir = process.env.SAIBO_DATA_DIR || defaultDataDir();
const r = migrateScope(dataDir);
console.log(r ? `迁完：${JSON.stringify(r)}` : '已迁过或没有车间，跳过');
