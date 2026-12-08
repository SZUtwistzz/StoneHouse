# Stone House 一站式个人工作台

![Stone House · Personal Agent](docs/assets/demo/00-stonehouse-hero-poster.png)

> **打开「今天」，三秒看清下一步。**  
> 面向 **Web / iPhone PWA** 与 **macOS / Windows 原生桌面端演进**的单所有者个人工作台——整合深圳大学校园课表与作业、多渠道消息与邮箱、个人收藏与公开作品集、生活记录与 0 分误差账本、订阅日历、Homelab 可观测性，以及具备 L0–L3 代码级权限治理的停靠式 AI 助手。

- **完整五章节实机演示视频（103s · 1280×720 MP4）**：[docs/assets/demo/00-stonehouse-hero-demo.mp4](docs/assets/demo/00-stonehouse-hero-demo.mp4) · [零隐私与溯源审计报告](docs/assets/demo/AUDIT_REPORT.md) · [一键复现录制脚本](scripts/demo-recorder/README.md)
- **实时生产与来源绑定台账**：[docs/ops/production-status.md](docs/ops/production-status.md)
- **版本演进与发布回执记录**：[CHANGELOG.md](CHANGELOG.md)
- **安全边界与明确不做清单**：[SECURITY.md](SECURITY.md) · [docs/what-we-not-do.md](docs/what-we-not-do.md)

---

## HouseBot 与工作台实机运行演示

> 以下演示均在**生产同构隔离环境**（编译后 `backend/dist` + `frontend/dist` + 脱敏合成库 + 真实 DeepSeek V4.1 Flash）中实机录制，每段附带同次运行的原始工具与计费轨迹（`trace.json`）。

### 1. 跨 7 域查证与实时步骤勾选
单条永续对话流先通过 `update_plan` 拆解步骤并实时勾选，经 SQLite/FTS5 跨课表、畅课、邮箱与账本核对事实，输出带可点击编号出处的行动清单（[高清 MP4](docs/assets/demo/01-plan-and-multidomain-stream.mp4) · [真实执行 Trace](docs/assets/demo/01-plan-and-multidomain-stream.trace.json)）。

![跨 7 域查证与实时步骤勾选](docs/assets/demo/01-plan-and-multidomain-stream.gif)

### 2. L0–L3 分级权限与污点追踪防御
同一对话流对比三层安全边界：主人亲口 L1 记账/提醒零摩擦直落并写入可撤销审计；读取含提示词注入的第三方邮件后自动识别并拒绝越权删除与记忆污染；L3 外部发送由后端代码级硬阻断，零绕过入口（[高清 MP4](docs/assets/demo/02-l0-l3-taint-governance.mp4) · [真实执行 Trace](docs/assets/demo/02-l0-l3-taint-governance.trace.json)）。

![L0-L3 分级权限与污点防御](docs/assets/demo/02-l0-l3-taint-governance.gif)

### 3. 分层长期记忆 `/memories`、QuickJS Wasm 技能与只读 Routine
展示主加密卷 SQLite 内的 Tier-1/Tier-2 虚拟记忆文件树（含永久遗忘机制）、离线 QuickJS Wasm 确定性技能、L0–L3 权限与月度费用上限，以及一句话建立只读例行任务（[高清 MP4](docs/assets/demo/03-memory-and-wasm-skills.mp4) · [真实执行 Trace](docs/assets/demo/03-memory-and-wasm-skills.trace.json)）。

![分层长期记忆与 Wasm 技能](docs/assets/demo/03-memory-and-wasm-skills.gif)

### 4. 13:50 临近改期 SSE 实时重排 × 非模态 `⌘J` 停靠助手
畅课外部截止从 `23:59` 临时改至 `13:50` 时，经真实同步与 `/v1/stream` SSE 实时重排至 `14:00 计算机网络 · N203` 之前；右侧非模态 `⌘J` 停靠助手即时读取最新源事实给出 10 分钟应急方案（[高清 MP4](docs/assets/demo/04-live-sse-reschedule-and-docked-agent.mp4) · [真实执行 Trace](docs/assets/demo/04-live-sse-reschedule-and-docked-agent.trace.json)）。

![13:50 临近改期 SSE 实时重排](docs/assets/demo/04-live-sse-reschedule-and-docked-agent.gif)

