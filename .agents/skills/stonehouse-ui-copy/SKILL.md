---
name: stonehouse-ui-copy
description: Stone House 前端视觉、基础组件库、快捷键注册与三层文案治理规范。修改 frontend/ 下任何 React 页面、组件、CSS 样式、双端响应式布局、AI 面板交互或界面提示文案时必须先加载本技能。
---

# Stone House 前端视觉与三层文案执行手册

修改 `frontend/` 前先阅读本手册，完整设计背景详见 [docs/architecture/design-system.md](../../../docs/architecture/design-system.md)。

## 1. 视觉与排版硬规则（Claude 暖纸风）

- **色彩与对比度**：
  - 浅色暖纸底 `#FAF9F5`、墨色字 `#1F1E1B`、浮起层 `--bg-raised`（`#FFFFFF`）、细分隔线 `--border-hairline`，同步兼容 `[data-theme="dark"]`（外观偏好存于 `stonehouse.ui.appearance`，登录前生效）。
  - 常规主按钮统一用**墨色**（WCAG AA $\ge 4.5:1$）；**陶土橙**（`#D97757` 及可达标发送色 `--btn-send-*`）仅限品牌标志、发送键与当天最紧急截止卡（每屏最多一处橙色主焦点）。
  - 局部例外：财务/订阅白卡 SVG 图表（`components/viz/`，`--viz-c0…c11`）、收藏页顶部夜空知识星图（`StarMap3D` / `StarMap2D`）与设备概览墨线线路图（`components/homelab/`，告警外圈是唯一橙色焦点）。
- **字体分工**：
  - `--font-serif`：仅用于页面 H1/H2、「今天」问候、登录字标、文章阅读器正文、日记无框编辑器（macOS/iOS 走系统宋体-简，非 Apple 平台经 `styles/serif-cjk.ts` 异步分片加载，禁止把大体积中文字体打入首屏 CSS）。
  - `--font-sans` + `tabular-nums`：控件、列表元信息、金额、日期与统计指标。
- **组件强制复用**：
  - 一律使用 `frontend/src/components/ui/`（`Page`、`PageHeader`、`Section`、`Surface`、`ListRow`、`ListGroup`、`Button`、`IconButton`、`Badge`、`Segmented`、`EmptyState`、`Skeleton`、`SourceLine`、`Menu`、`Kbd`、`Tooltip`、`StatTile`、`Select`、`Checkbox`、`Disclosure`、`Chip`/`ChipGroup`、`Spinner`、`ThinkingMark`、`InlineAlert`、`Progress`、`Meter`）与 `styles/tokens.css`、`styles/ui.css`。
  - **禁止**新造页面方言 CSS，**禁止**随意添加 `style={{}}` 内联样式；列表优先用细线 `ListRow`，少套带框卡片。
  - **禁止**再写原生 `<select>`、裸 `<details>` 与 `type="checkbox"`，改用 `Select` / `Disclosure` / `Checkbox`；进度与用量条用 `Progress` / `Meter`，加载态用 `Skeleton` / `Spinner`，不写裸「正在读取…」文字；错误与冲突提示用 `InlineAlert`；输入框聚焦用墨色环（`--focus-ring`），不再用陶土橙。

## 2. 交互、快捷键与无障碍底线

- **唯一快捷键入口**：所有全局按键必须经 `frontend/src/components/shortcuts.ts` 注册（`⌘K` 搜索、`⌘J` 右侧停靠式 AI 助手、`⌘\` 折叠侧栏、`Esc` 按栈优先级关最上层浮层），**严禁**组件私自 `window.addEventListener('keydown', ...)`。
- **提示签、浮层与轻提示**：悬停提示只写 `data-tooltip`（或 `Tooltip`），由外壳的 `TooltipLayer` 统一绘制并贴边避让；锚定浮层用共享 `Popover`；禁止再写 `[data-tooltip]::after` 或自定位的绝对定位浮层。轻提示用 `pushToast(text, tone)`，按语义选 `ok` / `info` / `warn` / `danger`。
- **中文输入法保护**：任何输入框回车提交或快捷键触发前必须判断 `!event.isComposing`，严禁在中文选词期间误发送。
- **双端与无障碍**：核对桌面 `1440×900` 与 iPhone `400×844`；手机独立触控目标 $\ge 44\times 44\text{pt}$ 且避让软键盘；所有 `IconButton` 必带 `aria-label`；遵守 `prefers-reduced-motion`。
- **同源数据与存储键兼容**：只读消费 `contracts/api-types.ts` 字段，不在前端重算截止时间或金额；保留既有 `bufferKey`、`stone.journal.*` 键名不破坏升级体验，新增 UI 偏好键统一以 `stonehouse.ui.` 开头；含个人数据的会话态仅存 `sessionStorage` 并在登出/过期时清除。

## 3. 三层文案治理（`L-主` / `L-源` / `L-设`）

- **`L-主`（主界面）**：只写用户对象与动作；**正常状态不说话**（不常驻「同步正常」「草稿已同步」；草稿保存后显示 2 秒「已保存」淡出）；禁用词：`Calends`、`MCP`、`令牌`、`Agent`、`Alertmanager`、`Uptime Kuma`、`127.0.0.1`、`新加坡`、`广州`、`服务端`、`字段`、`快照`、`缓存`、`只读/仅读`、`L0–L3`、`接口`、重复的`（北京时间）`。
- **`L-源`（一点就有）**：统一放入 `SourceLine`（默认显示来源图标 + 相对时间，悬停/点击浮层展开完整时间、权限、缓存与原文入口）。
- **`L-设`（连接与设置）**：技术参数、令牌、L0–L3 分级说明统一收进 `/connections`、`/campus`、`/settings` 及「高级」折叠区。
- **异常上浮**：仅当异常影响当下决策时，在主界面用**一行人话 + 一个可执行动作**提示。

## 4. 交付前必跑前端门禁

```bash
npm --prefix frontend run typecheck && \
npm --prefix frontend run check:styles && \
npm --prefix frontend run check:copy && \
npm --prefix frontend test && \
npm --prefix frontend run build
```
（涉及跨端会话、SSE 或外壳交互时加跑 `npm --prefix frontend run test:integration`。）
