# saibo-kanban

贴士节略 → 折叠 → 发卡的活看板。引擎一份（index.js 导出），接入侧分宿主：
DSH=apply()、人=bin/board.mjs、Devin=bin/saibo-mcp.mjs。

若环境里装了 saibo MCP 工具：**本会话还没打开过看板的话，现在就调
`saibo.board_view`**——回包里有 `boardUrl` 和 `next` 指令，照着用宿主的
Browser 标签页（browser_tab）把板开进 Devin 内部（browser_preview 是捕获型
预览用户可能看不见；不开外部浏览器、不把网址丢给用户当作业）。已打开过
就跳过这步，之后每轮收尾按 `skills/saibo-board` 的节奏自蒸馏贴士调
`saibo.record_turn`。
