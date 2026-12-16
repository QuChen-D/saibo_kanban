# saibo-kanban

贴士节略 → 折叠 → 发卡的活看板。引擎一份（index.js 导出），接入侧分宿主：
DSH=apply()、人=bin/board.mjs、Devin=bin/saibo-mcp.mjs。

若环境里装了 saibo MCP 工具：**会话第一轮就做**——调 `saibo.board_view` 拿
`boardUrl`，立即用宿主的 Browser 标签页（browser_tab）把看板页开进 Devin 内部
（browser_preview 是捕获型预览，用户可能看不见）——不开外部浏览器、不把网址
丢给用户当作业。之后每轮收尾按
`skills/saibo-board` 的节奏自蒸馏贴士调 `saibo.record_turn`。
