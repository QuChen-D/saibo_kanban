# 赛博看板 / Saibo Kanban

AI 与人共用的一块**活看板**：你跟 AI 聊活，它自动把"聊出了什么结果"记进台账，看板上的卡片自己流动——该开工的进待办、做完的进待评审、搁置的下架、撞上旧坑的挂提醒。你只管两件事：**看板**和**点完结**。

同一份引擎两个宿主都能跑：**DeepSeek Harness（DSH）** 和 **Devin**。

## 它解决什么

对话里拍板的事、被否的方案、"别再走这条路"的原则，聊完就散在消息流里。这个插件把它们变成台账：每轮对话自动节略成记录，攒起来自动整理成看板卡片；每条改动都留修订，**改错了一键回滚**；卡片进板前还会自动撞一遍"被否过/搁置过"的旧账，撞上了就在卡面挂条提醒（不拦路，决定权在人）。

## Devin：装和用

**装，一行：**

```bash
devin plugins install QuChen-D/saibo_kanban
```

装完自动得到：`saibo` MCP 工具组、记账技能和使用规则。**不需要任何 API key**——记录的活 Devin 自己干。

**用：**

- 第一条消息一发出，看板就按**项目**自动开好——开进 IDE 内部的 Browser 标签页。一个项目一块板，页面身份在开板那一刻盖章，不会自己漂去别的项目
- 之后正常聊活就行。Devin 每轮自己记账；话题一散会，这段会的贴士自动打成卡，同一件事的新章自动接上链——页面自己跟着更新，不用刷新
- 卡名和卡态由「签名」定：会散案情递回来，AI 回签名、卡态——完结的卡自动回盒；签错了人随时回滚，最终口子仍在人

只想接 MCP 不装插件（别的 MCP 宿主也能这么接）：

```bash
devin mcp add saibo -- npx -y saibo-kanban saibo-mcp
```

可选：环境变量里加 `DEEPSEEK_API_KEY`，发卡官的案情由模型直接自动签；没 key 就走宿主协议——案情挂在卡上，由会话里的 AI 用 `saibo.judge` 回签，不影响主线。

## DSH：装和用

**装：**

```bash
dsh plugin --profile web add saibo-kanban
# 或源码：dsh plugin --profile web add github:QuChen-D/saibo_kanban
```

或在 DSH 里：左侧「插件」→ 添加 → 第三方插件 → 输 `saibo-kanban`。

**用：**

- 每轮回复末尾有一条工作区栏，点开就是这段对话相关的卡（按相关度排），点卡能改能回滚
- 左侧「看板」面板是全板视图，看板卡详情里带"这条线记过哪些事"
- 对话里记账照常：说"记一条：xxx"也行，让 AI 看着办也行
- 自动记账和"撞旧账判官"要 `DEEPSEEK_API_KEY`；没 key 也能手动 `saibo-board` CLI 和看板页面正常用

## 两个宿主同一本账

数据就是一沓 JSONL 文件（只追加），默认在 `$DSH_HOME/saibo_kanban/`；Devin 插件默认用 Devin 给的持久目录（升级不丢、卸载自清）。想让两边看同一块板，在 Devin 的 MCP env 里设 `SAIBO_DATA_DIR` 指到 DSH 那个目录即可。

## 给人用的入口

**网页**（跟 DSH 里同一份前端）：

```bash
npx -y saibo-kanban saibo-serve          # http://localhost:3210
SAIBO_SERVE_PORT=8080 npx saibo-serve    # 换端口
npx saibo-kanban saibo-serve --install   # 装系统自启（win/mac/linux 都认）
```

页面要联网取 React CDN。写操作落账即推给页面（SSE），别的进程写的也推。

**命令行**：`saibo-board list / show / add / update / search / brief`——直接读写台账。

## Devin 侧的 MCP 工具

| 工具 | 干什么 |
|---|---|
| `board_view` | 看本车间的板：活卡（各卡按态站列）、沾边道、完结计数、页面网址 |
| `record_turn` | 记一轮：传自己整理的要点（零 API）或原文（走模型） |
| `consolidate` | 复盘巡检：抽鉴+链互撞查漏链（手动，平时不用） |
| `judge` | 签会散案情：每案回签名、卡态（含 done） |
| `card_show` | 看一张卡：字段、修订史、它那条链的全部章 |
| `board_search` / `board_brief` | 搜条目 / 读摘要 |
| `tip_spec` | 记录格式规范（自整理前看一眼） |

## 数据与账本

- 条目、记录、整理包全是 JSONL append-only，每次写入是新修订不是覆盖
- 条目物理删除只留给人清错账，不可恢复；AI 不主动删
- 完结由发卡官签或人点；签错、点错都能回滚——AI 负责起草、挪列、挂提醒、递案情
- 卸载插件不删数据（Devin 的 PLUGIN_DATA 卸载时由 Devin 清）

## 开发

```bash
npm run check   # 语法检查
npm test        # 全量自测（不依赖宿主）
```

接入侧各自独立演进：DSH 走 `apply()`，Devin 走 `bin/saibo-mcp.mjs`，人走 `bin/board.mjs` / `bin/serve.mjs`——引擎只有一份，升级天然同步。

## License

MIT
