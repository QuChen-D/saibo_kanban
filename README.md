# 赛博看板 / Saibo Kanban

一个给 DeepSeek Harness 用的**活看板**：AI 负责起草，人负责调整，每次改动都能回滚。

> 当前版本 0.8.10：左侧出现「看板」入口，中央面板有表格 / 看板 / 收件箱三视图；
> 八个工具（含物理删除）；每轮回复末尾一条「工作区」，点开是这段对话相关的卡片，按强度排。AI 与人权限对等，出错就回滚。

## 为什么做这个

- AI 写东西准确率 80–90%，会漏、会改口。所以每条改动都留修订，**错了一键回滚**。
- 人没有填表的意愿，但有改和删的意愿。页面以表格为主界面，点单元格就能改。
- Excel 的问题不是「表格」，是没有行身份、字段约束和变更历史。看板就是一张**有状态的智能表格**。

## 设计

- **收件箱**：最近变更的条目，用来快速扫一眼。
- **文档**：搁置下来的东西存成 md，列表在收件箱旁边，点开能直接改。
- **看板**：按状态分列，拖拽换列。
- **表格**：主界面，点标题直接改，类型/状态/范围用下拉。
- **详情抽屉**：全字段 + 修订历史，每一版都有「回滚」。
- **物理删除**：表格行尾「删」或抽屉底部删除，把条目连同修订从文件里抹掉。只用于搞错了的条目，不可恢复。
- **工作区**：每轮回复末尾长一条「工作区 · N 条」，点开就在对话里展开一张图，把这段对话和相关的看板卡片摆出来，**大小和远近按相关强度排**；点开能直接改、能回滚。只展示不进模型、0 token。

数据模型：条目带稳定 ID，每次写入都是**新修订**（字段级 diff、作者、来源），不是覆盖。
权限对等：AI 可以标完成、也可以删掉自己写错的条目；人通过页面做同样的事。防跑偏靠状态机校验、必填校验、乐观锁（带错修订号就拒绝）和回滚。

## 安装

**DSH**

```bash
dsh plugin --profile web add saibo-kanban
# 或源码：dsh plugin --profile web add github:QuChen-D/saibo_kanban
```

**在 DSH 里操作**：左侧「插件」→ 添加插件 → 安装第三方插件 → 输入 `saibo-kanban`。

**Devin**（同一个包，接入口是 MCP + 技能，零配置）

```bash
devin plugins install QuChen-D/saibo_kanban
```

装完自动得到：`saibo` MCP 工具组（board_view / record_turn / consolidate 等 7 个）
+ `/saibo-kanban:saibo-board` 技能 + 使用规则。贴士由 Devin 自蒸馏，
**不需要任何 API key**；要共享 DeepSeek 判官就在环境里加 `DEEPSEEK_API_KEY`。

只想接 MCP 不装插件的话：

```bash
devin mcp add saibo -- npx -y saibo-kanban saibo-mcp
```

**人（CLI）**：`saibo-board list / show / update / search` —— 直接操作台账。

**人（独立页面）**：Devin 侧没有宿主前端，看板页面用独立 server 看——
它复用同一份 client.js，跟 DSH 里长得一样。Devin 插件形态下 MCP server
已内嵌这份页面（会话起页就起，`board_view` 回包里带 `boardUrl`）；想
**脱离会话常跑**就独立起一份——同一份台账的 URL 会自动复用，端口固定。

```bash
npx -y saibo-kanban saibo-serve          # http://localhost:3210，页面要联网取 React CDN
SAIBO_DATA_DIR=<台账目录> npx -y saibo-kanban saibo-serve   # 指到插件的 PLUGIN_DATA 目录
SAIBO_SERVE_PORT=8080 npx -y saibo-kanban saibo-serve      # 换端口
```

要**开机自起**（脱离会话活着）有两种装法，路径都自解析：

```bash
npx -y saibo-kanban saibo-serve --install      # CLI：装系统自启 + 立刻起一份
npx -y saibo-kanban saibo-serve --uninstall    # 卸
# Devin 插件里更简单：让 agent 调 saibo.board_autostart（action=install）
# ——MCP 进程自己知道 PLUGIN_ROOT/PLUGIN_DATA，零手填
```

页面更新走 SSE 推送（写操作落账即推），跨进程写也推（fs.watch），
15s 轮询只是兜底。

## 数据

默认存放在 `$DSH_HOME/saibo_kanban/records.jsonl` 等 JSONL（只追加）。
- DSH 侧：`config.dataDir` 可改
- Devin 侧：插件用 `${PLUGIN_DATA}`（Devin 给的持久目录，升级不丢、卸载自清）；
  想跟 DSH 同一本账就在 MCP env 里设 `SAIBO_DATA_DIR` 指到 DSH 的目录
