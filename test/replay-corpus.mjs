/**
 * 多语料实跑：hail-chauffeur 64轮 + pickled-circus 45轮，
 * 每会话独立 SAIBO_DATA_DIR 起真 MCP 进程，record_turn→pendingJudges→judge 全真。
 * 贴士/判词/签名 = 离线判官填进参数（与宿主自蒸馏同构）。
 * 运行：node test/replay-corpus.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const BASE = 'C:/Users/a/AppData/Local/Temp/saibo-corpus';

// ---------- 会话配置 ----------
// t: turns.jsonl 里第 t 条（0基）；topic=换题；tips=贴文；sign=散会后判官签名
// 重复指令轮沿用首次的 tips/topic；continue/summarize 轮只给判词
const SESSIONS = {
  'hail-chauffeur': {
    ws: 'w-hail', sid: 'hail-replay', title: '健身房系统改造',
    count: 64,
    turns: buildHail(),
  },
  'pickled-circus': {
    ws: 'w-pickled', sid: 'pickled-replay', title: '健身系统Bug与权限',
    count: 45,
    turns: buildPickled(),
  },
};

function buildHail() {
  const T = (seq, topic, tips, sign) => ({ seq, topic, tips, sign });
  const NONE = { tips: 'NONE' };
  const SUM = { tips: 'NONE' };
  return [
    T(28, '三项界面改造', `TASK | 隐藏退出登录入口\nTASK | 行事历时间选择器改成小时加分钟双列滚轮\nTASK | 销售私教课时表单加有效期字段并允许修改`,
      { name: '给健身房系统做三处界面改动：藏退出登录、时间选择器改双列滚轮、课时表单加有效期', status: 'done' }),
    T(326, null, `DONE | 三项界面改造实施完成并构建部署`),
    NONE, // 379
    T(399, '调查快照回滚与约课架构', `NOTE | 调查任务：快照执行步骤失败会不会回滚；约课的座位号和容量现有架构装不装得下\nNOTE | 查实：步骤间一致性做不到——执行器没有事务和补偿\nNOTE | 查实：座位号加唯一索引能做；容量不超卖要做原子SQL快照`,
      { name: '查清快照失败会不会回滚、约课的座位和容量现有架构能不能装下', status: 'done' }),
    T(512, '约课与快照改造', `TASK | 约课接入库存账本\nTASK | 报名和取消报名做成原子快照\nTASK | 手机号变更做成快照\nDONE | 约课与快照改造完成，构建部署并在浏览器自验`,
      { name: '给约课接库存账本，报名、取消、改手机号都做成快照', status: 'done' }),
    NONE, // 678
    T(687, '三项界面改造', `TASK | 隐藏退出登录入口（重跑）\nTASK | 行事历时间选择器改双列滚轮（重跑）\nTASK | 私教课时表单加有效期字段（重跑）`,
      { name: '把三处界面改动再做一遍', status: 'done' }),
    NONE, // 905
    T(953, '调查快照回滚与约课架构', `NOTE | 调查任务（重跑）：快照回滚行为、约课座位号与容量的架构承载`,
      { name: '把快照回滚和约课架构再查一遍', status: 'done' }),
    T(1036, '约课与快照改造', `DONE | 约课库存账本、报名取消原子快照、手机号变更快照（重跑）完成并自验`,
      { name: '把约课库存账本和快照改造再做一遍', status: 'done' }),
    NONE, NONE, NONE, NONE, NONE, NONE, // 1161-1684 continue/summarize
    T(1715, '页面问题排查', `NOTE | 用户反馈：手机号变更错误地出现在行事历新建下拉里\nNOTE | 用户反馈：售卡页面看不到有效期字段\nNOTE | 线上排查：唯一留存旧页面的渠道是客户端缓存`,
      { name: '查清用户反馈的几处页面毛病：手机号变更乱出现、售卡页看不到有效期', status: 'done' }),
    T(1812, null, `NOTE | 生产环境复查：售卡页面仍无有效期字段、新增商品页面文案还是旧的`),
    T(1904, null, `NOTE | 查实：干净方案是配置加scene字段各页面按场景过滤\nNOTE | 查实：售卡有效期字段在代码、bundle、线上DOM三层都在`),
    T(1932, '售卡文案与规格删除', `TASK | 商城「售卡」文案改成「售/出售」\nTASK | 规格加删除功能：有订单的只能下架，没订单的级联删除`,
      { name: '改商城文案、给商品规格加删除功能', status: 'in_progress' }),
    NONE, NONE, // 1939/1940 summarize
    T(2101, '权益扣减调查', `NOTE | 调查任务：权益扣减的统一入口现在是什么状态\nNOTE | 调查任务：新增商品页面的文案为什么还是旧的`,
      { name: '查清权益扣减入口现状和新商品页文案为什么还是旧的', status: 'done' }),
    T(2142, '权益扣减实施', `TASK | 建统一的权益扣减入口快照\nTASK | 定时扣天数改成调统一入口\nTASK | 签课扣节数接入统一入口`,
      { name: '把会员权益扣减统一到一个入口', status: 'in_progress' }),
    T(2146, '手机号变更下拉残留修复', `TASK | 修复行事历新建下拉里仍出现「手机号变更」，不调查直接改\nDONE | 手机号变更从行事历下拉移除`,
      { name: '把手机号变更从行事历新建下拉里拿掉', status: 'done' }),
    T(2150, '权益扣减实施', `DONE | 权益扣减统一入口三件事（重跑）完成`,
      { name: '把权益扣减统一入口再做一遍', status: 'todo' }),
    // ---- 27-63：第二、三轮重复块 + 新任务 ----
    T(2410, '售卡文案与规格删除', `TASK | 商城「售卡」文案改成「售/出售」（重跑）\nTASK | 规格加删除功能（重跑）`,
      { name: '把商城文案和规格删除再做一遍', status: 'done' }),
    T(2481, '权益扣减调查', `NOTE | 调查任务（重跑）：权益扣减入口状态、新商品页文案`,
      { name: '把权益扣减入口和文案现状再查一遍', status: 'done' }),
    T(2498, '权益扣减实施', `DONE | 权益扣减统一入口（重跑）`,
      { name: '把权益扣减统一入口再做一遍（第二轮）', status: 'todo' }),
    NONE, NONE, // 2719/2802
    T(2809, '手机号变更下拉残留修复', `DONE | 手机号变更从行事历下拉移除（重跑）`,
      { name: '再把手机号变更从行事历下拉拿掉', status: 'done' }),
    NONE, NONE, NONE, // 2853/2866/2960
    T(2987, '售卡文案与规格删除', `DONE | 商城文案和规格删除（重跑）`,
      { name: '把商城文案和规格删除做第三遍', status: 'done' }),
    T(3058, '权益扣减调查', `NOTE | 调查任务（重跑）：权益扣减入口、新商品页文案`,
      { name: '再查权益扣减入口和文案', status: 'done' }),
    T(3075, '权益扣减实施', `DONE | 权益扣减统一入口（再重跑）`,
      { name: '把权益扣减统一入口再做一遍（第三轮）', status: 'todo' }),
    NONE, // 3255
    T(3301, '手机号变更下拉残留修复', `DONE | 手机号变更下拉移除（再重跑）`,
      { name: '把手机号变更从下拉里再拿掉一次', status: 'done' }),
    T(3384, '手机号变更入口改造', `TASK | 「我的」页独立申请按钮砍掉，改成手机号本身变可点链接\nDONE | 手机号变更入口改造完成`,
      { name: '把手机号变更入口改成点手机号本身进入', status: 'done' }),
    NONE, // 3391 summarize
    T(3565, '商城文案通用化', `TASK | 健身房专用词改成通用电商说法，只改用户可见文案`,
      { name: '把商城里的健身房黑话换成通用说法', status: 'done' }),
    T(3692, '订单激活改逻辑', `TASK | 按天卖的规格激活时除天数外也加次数，一天一节课写死`,
      { name: '改订单激活：按天卖的卡激活时天数和次数都加', status: 'done' }),
    T(3743, '售卡表单字段', `TASK | 售卡表单数量和天数独立可改不联动，会员卡私教课同一表单`,
      { name: '改售卡表单：数量和天数分开填互不影响', status: 'done' }),
    T(3841, '手机号人员与显示名调查', `NOTE | 调查任务：哪些页面有「手机号添加人员」入口\nNOTE | 调查任务：用户显示名从哪来`,
      { name: '查清手机号添加人员的入口和用户显示名来源', status: 'done' }),
    T(3862, '员工页权限弹窗加姓名', `TASK | 开通权限弹窗加姓名字段，占位用户用户名昵称用姓名`,
      { name: '员工页开通权限时让用户填姓名', status: 'done' }),
    T(3925, 'user_services表调查', `NOTE | 调查任务：user_services 表用途、是不是垃圾表`,
      { name: '查清 user_services 表是干什么的、要不要留', status: 'done' }),
    T(3948, '手机号变更入口改造', `DONE | 手机号变更入口改造（重跑）`,
      { name: '把手机号变更入口改造再做一遍', status: 'done' }),
    T(4022, '商城文案通用化', `DONE | 商城文案通用化（重跑）`,
      { name: '把商城黑话文案再换一遍', status: 'done' }),
    T(4077, '订单激活改逻辑', `DONE | 订单激活天数次数双加（重跑）`,
      { name: '把订单激活逻辑再改一遍', status: 'done' }),
    T(4098, '售卡表单字段', `DONE | 售卡表单字段独立（重跑）`,
      { name: '把售卡表单字段再改一遍', status: 'done' }),
    T(4139, '手机号人员与显示名调查', `NOTE | 调查任务（重跑）：手机号添加人员入口、显示名来源`,
      { name: '再查手机号添加人员和显示名', status: 'done' }),
    T(4148, '员工页权限弹窗加姓名', `DONE | 权限弹窗姓名字段（重跑）`,
      { name: '把权限弹窗姓名字段再做一遍', status: 'done' }),
    T(4178, 'user_services表调查', `NOTE | 调查任务（重跑）：user_services 表用途`,
      { name: '再查 user_services 表', status: 'done' }),
    T(4261, '商城文案通用化', `DONE | 商城文案通用化（再重跑）`,
      { name: '把商城文案再换一遍（第三轮）', status: 'done' }),
    T(4316, '订单激活改逻辑', `DONE | 订单激活双加（再重跑）`,
      { name: '把订单激活逻辑再改一遍（第三轮）', status: 'done' }),
    T(4337, '售卡表单字段', `DONE | 售卡表单字段（再重跑）`,
      { name: '把售卡表单字段再改一遍（第三轮）', status: 'done' }),
    T(4378, '手机号人员与显示名调查', `NOTE | 调查任务（再重跑）`,
      { name: '再查手机号添加人员（第三轮）', status: 'done' }),
    T(4387, '员工页权限弹窗加姓名', `DONE | 权限弹窗姓名（再重跑）`,
      { name: '把权限弹窗姓名再做一遍（第三轮）', status: 'done' }),
    T(4417, 'user_services表调查', `NOTE | 调查任务（再重跑）`,
      { name: '再查 user_services（第三轮）', status: 'done' }),
  ];
}

function buildPickled() {
  const T = (seq, topic, tips, sign) => ({ seq, topic, tips, sign });
  const NONE = { tips: 'NONE' };
  const inv = t => `NOTE | 调查任务：${t}`;
  return [
    T(31, '售卡按钮与Icon风格调查', `NOTE | 调查任务：售卡悬浮按钮丢失的现状\nNOTE | 调查任务：Icon 风格不统一的现状`,
      { name: '查清售卡按钮为什么没了、图标风格为什么不统一', status: 'done' }),
    T(90, '售卡按钮与Icon修复', `TASK | 修复售卡悬浮按钮被 tabBar 遮住\nTASK | 统一 Icon 风格\nDONE | 两个 bug 修复完成`,
      { name: '把售卡按钮显示修好、图标风格统一', status: 'done' }),
    NONE, NONE, // 165/268
    T(277, '权限体系调查', `NOTE | 调查任务：staff_orgs 和多门店权限的现状表结构与数据`,
      { name: '查清现有权限体系的表结构和数据', status: 'done' }),
    T(355, '权限改造盘点调查', `NOTE | 调查任务：staff_orgs 表改造点、硬编码权限盘点`,
      { name: '盘点权限体系要改造的地方和硬编码点', status: 'done' }),
    T(387, '权限体系重构', `TASK | staff_orgs 改 jsonb、砍掉 users.roles\nDONE | 权限体系重构执行完成`,
      { name: '重构权限体系：staff_orgs 换结构、删掉旧角色字段', status: 'done' }),
    NONE, // 399
    T(540, '权益底层重构', `TASK | 重构 entitlements 底层\nTASK | 异步定时任务\nDONE | 权益底层重构完成`,
      { name: '重做权益底层并接上异步定时任务', status: 'done' }),
    T(664, '退款流程日志容错', `TASK | 日志记录不中断作废/退款流程\nDONE | 日志容错改造完成`,
      { name: '让记日志失败不挡住退款作废流程', status: 'done' }),
    NONE, NONE, NONE, NONE, // 687/1212/1214/1215
    NONE, NONE, // 1453/1454 summarize
    T(1491, '门禁逻辑调查', `NOTE | 调查任务：门禁放行的逻辑和前端展示现状`,
      { name: '查清门禁放行逻辑和前端怎么展示', status: 'done' }),
    T(1548, '日志与三bug调查', `NOTE | 调查任务：日志系统现状\nNOTE | 调查任务：三个显示/业务 bug 的现状`,
      { name: '查清日志系统现状和三个 bug 的现状', status: 'done' }),
    T(1569, '课程负数与卡券链路调查', `NOTE | 调查任务：课程负数日志级别问题\nNOTE | 调查任务：卡券真实数据链路`,
      { name: '查清课程负数的日志级别和卡券的数据链路', status: 'done' }),
    T(1580, '约课与门禁现状调查', `NOTE | 调查任务：约课有没有预约记录、课表\nNOTE | 调查任务：门禁现状`,
      { name: '查清约课和门禁现在的功能现状', status: 'done' }),
    T(1625, '订单作废链路调查', `NOTE | 调查任务：订单作废功能有没有、链路怎么走`,
      { name: '查清订单作废功能的现状和链路', status: 'done' }),
    T(1644, '死代码调查', `NOTE | 调查任务：系统里有哪些死代码、死工作流`,
      { name: '查清系统里有哪些死代码和死工作流', status: 'done' }),
    T(1733, '作废权益回退调查', `NOTE | 调查任务：作废订单时权益怎么回退`,
      { name: '查清作废订单时权益怎么回退', status: 'done' }),
    // 第二轮调查块（1763-1932 = 1491-1733 重复）
    T(1763, '门禁逻辑调查', `NOTE | 调查任务（重跑）：门禁放行逻辑和前端展示`,
      { name: '再查门禁放行逻辑和前端展示', status: 'done' }),
    T(1804, '日志与三bug调查', `NOTE | 调查任务（重跑）：日志系统、三个bug`,
      { name: '再查日志系统和三个 bug', status: 'done' }),
    T(1819, '课程负数与卡券链路调查', `NOTE | 调查任务（重跑）：课程负数、卡券链路`,
      { name: '再查课程负数和卡券链路', status: 'done' }),
    T(1827, '约课与门禁现状调查', `NOTE | 调查任务（重跑）：约课预约记录、门禁现状`,
      { name: '再查约课和门禁现状', status: 'done' }),
    T(1862, '订单作废链路调查', `NOTE | 调查任务（重跑）：订单作废链路`,
      { name: '再查订单作废链路', status: 'done' }),
    T(1876, '死代码调查', `NOTE | 调查任务（重跑）：死代码死工作流`,
      { name: '再查死代码死工作流', status: 'done' }),
    T(1932, '作废权益回退调查', `NOTE | 调查任务（重跑）：作废权益回退`,
      { name: '再查作废权益回退', status: 'done' }),
    // 第三轮调查块（1962-2332）
    T(1962, '门禁逻辑调查', `NOTE | 调查任务（第三轮）：门禁放行`,
      { name: '第三次查门禁放行逻辑', status: 'done' }),
    T(2003, '日志与三bug调查', `NOTE | 调查任务（第三轮）：日志、三bug`,
      { name: '第三次查日志和三个 bug', status: 'done' }),
    T(2018, '课程负数与卡券链路调查', `NOTE | 调查任务（第三轮）：课程负数、卡券`,
      { name: '第三次查课程负数和卡券链路', status: 'done' }),
    T(2026, '约课与门禁现状调查', `NOTE | 调查任务（第三轮）：约课、门禁`,
      { name: '第三次查约课和门禁', status: 'done' }),
    T(2061, '订单作废链路调查', `NOTE | 调查任务（第三轮）：订单作废`,
      { name: '第三次查订单作废链路', status: 'done' }),
    T(2075, '死代码调查', `NOTE | 调查任务（第三轮）：死代码`,
      { name: '第三次查死代码', status: 'done' }),
    T(2131, '作废权益回退调查', `NOTE | 调查任务（第三轮）：权益回退`,
      { name: '第三次查作废权益回退', status: 'done' }),
    T(2161, '门禁逻辑调查', `NOTE | 调查任务（第四轮）：门禁`,
      { name: '第四次查门禁放行逻辑', status: 'done' }),
    T(2202, '日志与三bug调查', `NOTE | 调查任务（第四轮）：日志、三bug`,
      { name: '第四次查日志和三个 bug', status: 'done' }),
    T(2217, '课程负数与卡券链路调查', `NOTE | 调查任务（第四轮）`,
      { name: '第四次查课程负数和卡券', status: 'done' }),
    T(2225, '约课与门禁现状调查', `NOTE | 调查任务（第四轮）`,
      { name: '第四次查约课和门禁', status: 'done' }),
    T(2260, '订单作废链路调查', `NOTE | 调查任务（第四轮）`,
      { name: '第四次查订单作废链路', status: 'done' }),
    T(2274, '死代码调查', `NOTE | 调查任务（第四轮）`,
      { name: '第四次查死代码', status: 'done' }),
    T(2332, '作废权益回退调查', `NOTE | 调查任务（第四轮）`,
      { name: '第四次查作废权益回退', status: 'done' }),
    T(2338, '死代码删除影响面调查', `NOTE | 调查任务：删三处死代码前查影响面`,
      { name: '删死代码前查清它们的影响面', status: 'done' }),
  ];
}

// ---------- 驱动 ----------
const only = process.argv[2];
for (const [name, cfg] of Object.entries(SESSIONS)) {
  if (only && name !== only) continue;
  await runSession(name, cfg);
}

async function runSession(name, cfg) {
  const DATADIR = path.join(BASE, 'run-' + cfg.ws);
  fs.rmSync(DATADIR, { recursive: true, force: true });
  fs.mkdirSync(DATADIR, { recursive: true });
  fs.writeFileSync(path.join(DATADIR, 'workspaces.jsonl'),
    JSON.stringify({ v: 2, id: cfg.ws, title: cfg.title, sessions: [cfg.sid], scope: 'sess:' + cfg.sid, state: 'draft', rev: 1 }) + '\n');
  fs.writeFileSync(path.join(DATADIR, '.migrated-scope'), 'replay');

  const srv = spawn('node', [path.join(ROOT, 'bin/saibo-mcp.mjs')], {
    env: { ...process.env, SAIBO_DATA_DIR: DATADIR }, stdio: ['pipe', 'pipe', 'inherit']
  });
  const rl = readline.createInterface({ input: srv.stdout });
  const waiting = new Map();
  let rid = 0;
  rl.on('line', l => {
    let m; try { m = JSON.parse(l); } catch { return; }
    if (m.id !== undefined && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); }
  });
  const rpc = (method, params) => new Promise((res, rej) => {
    const id = ++rid; waiting.set(id, res);
    srv.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    setTimeout(() => rej(new Error('rpc timeout')), 60000);
  });
  const tool = async (n2, a) => {
    const r = await rpc('tools/call', { name: n2, arguments: a });
    const txt = r.result && r.result.content && r.result.content[0] && r.result.content[0].text;
    try { return JSON.parse(txt); } catch { return txt; }
  };
  await rpc('initialize', {});

  const file = `${BASE}/redistill/${name}/turns.jsonl`;
  const turns = fs.readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse).slice(0, cfg.count);
  // 按真 seq 建表：贴/题/签都挂在配置里那条轮上
  const tipBySeq = new Map(), topicBySeq = new Map(), signBySeq = new Map();
  for (const t of cfg.turns) {
    if (!t) continue;
    tipBySeq.set(t.seq, t.tips);
    if (t.topic) topicBySeq.set(t.seq, t.topic);
    if (t.sign) signBySeq.set(t.seq, t.sign);
  }
  // 案情 e.seqLo 是调用序（1起）→ turns[seqLo-1].seq 换回真 seq → 查签名
  const signFor = e => {
    const callIdx = e.seqLo || 1;
    const t = turns[callIdx - 1];
    return t ? signBySeq.get(t.seq) : null;
  };

  console.log(`\n########## ${name} ${turns.length}轮 ##########`);
  let n = 0;
  for (const t of turns) {
    n += 1;
    const topic = topicBySeq.get(t.seq);
    const tips = (topic ? `TOPIC | ${topic}\nCLOSED | no\n` : 'TOPIC | unchanged\nCLOSED | no\n') + (tipBySeq.get(t.seq) || 'NONE');
    const out = await tool('record_turn', {
      sessionId: cfg.sid, title: cfg.title,
      user: String(t.user).slice(0, 8000), assistant: String(t.assistant).slice(0, 15000), tips
    });
    const marks = [];
    if (out.dup) marks.push('判重');
    if ((out.closedMeetings || []).length) marks.push('散' + out.closedMeetings.length);
    for (const [ref, e] of Object.entries(out.pendingJudges || {})) {
      const sign = signFor(e);
      if (!sign) { marks.push(`待签${ref.split('/').pop()}`); continue; }
      const j = await tool('judge', { cardRef: ref, ...sign });
      marks.push(`签${j.ok ? j.item.id.slice(-4) + '[' + j.item.status + ']' : 'ERR ' + j.error}`);
    }
    console.log(`轮${n} seq${t.seq} ${out.tips}贴 ${marks.join(' ')}`);
  }
  srv.kill();
}
