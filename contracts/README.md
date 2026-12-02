# Stone House V1 API 契约（`contracts/`）

> 桌面 Web、iPhone PWA 与原生桌面端演进层共享同源 `/v1` 接口契约。历次新增路由的里程碑见 [CHANGELOG.md](../CHANGELOG.md)，线上真实部署与账号绑定状态见 [docs/ops/production-status.md](../docs/ops/production-status.md)。

修改后端路由或 Zod Schema 后，在 `backend/` 运行 `npm run contracts` 重新导出 OpenAPI、TypeScript 类型与脱敏样例；无损差异预检运行 `CONTRACTS_OUT_DIR="$(mktemp -d)" npm run contracts`。[生成入口](../backend/scripts/export-contracts.ts) · [HTTP 接口逐项索引](../docs/integrations/http-api.md)

| 文件 | 用途 |
| --- | --- |
| [openapi.json](openapi.json) | OpenAPI 3.1 完整规范（含开发环境 `/v1/dev/*` 路由；生产环境自动隐藏开发路由，并将私有管理与机器上报路由在公网 Host 下屏蔽为 `404`） |
| [api-types.ts](api-types.ts) | 由 `openapi.json` 自动生成，供前端 [api.tsx](../frontend/src/live/api.tsx) 类型安全调用 |
| [samples/](samples/) | 脱敏请求与响应 JSON 样例库（含自动导出样例与边缘/媒体专项样例），覆盖成功、只读、部分同步、待确认、`412` 乐观锁冲突与标准错误结构。[邮箱样例入口](../backend/scripts/export-mail-samples.ts) · [节点测试](../backend/test/bridge.test.ts) |

---

## 1. 本地联调与开发辅助接口

从仓库根目录运行 `npm --prefix frontend run dev`（默认 `http://127.0.0.1:5173`），Vite 在同源挂载 Fastify `/v1`、Cookie、SSE 与后台任务，落盘 `backend/data/integration/workbench.db`。单独调试后端可在 `backend/` 下运行 `npm run dev`（`http://127.0.0.1:8787`），配置项定义于 [config.ts](../backend/src/config.ts) 与 [.env.example](../backend/.env.example)。

### 开发演示控制接口（仅开发环境开放 `/v1/dev/*`）

| 调试目的 | 请求示例 |
| --- | --- |
| 重置独立演示库（仅 `8787` 可丢弃库） | `POST /v1/dev/scenarios/demo-1119/reset` |
| 固定或恢复业务演示时钟 | `PUT /v1/dev/clock` `{"at":"2026-11-19T13:40:00+08:00"}`（传 `null` 恢复真实时钟） |
| 模拟老师将实验三改期至 `13:50` | `PATCH /v1/dev/mock/changke/assignments/lms-a-db-lab3` `{"deadlineAt":"2026-11-19T13:50:00+08:00"}` |
| 模拟畅课单课失败或授权过期 | `PUT /v1/dev/mock/changke/config` `{"failScopes":["lms-ml"],"failMode":"auth"}` / `{"authExpired":true}` |
| 注入消息发送异常（超时/丢回执/撤权） | `PUT /v1/dev/mock/chat/conn_feishu/faults` `{"faults":["timeout"]}`（可选 `reject` `timeout` `receipt_lost` `lookup_unavailable` `auth_revoked`） |
| 模拟外部会话新消息入站 | `POST /v1/dev/mock/chat/conn_wechat/incoming` `{"conversationId":"conv_mom","authorName":"妈妈","text":"…"}` |
| 立即排空后台异步任务队列 | `POST /v1/dev/jobs/drain` |

---

## 2. 全局跨端协议约定

