# Stone House V1 API 契约

桌面和 iPhone 共用同源 `/v1`。前后端 V1、Claude 风格前端视觉重构与多项来源适配器已实现。下列接口说明核对至 **2026-11-24**，文件中的 P0–P6 对应早期开发阶段。真实账号、已购广州节点与新加坡主服务的验收记录见[开发现状](../docs/project-context.md)。

11 月 24 日 18:12，收藏账号管理已部署至新加坡私有入口，匿名访问返回 401，公网访问返回 404。晚间已部署 QQ 图文、头像、单图重试、广州媒体补读与飞书附件接口。[正式发布回执](../docs/project-context.md#11-月-24-日图文与品牌联合发布)

修改路由后在 `backend/` 运行 `npm run contracts` 可重新生成 OpenAPI、TypeScript 和常规样例。国内节点样例及本 README 单独维护。审查时可用 `CONTRACTS_OUT_DIR="$(mktemp -d)" npm run contracts` 隔离输出，比对操作、字段、状态码和业务值。示例内的记录 ID、请求 ID、系统时间和脚本模型耗时随导出变化。[生成入口](../backend/scripts/export-contracts.ts)

| 文件 | 用途 |
| --- | --- |
| [openapi.json](openapi.json) | OpenAPI 3.1，含开发路由。2026-11-24 核对涵盖 **158 个路径、187 个 HTTP 操作**（生产隐藏开发路由后为 **149 个路径、177 个操作**，另有 3 个私有运维接口）。具体环境可用性还取决于启动入口、卷和权限 |
| [api-types.ts](api-types.ts) | 由 OpenAPI 生成。前端通过 `paths` 读取请求与响应类型。[前端 API 客户端](../frontend/src/live/api.tsx) |
| [samples/](samples/) | 共 102 份，含生成脚本导出的 88 份及 14 份节点与媒体样例。涵盖成功、只读、部分同步、待确认、冲突和错误。邮箱使用合成账号与替代服务商，节点示例展示模拟请求和回执。密钥使用占位符。[邮箱样例入口](../backend/scripts/export-mail-samples.ts) · [节点测试](../backend/test/bridge.test.ts) |

## 消息媒体兼容性

QQ 会话详情按 `(sentAt,id)` 排列。首屏可以取最近 30 条，`beforeMessageId` 向前翻页，`fromMessageId` 从指定消息开始向后读，`afterMessageId` 从下一条接读。每页的 `olderCursor` 和 `newerCursor` 分别对应两端，空值表示该方向已经读完。[首屏样例](samples/07-qq-open-latest.json)

打开 QQ 会话时，保留响应的 `unreadBoundary`，用 `readThroughMessageId` 调用 `POST …/read {throughMessageId}`。回到未读时传 `fromMessageId=firstMessageId` 和 `unreadThroughMessageId=throughMessageId`。若边界中另有 `firstArrivalMessageId`，将它传给 `unreadFirstArrivalMessageId`。返回的 `resolvedUnreadMessageId` 指向仍可见的第一条原未读；整个区间已撤回时返回空页。并发入站保留实际未读计数，旧客户端仍可不传请求体确认整段。旧库仅有汇总数且缺少定位事实时返回 `unreadBoundary: null`。新增的消息标记表与索引同库存放，现有消息和会话表保持原列布局。[范围已读样例](samples/07-qq-read-through.json) · [回到未读样例](samples/07-qq-from-unread.json)

QQ 消息保留原 `text`，新版可读按顺序排列的可选 `parts` 和头像字段。图片状态为 `pending`、`ready` 或 `unavailable`。已就绪图片可带像素尺寸 `width` 和 `height`。有会话身份时，`POST /v1/chat/activity` 可随当前 `conversationId` 上报最多 30 个 `visibleMessageIds`。可用时前端从同源地址读缩略图和大图；其他渠道和旧消息可继续按原字段展示。独立聊天库按需建媒体表。飞书消息可选 `feishuAttachments`，只在获准群的附件上返回下载入口。[图文与头像样例](samples/07-qq-image-and-avatar.json) · [逐项接口](../docs/api-integrations/http-api.md)

## 1. 启动与联调

### 11 月 24 日新增官方收藏来源（5 条路径、6 个操作）

所有操作均在私有工作台的本人浏览器会话中使用，公网域名返回 404。以 `/v1/collections/saved-accounts` 为前缀，`GET` 列出 YouTube、X、知乎的配置及账号状态。未配置时 `configured: false`、`account: null`。未登录私有入口返回 401，并在 `nextAction` 中给出登录地址。[已登录样例](samples/46-saved-accounts.json) · [未登录样例](samples/46-saved-accounts-unauthenticated.json)

- `POST /{provider}/authorize` 对 YouTube、X 返回授权地址。`GET /{provider}/callback` 核验同一会话的一次性授权状态，以 303 返回连接设置。知乎使用已导入的个人 Access Secret，直接返回 `connected: true`。X、知乎均需在请求体显式传入 `acceptCharges: true`。
- `GET /{provider}/targets` 返回可选范围和 `revision`。`PUT /{provider}/targets` 提交 `targetIds` 数组。保存选择后，后台调度同步选中范围。`DELETE /{provider}` 断开来源，返回 `remoteRevoked` 与平台授权管理地址。两项更改均需传入含双引号的版本头，例如 `If-Match: "1"`，陈旧版本返回 412。[HTTP 逐项索引](../docs/api-integrations/http-api.md) · [私有配置与回调](../docs/saved-clients.md)

SQLite 迁移新增授权、同步范围、来源条目关联及分页进度等独立表。旧库升级后各来源默认关闭，原有手动收藏可继续读取与编辑。[迁移与来源记录](../backend/src/modules/collections/saved-store.ts) · [私有会话与路由](../backend/src/modules/collections/saved-accounts.ts)

### 11 月 22–23 日新增接口（+10 路径 / +11 操作）

| 操作 | 输入、结果与失败情形 |
| --- | --- |
| Calends 订阅只读同步（4 操作） | `GET /v1/subscriptions/calends` 读取连接状态与同步计数；`POST /v1/subscriptions/calends/connect` 提交地址（新加坡同机默认 `http://127.0.0.1:8787`）与无状态只读 MCP 令牌验证并建连；`POST /v1/subscriptions/calends/sync` 手动触发同步（仅写 `source='calends'` 只读条目，不覆盖个人续费提醒）；`POST /v1/subscriptions/calends/disconnect` 断开并清除凭据。[Calends 同步实现](../backend/src/modules/ledger/calends.ts) |
| 工作台分级 AI 助手（7 操作） | `GET /v1/ai/assistant/prefs`、`PUT /v1/ai/assistant/prefs` 读写 DeepSeek V4.1 Flash / Anthropic 引擎偏好、加密保存的个人 API Key（永不明文回显）、L1 模块自动执行白名单与月度预算；`POST /v1/ai/assistant/turn` 执行单轮对话（L0 自动读查询 + 引用、L1/L2 生成差异预览卡、L3 后端硬阻断）；`POST /v1/ai/assistant/proposals/:id/commit`（乐观锁，冲突 412）与 `…/cancel` 确认或取消提案；`POST /v1/ai/assistant/actions/:id/undo` 一键回滚已执行写入；`GET /v1/ai/assistant/audit` 查看可撤销审计列表。[AI 助手实现](../backend/src/modules/ai/assistant.ts) |
| 微信节点入站撤回 | `POST /v1/bridge/inbound` 条目新增可选字段 `recallOf`（被撤回消息的 64 位平台消息 ID 字符串），工作台将原消息替换为「某某撤回了一条消息」并移出搜索索引，不新建气泡。[微信节点手册](../docs/wechat-edge.md) |

### 11 月 21 日新增接口

| 操作 | 输入、结果与失败情形 |
| --- | --- |
| 读取本机通知设置 | 本人通过域名双重验证后调用 `GET /v1/ops/push/config`。已配置的响应包含 `enabled: true` 和 VAPID 公钥。暂停时返回 `{"enabled":false,"publicKey":null}`，匿名返回 401。 |
| 登记与撤销 iPhone | `PUT /v1/ops/push/subscription` 接收浏览器提供的 Apple HTTPS `endpoint` 和 `keys.{p256dh,auth}`，返回 `{"registered":true}`。`DELETE` 同一路径传入 `{"endpoint":"…"}`，返回 `{"registered":false}`。写请求带 Idempotency-Key。迟到的登记遇到已撤销或过期的端点会返回 410，重新开启须创建新订阅。 |
| QQ 大号独立只读 | 创建大号节点时只传 QQ 渠道，并传 `qqAccountRole: "main_read_only"`。节点在 `/v1/bridge/qq/recovery` 和 `/v1/bridge/inbound` 显式传同一角色，核对平台身份后上报；小号兼容原协议。大号开启本人发送返回 403。绑定、游标、凭据与权限按连接隔离，角色保存在原连接 JSON 中，无需迁移。多 QQ 账号时消息列表可返回所属账号的 `connectionLabel`，旧客户端可忽略该字段。[大号创建样例](samples/46-qq-main-create.json) · [接收器实测](../docs/qq-chat-read.md) |
| iPhone 健康和足迹 | 两个上报请求的 `date` 都是有效日历日期（`format: date`）；健康仅传日期时 `accepted` 为 0，部分指标保留原有的其他值。足迹日期无效返回 400 后仍可用同一外部 ID 正常重报。已存记录无需迁移。[健康](../docs/apple-health.md) · [足迹](../docs/ios-footprints.md) |
| QQ 小号断线补读 | 原节点凭证调用 `POST /v1/bridge/qq/recovery`，传入已核对的 `accountId` 和缺口类别 `gap`。首次可返回 `{"scopes":[],"truncated":false}`，其他账号返回 409。对已绑定连接，`POST /v1/bridge/inbound` 缺少 `qqAccountId` 时整批返回 409，接收器保留队列。带声明的批次可从 `rejected` 核对逐条拒绝原因。 |
| 验证广州接收器 | `POST /v1/bridge/qq/recovery/verify` 需要原节点凭证和 `accountId`。已有匹配绑定返回 `{"verified":true}`，账号不匹配或尚未绑定返回 409，渠道停用返回 403。核验不写游标。 |
| 查看 QQ 历史范围 | `GET /v1/conversations` 的 QQ 来源可带 `historyNote`，说明中断和可核对的范围。「消息」中的来源入口定位对应连接。 |

登记、撤销、过期及离线恢复的完整脱敏请求与响应断言见[通知测试](../backend/test/ops-push.test.ts)和[节点测试](../backend/test/bridge.test.ts)。

从项目根目录运行 `npm --prefix frontend run dev`，打开终端给出的地址（默认端口 5173），点击「进入模拟工作台」。Vite 在同一 HTTP 服务挂载 Fastify，Cookie、SSE 和后台任务都连接 `backend/data/integration/workbench.db`。首次启动装入样例，之后保留已有数据。该入口关闭免登录和整库重置。修改后端代码后重启 Vite。[Vite 配置](../frontend/vite.config.ts) · [工作台初始化](../backend/scripts/local-workbench.ts)

如要单独调试后端，可用独立开发库启动 8787。下面的重置命令仅用于可丢弃的演示库。

```bash
cd backend
npm ci
npm run dev                      # http://127.0.0.1:8787 ，代码改动自动重启
curl -X POST http://127.0.0.1:8787/v1/dev/scenarios/demo-1119/reset   # 载入隔离样例（会清空本地库）
```

- **业务时钟**：`.env.local` 里设 `DEMO_CLOCK=2026-11-19T13:40:00+08:00`，或者调用 `PUT /v1/dev/clock {"at": "..."}`，可以把「现在」固定在演示时刻；传 `{"at": null}` 恢复真实时间。重置样例后，时钟会自动固定在 13:40。
- **独立开发 API** 默认开启 `DEV_AUTO_LOGIN`，装入样例后无凭据请求使用该库的首个 owner。个人工作台要求实际登录。Mac 邮箱使用 5174，新加坡工作台的 SSH 隧道入口是 5175。真实来源的准备状态分别从 `GET /v1/mail/setup`、`GET /v1/chat/setup` 读取。[Mac 入口](../docs/personal-mail.md) · [新加坡入口](../docs/cloud-mail.md)
- 配置变量见 `backend/src/config.ts` 与 `backend/.env.example`：`NODE_ENV`、`HOST`、`PORT`、`DATABASE_PATH`、`LOG_LEVEL`、`DEMO_CLOCK`、`DEV_AUTO_LOGIN`、`CREDENTIALS_KEY`（生产必填）、`JOB_POLL_MS`、`FETCH_ALLOW_FAKE_IP`、`AI_PROVIDER`（`none` / `anthropic` / `deepseek`）、`AI_MODEL`、`AI_EFFORT`、`AI_TIMEOUT_MS`、`DEEPSEEK_API_KEY`、`DEEPSEEK_BASE_URL`（Anthropic 密钥由 SDK 从 `ANTHROPIC_API_KEY` 读取；所有者亦可通过 `/v1/ai/assistant/prefs` 加密保存个人 DeepSeek Key）。
- **本机代理注意**：如果 Mac 上的代理软件开了 Fake-IP 模式（所有域名都解析成 `198.18.x.x`），收藏抓取正文会被安全防护拦截。开发时在 `.env.local` 里设置 `FETCH_ALLOW_FAKE_IP=true`；生产环境会拒绝这个设置。

### 演示操作（仅开发环境的 `/v1/dev/*`）

| 目的 | 请求 |
| --- | --- |
| 老师把实验三从 23:59 改到 13:50（走正常同步） | `PATCH /v1/dev/mock/changke/assignments/lms-a-db-lab3` `{"deadlineAt":"2026-11-19T13:50:00+08:00"}` |
| 恢复 23:59 | 同上，`deadlineAt` 改为 `2026-11-19T23:59:00+08:00` |
| 畅课单门课失败 / 授权过期 | `PUT /v1/dev/mock/changke/config` `{"failScopes":["lms-ml"],"failMode":"auth"}` / `{"authExpired":true}` |
| 给下一次发送注入故障 | `PUT /v1/dev/mock/chat/conn_feishu/faults` `{"faults":["timeout"]}`，可选 `reject` `timeout` `receipt_lost` `lookup_unavailable` `auth_revoked` |
| 对方发来一条消息 | `POST /v1/dev/mock/chat/conn_wechat/incoming` `{"conversationId":"conv_mom","authorName":"妈妈","text":"…"}` |
| 查看 GitHub 候选仓库 | `POST /v1/portfolio/github/connect` 提交样例用户名，再读 `GET /v1/portfolio/github`。测试通过模拟适配器的配置构造仓库变更。[适配器测试](../backend/test/collections.test.ts) |
| 查看平台实际收到几条 | `GET /v1/dev/mock/chat/conn_feishu/deliveries` |
| 立刻执行后台任务 | `POST /v1/dev/jobs/drain` |
| 17 页用的课表文件 | `GET /v1/dev/fixtures/autumn-2026.ics` |

## 2. 全局约定

| 主题 | 约定 |
| --- | --- |
| 时间 | 面向用户的业务时刻和标签按北京时间展示。带日期的业务时刻使用 `+08:00`，账期和学期起始日有单独的日期字段。节点轮询的 `serverTime` 为 UTC。两端复用服务端的 `label`、`shortLabel`、`mobileSubtitle` 等。截止精度为 `datetime｜date｜none`，`none` 对应「未设截止」 |
| 写操作 | 常规 owner 写入带 `Idempotency-Key`（8–128 位，`[A-Za-z0-9_.:-]`）。同一动作重试复用 key。在同一作用域内，方法、路径、请求体一致时重放原响应并返回 `Idempotent-Replayed: true`，请求不同或首个请求仍在执行时返回 409。登录、退出、授权挑战、开发控制和使用专用令牌的上报/节点操作等有单独处理。一次性令牌的重放只返回元数据。[幂等中间件](../backend/src/platform/http.ts) |
| 并发编辑 | 按各资源的 `version` 或子记录的 `version` 提交 `If-Match: "n"`，避免覆盖其他设备的修改。会话草稿在请求体中提交 `baseVersion`。过期版本返回 412，可从 `error.details.current` 读取当前值。[个人提醒冲突](samples/15-assignment-personal-conflict.json) |
| 错误 | `error` 包含 `code`、`message`、`retryable`、`nextAction`、`requestId`，可附 `details`。按钮根据 `nextAction.kind` 和可选 `href` 决定，如 `reconcile` 为核对原消息，`open_connection` 返回连接页，`none` 表示没有建议操作。[错误定义](../backend/src/platform/errors.ts) |
| 溯源 | 业务记录带 `provenance`，字段包括 `sourceName`、`syncedAt`、`freshness: live｜cached｜snapshot｜manual`、`demo`。`cached` 表示这次同步失败、页面显示的是缓存；`demo: true` 表示数据来自模拟来源，界面上要能辨认出来 |
| 诊断 | 每个响应都有 `x-request-id`。前端可以自带一个，便于和后端日志对齐。日志里不记录令牌、Cookie、邮件正文和私聊内容 |
| 实时 | `GET /v1/stream` 按本人事件序号推送。首次无游标从当前末尾开始，续传传 `Last-Event-ID` 或 `?since=<seq>`。服务端每批最多读 500 条并继续追至最新。收到 `message.status`、`draft.updated`、`assignment.updated`、`sync.completed` 等事件后重新拉取相关资源。[事件流](../backend/src/modules/system/routes.ts) |
| 金额 | 一律用整数**分**（`amountCents`）。展示用 `amountLabel`（`−18.00`，减号是 U+2212）、`label`（`¥142.00`）。月份按北京时间划分，例如 12 月 1 日 00:30 的账单属于 12 月 |
| 上报令牌 | Homelab Agent、iOS 快捷指令使用 `POST /v1/ingest-tokens` 创建的令牌，权限范围限定为 `homelab`、`health`、`footprints`。首次 201 返回密钥，同一创建动作重试返回 200 及原 ID 与权限范围。**令牌只能写入、不能读取**，用法是 `Authorization: Bearer shi_…` |
| 身份 | `POST /v1/auth/login` 接收 `password`、`deviceName`，启用手机验证器时还需六位 `otp`。浏览器使用 HttpOnly Cookie（独立 API 为 `sh_session`，个人工作台为 `sh_mail_session`）。`mode:"token"` 可签发所有者设备 Bearer，`GET /v1/auth/devices` 可查看已登录设备。健康、足迹与监控上报使用上行专用令牌。[认证路由](../backend/src/modules/auth/routes.ts) |

## 3. 页面与接口对照

09、10 和 46 的真实邮箱使用个人工作台的同源 Cookie。通过 `GET /v1/mail/setup` 读取当前环境的接入状态。Gmail 的 `POST /v1/mail/oauth/google/start` 返回当前浏览器专用的授权地址，Google 回调后以 HTTP 303 返回连接管理。QQ 邮箱、网易 163、深大学生邮箱分别以 `qqmail`、`netease`、`szu_exmail` 调用 `POST /v1/mail/accounts/imap` 验证客户端专用密码或授权码。断开账号时，`POST /v1/mail/accounts/:id/disconnect` 返回工作台状态、服务商撤销结果及管理入口。[首次配置](samples/46-mail-personal-setup.json) · [连接成功](samples/46-mail-connected.json) · [断开后的授权管理](samples/46-mail-disconnected.json)

`GET /v1/mail/:id` 读取工作台中的记录，`bodyState` 为 `unopened`、`cached` 或 `removed`。真实账号同步近 30 天收件箱，用户主动阅读时调用 `GET /v1/mail/:id/body`。详情的 `mailboxUrl` 指向账号所属邮箱，`provenance.sourceUrl` 专用于可核实的逐封原文地址。回复从邮箱服务商页面完成。[尚未打开](samples/10-mail-unopened.json) · [读取成功](samples/10-mail-body-cached.json) · [上游暂不可用](samples/10-mail-body-unavailable.json)

飞书接入从 `GET /v1/chat/setup` 核对 `storageReady`、`appConfigured` 和各账号的 `directRead`、`groupRead`、`sendAsSelf`、`missingScopes`。本人确认组织允许在新加坡处理后，以同一浏览器会话调用 `POST /v1/chat/oauth/feishu/start`。传入 `readOnly: true` 时只申请应用已配置的读取相关权限并排除本人发送；应用缺少可读单聊或群聊的权限组合时返回 `409 FEISHU_READ_SCOPE_UNAVAILABLE`。如需开通本人发送，可用同一 `connectionId` 重新授权，省略 `readOnly` 或传入 `false` 以申请应用配置的完整范围。回调返回连接管理。消息页可见时以 `POST /v1/chat/activity` 合并后台同步请求。工作台的「允许回复」还受平台授予范围约束。断开使用 `POST /v1/chat/accounts/:id/disconnect`。[准备状态](samples/46-feishu-setup.json) · [调度请求](samples/06-chat-activity.json) · [飞书操作与验收](../docs/feishu-chat.md)

| 页面 | 接口 | 样例 |
| --- | --- | --- |
| 01 今天 | `GET /v1/today` → `next`（iPhone 首卡）、`timeline`、`overdue`、`replies`、`tasks.open/completed` | `01-today-default`、`01-today-after-1350` |
| 03 / 49 搜索 | `GET /v1/search?q=&types=assignment,course,email,message,task` | `03-search`、`49-search-empty` |
| 17 首次设置学期 | `GET /v1/campus/term` 读取学期，空账号返回 `{term:null}`。`PUT /v1/campus/term` 提交 `name`、`week1Monday` 与 `weeksCount`，可选 `weekStartsOn` 为 `monday` 或 `sunday`。重复提交相同设置返回当前学期，冲突返回 409 | `17-current-term` |
| 11 / 12 课表 | `GET /v1/campus/timetable?date=YYYY-MM-DD`；日视图取 `days[]` 中对应的一天 | `11-timetable-week` |
| 13 课程 | `GET /v1/campus/courses/:id`、`PUT …/personal {reminderMinutes}` | `13-course-detail` |
| 14 作业总览 | `GET /v1/campus/assignments?status=pending｜submitted｜unknown｜no_deadline&courseId=`，覆盖范围见 `source.coverage` | `14-assignments-partial-sync` |
| 15 作业详情 | `GET /v1/campus/assignments/:id`、`PUT …/personal {handled, reminderOffsetMinutes}` | `15-assignment-*` |
| 16 校园来源 | `GET /v1/campus/sources`、`POST /v1/connections/:id/reauthorize`、`POST /v1/connections/:id/sync` | `16-campus-sources` |
| 17 导入 | `POST /v1/campus/timetable-imports {fileName, content}` 预览 → `POST …/:id/confirm` 确认 / `…/discard` 放弃 | `17-import-*` |
| 02 收件箱 | `GET /v1/inbox?status=`、`POST /v1/inbox/:id/snooze`、`…/done`；转待办见下一行 | `02-inbox*` |
| 04 / 05 待办 | `GET /v1/tasks`、`GET/PATCH/DELETE /v1/tasks/:id`、`POST /v1/tasks`、`POST /v1/tasks/from-source {source:{type,id}}` | `04-tasks`、`07-message-to-task-created` |
| 06 消息 | `GET /v1/conversations?filter=attention｜all｜unread｜mentions｜direct｜group` | `06-conversations` |
| 07 会话 | `GET /v1/conversations/:id` 支持 `beforeMessageId` 分页及 `highlightMessage` 原文定位。保存草稿用 `PUT …/draft {text, baseVersion, replyToMessageId?}`，标记已读和发送分别用 `POST …/read`、`POST …/messages` | `07-*` |
| 08 待确认 | 有服务端消息 ID 时用 `GET /v1/messages/:id`，只有发送编号时用 `GET /v1/conversations/:id/messages/:clientMessageId`。核对和重试分别用 `POST /v1/messages/:id/reconcile`、`…/retry` | `08-*` |
| 09 / 10 邮箱 | `GET /v1/mail?account=`、`GET /v1/mail/:id`、`GET /v1/mail/:id/body`、`POST /v1/mail/:id/read` | `09-mail`、`10-mail-*` |
| 46 连接 | `GET /v1/connections`、`PUT /v1/connections/:id/permissions {canSendAsSelf}` | `46-*` |
| 18 收藏库 | `GET /v1/collections?categories=技术,AI&format=&platform=`（多个分类取交集；同时返回 facets）；`GET /v1/collections/overview`（概览：主题两两共现、阅读状态分组与剩余时长、逐条 `states`、接着读（按最近阅读，最多 6 条）、近 52 周按周收藏数（北京时间周一起，按形式分）、来源与形式计数。阅读状态唯一规则：读到 95% 为读完；无法读取正文的非视频链接计为「仅链接」） | `18-*`（含 `18-overview`） |
| 19 添加/编辑 | `POST /v1/collections/preview {url}` → `POST /v1/collections`（201 新建 / 200 已收藏过）、`PATCH /v1/collections/:id` | `19-*` |
| 20 分类 | `GET/POST /v1/collections/categories`、`PATCH/DELETE /v1/collections/categories/:id` | `20-categories` |
| 21 阅读器 | `GET /v1/collections/:id`（`blocks` 为正文块）、`PUT …/reading-position {blockIndex, blockOffset, progress}` | `21-*` |
| 22 视频 / 23 受限 | 同上；`href` 字段已经区分出该进哪个页面；`POST …/extract` 重新读取 | `22-video`、`23-link-only` |
| 24 / 25 作品集 | `GET /v1/portfolio?view=edit｜preview`、`POST /v1/portfolio {name, link?}`、`GET/PATCH/DELETE /v1/portfolio/:id`、`POST …/:id/move`、`PUT /v1/portfolio/order` | `24-*`、`25-*` |
| GitHub 作品 | `POST /v1/portfolio/github/connect {username}`、`GET /v1/portfolio/github`（主页 + 候选仓库）、`POST /v1/portfolio/from-repo {repoId}` | `24-github-*` |
| 26 / 27 日记 | `GET/POST /v1/life/journal`、`GET/PATCH/DELETE /v1/life/journal/:id`（自动保存带 If-Match；`status:"final"` 表示完成） | `26-*`、`27-*` |
| 28 足迹 | `GET/POST /v1/life/footprints`、`DELETE …/:id`；快捷指令用 `POST /v1/ingest/footprints` | `28-footprints` |
| 29 健康 | `GET /v1/life/health?date=`、`PUT /v1/life/health/:date`；快捷指令用 `POST /v1/ingest/health` | `29-health` |
| 30 / 32 / 33 账单 | `GET /v1/ledger/transactions?month=YYYY-MM`、`GET/PUT/DELETE …/:id`、`POST /v1/ledger/transactions`、`GET /v1/ledger/categories` | `30-ledger` |
| 账单导入 | `POST /v1/ledger/imports {fileName, contentBase64}` 预览。官方汇总有差额时 `…/:id/confirm` 返回 422 `BILL_RECONCILIATION_MISMATCH`，可用 `…/:id/discard` 放弃。核对一致后按来源与交易单号去重 | [普通预览](samples/30-import-preview.json) · [差 1 分预览](samples/30-import-mismatch-preview.json) · [确认被拒](samples/30-import-mismatch-confirm.json) |
| 31 概览 | `GET /v1/ledger/summary?month=`（各分类之和恒等于总额；另含 `asOf`、逐日 `daily`（当日支出与累计）与 `previousMonth`（上月支出、带符号差额 `delta`、上月逐日累计））；`GET /v1/ledger/trend?months=1..24&to=YYYY-MM`（连续 N 个月的支出 / 收入 / 笔数与分类，北京时间切月） | `31-finance`、`31-trend` |
| 34 / 35 订阅 | `GET/POST /v1/subscriptions`、`GET/PUT/DELETE …/:id`、`PUT …/:id/reminder {offsetDays}`（只更新提醒记录）；`GET /v1/subscriptions/charges?from&to`（续费日程，最长 400 天，默认本月：进行中订阅在区间内的续费日，过去日期按周期推算并标 `estimated`，非标准周期只给记录的下次续费日；附合计、`past` / `upcoming`、逐日累计与按月合计。Stone House 不扣款）；Calends 同步使用 `GET /v1/subscriptions/calends`、`POST …/connect`、`…/sync`、`…/disconnect` | `34-*`（含 `34-charges`）、`35-*` |
| 01 今天 · 续费 | `GET /v1/today` 新增 `renewals`：提醒窗口覆盖今天的订阅 | |
| 45 设置 | `GET/PATCH /v1/settings` | `45-settings` |
| 36 / 37 设备 | `GET /v1/homelab/devices`、`GET …/:id`（近一小时曲线、本机应用、最近事件） | `36-*`、`37-*` |
| 38 应用 | `GET /v1/homelab/apps?device=`、`GET …/:id` | `38-apps` |
| 39 路由 / 40 Tailscale | `GET /v1/homelab/network`、`GET /v1/homelab/tailnet`（只读，不返回 IP） | `39-*`、`40-*` |
| 41 / 42 / 43 事件 | `GET /v1/homelab/events?status=all｜pending｜recovered&hours=24`、`GET …/:id`（时间线 + 真实趋势）、`POST …/:id/resolve` | `41-*`、`42-*` |
| 上报（Agent / 快捷指令） | `POST /v1/ingest/homelab/heartbeat`、`…/events`、`…/samples`、`…/network`、`…/alertmanager`、`…/uptime-kuma`、`/v1/ingest/health`、`/v1/ingest/footprints` | `ingest-*` |

### 广州节点与新加坡工作台

| 调用方 | 已注册接口 | 响应或权限边界 |
| --- | --- | --- |
| 工作台所有者 | `GET/POST /v1/bridge/edges`、`GET /v1/bridge/edges/:id` | 新建需独立聊天卷，可选择 `qq`、`wechat`。渠道初始只读。详情返回在线状态与 `observationEndsAt` |
| 工作台所有者 | `POST /v1/bridge/edges/:id/token`、`POST …/:id/revoke` | 签发返回 201 与专用 `she_` 令牌，同键重放返回 200 与 `token:null`。停用会使节点令牌失效 |
| 受信节点 | `GET /v1/bridge/commands`、`POST /v1/bridge/commands/:id/result` | 通过节点 Bearer 长轮询，`waitMs` 上限 25000。发送结果为 `accepted/rejected`，核对结果为 `delivered/not_delivered/unknown` |
| 受信节点 | `POST /v1/bridge/inbound`、`POST /v1/bridge/status` | 批量上报按原平台消息身份去重。渠道状态包括连接中、在线、掉线或风控，风控会关闭对应渠道本人发送 |

广州代理中已有 QQ/OneBot 处理路径。微信由独立的广州微信节点程序（`deploy/edge/wechat-agent.mjs`，单独节点与令牌）接入，2026-11-23 完成模拟驱动全链路，真实驱动待 W2 选定。入站条目可带 `recallOf`（被撤回消息的平台 ID），工作台把原消息替换为「某某撤回了一条消息」并移出搜索，找不到原消息时计为重复。[微信节点手册](../docs/wechat-edge.md)上表可用现有节点样例复验，广州主机部署及两个账号的真实往返分别记入项目现状。[创建只读节点](samples/46-edge-create.json) · [发送指令样例](samples/edge-commands-send.json) · [合成回执](samples/07-edge-message-sent.json) · [广州节点手册](../docs/edge-bridge.md)

## 4. AI 能力（P6 内联建议 + 分级工作台助手）

### 4.1 停靠式工作台 AI 助手（`⌘J`，DeepSeek V4.1 Flash / Anthropic）

| 能力 | 接口 | 权限与安全语义 |
| --- | --- | --- |
| 偏好与预算（`/settings#ai`） | `GET/PUT /v1/ai/assistant/prefs` | 加密保存 DeepSeek API Key（永不返回明文）、模型、L1 模块自动执行白名单（`tasks` / `ledger` / `subscriptions` / `inbox` / `life` / `collections`）与月度预算 |
| 对话与工具调度 | `POST /v1/ai/assistant/turn` | L0 只读 8 个工具自动查询并附 `citations`；L1/L2 生成差异预览提案；L3（发真实外部消息/邮件、改密码/TOTP/LUKS、改 OAuth/Token）后端代码硬阻断 |
| 提案确认 / 取消 | `POST /v1/ai/assistant/proposals/:id/commit` · `…/cancel` | 确认时校验快照版本号（冲突返回 412），执行后写入审计日志 |
| 审计与一键撤销 | `GET /v1/ai/assistant/audit` · `POST /v1/ai/assistant/actions/:id/undo` | 恢复 `before_json` 快照或删除新建记录 |

### 4.2 P6 内联建议的前端用法

| 功能 | 接口 | 省去哪一步 | 采纳方式（与手动操作同一条链路） |
| --- | --- | --- | --- |
| 回复草稿（07） | `POST /v1/ai/reply-suggestions {conversationId}` | 写第一版回复 | `POST /v1/ai/reply-suggestions/:id/apply {baseVersion}` 写入草稿 → 本人点「发送」 |
| 收件箱分拣（02） | `POST /v1/ai/inbox-triage` | 逐条判断要不要转待办 | `POST /v1/tasks/from-source {source:{type:"inbox",id}, title, dueAt}` |
| 预填待办（05） | `POST /v1/ai/task-suggestions {source:{type,id}}` | 手抄标题、换算「下午五点前」 | 同上；`dueSource:"model"` 的时间要让本人确认 |
| 文章要点（21） | `POST /v1/ai/article-summaries {itemId}` | 决定是否现在读 | 只展示 |

- 先调用 `GET /v1/ai/status`：`enabled:false` 时隐藏建议入口，其他功能完全不受影响（默认就是关闭的）。
- 返回格式统一为 `{id, status:"ok"|"unavailable", reason, errorCode, model, latencyMs, result}`。**`unavailable` 返回的是 200，不是错误**：展示 `reason`，同时保留「查看原文 / 手动处理 / 编辑草稿」入口。超时、模型拒答、输出格式不对、未配置都属于这一类。
- 截止时间这类事实取自业务数据（`dueAt` 来自畅课当前值）；`basedOnMessageIds` 和 `source.href` 可以跳回原文。受限文章不会调用模型。
- 建议从来不会自己执行：没有任何 AI 接口会发送消息或创建待办。
- 已接入的真实邮箱和聊天排除在外部模型输入之外。受限收藏缺正文时保留原链接，回复建议的引用全部失效时返回 `unavailable`，用户仍可手写草稿。[AI 服务](../backend/src/modules/ai/service.ts) · [真实聊天隔离测试](../backend/test/chat-privacy.test.ts)

## 5. 发送的前端用法（P0-1 / P0-2）

1. 每次逻辑发送生成一个 `clientMessageId`，在连点、刷新和超时恢复时复用。私有聊天在浏览器只持久保存核对所需的编号与版本。已同步的草稿从服务端恢复，尚未同步的正文留在当前标签页内存。[草稿与恢复逻辑](../frontend/src/live/MessagingDraft.ts)
2. 请求体包含 `clientMessageId`、`text`、`draftVersion`，话题回复可带 `replyToMessageId`。`draftVersion` 对应发送时的草稿版本。新建返回 201。同一幂等键重放已缓存的 HTTP 响应，用另一幂等键提交同一有效发送编号可返回 200 与既有消息。
3. 气泡按 `status` 显示：`sending` 显示发送中；`sent` 显示已发送，以平台回执为准；`pending_confirmation` 显示「发送结果待确认 · 正在核对原会话」，只给「核对」按钮（`canReconcile`）；`failed` 显示原因和「重试」（`canRetry`），重试调 `POST /v1/messages/:id/retry`，会在原气泡上更新。
4. 回执只会清空**发送时那个版本**的草稿。用户在待确认期间写了新草稿 B，A 的迟到回执不会动 B。
5. 渠道只读或授权失效时：会话详情的 `permission.canSendAsSelf=false`，`reason` 和 `nextAction` 用于展示原因和跳转到 46，发送接口返回 403 `CHANNEL_READ_ONLY` 或 409 `CHANNEL_NEEDS_REAUTH`。草稿由服务端保留，前端也不要清空。
6. 中文输入法：组字过程中（`compositionstart` 到 `compositionend` 之间）的 Enter 不发送，这部分由前端处理。

飞书查询投递结果的适配器当前可返回 `unknown`。超时后保留待确认，用户可回到原飞书会话核对。广州 QQ 代理在最近 30 条原会话消息中按发送人、文本和时间查找。无命中且历史未覆盖发送时段时，结果为 `unknown`。手机另发相同文字、繁忙群超出该窗口时，仍需在真实账号核对回执是否对应原发送。[飞书适配器](../backend/src/modules/feishu/accounts.ts) · [广州代理](../deploy/edge/agent.mjs) · [节点回归](../backend/test/edge-agent.test.ts)

## 6. 旧演示模型与当前服务端字段

此表保留初版对照。正常工作台直接读写 `/v1` 和生成的类型，维护旧演示状态时可用下表辨认相应字段。[前端路由](../frontend/src/App.tsx) · [前端服务端类型入口](../frontend/src/live/api.tsx)

| 前端字段 | 后端 | 说明 |
| --- | --- | --- |
| `Assignment.sourceDeadlineIso / Display / Short` | `deadline.{at, label, shortLabel, precision, remainingMinutes, overdue}` | 文案由服务端生成 |
| `Assignment.personalHandled / personalReminder` | `personal.{handled, reminderOffsetMinutes, reminderLabel, version}` | 个人状态单独放在子对象里，修改时带 `If-Match` |
| `Assignment.previousDeadlineDisplay / deadlineAdjusted` | `previousDeadline.label`、`deadlineAdjusted`；详情页还有 `deadlineHistory[]` | 改期由同步检测得出 |
| `Assignment.lastSyncAt`（文案） | `provenance.syncedAt` + 详情页 `lastSyncLabel` | |
| `ChatMessage.sender` | `direction: in｜out` + `mine` | 本人消息 `mine=true`，放在右侧 |
| `ChatMessage` 无来源键 | `sourceKey`、`href`（带 `highlightMessage`） | 用于转待办去重和定位原文 |
| `Conversation.messages` 内嵌 | 列表接口不带消息，详情接口返回 `messages` 和 `draft` | |
| `Conversation.channel` | `channel` 取值 `wechat｜feishu｜qq`，另有 `channelLabel` | |
| `TaskItem.dueLabel / dueBucket` | `due.{at, label, fullLabel, bucket}` | |
| `TaskSourceRef` | `source.{type, connectionId, conversationId, messageId, mailId, assignmentId, label, href}` | 由服务端解析，客户端只传 `{type, id}` |
| `ConnectionSource.status`（中文） | `status`（代码）+ `statusLabel`（中文） | |
| 各类 id（例如 `asg-db-lab3`） | 带前缀的 ULID（例如 `asg_01…`）；会话 id 在样例里固定为 `conv_design` 这类 | 不要在前端写死作业 id |

**样例数据的调整**：健康数据只到今天（周五到周日为 `null`，不预填未来的数据）。账本额外加了一笔 10 月的 ¥10，用来验证跨月统计。事件 id 改为 `evt_api_gateway` 这类下划线写法。为了符合设计稿「5/6 门课已同步」，模拟畅课里共有 6 门课，「概率统计作业六」不在其中；另外新增了「机器学习作业五」，用来展示缓存数据。06 母版里 14:32、14:20、13:58 这几个消息时间晚于演示时刻 13:40，样例照母版保留。

## 7. 实际跑过的验证（2026-11-19，本机 macOS，Node 26）

**P6 补充**：测试共 85 个，全部通过，连续跑 3 次结果一致。新增覆盖：
- AI 关闭时返回 unavailable；超时降级后会话仍可读、可手动发送；模型拒答或输出格式不对时的处理；调用记录不保存消息正文。
- 回复建议只看本会话，未知的消息编号会被丢弃；采纳建议时同样校验草稿版本（412），且不会发送。
- 同名会话（两个账户里的「妈妈」）互不混入。
- 分拣时截止时间以畅课当前值 13:50 为准，采纳转待办仍然去重。
- 预填待办时，不合理的日期会被丢弃。
- 受限文章不调用模型。
- 消息里的「指令」不会触发任何动作，第三方内容无法闭合 `<data>` 标签。
- AI 接口需要本人登录。

`npm run ai:eval`（模拟模型）6/6 通过。**真实模型尚未调用**，需要配置密钥后运行 `npm run ai:eval -- --yes`，会产生费用。

**P0–P5 部分**：

**P4/P5 补充**：测试共 74 个，全部通过，连续跑 3 次结果一致。新增覆盖：
- 收藏：分类交集筛选；带追踪参数的同一链接再次收藏返回原条目；正文提取（含代码语言）；本人改过的标题不被覆盖；登录墙判为「仅保存链接」、无法访问判为「读取失败」；视频元数据；分类改名和删除；SSRF 地址黑名单。
- 作品集：首次为空；从 GitHub 挑选作品并去重；排序；仓库消失后隐藏公开信息、提示复核。
- 日记：412 防覆盖。足迹：快捷指令去重。健康：设备上报优先于手动记录。上报令牌：权限范围限定、不能读取、可撤销。
- 账本：11 月 ¥142.00 不含 10 月那笔；北京时间跨月；分类与收支类型校验；微信和支付宝（GBK）导入，预览不写入，再次导入新增为 0。
- 订阅：改提醒不影响账本；过期续费日按周期顺延（含月末对齐）。
- 事件：待处理事件没有恢复节点和曲线；各事件用各自的趋势；重复信号聚合为一个事件；Alertmanager 和 Uptime Kuma 格式；心跳自动开启和关闭事件；离线检测（演示设备不参与）；网络数据不含 IP。

真实冒烟测试：真实网络抓取通过 SSRF 防护（私有地址、元数据地址、Tailscale 网段、非常规端口、`file://` 全部拦截）；Agent 心跳注册新设备；日志里没有出现令牌。

**P0–P2 部分**：

- `npm run typecheck` 通过；`npm test` 共 40 个用例全部通过，连续跑 3 次结果一致。测试使用真实 SQLite 和真实路由，每个用例用独立的数据库。
- 覆盖的场景：
  - 改期到 13:50 后，今天、搜索、详情读到同一个值，恢复 23:59 后顺序还原；修改个人提醒或勾选已处理，不影响源截止和平台提交状态；412 冲突。
  - 5/6 门课同步，失败课程显示缓存，重新授权后恢复；导入预览与实际写入的差量一致，重复导入新增为 0，重复确认不会再写入。
  - 连点和 3 个并发请求只产生 1 条消息、1 次投递；超时后同一草稿不能再发、结果未知时不能重试，核对确认失败后才能重试，且重试沿用原消息；回执丢失时靠核对补上；迟到回执保留草稿 B；平台无法判断时保持待确认，不会自动重发；进程在发送中途崩溃后，重启先核对再处理（本地 1 条、平台 1 次）。
  - 飞书只读而微信可发；点了发送之后撤回权限，不会联系平台；平台告知授权失效后，只有这个渠道受影响。
  - 收件箱和会话转待办得到同一条；同一会话两条不同消息得到两条；两个账户里相同的外部消息 ID 互不影响；邮件去重。
  - SSE 推送和断线补发；Idempotency-Key 重放与冲突；登录、设备令牌撤销、Cookie 属性、登录限流；重启后数据和任务都还在。
- 用 `node dist/server.js` 真实启动做了冒烟测试：健康检查、重置样例、今天的顺序、改到 13:50 后重新排序、后台 worker 把消息推进到「已发送」、同一个 key 重放、平台投递 1 次、缺少 key 时报错、SIGTERM 优雅退出。日志里没有出现消息正文。

以上为这轮后端验收记录。前端联调、云端部署与真实账号的后续结果见[开发现状与腾讯云资源](../docs/project-context.md)。跨设备同步仍按同一账户的两个独立客户端验收。

**2026-11-24 契约复核。** 本机内存库分别以开发和生产配置注册路由，计数见页首。临时导出的 OpenAPI 与 TypeScript 均与交接文件逐字节一致。102 份样例通过各自方法、路径与响应状态的 JSON Schema 检查，覆盖 87 种组合。逐项索引包含全部 187 个导出操作以及 3 个隐藏运维操作。[逐项索引](../docs/api-integrations/http-api.md)

**2026-11-20 契约复核。** 临时目录导出的 OpenAPI、TypeScript 均与交接文件逐字节一致。在内存库核对路由注册，完整开发配置有 154 个操作，Vite 联调有 153 个（关闭整库重置），生产配置有 144 个（关闭开发路由）。按方法、路径和 HTTP 状态码选择响应 schema，96 份 JSON 样例均通过结构检查，涵盖 84 组不同的操作与状态码组合。独立维护的 12 份国内节点样例包含令牌重放、观察期、指令领取、模拟投递及离线失败。[导出脚本](../backend/scripts/export-contracts.ts) · [工作台组装](../backend/src/app.ts) · [节点签发重放](samples/46-edge-token-replay.json) · [节点离线样例](samples/08-edge-offline-failed.json)

## 8. 各来源如何接入（更新至 2026-11-24）

| 来源 | 状态 |
| --- | --- |
| 畅课 | 演示环境使用 `mock-lms`，新加坡个人私有部署可启用 `szu-changke`。经本人扫码的临时浏览器读到 9 门课、24 条作业，7 项待交的北京时间与学生首页一致。工作台所有者在 `/campus` 连接本人账号，后台统一执行至少 180 分钟的读取间隔。[畅课接入核验记录](../docs/szu-changke.md) |
| QQ / 微信聊天 | 广州 QQ 小号曾有只读收信回执，微信桥接 W1 有本地模拟记录。当前要求官方 API 自动同步本人资料。QQ 官方机器人可接收其获准范围内的事件，所查官方接口未提供本人 QQ 大号或个人微信既有聊天全量同步授权。[QQ 官方范围与历史记录](../docs/qq-chat-read.md) · [微信节点记录](../docs/wechat-edge.md) |
| 飞书 | 用户 OAuth、近 30 天同步、话题及本人权限回复已有实现。真实授权需独立卷、组织自建应用和组织授权。真实往返由同一用户的桌面、iPhone 和接收方原会话核对。[连接状态样例](samples/46-feishu-setup.json) · [验收手册](../docs/feishu-chat.md) |
| Gmail / QQ 邮箱 / 网易 163 / 深大学生邮箱 | Mac、新加坡个人工作台均支持只读接入。Gmail 使用 OAuth，其余使用 IMAP 专用密码或授权码。连接状态和服务商验收分别按账号记录。[开发现状](../docs/project-context.md) |
| 课表 | 支持个人 ICS 文件快照。深大教务 PNG 与课程卡原文在浏览器核对，生成 ICS 后复用预览和确认接口。学期、周次、节次及来源更新时间与畅课持续同步分开维护。[导入回归](../backend/test/szu-timetable.test.ts) |
| 官方收藏来源 | 私有工作台已实现 YouTube 本人播放列表及喜欢的视频、X 本人书签、知乎本人公开收藏夹的定期同步。未导入应用配置时默认关闭，真实授权与同步回执须按来源验收。[应用配置](../docs/saved-clients.md) · [范围与账号样例](samples/46-saved-accounts.json) |
| 收藏正文 | 独立 API 及个人工作台使用带 SSRF 防护的公开网页抓取器和 Readability，覆盖八大平台链接规范化与受限降级。本地 5173 使用固定网页样例。[抓取器](../backend/src/connectors/web/fetcher.ts) · [演示抓取器](../backend/scripts/local-workbench.ts) |
| GitHub & 公开作品集 | 个人与生产环境自动注册真实公开仓库适配器 `github-public`（`PublicGithubAdapter`，支持分页与可见性变更），本地联调使用 `mock-github`。另有免登录公开作品集路由 `/projects`（静态目录 `frontend/public/projects/`）。[适配器注册](../backend/src/app.ts) |
| Calends 订阅日历 | 新加坡生产已同步 3 条订阅。无状态只读 MCP 客户端（`CalendsMcpClient`），默认连接新加坡同机环回 `http://127.0.0.1:8787/mcp`，每分钟定时巡检同步；个人续费提醒独立存储不受覆盖。[Calends 同步](../backend/src/modules/ledger/calends.ts) |
| Apple 健康 / 足迹 | 支持手动记录和带范围令牌（`health` / `footprints`）的快捷指令推送，公网域名返回 404 仅走私有入口。真实 iPhone 权限与上报回执待验。[生活数据回归](../backend/test/life-ledger.test.ts) |
| 支付宝 / 微信支付账单 | 所查公开文档未提供通用的个人跨商户全账单读取 API。历史文件导入契约保留用于已存数据兼容。待确认批次有官方汇总且金额或笔数有差异时，网页禁用确认，直接请求返回 422。新文件缺官方汇总及旧 SQLite 预览缺 `reconciliation` 时可人工核对确认；自动监听仅在 `matched === true` 时确认。已入账批次重复确认仍返回首次入账结果，无需迁移。[账单自动化手册](../docs/bills-automation.md) · [导入解析](../backend/src/modules/ledger/csv.ts) |
| AI（DeepSeek V4.1 Flash / Anthropic Claude） | 内联建议默认 `AI_PROVIDER=none`（支持 `anthropic` / `deepseek`）；停靠式工作台 AI 助手默认支持所有者加密配置 DeepSeek V4.1 Flash（`deepseek-flash`）并内置 L0–L3 权限分层、预算统计与一键撤销审计；真实邮箱与私有聊天严禁外发模型。[助手实现](../backend/src/modules/ai/assistant.ts) · [价目与估算](../backend/src/connectors/ai/pricing.ts) · [评测入口](../backend/scripts/ai-eval.ts) |
| Homelab | 设备心跳、样本、事件、网络状态、Tailscale/DERP 及 Alertmanager、Uptime Kuma 格式均有上报接口与 `deploy/homelab-agent` 采集端；广州故障探测与 Apple Web Push 已获真机 HTTP 201 确认。[上报接口](../backend/src/modules/ingest/routes.ts) · [告警回归](../backend/test/homelab.test.ts) |
