# Stone House 一站式个人工作台

> **打开「今天」，三秒看清下一步。**  
> 面向桌面端（macOS / Windows）与 iPhone PWA 的单所有者、多设备个人工作台——整合校园课表与作业、多渠道消息与邮箱、收藏与公开作品集、生活记录与 0 分误差账本、订阅日历、Homelab 可观测性，以及具备 L0–L3 权限治理的停靠式 AI 助手。

**文档基线**：北京时间 `2026-11-24`  
**当前阶段**　2026-11-24 22:12（北京时间），新加坡工作台与广州接收器已发布 QQ 会话提速版本，工作台镜像 `636e2bc8ace6`。原 QQ 小号进群直接看最新消息，可回到进入前的第一条未读；图片按比例显示，当前屏幕内的图片优先加载。登录、作品集和 PWA 沿用「中央客厅」标志。[正式发布回执](docs/project-context.md#11-月-24-日-qq-会话打开与图片提速发布)

正式版支持 YouTube 自建列表与喜欢的视频、X 书签、知乎本人公开收藏夹的官方自动同步，以及 GitHub 公开仓库定时刷新。收藏来源在私有「连接」页授权并选择范围。三家真实账号均待本人从新加坡私有入口授权。iPhone 真机验收待办。[逐项接入 method](docs/api-integrations/requirements.md) · [授权与选择清单](docs/saved-connections.md)

---

## 核心产品能力与架构一览

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│  Desktop (1440×900) & iPhone PWA (400×844)                                   │
│  React 19 · TypeScript · Vite 6 · Claude 风格设计系统 (components/ui/)        │
│  三栏工作台: 侧栏(⌘\) | 主内容区(搜索 ⌘K) | 停靠式 AI 助手面板(⌘J)              │
│  公开作品集入口: /projects (免登录静态展示)                                     │
└───────────────────────────────┬──────────────────────────────────────────────┘
                                │ 同源 /v1 REST (158 paths / 187 ops) + SSE (/v1/stream)
┌───────────────────────────────▼──────────────────────────────────────────────┐
│  Singapore Production Workbench (https://stonehousedesk.cn · 43.156.91.27)   │
│  Caddy TLS (80→443) ──▶ Fastify 5 + Zod 4 + SQLite/FTS5 (127.0.0.1:5175)     │
│  ├── 主加密卷 /srv/stone-house-private (LUKS2): 工作台库、邮箱库、凭据密文      │
│  ├── 独立聊天卷 /srv/stone-house-chat  (LUKS2): 10 GB 独立盘、私有聊天正文      │
│  └── 同机环回服务 Calends (127.0.0.1:8787): 无状态 MCP 只读订阅同步             │
└───────────┬──────────────────────────┬──────────────────────────┬────────────┘
            │ SSH 隧道 (只进不出)       │ 私有入口 + 限范围令牌     │ 官方 OAuth / IMAP / HTTP
┌───────────▼────────────┐  ┌──────────▼───────────┐  ┌──────────▼────────────┐
│  Guangzhou Edge Node   │  │  Local / iPhone      │  │  External Services    │
│  • QQ NapCat (小号在线) │  │  • bills-agent 监听   │  │  • Gmail / QQ / 163 / │
│  • wechat-agent (W1)   │  │  • homelab-agent     │  │    SZU 企业邮          │
│  • Apple Web Push 监控  │  │  • iOS 快捷指令上报    │  │  • 飞书 / 深大畅课      │
└────────────────────────┘  └──────────────────────┘  │  • GitHub / DeepSeek  │
                                                      └───────────────────────┘
```

### 七大功能模块

| 模块 | 覆盖范围 | 关键工程特性 |
| --- | --- | --- |
| **工作台** | 今天（01）、收件箱（02）、全局搜索（03/49）、个人待办（04/05） | 全站统一北京时间（UTC+8）；源截止与个人「已处理」/提醒完全解耦；同原文转待办按 `source_key` 服务端去重；`⌘K` 全局检索并可一键转问 AI |
| **沟通与邮箱** | 统一消息（06–08）、多账号邮箱（09/10）、线上告警（43） | 飞书 OAuth + 广州边缘节点（QQ / 微信）；`clientMessageId` 发送幂等、结果待确认先核对不重发、迟到回执保留新草稿 B；Gmail OAuth 与 QQ/163/深大企业邮只读 IMAP |
| **校园** | 周/日课表（11/12）、课程（13）、作业（14/15）、校园来源（16）、导入（17） | 教务 ICS / 深大 PNG 快照导入（预览差量 + 重复导入新增为零）与畅课持续同步分离维护；单课同步失败保留缓存并给出单行可操作提示 |
| **收藏与作品集** | 收藏库（18–20）、文章阅读器（21）、视频（22）、受限链接（23）、作品集（24/25）、公开展示页（`/projects`） | 带 SSRF 防护的正文抓取与 Readability 排版；八大内容平台链接规范化与受限降级「仅保存链接」；GitHub 公开仓库真实适配器；`/projects` 独立静态托管展示 |
| **生活与资产** | 日记（26/27）、足迹（28）、健康（29）、账本与财务（30–33）、订阅与提醒（34/35） | 日记 `If-Match` 跨端冲突保护；支付宝/微信支付 CSV/XLSX/加密 ZIP **0 分误差对账** + `bills-agent` 自动监听（差 1 分暂停）；同机 Calends MCP 只读同步 + 独立续费提醒 |
| **Homelab 观测** | 设备（36/37）、应用（38）、路由与代理（39）、Tailscale/DERP（40）、事件与告警（41–43） | `homelab-agent` 心跳/指标/通路/Tailnet 上报；Alertmanager & Uptime Kuma Webhook 归并与恢复闭环；广州独立探测 + Apple Web Push 故障/恢复双端推送 |
| **分级 AI 助手** | 停靠式右侧面板（`⌘J`）、设置页 AI 治理区块（`/settings#ai`）、P6 内联建议 | 支持 DeepSeek V4.1 Flash（默认）与 Anthropic Claude；**L0 只读自动查询 · L1 预览可撤销（支持按模块白名单自动执行）· L2 强制预览确认 · L3 后端硬阻断**；版本乐观锁 + 一键撤销审计 + 月度预算控制；真实邮箱与私聊正文严格禁止外发模型 |

---

## 各来源接入与生产状态（截至 2026-11-24）

> **区分口径**：下表保留 14:09 的生产基线。20:13 的镜像、QQ 图文、正式图标与公开站点见[联合发布回执](docs/project-context.md#11-月-24-日图文与品牌联合发布)。详细证据与逐项任务提示词见 [开发现状与云资源](docs/project-context.md) 与 [接入清单](docs/api-integrations/README.md)。

| 来源 / 能力 | 14:09 发布前生产盘点（工作台镜像 `9e75141e4426`） | 本地源码状态（2026-11-24） | 下一步关键验收 |
| --- | --- | --- | --- |
| **邮箱（Gmail / QQ / 深大 / 163）** | **4 个账号在线**（Gmail×2、QQ×1、深大×1 正常同步）；163 未绑定 | 已加固大邮箱分页、原未读保持、撤权与 163/企业邮重连回归 | 现有账号本轮搁置；163 按需单列 |
| **深大教务课表** | **已上线**（9 门课、12 个排课时段，重复导入新增为 0） | 保持稳定（支持 ICS 与教务 PNG + 课程卡原文转换） | 已接入，本轮搁置 |
| **深大畅课** | 生产未启用长期采集（11-20 临时浏览器实测 9 课 / 24 作业） | 长期只读服务、180 分钟最小间隔门禁与跨天续期已完成（30 项单测） | 经本人确认启用后发版并做跨天复验 |
| **飞书聊天** | 10 GB 独立聊天盘已挂载，镜像含 v2 换令牌；当前绑定数为 0 | v3 换令牌与刷新、按实际授权绑定及只读同步已在隔离环境回归 | 从 Mac 私有回调完成只读重绑，再按组织许可验发送 |
| **QQ** | 小号有实收记录，11 月 24 日盘点时接收器离线 | 按所有者最终选择，广州 NapCat 使用原小号，大号实例已停止 | [账号接入与验收](docs/qq-chat-read.md) · [小号本人发送](docs/qq-chat-send.md) |
| **个人微信** | 未接入（无真实登录态） | **W1 独立节点 `wechat-agent.mjs` 与模拟驱动全链路通过**（Mac Vitest 20/20，支持 `recallOf` 撤回与风控熔断） | 个人微信聊天由所有者单独处理 |
| **Calends 订阅同步** | 1 个正常只读连接，3 条来源订阅，最近成功 10:36 | 个人提醒独立保存 | 已接入；功能完善单列 |
| **个人收藏** | 盘点时收藏为 0 条 | YouTube、X、知乎支持授权后从所选清单自动读取，原有单篇收藏继续可用 | 待本人授权及跨周期实测 |
| **GitHub 公开仓库与作品集** | 盘点时仓库为 0 条 | 通过官方 API 定时刷新已绑定用户名的公开仓库 | 定时任务已发布，待本人账号的跨周期实测 |
| **支付宝 / 微信支付账单** | 盘点时无导入批次 | 既有文件导入验证了按分对账；普通个人完整流水的官方持续读取权限尚未核实 | 按官方授权条件待开放 |
| **Apple 健康 & iPhone 足迹** | 生产无上报记录 | `health` / `footprints` 范围令牌鉴权与幂等重放回归通过 | 发版后配 iOS 快捷指令做真机对数 |
| **Homelab & 故障告警推送** | 广州→iPhone 故障测试推送 **Apple HTTP 201 已到机**；设备/告警数为 0 | `homelab-agent`、Alertmanager、Uptime Kuma、Tailscale/DERP 全链路单测通过 | 发版后接入真实主机、tailnet 与监控源 |
| **AI 助手（DeepSeek / Claude）** | 已有 2 条 `deepseek-flash` 成功运行记录 | L0–L3 停靠面板、预算、审计与撤销 | DeepSeek 本轮搁置；Anthropic 独立核对 |

---

## 快速开始

> **运行环境**：部署镜像固定为 **Node.js 24**；本机开发与复验环境支持 **Node.js ≥ 22.13**（当前 Mac 实测 Node.js 26）。前后端分别维护依赖。

### 1. 安装依赖

```bash
npm ci --prefix backend
npm ci --prefix frontend
```

### 2. 四种运行模式速查

| 模式 | 启动命令（项目根目录） | 访问地址 | 适用场景与数据隔离 |
| --- | --- | --- | --- |
| **本机模拟联调（最常用）** | `npm --prefix frontend run dev` | `http://127.0.0.1:5173` | Vite 同源挂载 Fastify `/v1` + SSE + 后台任务；时钟固定 `2026-11-19 13:40`；持久化至 `backend/data/integration/workbench.db`；改后端后重启。订阅 / 账单图表的视觉验收数据（10 个订阅、5 月起的流水）需另行执行 `npm --prefix backend run seed:finance-showcase`；收藏库知识星图的验收数据（59 条、9 个主题）为 `npm --prefix backend run seed:collection-showcase`（均幂等，只写这个本机库，不进测试场景） |
| **Mac 本机个人邮箱** | `npm --prefix backend run mail:setup`<br>`npm --prefix backend run mail:start` | `http://127.0.0.1:5174` | 独立 SQLite + macOS Keychain；只读接入 Gmail / QQ / 163 / 深大邮箱（见 [本机邮箱手册](docs/personal-mail.md)） |
| **独立后端 API 调试** | `cd backend && npm run dev` | `http://127.0.0.1:8787` | 热重载调试后端；读取 `backend/.env.local`；可调用 `/v1/dev/scenarios/demo-1119/reset` 重置演示库 |
| **新加坡生产私有隧道** | `./deploy/open-workbench.sh` | `http://localhost:5175`（工作台）<br>`http://localhost:8787`（Calends） | 自动用 Keychain 解锁新加坡 LUKS 卷并建立转发；公网访问请使用 `https://stonehousedesk.cn`（见 [运维手册](docs/server-ops.md)） |

---

## 可直接复验的核心用户流程（本地 5173）

打开 `http://127.0.0.1:5173`，点击「进入模拟工作台」即可逐项验证：

| 流程 | 操作步骤与预期结果 |
| --- | --- |
| **13:50 老师改期与双端同步** | 普通窗口与无痕窗口分别登录；窗口 A 停在「今天」，窗口 B 打开「数据库实验三」→「演示：老师改期至 13:50」。窗口 A 实时将作业重排至 `14:00 计算机网络 · N203` 之前，个人「已处理」与畅课「待提交」保持独立。 |
| **统一快捷键与停靠式 AI 助手** | 按 `⌘K`（Windows `Ctrl+K`）仅打开全局搜索（输入关键词后可直接转问助手）；按 `⌘J` 仅开关右侧停靠式 AI 面板（桌面非模态推开主区，点击引用不关面板）；按 `⌘\` 折叠/展开侧栏；按 `Esc` 仅关闭最上层浮层。 |
| **消息草稿、发送幂等与状态机** | 在「消息」打开「设计评审」，输入草稿后状态行短暂显示「已保存」并于约 2 秒后淡出（仅未保存/离线/失败时常驻提醒）；刷新后草稿保留；点击发送后按平台回执更新状态，中文输入法选词回车不误发。 |
| **邮件/消息转待办去重** | 从「收件箱」将一封邮件或消息转为待办，再从原文详情入口查看关联待办——两处指向同一条服务端记录；同会话两条不同消息生成两条独立待办并各自回溯原文。 |
| **课表快照幂等导入** | 进入「校园账号与来源 → 导入课表」，上传 ICS 或深大教务桌面版 PNG + 课程卡原文；预览差量并确认后核对周课表；重复确认同一文件新增数为 `0`。 |
| **收藏正文提取与受限降级** | 在「收藏库」添加 `https://example.com/stone-house-reader`，验证离线样例提取、衬线阅读器排版与阅读进度保存；受限链接自动降级为「仅保存链接」并保留备注。 |

---

## 仓库目录结构

```text
Stone House一站式助手/
├── frontend/                  # React 19 + Vite 6 桌面/iPhone PWA 前端
│   ├── src/components/ui/     # Claude 风格基础组件库 (Page/PageHeader/Section/ListRow/SourceLine/...)
│   ├── src/components/        # AppShell、统一快捷键 shortcuts.ts、SearchModal、主题管理
│   ├── src/live/              # 真实 /v1 API 业务实现、AI 助手面板、会话与连接管理
│   ├── src/pages/             # 49 页路由入口、TodayPage、公开作品集 PublicPortfolioPage、演示视图
│   ├── src/styles/            # tokens.css / ui.css / global.css / 按需加载 serif-cjk.ts
│   ├── public/projects/       # /projects/<slug>/ 免登录公开静态作品目录
│   └── scripts/               # check-styles.mjs (内联样式预算) 与 check-copy.mjs (三层文案门禁)
├── backend/                   # Fastify 5 + Zod 4 + SQLite/FTS5 单所有者后端
│   ├── src/platform/          # DB/迁移/双卷挂载、鉴权、幂等、JobQueue、SSE EventLog、加密、北京时间
│   ├── src/connectors/        # AI(DeepSeek/Anthropic)、Calends MCP、Changke、Edge、Feishu、GitHub、Mail、Web
│   ├── src/modules/           # 22 个业务模块 (today/campus/messaging/mail/ledger/collections/homelab/ai/...)
│   ├── src/cli/ & scripts/    # 云端/本机入口、TOTP 绑定、OpenAPI 导出、ai-eval、前端集成检查
│   └── test/                  # 34 份 Vitest 真实 SQLite 集成测试
├── contracts/                 # 跨端契约唯一事实源: openapi.json (158 paths/187 ops)、api-types.ts、脱敏 samples/
├── deploy/                    # 新加坡/广州 Docker Compose、Caddyfile、LUKS 解锁、发布回滚、边缘与采集代理
│   ├── edge/                  # 广州 QQ (agent.mjs) 与微信 (wechat-agent.mjs + wechat-drivers/)
│   ├── bills-agent/           # 本机支付宝/微信账单目录监听与 0 分自动导入代理
│   ├── homelab-agent/         # 设备心跳、指标、事件、网络通路、Tailscale/DERP 采集端
│   └── monitor/               # 广州独立公网探测 + Apple Web Push 故障/恢复推送服务
├── docs/                      # 运行手册、接入清单、API 索引、运维手册与方案归档
└── Stone-House-UI/            # V1 产品设计计划、49 页清单与 98 张双端视觉参考母版
```

---

## 工程质量门禁与最新复验基线（2026-11-24）

每次提交改动前，在项目根目录执行对应范围的检查：

```bash
# 前端：类型检查 + 样式/文案防回退门禁 + 单元测试 + 生产构建与端到端联调
npm --prefix frontend run typecheck
npm --prefix frontend run check:styles
npm --prefix frontend run check:copy
npm --prefix frontend test
npm --prefix frontend run test:integration

# 后端：类型检查 + 全量 SQLite 回归 + AI 评测 + 生产构建 + 契约同步校验
npm --prefix backend run typecheck
npm --prefix backend test
npm --prefix backend run ai:eval
npm --prefix backend run build
CONTRACTS_OUT_DIR="$(mktemp -d)" npm --prefix backend run contracts

# 边缘节点、账单监听、故障监控与部署脚本测试
node --test deploy/homelab-agent/collector.test.mjs deploy/bills-agent/watch-bills.test.mjs deploy/monitor/monitor.test.mjs
python3 -B -m unittest discover -s deploy -p 'test_szu_changke_*.py'
python3 -B deploy/test_workbench_release.py
python3 -B -m unittest deploy/edge/test_receiver_release.py
```

**2026-11-24 本机隔离实测**

- 前端 24 个文件、175 项测试通过；类型检查、构建、工作台双会话集成通过。样式检查 65/65，文案检查 22/22。
- 后端 47 个文件、613 项测试通过，类型检查和构建通过。
- 本次发布管理器 5 项、广州接收器选择器 13 项、独立监控 10 项通过。
- 开发契约 158 条路径、187 个操作。生产配置 149 条路径、177 个公开列入契约的操作，另有 3 个隐藏运维操作。仓库保留 102 份脱敏样例。[V1 契约与样例](contracts/README.md)

---

## 文档导航

| 类别 | 文档 | 说明 |
| --- | --- | --- |
| **协作规范** | [AGENTS.md](AGENTS.md) · [CLAUDE.md](CLAUDE.md) | 全体 AI 助手通用工程约定与 Claude Code 后端/契约协作手册 |
| **项目现状与运维** | [开发现状与云资源](docs/project-context.md) · [服务器运维手册](docs/server-ops.md) · [新加坡工作台](docs/cloud-mail.md) | 生产镜像、LUKS 卷、连通性巡检、安全打包发布与回滚 |
| **接口与后端** | [V1 API 契约](contracts/README.md) · [HTTP 接口逐项索引](docs/api-integrations/http-api.md) · [后端说明](backend/README.md) | OpenAPI、字段语义、错误与幂等协议、后端模块说明 |
| **外部来源接入** | [34 项接入清单](docs/api-integrations/README.md) · [飞书](docs/feishu-chat.md) · [广州节点](docs/edge-bridge.md) · [微信节点](docs/wechat-edge.md) · [畅课](docs/szu-changke.md) · [账单 0 分自动化](docs/bills-automation.md) | 各 App 合规边界、接入步骤、隔离回归与真实回执 |
| **设计与重构基线** | [Claude 风格重构记录](docs/superpowers/plans/2026-11-23-frontend-claude-style-refresh.md) · [V1 设计交接](Stone-House-UI/HANDOFF.md) · [页面清单](Stone-House-UI/PAGES.md) | 当前前端视觉/文案标准（含附录 B 后端需求）与 V1 49 页参照 |