| 主题 | 契约规则 |
| --- | --- |
| **北京时间（UTC+8）** | 所有面向用户的业务时刻与格式化标签统一按北京时间返回（`+08:00`），月份统计按北京时间零点切分；前端直接使用服务端给出的 `label` / `shortLabel`，截止精度区分 `datetime｜date｜none` |
| **写操作幂等** | 常规所有者写请求携带 `Idempotency-Key`（8–128 位）；同方法、路径与请求体重试返回原响应并附 `Idempotent-Replayed: true`，参数不同或仍在执行返回 `409`。[幂等实现](../backend/src/platform/http.ts) |
| **乐观锁并发控制** | 并发敏感资源（个人提醒、日记、收藏同步范围、AI 提案确认）携带 `If-Match: "n"`（草稿在请求体带 `baseVersion`）；版本过期返回 `412` 并在 `error.details.current` 附当前服务端快照。[冲突样例](samples/15-assignment-personal-conflict.json) |
| **标准错误与动作指引** | 错误体包含 `code`、`message`、`retryable`、`nextAction`（如 `reconcile` 核对原消息、`open_connection` 跳连接页）与 `requestId`。[错误定义](../backend/src/platform/errors.ts) |
| **数据溯源（Provenance）** | 业务记录附带 `provenance.{sourceName, syncedAt, freshness: live｜cached｜snapshot｜manual, demo}`，供前端 `SourceLine` 浮层统一渲染 |
| **SSE 实时事件流** | `GET /v1/stream` 支持 `Last-Event-ID` 或 `?since=<seq>` 断点续传，推送 `message.status`、`draft.updated`、`assignment.updated`、`sync.completed` 等增量通知。[事件流](../backend/src/modules/system/routes.ts) |
| **整数分金额** | 账本、订阅与预算金额一律使用整数**分**（`amountCents`），禁止浮点数金额计算 |
| **三类鉴权边界** | 所有者使用同源 HttpOnly Cookie + TOTP（[认证路由](../backend/src/modules/auth/routes.ts)）；设备上报使用单向只写 `Authorization: Bearer shi_…`（限 `homelab` / `health` / `footprints` / `locations`）；广州边缘节点使用专用 `she_…` 令牌 |

---

## 3. 页面与核心接口映射