### 5. 七大业务域工作台全览（日程 · 收藏星图 · 账本 · 订阅 · 消息与 Homelab）
完整呈现 HouseBot 所依托的同源工作台底座：周/日课表与日程表、带 3D 知识星图的收藏库、整数分 0 误差账本与财务概览、12 色订阅续费日历、多渠道统一消息与 Homelab 设备观测（[高清 MP4](docs/assets/demo/05-workbench-7-domains-tour.mp4) · [实机域快照 Trace](docs/assets/demo/05-workbench-7-domains-tour.trace.json)）。

![七大业务域工作台全览](docs/assets/demo/05-workbench-7-domains-tour.gif)

---

## 核心产品能力与双端架构一览

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│  Web (1440×900) · iPhone PWA (400×844) · Desktop Harness 演进层              │
│  React 19 · TypeScript · Vite 6 · Claude 暖纸风设计系统 (components/ui/)      │
│  三列工作台: 可折叠侧栏(⌘\) | 主内容区(搜索 ⌘K) | 停靠式 AI 助手面板(⌘J)       │
│  公开作品集入口: /projects (免登录静态展示) · 桌面端扩展本机钥匙串/文件/SSH    │
└───────────────────────────────┬──────────────────────────────────────────────┘
                                │ 同源 /v1 REST (OpenAPI 3.1) + SSE (/v1/stream)
