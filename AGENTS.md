# saibo-kanban

贴士节略 → 折叠 → 发卡的活看板。引擎一份（index.js 导出），接入侧分宿主：
DSH=apply()、人=bin/board.mjs、Devin=bin/saibo-mcp.mjs。

若环境里装了 saibo MCP 工具：**会话第一轮就调 `saibo.board_view` 看本道的活**——
看板页由会话钩子自动开进 IDE 内部浏览器（用户发消息 Devin 就跑
bin/ensure-board.mjs，本项目窗口没板就自己长出来），不用你开页、不开外部
浏览器、不把网址丢给用户当作业。之后每轮收尾按 `skills/saibo-board` 的
节奏自蒸馏贴士调 `saibo.record_turn`。