| 页面 / 领域 | 核心路由 | 代表样例 |
| --- | --- | --- |
| **01 今天** | `GET /v1/today`（`next`、`timeline`、`overdue`、`replies`、`renewals`、`tasks`） | `01-today-default`、`01-today-after-1350` |
| **02 收件箱 & 04/05 待办** | `GET /v1/inbox`、`POST /v1/inbox/:id/snooze｜done`；`GET/POST /v1/tasks`、`GET/PATCH/DELETE /v1/tasks/:id`、`POST /v1/tasks/from-source` | `02-inbox*`、`04-tasks`、`07-message-to-task-created` |
| **03 / 49 全局搜索** | `GET /v1/search?q=&types=assignment,course,email,message,task` | `03-search`、`49-search-empty` |
| **06–08 消息、媒体与未读边界** | `GET /v1/conversations`；`GET /v1/conversations/:id`（支持 `beforeMessageId`、`fromMessageId`、`afterMessageId` 双向游标、`unreadBoundary` 回到首条未读、`parts` 图文与 `feishuAttachments`）；`POST /v1/chat/activity`（视口内 `visibleMessageIds` 优先加载）；`PUT …/draft`、`POST …/read`、`POST …/messages`；`POST /v1/messages/:id/reconcile｜retry` | `06-*`、`07-qq-open-latest`、`07-qq-from-unread`、`07-qq-image-and-avatar`、`08-*` |
| **09 / 10 邮箱** | `GET /v1/mail/setup`、`POST /v1/mail/oauth/google/start`、`POST /v1/mail/accounts/imap`、`POST /v1/mail/accounts/:id/disconnect`；`GET /v1/mail`、`GET /v1/mail/:id`、`GET /v1/mail/:id/body`、`POST /v1/mail/:id/read` | `09-mail`、`10-mail-*`、`46-mail-*` |
| **11–12 日程（原课表）** | `GET /v1/calendar?view=day｜3day｜week｜month&date=`（课程、我的日程、畅课作业与有时间的待办，重复规则在服务端按北京时间展开，`items[].urgent` 只标今天最近的一个截止）；`GET/POST /v1/calendar/categories`、`PATCH/DELETE …/:id`（删除后日程归入「其他」）；`POST /v1/calendar/events`、`GET/PATCH/DELETE /v1/calendar/events/:id`（重复日程按 `scope=this｜following｜all` 与 `occurrence` 修改或删除，`If-Match = version`）、`POST …/:id/restore`（撤销删除） | `50-calendar-week`、`50-calendar-month`、`50-calendar-event-this` |
| **11–17 深大校园** | `GET/PUT /v1/campus/term`、`GET /v1/campus/timetable`、`GET /v1/campus/courses/:id`（`PUT …/personal`）、`GET /v1/campus/assignments`（`PUT …/:id/personal`）、`GET /v1/campus/sources`、`POST /v1/campus/timetable-imports`（预览/确认/放弃） | `11-timetable-week`、`14-*`、`15-*`、`17-*` |
| **18–23 收藏库与私有自动同步** | `GET/POST /v1/collections`（摘要以 `durationSec` 和 `durationLabel` 返回同源视频时长）、`GET /v1/collections/overview`（知识星图共现与 52 周统计）、`POST /v1/collections/preview`、`PUT …/:id/reading-position`；私有入口 `/v1/collections/saved-accounts`（YouTube / X / 知乎授权、范围 `If-Match` 选择与断开，公网返回 `404`） | `18-overview`、`19-*`、`21-*`、`23-link-only`、`46-saved-accounts*` |
| **24 / 25 作品集** | `GET/POST /v1/portfolio`、`PUT /v1/portfolio/order`、`POST /v1/portfolio/github/connect`、`GET /v1/portfolio/github`、`POST /v1/portfolio/from-repo` | `24-*`、`25-*` |
| **26–29 日记、足迹与健康** | `GET/POST/PATCH/DELETE /v1/life/journal*`、`GET/POST/DELETE /v1/life/footprints`、`GET /v1/life/footprints/{day,atlas,recap}`、`GET/POST/PATCH /v1/life/footprints/trips*`、`GET/POST/PATCH/DELETE /v1/life/footprints/places*`、`POST /v1/life/footprints/celebrations/ack`、`GET /v1/life/places/search`、`GET/PUT /v1/life/health*`。坐标一律 `[lng, lat]`（WGS-84）；路线点为 `[minuteOfDay, lng, lat]` | `26-*`、`28-footprints*`、`29-health` |
| **30–35 账本、0 分导入与订阅** | `GET/POST/PUT/DELETE /v1/ledger/transactions*`、`POST /v1/ledger/imports`（单文件 ≤ 10 MiB，201 预览、413 超限、422 不可读），逐份 `/confirm`（差 1 分或 1 笔返回 `422 BILL_RECONCILIATION_MISMATCH`）及 `/discard`、`GET /v1/ledger/summary`（本月及上月 `daily[].expenseLabel`）、`GET /v1/ledger/trend`；`GET/POST/PUT/DELETE /v1/subscriptions*`（续费日差使用的北京时间日期 `today`、月均金额标签 `monthlyEquivalentLabel`、进行中月均合计占比 `monthlyShare`）、`GET /v1/subscriptions/charges`（`items[].daysUntil`、`days[].label`、`previousPeriod` 合计与带符号差额；整月比较上个自然月，其余比较紧邻前一等长区间。免费续费计 0 分；待汇率折算的续费保留原币标签并计入笔数，人民币合计和差额只含已知金额）、`/v1/subscriptions/calends/*` | `30-*`、`31-finance`、`31-trend`、`34-charges`、`35-*` |
| **36–43 Homelab、上报与推送** | `GET /v1/homelab/devices｜apps｜network｜tailnet｜events`、`POST /v1/homelab/events/:id/resolve`；私有上报 `/v1/ingest/*`；故障推送 `/v1/ops/push/config｜subscription` | `36-*`–`42-*`、`ingest-*` |
| **45 / 46 设置与边缘桥接** | `GET/PATCH /v1/settings`、`GET /v1/connections`；广州边缘桥接 `/v1/bridge/edges*`、`/v1/bridge/commands*`、`/v1/bridge/inbound`（支持 `recallOf` 撤回与 `qqAccountRole: "main_read_only"` 禁发守卫）、`/v1/bridge/qq/recovery*` | `45-settings`、`46-edge-*`、`46-qq-main-create` |

