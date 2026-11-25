@AGENTS.md

# Claude Code · 默认角色路由补充

各 AI 编程助手的分工始终以项目所有者当次交办的任务为准；默认协作偏好如下：

- **Claude / Claude Code**：优先承接**前端视觉、界面交互与文案打磨**（`frontend/` 桌面 `1440×900` 与 iPhone `400×844` 页面、样式令牌、组件复用与动效细节）——**开工前务必加载 [.agents/skills/stonehouse-ui-copy/SKILL.md](.agents/skills/stonehouse-ui-copy/SKILL.md)**。
- **Antigravity / Gemini / Codex**：优先承接**后端业务、跨端契约、外部来源连接器、桌面端 Harness 与运维发布**（`backend/`、`contracts/`、`deploy/`）——按任务对应加载 `stonehouse-contracts-backend`、`stonehouse-integrations-safety` 或 `stonehouse-ops-release` 技能。
- 若当次任务涉及全栈联动，须同时遵守 `AGENTS.md` 中的双端全部质量门禁与契约先行流程。
