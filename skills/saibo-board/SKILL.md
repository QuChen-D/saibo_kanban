---
name: saibo-board
description: 用赛博看板记账：开工看板、每轮自蒸馏记贴士、收尾收纳——插件的活你自己就是模型，零 API
---

# 赛博看板（saibo-kanban）· Devin 接入用法

看板是史官，不是待办软件：你的每轮工作被节略成贴士，脚本按 seq 折叠出看板卡。
你（Devin）就是模型——贴士你自己写，不需要任何 API key。

## 看板页面

MCP server 起的时候看板页已经随会话起好（Devin 没有界面挂载点，页面服务跟着 MCP 走）。
**开页不用 agent 管**：插件注册了会话钩子（`hooks.json` 的 UserPromptSubmit/SessionStart）——
用户一发消息 Devin 就跑 `bin/ensure-board.mjs`，stdin 里宿主直接给 session_id，
归属不用猜。项目窗口里没有看板页在看（SSE 按项目数观看者），就从 Devin
扩展宿主的调试口把它开进 IDE 内置浏览器，板落本项目那个窗口，一个项目一块板。
全程不经过 agent；`SAIBO_NO_WATCH=1` 或台账目录丢 `.board-off` 整链关掉。
页面跟 DSH 里是同一份前端。

## 每轮的节奏

1. **开工**：`saibo.board_view` 看本道有什么活。sessionId 不传就行——宿主把当前对话的会话 id 自动递进来（Devin 会话库里的 slug），车间按它唯一归属；要跨会话看别的线才自己递
2. **干完一轮**：`saibo.tip_spec` 拿贴士格式（STATE | TITLE | CONTENT），把这轮落定的事自己蒸馏成几行，调 `saibo.record_turn` 带 `tips` 参数
   - **配了模型时钩子自动收**：消息里看到「saibo 已自动收账上一轮」就不用再记；看到「还没收账」的催办才需要你动手记
   - 同时带 `title`：这个对话的显示名。宿主给了会话名就用它；没给就自己起一个能认的、保持稳定；话题改名了就传新名——车间名自动跟
   - 态：NOTE 落定的事 / TASK 明确的下一步 / DONE 真交付完成 / SHELVED 整条线搁置 / BLOCKED 被外部挡住 / RULE 被否的路或原则（进鉴库）
   - 只记落定的，讨论过程、解释、客套不写；被否的方案也要记（鉴库的料）
3. **想看板/收尾**：`saibo.consolidate`（平时不用手动——攒满自动收）

## 原则

- 完结由人点，你不归 done
- 贴士写「这件事讲清为止」，不写「讨论了X」的水话
- 卡面挂了「⚠ 鉴注」就是撞过旧判词——看一眼再动手，决定权在人
