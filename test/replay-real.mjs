/**
 * 语料实跑：hail-chauffeur 前 26 轮原文，走真 MCP 面（record_turn/judge/board_view）。
 * 起一个独立 SAIBO_DATA_DIR 的 saibo-mcp 进程，逐轮 JSON-RPC 调用。
 * 贴士/判词/签名=离线判官填进 tips 参数和 judge 调用（跟宿主自蒸馏同构）。
 * 运行：node test/replay-real.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DATADIR = path.join(os.tmpdir(), 'saibo-hail-real');
const SID = 'hail-replay';
const TURNS_FILE = 'C:/Users/a/AppData/Local/Temp/saibo-replay-hail/redistill/hail-chauffeur/turns.jsonl';
const MAX_ASSISTANT = 15000;

fs.rmSync(DATADIR, { recursive: true, force: true });
fs.mkdirSync(DATADIR, { recursive: true });
fs.writeFileSync(path.join(DATADIR, 'workspaces.jsonl'),
  JSON.stringify({ v: 2, id: 'w-hail', title: '健身房系统改造', sessions: [SID], scope: 'sess:' + SID, state: 'draft', rev: 1 }) + '\n');
fs.writeFileSync(path.join(DATADIR, '.migrated-scope'), 'replay');

const TIPS = {
  1: `TASK | 隐藏退出登录入口
TASK | 行事历时间选择器改成小时加分钟双列滚轮
TASK | 销售私教课时表单加有效期字段并允许修改`,
  2: `DONE | 三项界面改造实施完成并构建部署`,
  4: `NOTE | 调查任务：快照执行步骤失败会不会回滚；约课的座位号和容量现有架构装不装得下
NOTE | 查实：步骤间一致性做不到——执行器没有事务和补偿，只能把要一起成功的写并进一个积木
NOTE | 查实：座位号唯一能加唯一索引做；容量不超卖要新做一条原子 SQL 快照；手机号变更靠快照校验挡不住直调`,
  5: `TASK | 约课接入库存账本
TASK | 报名和取消报名做成原子快照
TASK | 手机号变更做成快照
DONE | 约课与快照改造完成，构建部署并在浏览器自验`,
  7: `TASK | 隐藏退出登录入口（重跑）
TASK | 行事历时间选择器改双列滚轮（重跑）
TASK | 私教课时表单加有效期字段（重跑）`,
  8: `DONE | 三项界面改造重跑完成`,
  9: `NOTE | 调查任务（重跑）：快照步骤失败回滚行为、约课座位号与容量的架构承载`,
  10: `DONE | 约课库存账本、报名取消原子快照、手机号变更快照（重跑）完成并自验`,
  17: `NOTE | 用户反馈：手机号变更错误地出现在行事历新建下拉里
NOTE | 用户反馈：售卡页面看不到有效期字段
NOTE | 线上排查：服务器侧已排除多版本并存和缓存，唯一留存旧页面的渠道是客户端缓存`,
  18: `NOTE | 生产环境复查：售卡页面仍无有效期字段、新增商品页面文案还是旧的`,
  19: `NOTE | 调查任务：场景和权限怎么配置才能让手机号变更不进行事历新建
NOTE | 查实：干净方案是给配置加 scene 字段各页面按场景过滤；中间方案按现成 domain 值过滤
NOTE | 查实：线上代码与 git 最新一致，售卡有效期字段在代码、bundle、线上 DOM 三层都在`,
  20: `TASK | 商城「售卡」文案改成「售/出售」
TASK | 规格加删除功能：有订单的只能下架不能删，没订单的级联删除关联数据
DONE | 文案修改与规格删除功能完成`,
  23: `NOTE | 调查任务：权益扣减的统一入口现在是什么状态
NOTE | 调查任务：新增商品页面的文案现状，为什么看起来还是旧文案`,
  24: `TASK | 建统一的权益扣减入口快照
TASK | 定时扣天数改成调统一入口
TASK | 签课扣节数接入统一入口
DONE | 基础权益扣减三件事完成`,
  25: `TASK | 修复行事历新建下拉里仍出现「手机号变更」的问题，不调查直接改
DONE | 手机号变更从行事历下拉移除`,
  26: `DONE | 权益扣减统一入口三件事（重跑）完成`,
};
const TOPICS = {
  1: '三项界面改造', 4: '调查快照回滚与约课架构', 5: '约课与快照改造',
  7: '三项界面改造', 9: '调查快照回滚与约课架构', 10: '约课与快照改造',
  17: '页面问题排查', 20: '售卡文案与规格删除', 23: '权益扣减调查',
  24: '权益扣减实施', 25: '手机号变更下拉残留修复', 26: '权益扣减实施',
};
// 判官签名：按会议起始轮次（调用序号）
const SIGNS = {
  1:  { name: '给健身房系统做三处界面改动：藏退出登录、时间选择器改双列滚轮、课时表单加有效期', status: 'done' },
  4:  { name: '查清快照失败会不会回滚、约课的座位和容量现有架构能不能装下', status: 'done' },
  5:  { name: '给约课接库存账本，报名、取消、改手机号都做成快照', status: 'done' },
  7:  { name: '把三处界面改动再做一遍', status: 'done' },
  9:  { name: '把快照回滚和约课架构再查一遍', status: 'done' },
  10: { name: '把约课库存账本和快照改造再做一遍', status: 'done' },
  17: { name: '查清用户反馈的几处页面毛病：手机号变更乱出现、售卡页看不到有效期', status: 'done' },
  20: { name: '改商城文案、给商品规格加删除功能', status: 'in_progress' },
  23: { name: '查清权益扣减入口现状和新商品页文案为什么还是旧的', status: 'done' },
  24: { name: '把会员权益扣减统一到一个入口', status: 'in_progress' },
  25: { name: '把手机号变更从行事历新建下拉里拿掉', status: 'done' },
  26: { name: '把权益扣减统一入口再做一遍', status: 'todo' },
};

// ---- MCP stdio 客户端 ----
const srv = spawn('node', [path.join(ROOT, 'bin/saibo-mcp.mjs')], {
  env: { ...process.env, SAIBO_DATA_DIR: DATADIR },
  stdio: ['pipe', 'pipe', 'inherit']
});
const rl = readline.createInterface({ input: srv.stdout });
const waiting = new Map();
let rid = 0;
rl.on('line', l => {
  let m; try { m = JSON.parse(l); } catch { return; }
  if (m.id !== undefined && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); }
});
const rpc = (method, params) => new Promise((res, rej) => {
  const id = ++rid;
  waiting.set(id, res);
  srv.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  setTimeout(() => rej(new Error('rpc timeout ' + method)), 60000);
});
const tool = async (name, args) => {
  const r = await rpc('tools/call', { name, arguments: args });
  const txt = r.result && r.result.content && r.result.content[0] && r.result.content[0].text;
  try { return JSON.parse(txt); } catch { return txt; }
};

await rpc('initialize', {});
const turns = fs.readFileSync(TURNS_FILE, 'utf8').trim().split('\n').map(JSON.parse).slice(0, 26);

let n = 0;
for (const t of turns) {
  n += 1;
  const tips = (TOPICS[n] ? `TOPIC | ${TOPICS[n]}\nCLOSED | no\n` : 'TOPIC | unchanged\nCLOSED | no\n') + (TIPS[n] || 'NONE');
  const out = await tool('record_turn', {
    sessionId: SID, title: '健身房系统改造',
    user: String(t.user).slice(0, 8000), assistant: String(t.assistant).slice(0, MAX_ASSISTANT), tips
  });
  console.log(`轮${n} seq${t.seq} → ${out.tips}贴${out.dup ? ' 判重跳过' : ''}${out.already ? ' 已收' : ''}${(out.closedMeetings || []).length ? ' 散' + out.closedMeetings.length + '会' : ''}`);
  for (const [ref, e] of Object.entries(out.pendingJudges || {})) {
    const sign = SIGNS[e.seqLo];
    console.log(`   案情 ${ref}：贴${e.tipCount} 前卡「${e.prevCardName || '无'}」分${Number(e.score || 0).toFixed(2)} related=${(e.related || []).map(r => r.id + '/' + r.status).join(',') || '无'}`);
    if (!sign) { console.log('   判官缺签名'); continue; }
    const j = await tool('judge', { cardRef: ref, ...sign });
    console.log(`   judge→ ${j.ok ? j.item.id + ' [' + j.item.status + (j.item.archived ? '/盒' : '') + ']「' + j.item.title + '」' : 'ERR ' + j.error}`);
  }
}

console.log('\n========== board_view ==========');
const bv = await tool('board_view', { sessionId: SID });
console.log(JSON.stringify(bv, null, 1).slice(0, 3000));

console.log('\n========== 台账原件（链） ==========');
const itemsFile = path.join(DATADIR, 'items.jsonl');
if (fs.existsSync(itemsFile)) {
  const items = fs.readFileSync(itemsFile, 'utf8').trim().split('\n').map(JSON.parse);
  for (const c of items) {
    console.log(`  ${c.id} [${c.status}${c.archived ? '/盒' : ''}]「${c.title}」` +
      (c.source && c.source.prevCard ? ` ←${c.source.prevCard}` : ''));
  }
}
srv.kill();
