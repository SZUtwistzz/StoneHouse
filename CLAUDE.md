# Claude Code · Stone House 协作约定

@AGENTS.md

各 AI 的定位不是一成不变的，**始终以项目所有者当次交办的任务为准**。当前的默认协作构想如下：

- **你（Claude / Claude Code）**：优先负责**视觉效果、前端画面与交互编码**（`frontend/` 桌面 `1440×900` 与 iPhone `400×844` 界面、样式系统、组件质感、信息层级与动效细节）。
- **Gemini Neon / Codex**：优先负责**与视觉无关的工程工作**（`backend/` 后端代码、数据模型、外部 API / MCP 接入、`contracts/` 接口契约、自动化测试、`deploy/` 服务器运维发布脚本及各类工程杂活）。
- 若用户当次直接交办后端、接口或全栈任务，照常按 `AGENTS.md` 中的双端门禁承接即可。

开工必读：[Claude 风格前端视觉规范](docs/superpowers/plans/2026-11-23-frontend-claude-style-refresh.md) · [来源接入现状](docs/project-context.md#来源接入现状) · [服务器启动、连通测试与发布手册](docs/server-ops.md) · [接口契约与样例](contracts/README.md)

## 前端视觉与画面编码要点

- **延续 Claude 风格设计体系**：保持暖纸底（`#FAF9F5`）、墨色主按钮与克制的陶土橙强调色（`#D97757`），标题/问候/阅读器/日记使用衬线体（`--font-serif`），控件与数据使用无衬线 + `tabular-nums`，同时兼容浅色与深色（`[data-theme="dark"]`）。
- **组件与样式复用**：优先复用 `frontend/src/components/ui/`、`frontend/src/styles/tokens.css` 与 `frontend/src/styles/ui.css`，不随意新增内联 `style={{}}` 或零散 CSS；全局快捷键统一经 `frontend/src/components/shortcuts.ts` 注册（`⌘K` 搜索、`⌘J` 停靠式 AI 助手、`⌘\` 侧栏折叠、`Esc` 关浮层）。
- **三层文案与无障碍**：主界面遵守 `L-主` / `L-源` / `L-设` 治理（不堆工程术语，正常态不啰嗦，来源细节放 `SourceLine`）；iPhone 触控目标 ≥ `44 × 44 pt`、`IconButton` 必带 `aria-label`、输入框遵守中文 IME 组字回车防误发。
- **同源数据边界**：沿 [frontend/src/App.tsx](frontend/src/App.tsx) 与 [frontend/src/live/api.tsx](frontend/src/live/api.tsx) 使用 `/v1` 接口与 `contracts/api-types.ts`，不自行重算或覆盖服务端事实；不破坏既有浏览器存储键（`bufferKey`、`stone.journal.*` 等）。
- **前端交付前必跑全量门禁**：
  ```bash
  npm --prefix frontend run typecheck && \
  npm --prefix frontend run check:styles && \
  npm --prefix frontend run check:copy && \
  npm --prefix frontend test && \
  npm --prefix frontend run build
  ```
  本机视觉预览用 `npm --prefix frontend run dev`（默认 `http://127.0.0.1:5173`）。

## 跨端交接（对接 Neon / Codex）

- 若视觉或交互改动需要新增/调整 `/v1` 字段或接口，在回复或交接说明中写清所需路由、字段含义、状态（空态/加载/错误/412 冲突）与预期样例，交由 Neon / Codex（或在用户要求下直接）落库与更新 `contracts/`。
- 涉及服务器巡检、隧道、打包发布或回滚时，直接按 [docs/server-ops.md](docs/server-ops.md) 执行，严禁在日志或文档中输出任何密钥、Token、Cookie 或私聊/邮件正文。