卸载插件不删除数据。

## 怎么用

**对话**

```
记一条：把导入改成列映射 + 预览，范围 导入
看看板简报
找一下关于表单的条目
```

**页面**：左侧「看板」图标 → 收件箱 / 看板 / 表格。

**工作区（每轮回复末尾）**

最新一轮回复的末尾有一条 `▸ 工作区 · 6 条`，位置在「本轮改了 N 个文件」下面、动作行（复制那排）上面。点一下在对话里展开，再点收起。

- 只画最新一轮；翻到旧回复不会重复出现，也不受右侧栏开关影响
- 中间放**正在做的事**：有「进行中」的卡就放它，其次本轮刚改的那张，都没有就用最相关的一张——中心和连线一直都在
- 周围是相关的卡，**返回多少画多少**（默认最多 12）；卡片大小、离中心的远近、连线粗细都跟相关强度走
- 本轮 AI 改过的卡连线变蓝
- 点任意一张卡看详情，可编辑（标题 / 状态 / 正文）、回滚、删除
- 一行工具条：`工作区 ｜ 图 / 列 ⟳ ｜ 本轮改了 N ｜ 开关`；默认展开，关掉只收图、工具条还在
- 宽度跟对话列一致，图按容器大小自动缩放

这一段**只渲染在页面里，不进模型、不花 token**；每次打开都会往 `recall.jsonl` 追加一条记录
（时间、命中数），方便算账和调参。
检索规则：标题与正文同权，范围不参与打分，别名（icon/图标、done/完成、回滚/恢复…）自动展开。

AI 改板靠工具完成：用户这句话涉及看板任务时，AI 先 `board_search` 定位一次，确需改变再 `board_update`，
note 写清依据；**不往用户消息里追加任何内容**。

参数（`cordis.patch.yml` 的 config）：`recallThreshold`（默认 3，过线才算命中）、
`recallPreviewLimit`（默认 5，展示几条）。

**CLI**

```bash
node bin/board.mjs list
node bin/board.mjs add "标题" --kind decision --scope 存储
node bin/board.mjs show <id>
node bin/board.mjs brief
node bin/board.mjs delete <id>   # 物理删除，不可恢复
```

**页面导入（推荐）**

看板面板 → 右上角「导入 xlsx」→ 选择文件 → 看预览（主表 / 滚动项 / 节点说明各多少条）→ 确认导入。

**命令行导入**

```bash
node bin/import.mjs --xlsx "C:\path\开发任务管理看板.xlsx" --dry-run
node bin/import.mjs --xlsx "C:\path\开发任务管理看板.xlsx"
```

主表进归档（历史台账），长期滚动项进活跃列，节点说明合成一条 design 资产；重复条目按「范围 + 标题」跳过。

## 工具

| 工具 | 作用 |
|---|---|
| `board_brief` | 读简报：按状态列出全部条目 |
| `board_record` | 写入一条新条目 |
| `board_update` | 按字段改一条，必须带 `expectedRev` |
| `board_supersede` | 用新条目取代旧条目，旧条目保留并指向新条目 |
| `board_merge` | 合并两条以上，来源归档并指向新条目 |
| `board_rollback` | 回滚到任意修订，回滚本身也记一条修订 |
| `board_delete` | 物理删除一条搞错的条目，修订一起删掉，不可恢复 |
| `board_search` | 按关键词 / 状态 / 类型 / 范围检索 |

## 路线图

- [x] 0.1.0 骨架
- [x] 0.2.0 核心 + 工具
- [x] 0.3.0 DSH 内页面（表格 / 看板 / 收件箱）+ 回滚
- [x] 0.4.0 xlsx 导入（列映射 + 预览 + 冲突报告）
- [x] 0.5.0 页面细化：内容列、无限滚动、筛选、取消流转限制
- [x] 0.6.0 对话 → 看板：AI 定义范围 / 类型 / 状态，一点直接落板
- [x] 0.6.3 物理删除：搞错的条目连修订一起从文件里删掉
- [x] 0.7.0 相关看板：本地召回 + 页面预览 + 召回单独记账（不注入）
- [x] 0.7.5 去掉「＋」与 board 块；kanban 弹窗合并本轮改动（可回滚/删除）；不再向用户消息追加任何内容
- [ ] 0.7.x 命中质量调优：别名 / 停用词 / 阈值
- [ ] 0.8.0 子任务：父条目 + 子条目进度

## 开发

```bash
npm run check   # 语法检查
npm test        # 自测（不依赖 DSH）
```

## License

MIT
