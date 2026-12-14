---
name: saibo-board
description: 用赛博看板记账：开工看板、每轮自蒸馏记贴士、收尾收纳——插件的活你自己就是模型，零 API
---

# 赛博看板（saibo-kanban）· Devin 接入用法

看板是史官，不是待办软件：你的每轮工作被节略成贴士，脚本按 seq 折叠出看板卡。
你（Devin）就是模型——贴士你自己写，不需要任何 API key。

## 每轮的节奏

1. **开工**：`saibo.board_view` 看本道有什么活（sessionId 用当前会话的稳定标识，比如仓库名或会话 id，同一对话一直用同一个）
2. **干完一轮**：`saibo.tip_spec` 拿贴士格式（STATE | TITLE | CONTENT），把这轮落定的事自己蒸馏成几行，调 `saibo.record_turn` 带 `tips` 参数
   - 态：NOTE 落定的事 / TASK 明确的下一步 / DONE 真交付完成 / SHELVED 整条线搁置 / BLOCKED 被外部挡住 / RULE 被否的路或原则（进鉴库）
   - 只记落定的，讨论过程、解释、客套不写；被否的方案也要记（鉴库的料）
3. **想看板/收尾**：`saibo.consolidate`（平时不用手动——攒满自动收）

## 原则

- 完结由人点，你不归 done
- 贴士写「这件事讲清为止」，不写「讨论了X」的水话
- 卡面挂了「⚠ 鉴注」就是撞过旧判词——看一眼再动手，决定权在人