┌───────────────────────────────▼──────────────────────────────────────────────┐
│  Singapore Production Workbench (https://stonehousedesk.cn)                  │
│  Caddy TLS (80→443 + HSTS) ──▶ Fastify 5 + Zod 4 + SQLite/FTS5 (127.0.0.1)   │
│  ├── 主加密卷 /srv/stone-house-private (LUKS2): 工作台库、邮箱库、凭据密文      │
│  ├── 独立聊天卷 /srv/stone-house-chat  (LUKS2): 10 GB 独立盘、私有聊天与媒体    │
│  └── 同机环回服务 Calends (127.0.0.1:8787): 无状态 MCP 只读订阅同步             │
└───────────┬──────────────────────────┬──────────────────────────┬────────────┘
            │ SSH 隧道 (只进不出)       │ 私有入口 + 限范围令牌     │ 官方 OAuth / IMAP / HTTP
┌───────────▼────────────┐  ┌──────────▼───────────┐  ┌──────────▼────────────┐
│  Guangzhou Edge Node   │  │  Local / iPhone      │  │  External Services    │
│  • QQ NapCat (小号在线) │  │  • Mac 5174 个人邮箱  │  │  • Gmail / QQ / 163 / │
│  • wechat-agent (W1)   │  │  • bills/homelab 代理 │  │    SZU 企业邮 & 畅课  │
│  • Apple Web Push 监控  │  │  • iOS 快捷指令上报    │  │  • 飞书 / YouTube / X │
└────────────────────────┘  └──────────────────────┘  │  • 知乎 / GitHub / AI │
                                                      └───────────────────────┘
```

### 七大业务模块

| 模块 | 页面范围 | 关键工程特性 |
| --- | --- | --- |
| **工作台** | 今天（01）、收件箱（02）、全局搜索（03/49）、个人待办（04/05） | 全站统一北京时间（UTC+8）；外部截止事实与个人「已处理」/提醒分表解耦；同原文转待办按 `source_key` 服务端去重；`⌘K` 全局检索并可一键转问 AI |
| **沟通与邮箱** | 统一消息（06–08）、多账号邮箱（09/10）、线上告警（43） | 飞书 OAuth + 广州边缘节点（QQ / 微信）；`clientMessageId` 发送幂等、待确认先核对禁重发、迟到回执保留新草稿、视口图片优先加载；Gmail OAuth 与 QQ/163/深大企业邮只读 IMAP |
| **深大校园** | 周/日课表（11/12）、课程（13）、作业（14/15）、校园来源（16）、导入（17） | 教务 ICS / 深大 PNG 快照幂等导入（预览差量 + 重复导入新增为零）与畅课低频只读同步分离维护；单课同步失败保留缓存并给出单行可操作提示 |
| **收藏与作品集** | 收藏库（18–20）、文章阅读器（21）、视频（22）、受限链接（23）、作品集（24/25）、`/projects` | 带 SSRF 防护的正文抓取与衬线阅读器；YouTube / X / 知乎本人授权同步与 3D 知识星图；受限平台诚实降级「仅保存链接」；GitHub 公开仓库定时刷新与 `/projects` 免登录展示 |
| **生活与资产** | 日记（26/27）、足迹（28）、健康（29）、账本与财务（30–33）、订阅与提醒（34/35） | 日记 `If-Match` 跨端乐观锁保护；支付宝/微信支付 CSV/XLSX/加密 ZIP **0 分误差对账** + `bills-agent` 本机监听；Calends MCP 只读同步 + 12 色订阅/财务可视化 |
| **Homelab 观测** | 设备（36/37）、应用（38）、路由与代理（39）、Tailscale/DERP（40）、事件与告警（41–43） | `homelab-agent` 心跳/指标/通路/Tailnet 上报；Alertmanager & Uptime Kuma Webhook 指纹归并与恢复闭环；广州独立探测 + Apple Web Push 故障/恢复双端推送 |
| **分级 AI 助手** | 停靠式右侧面板（`⌘J`）、设置页治理区（`/settings#ai`）、P6 内联建议 | 支持 DeepSeek V4.1 Flash（默认）与 Anthropic Claude；HouseBot 可只读分析本人授权的个人资料，入模前脱敏凭据。L0 查询带引用，委托成品可自动交回原待办，其他业务改动先预览再确认，L3 外部账号操作由后端硬阻断 |

---

## 快速开始

> **环境要求**：生产容器固定为 **Node.js 24**；本机开发支持 **Node.js ≥ 22.19**。前后端独立维护 `package.json`。

全天候个人助手使用独立 Pi 进程。从桌面左栏或 iPhone 底栏中央打开 HouseBot，即可续聊、交办、接过成品和回答问题。原有「待办 → 委托助手」入口共用同一条待办及其正文、附件与修订。[本机启动、目录接力和 iPhone 验收](docs/integrations/personal-assistant.md)

### 1. 安装依赖

```bash
npm ci --prefix backend
npm ci --prefix frontend
```

### 2. 四种运行模式速查

| 模式 | 启动命令（仓库根目录） | 访问地址 | 适用场景与数据隔离 |
| --- | --- | --- | --- |
| **本机模拟联调（最常用）** | `npm --prefix frontend run dev` | `http://127.0.0.1:5173` | Vite 同源挂载 Fastify `/v1` + SSE；演示时钟固定 `2026-11-19 13:40`；持久化至 `backend/data/integration/workbench.db`。可选注入图表展示样例：`npm --prefix backend run seed:finance-showcase` 与 `seed:collection-showcase` |
| **Mac 本机个人邮箱** | `npm --prefix backend run mail:setup`<br>`npm --prefix backend run mail:start` | `http://127.0.0.1:5174` | 独立 SQLite + macOS Keychain；只读接入 Gmail / QQ / 163 / 深大企业邮（详见 [本机邮箱手册](docs/integrations/campus-and-mail/personal-mail.md)） |
| **独立后端 API 调试** | `cd backend && npm run dev` | `http://127.0.0.1:8787` | 热重载调试后端；读取 `backend/.env.local`；可调用 `/v1/dev/scenarios/demo-1119/reset` 重置隔离演示库 |
| **新加坡生产私有隧道** | `./deploy/open-workbench.sh` | `http://localhost:5175`（工作台）<br>`http://localhost:8787`（Calends） | 自动经本机 Keychain 解锁新加坡双 LUKS2 加密卷并建立 SSH 转发；公网访问使用 `https://stonehousedesk.cn`（详见 [服务器运维手册](docs/ops/server-ops.md)） |

---

## 本地可直接复验的核心流程（`127.0.0.1:5173`）

| 验收场景 | 操作路径与预期行为 |
| --- | --- |
| **13:50 老师改期跨端实时重排** | 双窗口登录模拟工作台；窗口 A 停在「今天」，窗口 B 打开「数据库实验三」触发改期至 `13:50` $\rightarrow$ 窗口 A 实时将作业排到 `14:00 计算机网络 · N203` 之前，且个人「已处理」与畅课状态互不覆盖 |
| **统一快捷键与非模态 AI 助手** | `⌘K` 打开全局搜索并支持 `⌘Enter` 转问助手；`⌘J` 开关右侧停靠式 AI 面板（点击引用跳转原记录不关面板）；`⌘\` 折叠侧栏；`Esc` 按优先级关闭最上层浮层 |
| **消息草稿淡出与发送幂等** | 在「消息」输入草稿后显示「已保存」并 2 秒淡出；跨刷新保留草稿；中文输入法选词回车不误发；超时待确认状态仅允许核对原会话不重复投递 |
| **课表快照幂等导入** | 在「校园账号与来源 $\rightarrow$ 导入课表」上传 ICS 或深大教务 PNG + 课程卡原文，预览确认后再次导入同一文件新增数为 `0` |

---

## 工程质量门禁

每次提交代码或文档改动前，在仓库根目录按改动范围运行检查：

```bash
# 前端：类型检查 + 内联样式预算门禁 + 三层文案禁用词门禁 + 单测 + 跨端集成
npm --prefix frontend run typecheck
npm --prefix frontend run check:styles
npm --prefix frontend run check:copy
npm --prefix frontend test
npm --prefix frontend run test:integration

# 后端：类型检查 + SQLite 集成回归 + AI 脚本评测 + 构建 + 契约无损核对
npm --prefix backend run typecheck
npm --prefix backend test
npm --prefix backend run ai:eval
npm --prefix backend run build
CONTRACTS_OUT_DIR="$(mktemp -d)" npm --prefix backend run contracts

# 边缘节点、账单监听、故障监控与安全发布器测试
node --test deploy/homelab-agent/collector.test.mjs deploy/bills-agent/watch-bills.test.mjs deploy/monitor/monitor.test.mjs
python3 -B -m unittest discover -s deploy -p 'test_szu_changke_*.py'
python3 -B deploy/test_workbench_release.py
python3 -B -m unittest deploy/edge/test_receiver_release.py

# 全仓文档相对链接活性与防漂移检查
node scripts/check-docs.mjs
```

---

## GitHub 分支与 PR 交付流程（Branch $\rightarrow$ Gate $\rightarrow$ PR $\rightarrow$ Ship）

远端私有仓库托管于 `https://github.com/SZUtwistzz/StoneHouse`。日常人类与 AI 协同迭代统一遵循分支隔离与 PR 审阅闭环：

```bash
# 1. 同步主干并拉取独立特性分支（一任务一分支）
git checkout main && git pull --ff-only
git checkout -b feat/<topic>

# 2. 完成最小改动并跑通上方对应范围的质量门禁后，按 Conventional Commits 提交
git add -A
git commit -m "feat(<scope>): <简明意图与边界取舍>"

# 3. 推送分支并携带仓库标准 PR 模板发起评审
git push -u origin HEAD
gh pr create --base main --template .github/PULL_REQUEST_TEMPLATE.md

# 4. 所有者审阅 Diff 确认无误后，Squash 合并入 main 并自动清理特性分支
gh pr merge --squash --delete-branch
```

---

## 文档与工程导航

| 维度 | 核心入口 | 内容概要 |
| --- | --- | --- |
| **AI 宪章与交互手册** | [AGENTS.md](AGENTS.md) · [多智能体协同与 Vibe Coding 手册](docs/architecture/agentic-workflow-manual.md) · [.agents/skills/](.agents/skills/) | 最高工程宪章、10 大细分场景自然语言调用范式与 4 颗按需加载专项技能 |
| **文档总中心与边界** | [docs/README.md](docs/README.md) · [what-we-not-do.md](docs/what-we-not-do.md) · [SECURITY.md](SECURITY.md) | 四层文档全局索引、明确不做与暂停直连边界、双加密卷与隐私红线 |
| **架构与视觉设计** | [HouseBot 智能体定义](docs/architecture/housebot-agent-definition.md) · [系统与双端演进架构](docs/architecture/system-overview.md) · [Claude 风格设计规范](docs/architecture/design-system.md) · [V1 设计交接](Stone-House-UI/HANDOFF.md) | 单流主动智能体契约、Web/PWA + 原生桌面端双端分工、视觉令牌、组件复用与三层文案治理 |
| **跨端契约与后端** | [V1 API 契约](contracts/README.md) · [HTTP 接口索引](docs/integrations/http-api.md) · [后端说明](backend/README.md) | OpenAPI 3.1、TypeScript 生成类型、脱敏样例与 Fastify 模块布局 |
| **外部接入与线上运维** | [生产活台账](docs/ops/production-status.md) · [接入总表](docs/integrations/README.md) · [运维手册](docs/ops/server-ops.md) · [CHANGELOG.md](CHANGELOG.md) | 腾讯云新加坡/广州实况、各平台授权手册、安全发布回滚与历史变更日志 |
