# Stone House 一站式助手 · AI 工程协作总约定（AGENTS.md）

> 本文件是 Stone House 仓库中**所有人类贡献者与 AI 编程助手（Antigravity / Gemini Neon、Claude Code、Codex、Cursor 等）**必须遵守的最高工作约定。先读清现实状态与不变量，再动一行代码。

---

## 1. 产品北极星与开工必读

Stone House 是单所有者、多设备的个人工作台（桌面端 + iPhone PWA）。衡量任何设计或工程决策的终极标准是真实任务：

- **13:40 打开「今天」**：三秒内看清下一件要做的事、信息来自哪里、点哪里直接处理。
- **13:50 临时改期**：老师把「数据库实验三」截止从 `23:59` 改到 `13:50`，桌面与 iPhone 实时同步并将其排到 `14:00 计算机网络 · N203` 之前，同时保留用户私人的「已处理」标记与提醒设置。

**基线日期**：`2026-11-24`（北京时间）。前后端 V1、Claude 风格视觉、34 项来源适配、Calends 订阅、分级 AI 与微信 W1 的记录见项目文档。20:13 核对新加坡正式镜像 `7b6c3fb6ec33`，广州原 QQ 小号的图文和头像已在独立加密聊天盘验收。当前应用图标取自 `Stone-House-UI/brand/Stone-House-Icons.zip`。账号与来源实际状态按[联合发布回执](docs/project-context.md#11-月-24-日图文与品牌联合发布)核对。

### 开工定位表（按问题直达权威来源）

| 你要处理的问题 | 权威依据 |
| --- | --- |
| 当前生产状态、腾讯云资源与最近实测 | [开发现状与云资源](docs/project-context.md) |
| 服务器连通测试、SSH 隧道、LUKS 解锁、打包发布与回滚 | [服务器运维与连通性手册](docs/server-ops.md) |
| 某外部来源的接入状态、合规边界与专属手册 | [34 项接入清单](docs/api-integrations/README.md) · [HTTP 接口逐项索引](docs/api-integrations/http-api.md) |
| 跨端 `/v1` 接口契约、错误码、幂等、实时流与样例 | [V1 API 契约](contracts/README.md) · [openapi.json](contracts/openapi.json) · [api-types.ts](contracts/api-types.ts) |
| **当前前端视觉规范、组件库与三层文案标准** | [Claude 风格重构计划与执行记录](docs/superpowers/plans/2026-11-23-frontend-claude-style-refresh.md) |
| V1 产品范围、49 页清单与 98 张双端参照图 | [设计计划](Stone-House-UI/Stone-House-Design-Plan.md) · [设计交接](Stone-House-UI/HANDOFF.md) · [页面说明](Stone-House-UI/PAGES.md) |
| Claude Code 专项协作约定（当前偏重视觉与前端画面） | [CLAUDE.md](CLAUDE.md) |
| 后端架构与迁移说明（当前偏重 Neon / Codex 承接） | [后端说明](backend/README.md) |

---

## 2. 运行环境与安全边界

**严禁混淆四个运行环境，每次操作和交付都必须明确标注所处环境：**

| 环境 | 入口 / 主机 | 数据库与密钥 | 允许做什么 |
| --- | --- | --- | --- |
| **本机模拟联调** | `http://127.0.0.1:5173`（`npm --prefix frontend run dev`） | `backend/data/integration/workbench.db`（固定时钟 `2026-11-19 13:40`） | 日常前后端开发、UI 核对、模拟回归 |
| **Mac 个人邮箱** | `http://127.0.0.1:5174`（`npm --prefix backend run mail:start`） | 独立本地 SQLite + macOS Keychain | 本机真实邮箱只读验收 |
| **新加坡主生产** | 公网 `https://stonehousedesk.cn`（密码 + TOTP）；私有 `http://localhost:5175`（SSH 隧道） | 2×LUKS2 加密卷：`/srv/stone-house-private`（主库/邮箱）+ `/srv/stone-house-chat`（10 GB 独立聊天盘）；同机 Calends `127.0.0.1:8787` | 生产运行、真实 OAuth 回调与私有管理；机器上报与私有运维**严禁经公网暴露**（公网 Host 须返回 404） |
| **广州边缘节点** | SSH `stone-house-gz`（无公网业务端口，SSH 隧道回连新加坡） | NapCat（QQ 小号已接入，接收器状态见生产回执）、`wechat-agent`（W1 本地实现）、Apple Web Push 故障监控 | 国内消息桥接与独立公网故障推送 |

---

## 3. 分工与跨端协作协议

- **弹性角色分工**：各 AI 的定位不是一成不变的，**始终以项目所有者当次交办的任务为准**。当前默认构想如下：
  - **Claude / Claude Code**：优先负责**视觉效果、前端画面与交互编码**（`frontend/` 桌面与 iPhone 界面、样式系统、组件质感、信息层级与动效打磨）。
  - **Gemini Neon / Codex**：优先负责**与视觉无关的工程工作**（`backend/` 后端业务与数据模型、外部 API / MCP 接入、`contracts/` 接口契约与样例、自动化测试、`deploy/` 运维发布脚本及各类工程杂活）。
  - 若单次交办跨端或全栈任务，执行者须同时遵守两端全部门禁。
- **契约先行**：改动任何 `/v1` 路由、字段、状态或错误码时，必须先在 `backend/` 同步 Zod Schema、运行 `npm --prefix backend run contracts` 更新 `contracts/openapi.json`、`contracts/api-types.ts` 与样例，并写清对现有调用方与已存 SQLite 数据的影响。
- **设计资产边界**：保留 `Stone-House-UI/` 作为 V1 历史设计参照；视觉与交互实现以 `2026-11-23` Claude 风格重构标准为当前基线；产品决定发生变化时同步更新对应交接文档。
- **前后端解耦边界**：前端**不得**自行重算或覆盖服务端给出的业务事实（截止时间、金额、权限、发送状态、同步覆盖数、续费分组）；发现契约缺口时记入待办或按契约流程补齐后端，禁止在前端伪造数据。

---

## 4. 不可破坏的核心工程不变量

改动任何相关模块时，以下行为必须 100% 保住并通过自动化测试验证：

| 模块 | 不可破坏的行为不变量 | 复验依据 |
| --- | --- | --- |
| **源事实 vs 个人状态** | 老师将截止从 `23:59` 改到 `13:50` 后，首页、搜索与详情统一按北京时间读到新截止并实时重排；用户私人的「已处理」与提醒存于独立表，同步绝不覆盖个人状态；个人「已处理」与畅课「待提交」可同时成立。 | `backend/test/campus.test.ts` · `frontend/src/test/campus-live.test.jsx` |
| **发送幂等与草稿安全** | 一次逻辑发送绑定稳定 `clientMessageId`；连点与并发只落库 1 条记录、平台仅投递 1 次；超时/回执丢失保持 `pending_confirmation`（仅允许核对，禁止重试）；仅确定失败后可沿原 ID 重试；发送 A 的迟到回执**绝不清空**用户在待确认期间新写的草稿 B；中文 IME 组字期间（`isComposing`）回车不发送。 | `backend/test/messaging.test.ts` · `backend/test/bridge.test.ts` · `frontend/src/test/acceptance.test.tsx` |
| **渠道权限与故障隔离** | 服务端基于会话身份与渠道授权独立校验读取与本人发送权限；支持「飞书只读、微信可发」与权限撤回即刻拦截；单个来源失效或独立聊天卷未挂载时，保留可读缓存且其余模块完全可用。 | `backend/test/feishu-accounts.test.ts` · `backend/test/chat-storage.test.ts` |
| **服务端原文去重转待办** | 从「收件箱」与「会话/邮件」分别将同一原文转为待办，服务端按 `source_key` 返回同一条记录；同会话两条不同消息生成两条独立待办，各自回溯原消息；两账户出现相同外部 ID 时互不干扰。 | `backend/test/messaging.test.ts` · `frontend/src/test/workbench-integration.test.jsx` |
| **快照导入与 0 分对账** | 同一份课表（ICS / 深大 PNG）重复确认导入，新增数为 `0`，且与畅课持续同步各自维护更新时间；支付宝/微信支付账单导入必须与官方汇总做到 **0 分误差对账**，相差 1 分即暂停且禁止 `bills-agent` 自动确认。 | `backend/test/szu-timetable.test.ts` · `backend/test/life-ledger.test.ts` · `deploy/bills-agent/watch-bills.test.mjs` |
| **订阅、账本与告警一致** | 金额一律整数分（`amountCents`），月份按北京时间切分；修改订阅续费提醒仅改提醒表，不改 Calends 只读订阅、不触发扣款或记账；每个告警的趋势曲线、时间线、恢复节点与待处理计数严格对齐同一事件。 | `backend/test/calends.test.ts` · `backend/test/homelab.test.ts` |
| **浏览器存储键兼容** | 既有持久化键名（消息草稿 `bufferKey`、`stone.journal.*`、列表 `sessionStorage` 恢复键）不得破坏性改名，防止升级丢失用户草稿；新增前端 UI 键统一使用 `stonehouse.ui.*` 前缀；含个人内容的会话态退出登录或过期时必须清除。 | `frontend/src/live/MessagingDraft.ts` · `frontend/src/live/AiAssistant.tsx` |

---

## 5. 前端设计系统与三层文案规范（Claude 风格标准）

2026-11-23 至 2026-11-24 已完成全站 Claude 风格重构，所有后续前端开发必须严格延续这套体系：

### 5.1 视觉、布局与组件
- **排版与色彩**：暖纸底（`#FAF9F5`）、墨色文字（`#1F1E1B`）；页面 H1/H2、今天问候、登录字标、文章阅读器与日记正文使用衬线体（`--font-serif`：Source Serif 4 + macOS/iOS 宋体-简 / 非 Apple 平台按需加载 `styles/serif-cjk.ts`），控件与数据使用无衬线 + `tabular-nums`。
- **克制的强调色**：主按钮采用墨色（保证 WCAG AA ≥ 4.5:1），陶土橙（`#D97757` 及可达标发送色 `--btn-send-*`）只用于品牌标志、发送动作与当前最紧急状态。
- **优先复用基础组件**：一律使用 `frontend/src/components/ui/`（`Page`、`PageHeader`、`Section`、`Surface`、`ListRow`、`ListGroup`、`Button`、`IconButton`、`Badge`、`Segmented`、`EmptyState`、`Skeleton`、`SourceLine`、`Menu`、`Kbd`、`Tooltip`、`StatTile`）与 `styles/tokens.css`、`styles/ui.css`。禁止新增零散方言 CSS 或随意编写 `style={{}}` 内联样式。
- **统一快捷键注册**：所有全局快捷键必须经 `frontend/src/components/shortcuts.ts` 注册（`⌘K` 搜索、`⌘J` 停靠式 AI 助手、`⌘\` 侧栏折叠、`Esc` 按优先级关闭最上层浮层），严禁在组件内私自绑定 `window.addEventListener('keydown', ...)` 造成双绑定或破坏中文 IME 选词。
- **双端与无障碍基准**：桌面以 `1440 × 900`、iPhone 以 `400 × 844` 核对；手机独立触控目标 ≥ `44 × 44 pt` 且编辑器避让软键盘；所有 `IconButton` 必带 `aria-label`；支持 `prefers-reduced-motion`、深浅双色（通过 `stonehouse.ui.appearance` 在登录前即生效）及长中文标题。

### 5.2 三层文案治理（`L-主` / `L-源` / `L-设`）
- **`L-主`（主界面）**：只说用户的对象与动作，**正常状态不啰嗦**（不常驻「草稿已同步」「同步正常」「（北京时间）」等；草稿保存成功后短暂显示「已保存」并淡出）。主界面禁用工程与基础设施术语（如 `Calends`、`MCP`、`令牌`、`Agent`、`Alertmanager`、`Uptime Kuma`、`127.0.0.1`、`新加坡`、`广州`、`服务端`、`字段`、`快照`、`缓存`、`只读/仅读`、`L0–L3`、`接口`）。
- **`L-源`（一点就有）**：使用 `SourceLine` 组件默认展示来源小图标 + 相对时间，点击/悬停展开来源详情（来源、完整时间、权限、是否缓存、原文入口），既满足可溯源又不污染界面。
- **`L-设`（连接与设置）**：技术配置、地址、权限范围、同步机制与 L0–L3 分级说明集中收纳至 `/connections`、`/campus`、`/settings` 及其「高级」折叠区。
- **异常上浮**：仅当异常影响用户当下决策时，在主界面用**一行人话 + 一个可执行动作**提示（如「2 门课的作业暂未更新 · 查看」「已离线，显示的是刚才的内容」「草稿还没保存 · 重试」）。

### 5.3 前端自动化防回退门禁
- `npm --prefix frontend run check:styles`：内联样式数不得突破 `frontend/scripts/inline-style-budget.json`（当前基线 **64**，目标 `< 100`）。
- `npm --prefix frontend run check:copy`：主界面禁用词命中数不得突破 `frontend/scripts/copy-baseline.json`（当前基线 **22**，白名单须在 `copy-allowlist.json` 注明理由）。

---

## 6. AI 能力与 L0–L3 安全治理标准

Stone House 包含两套互补的 AI 能力，共享严格的事实边界与隐私保护：
1. **停靠式工作台 AI 助手**（`/v1/ai/assistant/*`，`⌘J` 呼出，默认 DeepSeek V4.1 Flash，支持 Anthropic 与本地降级）：
   - **L0（直接回答）**：8 个只读查询工具自动执行，回答必须附带可跳转原记录的 `citations`。
   - **L1（预览可撤销写入）**：新建/修改待办、记账、收件箱分拣、续费提醒、足迹、日记草稿、收藏元信息、起草回复；默认生成差异预览卡，确认后执行并写入可一键撤销的审计日志；允许用户在 `/settings#ai` 按模块开启白名单自动执行。
   - **L2（强制预览确认）**：删除待办、修改/删除账单、批量分拣收件箱、标记 Homelab 事件已处理；强制二次确认，绝不自动执行。
   - **L3（后端硬阻断）**：向外部平台发送真实消息/邮件、读取或修改密码/TOTP/LUKS/主密钥、篡改或导出 OAuth/Token/连接凭证；在 `backend/src/modules/ai/tools.ts` 中代码级硬拦截，任何提示词或偏好均不可绕过。
2. **P6 内联建议**（`/v1/ai/*`：回复草稿、收件箱分拣、待办预填、文章要点）：默认关闭；不可用时返回 HTTP 200 + `status: "unavailable"`，绝不阻断手动路径。

**AI 不可逾越的红线**：
- 截止时间、金额、授权状态与发送回执以业务数据库为准，模型不得编造。
- 已接入的真实邮箱正文与私有聊天内容**严禁外发给外部模型**（见 `backend/test/chat-privacy.test.ts`）。
- 任何模型写操作均走与人工一致的身份校验、`If-Match`/版本号乐观锁（冲突返回 412）与幂等链路。
- 改动模型、提示词、价格表或检索逻辑时，必须使用脱敏样例回归 `npm --prefix backend run ai:eval`，记录完成度、事实准确率、引用准确性、延迟与估算费用。

---

## 7. 真实账号合规与运维安全红线

1. **接入前合规核对**：每个外部来源首次授权前，核对账号类型、部署地区、适用法律与平台条款；向所有者说清数据落盘位置（系统加密卷 vs 10 GB 独立聊天盘 vs 本机 Keychain）及潜在风控/封号风险；明确区分「只读」「本人发送」与「机器人发送」。
2. **国内边缘节点保护**：QQ 与微信节点坚持小号/授权先行、默认 7 天只读观察期、严格限速（每 3 秒 1 条 / 每小时 60 条）、仅限已有会话纯文本、遇风控信号立即持久熔断并关闭本人发送（不自动恢复）。
3. **零凭据泄漏**：严禁在代码、日志、命令回显、提交说明或文档中输出 Keychain 密码、LUKS 密钥、TOTP 密钥、`CREDENTIALS_KEY`、OAuth/IMAP/Calends/DeepSeek/Anthropic Token、Session Cookie 或真实聊天/邮件正文；严禁对 `deploy/open-workbench.sh` 使用 `sh -x`。
4. **生产发布与访问边界红线**：
   - 生产发布必须通过 `SHA256SUMS` 与 `deploy/workbench-release.py`（内含旧→新→旧 SQLite 读写兼容校验），严禁手工覆写线上容器或数据库文件。
   - 严禁将 `5175`（工作台）或 `8787`（Calends）绑定至 `0.0.0.0` 公网暴露；严禁弱化 `MAIL_ORIGIN_FORBIDDEN`、Caddy HSTS 或公网屏蔽机器上报的 `404` 守卫。
   - 涉及新增权限、第三方协议服务商、扩大部署范围或放宽发送权限时，**必须先获得项目所有者明确确认**。

---

## 8. 交付与验收清单

每次完成代码或文档改动，按以下四步闭环交付：

1. **复现与最小变更**：从正常用户入口定位问题或需求，复用现有组件、状态与契约，避免无故重写冻结边界。
2. **运行完整检查**（按改动范围执行，不得跳过失败项）：
   - 前端改动：`npm --prefix frontend run typecheck && npm --prefix frontend run check:styles && npm --prefix frontend run check:copy && npm --prefix frontend test && npm --prefix frontend run build`（涉及跨端联调或外壳/会话时加跑 `npm --prefix frontend run test:integration`）。
   - 后端改动：`npm --prefix backend run typecheck && npm --prefix backend test && npm --prefix backend run build`（涉及路由/Schema 时同步 `npm --prefix backend run contracts`；涉及 AI 时加跑 `npm --prefix backend run ai:eval`）。
   - 边缘/部署改动：跑对应 `node --test` 与 `python3 -B -m unittest` 套件。
3. **分清证据等级**：交付报告必须明确标注：
   - 修改了哪条用户路径与哪些文件；
   - 复验步骤与实际输出；
   - 证据来源分别归类为 **单元/组件测试 · 端到端集成测试 · 本机浏览器 · 真机 iPhone · 生产真实回执**（严禁用单测冒充生产实测）；
   - 仍待在真实环境或真机验证的事项。
4. **文档同步**：当接口数量、前端门禁基线、来源接入状态、快捷键/交互文案或生产发布镜像发生变化时，同步增量更新 [README.md](README.md)、[docs/project-context.md](docs/project-context.md)、[contracts/README.md](contracts/README.md) 及对应专项手册。