---

## 4. AI 能力契约（停靠式分级助手 + P6 内联建议）

### 4.1 停靠式工作台 AI 助手（`⌘J`，`/v1/ai/assistant/*`）

| 操作 | 路由 | 权限与安全语义 |
| --- | --- | --- |
| 偏好、密钥与预算 | `GET / PUT /v1/ai/assistant/prefs` | 加密存储个人 API Key（永不明文回显），配置模型、L1 模块白名单与月度预算 |
| 单轮推理与工具调用 | `POST /v1/ai/assistant/turn` | L0 查询返回 `citations`，L1/L2 返回待确认差异，L3 由后端阻断 |
| 单轮流式回复 | `POST /v1/ai/assistant/turn/stream` | 同请求体与 `Idempotency-Key`。SSE `progress` 报告查询进度，`delta` 追加临时正文，`final` 返回与 JSON 端点相同的完整回执。流建立后失败用 `error`，中断后沿原键重试 |
| 提案提交与取消 | `POST /v1/ai/assistant/proposals/:id/commit｜cancel` | 提交校验目标记录快照版本（冲突返回 `412`），成功后落盘审计日志 |
| 审计与一键撤销 | `GET /v1/ai/assistant/audit` · `POST /v1/ai/assistant/actions/:id/undo` | 恢复 `before_json` 快照或移除新建记录 |

### 4.2 P6 内联建议（`/v1/ai/*`）

涵盖回复草稿（`reply-suggestions`）、收件箱分拣（`inbox-triage`）、待办预填（`task-suggestions`）与文章要点（`article-summaries`）。默认关闭；当未配置、超时或受限时统一返回 HTTP `200` + `status: "unavailable"`，绝不阻断手动操作路径；真实邮箱与私有聊天记录严格排除在外部模型输入之外（见 [chat-privacy.test.ts](../backend/test/chat-privacy.test.ts)）。

---

### 4.3 HouseBot 后台委托与夜间整理

- `/v1/assistant/tasks` 支持为原待办指定监听实体、超时时刻与超时动作。条件命中后，回复分析或跟进稿可在原待办查看。来自他人的新要求须预览确认，外部账号只有读取权限。
- `/v1/assistant/day-settings` 返回北京时间的整理与免打扰设置。保存时可携带 `If-Match` 防止设备间覆盖。默认每天 04:00 整理，23:00 至次日 07:30 的普通通知合并送达。
- `/v1/assistant/memory` 展示可复核来源的习惯、资料关联和修订经验。删除一条记忆会同时停止使用对应证据组合。
- `/v1/assistant/morning-report` 默认汇总最近一个夜间，可用 `window=24h` 读取滑动窗口。休眠表示后台模型没有已记录用量的时段，已知活动和用量不明的区间分别去重扣除。费用汇总已结算的后台请求，按整分显示，未结算笔数单列。主动对话计入所有者的月度模型额度。

## 5. 消息发送状态机前端约束

1. 单次逻辑发送绑定固定 `clientMessageId`（[MessagingDraft.ts](../frontend/src/live/MessagingDraft.ts)），连点与刷新恢复复用同一编号。
2. 状态流转：`sending` $\rightarrow$ `sent` / `pending_confirmation`（仅展示 `canReconcile` 核对入口，**严禁重发**） / `failed`（允许沿原 ID 调 `POST /v1/messages/:id/retry`）。
3. 平台回执仅清理**发送当时版本号**对应的草稿；待确认期间新编辑的草稿 B 绝不被 A 的迟到回执覆盖。
4. 中文输入法组字期间（`compositionstart` $\sim$ `compositionend`）回车绝不触发发送。
