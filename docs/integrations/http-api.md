# Stone House HTTP 接口逐项索引

**2026-11-24 核对 `contracts/openapi.json`**：开发路由全开时导出 **158 条路径、187 个 HTTP 操作**；关闭开发路由（生产配置）时有 **149 条路径、177 个操作**；另有 3 个隐藏的私有运维操作。仓库内共 102 份契约样例，含本机导出的 88 份与独立维护的 14 份节点与媒体样例。下表每行一个操作，次序按业务模块。字段、状态码、错误结构和请求样例见原契约。[OpenAPI](../../contracts/openapi.json) · [接口契约与样例](../../contracts/README.md) · [各 App 的生产接入状态和任务](README.md)

## 怎么读这份索引

- 浏览器业务操作使用本人会话。常规写入使用 `Idempotency-Key`，带版本的可编辑资源按对应路由使用 `If-Match`。登录、回调、机器上报等另有各自约定。
- `ingest-tokens` 由本人管理。`ingest` 上传使用限范围令牌，国内边缘节点通信使用节点专用令牌。飞书和 Google 的生产 OAuth 回调、边缘接入和设备上报使用私有入口。公网可用性视入口、部署配置、权限和存储就绪状态而定。[鉴权实现](../../backend/src/platform/http.ts) · [主机入口](../../backend/src/app.ts)
- 用途列中的「模拟」「示例」指开发模式。上游可用性以具体来源的真实回执为准。[接入总表](README.md)

本轮各来源的使用动作、还缺的账号或真机回执、接入同意与部署同意见[逐项需求表](requirements.md)与[发版计划](../archive/plans/2026-11-24-remaining-api-integrations.md)。下表描述本地源码的装配方式。

## 外部系统实际走哪条线

| 外部系统 | Stone House 使用或计划使用的上游操作 | 实现依据 |
| --- | --- | --- |
| Gmail | Google OAuth 授权、换令牌、刷新、撤销。Gmail v1 的 `users/me/profile`、`messages`、`messages/{id}`、`history`。按需读取被单独存储的正文部分。 | [Google 适配器](../../backend/src/connectors/mail/google.ts) |
| QQ 邮箱、网易 163、深大学生邮箱 | 通过 TLS 的 IMAP 认证、只读打开 INBOX、搜索及按 UID 读取。对应 `imap.qq.com`、`imap.163.com` 和新加坡使用的 `hwimap.exmail.qq.com`。 | [IMAP 适配器](../../backend/src/connectors/mail/imap.ts) |
| 飞书 | 用户 OAuth S256。使用飞书 v2 JSON 接口交换授权码，后续通过 v3 表单接口刷新凭据，用户身份仍经 `authen/v1/user_info` 获取。IM 封装会话列表/详情、消息搜索/批读/历史，以及发送文本与原话题回复。真实能力按返回的用户权限、绑定和平台结果确认。 | [飞书客户端](../../backend/src/connectors/feishu/client.ts) |
| QQ 聊天、个人微信 | QQ 官方机器人有其获准会话内的事件接口。所查官方文档未提供按个人账号读取既有 QQ 全部私聊、群聊或个人微信收藏的授权。广州 QQ 小号桥接和微信模拟节点保留历史记录。 | [QQ 与微信的官方范围](messaging/qq-chat-read.md) · [微信节点历史](messaging/wechat-edge.md) |
| 深大教务与畅课 | 教务导出文件进入快照导入。畅课走本人学生网页，由新加坡私有浏览器服务通过 Unix socket 与工作台通讯。 | [课表导入](../../backend/src/modules/campus/import.ts) · [畅课浏览器](../../backend/src/connectors/changke/browser.ts) |
| YouTube、X、知乎收藏 | 私有工作台可定期读取所选的本人 YouTube 播放列表及喜欢的视频、X 书签、知乎本人公开收藏夹。X 与知乎在启用前须由本人确认费用。 | [应用配置](life-and-collections/saved-clients.md) · [后台同步](../../backend/src/modules/collections/saved-sync.ts) |
| 旧版单链接正文提取 | 向用户提供的公开 URL 请求 HTML，在可读范围提取正文或视频元信息。八类来源见总表。 | [获取页面](../../backend/src/connectors/web/fetcher.ts) · [来源映射](../../backend/src/modules/collections/url.ts) |
| GitHub | 本地源码在个人及生产配置下选择公开仓库适配器 `github-public`（`GET /users/{username}`、`GET /users/{username}/repos` 分页）；本地模拟联调使用 `mock-github`。 | [GitHub 适配器](../../backend/src/connectors/github/public.ts) · [来源装配](../../backend/src/app.ts) |
| Calends 订阅日历 | 经无状态只读 MCP 协议连接新加坡同机环回 `http://127.0.0.1:8787/mcp` 拉取订阅记录，与工作台个人续费提醒解耦。 | [Calends 客户端](../../backend/src/connectors/calends/client.ts) · [Calends 同步](../../backend/src/modules/ledger/calends.ts) |
| 生活、账单、Homelab | 本人支付宝、微信支付跨商户全账单的通用官方 API 尚未在公开文档中查到，支持本人按月选择官方导出文件及逐份对账。iPhone 和设备向 ingest 路由上报。Alertmanager、Uptime Kuma 各有 Webhook，Tailscale 在采集端取状态。 | [支付官方接口核查](life-and-collections/bills-automation.md) · [上报路由](../../backend/src/modules/ingest/routes.ts) |
| 工作台故障推送 | 广州经 HTTPS 探测工作台，经私有隧道同步订阅，使用 VAPID 向设备的 Apple Web Push 端点提交加密通知。 | [探测与投递](../../deploy/monitor/monitor.mjs) · [已验状态](../ops/outage-alerts.md) |
| DeepSeek / Anthropic | 支持 DeepSeek V4.1 Flash（工作台分级 AI 助手默认）与 Anthropic Claude（官方 SDK Messages 适配）。真实邮件与私聊严禁外发模型；个人生产部署默认关闭。 | [模型客户端](../../backend/src/connectors/ai/model.ts) · [AI 助手](../../backend/src/modules/ai/assistant.ts) · [评测](../../backend/scripts/ai-eval.ts) |

## 系统与实时事件（2）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/v1/health` | 健康检查（不需要登录） |
| `GET` | `/v1/stream` | 实时事件流（SSE）：回执、同步结果、改期、待办变化 |

## 设备推送登记（3）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/v1/ops/push/config` | 读取本人设备的 Web Push 配置 |
| `PUT` | `/v1/ops/push/subscription` | 登记当前浏览器的 Apple 推送订阅 |
| `DELETE` | `/v1/ops/push/subscription` | 撤销当前设备的推送订阅 |

## 登录与会话（5）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `POST` | `/v1/auth/login` | 登录。mode=cookie 给浏览器（httpOnly Cookie）。mode=token 给 iPhone 快捷指令/脚本（只返回一次） |
| `POST` | `/v1/auth/logout` | 退出当前会话 |
| `GET` | `/v1/auth/session` | 当前身份 |
| `GET` | `/v1/auth/devices` | 已登录的设备 |
| `DELETE` | `/v1/auth/devices/{id}` | 撤销某台设备 |

## 来源连接管理（5）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/v1/connections` | 连接管理列表（46）：读取权限、本人回复权限、同步时间 |
| `GET` | `/v1/connections/{id}` | 查看来源连接状态、权限和最近同步 |
| `POST` | `/v1/connections/{id}/sync` | 立即同步。结果通过 SSE 事件 sync.completed 推送 |
| `POST` | `/v1/connections/{id}/reauthorize` | 重新授权。演示连接直接恢复。真实连接返回授权地址 |
| `PUT` | `/v1/connections/{id}/permissions` | 本人设置：允许或禁止以本人身份发送（例如把飞书设为只读）。If-Match 版本号 |

## 今天（1）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/v1/today` | 今天（01）：桌面与 iPhone 共用同一份按北京时间排好序的安排、待回复与今日待办 |

## 收件箱（3）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/v1/inbox` | 收件箱（02）：按来源混排待分拣通知。稍后处理到期后自动回到待分拣 |
| `POST` | `/v1/inbox/{id}/snooze` | 稍后处理 |
| `POST` | `/v1/inbox/{id}/done` | 标记已处理（不建待办） |

## 全局搜索（1）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/v1/search` | 全局搜索（03 / 49） |

## 个人待办（6）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/v1/tasks` | 待办（04）：今天 / 即将到期 / 已完成 |
| `POST` | `/v1/tasks` | 新建待办（05 空表单） |
| `GET` | `/v1/tasks/{id}` | 待办详情（05） |
| `PATCH` | `/v1/tasks/{id}` | 编辑 / 完成 / 撤销完成。If-Match = version |
| `DELETE` | `/v1/tasks/{id}` | 删除指定个人待办 |
| `POST` | `/v1/tasks/from-source` | 转待办（02/07/10/15）。按原消息/邮件/作业去重：201 新建，200 返回已有待办 |

## 日程（10）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/v1/calendar` | 日 / 3 日 / 周 / 月视图：课程、我的日程、作业与待办截止，按北京时间展开重复 |
| `GET` | `/v1/calendar/categories` | 日程分类（首次读取时建好 学习 / 健身 / 生活 / 社交） |
| `POST` | `/v1/calendar/categories` | 新建分类 |
| `PATCH` | `/v1/calendar/categories/{id}` | 改分类名称或颜色 |
| `DELETE` | `/v1/calendar/categories/{id}` | 删除分类，其下日程归入「其他」 |
| `POST` | `/v1/calendar/events` | 新建日程（可全天、可跨天、可重复） |
| `GET` | `/v1/calendar/events/{id}` | 日程详情。ETag = version |
| `PATCH` | `/v1/calendar/events/{id}` | 修改；重复日程按 scope 改这一次 / 这一次及以后 / 全部。If-Match = version |
| `DELETE` | `/v1/calendar/events/{id}` | 删除；返回撤销用的 undo。If-Match = version |
| `POST` | `/v1/calendar/events/{id}/restore` | 撤销删除 |

## 校园、课表与畅课（18）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/v1/campus/term` | 当前学期，首次设置前为空 |
| `PUT` | `/v1/campus/term` | 首次设置学期与第一周周一 |
| `GET` | `/v1/campus/timetable` | 周课表（11）与日课表（12，取 days[] 中对应一天） |
| `GET` | `/v1/campus/courses/{id}` | 课程详情（13） |
| `PUT` | `/v1/campus/courses/{id}/personal` | 本人上课提醒（只改个人设置） |
| `GET` | `/v1/campus/assignments` | 畅课作业总览（14），按源截止升序，未设截止在最后 |
| `GET` | `/v1/campus/assignments/{id}` | 作业详情（15） |
| `PUT` | `/v1/campus/assignments/{id}/personal` | 个人「已处理」与提醒。不改变源截止和畅课提交状态。If-Match = personal.version |
| `GET` | `/v1/campus/sources` | 校园账号与来源（16）：课表文件快照与畅课持续同步分开展示 |
| `POST` | `/v1/campus/timetable-imports` | 上传 .ics 并预览（17）。不会写入课表 |
| `GET` | `/v1/campus/timetable-imports/{id}` | 查询课表导入批次及差量 |
| `POST` | `/v1/campus/timetable-imports/{id}/confirm` | 确认导入：按当前课表重新计算差量并写入。重复确认返回首次结果 |
| `POST` | `/v1/campus/timetable-imports/{id}/discard` | 放弃该次课表导入 |
| `GET` | `/v1/campus/changke` | 查询畅课连接状态和下次允许读取的时间 |
| `GET` | `/v1/campus/changke/courses` | 列出已同步的畅课课程及覆盖情况 |
| `POST` | `/v1/campus/changke/connect` | 连接本人畅课账号 |
| `POST` | `/v1/campus/changke/verify` | 查看或继续本人校方验证流程 |
| `POST` | `/v1/campus/changke/disconnect` | 断开畅课账号 |

## 飞书账号与会话调度（4）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/v1/chat/setup` | 查看飞书存储、应用配置与实际授权 |
| `POST` | `/v1/chat/oauth/feishu/start` | 同意数据处理地区后发起飞书本人授权 |
| `GET` | `/v1/chat/oauth/feishu/callback` | 完成绑定到本人浏览器的飞书授权 |
| `POST` | `/v1/chat/accounts/{id}/disconnect` | 清除飞书本人凭据并停止本地同步 |

## 消息、草稿与发送回执（13）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/v1/chat/media/{id}` | 登录后读取 QQ 消息图片、缩略图或头像 |
| `POST` | `/v1/messages/{id}/media/{index}/retry` | 重新请求原消息中的指定图片 |
| `GET` | `/v1/messages/{id}/feishu-attachments/{index}` | 下载已获准飞书群中该条消息的指定附件 |
| `POST` | `/v1/chat/activity` | 报告消息页活动并合并后端同步调度 |
| `GET` | `/v1/conversations` | 消息列表（06）。多 QQ 账号时包含所属连接标签 connectionLabel，counts 与列表同源 |
| `GET` | `/v1/conversations/{id}` | 会话详情（07/08）：消息、草稿、本人发送权限（与 46 同源） |
| `POST` | `/v1/conversations/{id}/read` | 标记会话在工作台中已读 |
| `PUT` | `/v1/conversations/{id}/draft` | 保存草稿（跨设备）。baseVersion 不一致返回 412 和最新草稿 |
| `POST` | `/v1/conversations/{id}/messages` | 以本人身份发送（07）。201 新建。200 = 同一 clientMessageId 已存在（返回原消息，不会重复投递） |
| `GET` | `/v1/conversations/{id}/messages/{clientMessageId}` | 按草稿发送时使用的 clientMessageId 找回同一条消息 |
| `GET` | `/v1/messages/{id}` | 单条消息状态（刷新后按原 ID 核对） |
| `POST` | `/v1/messages/{id}/reconcile` | 核对原会话（08）：只对 pending_confirmation 生效，不会重发 |
| `POST` | `/v1/messages/{id}/retry` | 重试：仅限确定失败的消息，沿用同一 clientMessageId，在原气泡上更新 |

## 邮箱与账号（9）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/v1/mail` | 多账号邮箱（09） |
| `GET` | `/v1/mail/{id}` | 邮件线程（10） |
| `GET` | `/v1/mail/{id}/body` | 主动打开邮件后读取纯文本正文和附件名称 |
| `POST` | `/v1/mail/{id}/read` | 设置邮件在工作台里的已读状态 |
| `GET` | `/v1/mail/setup` | 本机真实邮箱接入状态（46） |
| `POST` | `/v1/mail/oauth/google/start` | 由已登录浏览器发起 Gmail 只读授权 |
| `GET` | `/v1/mail/oauth/google/callback` | Google 回调，回到连接管理并显示结果 |
| `POST` | `/v1/mail/accounts/imap` | 验证专用授权码并连接只读邮箱 |
| `POST` | `/v1/mail/accounts/{id}/disconnect` | 停止读取并撤销本机凭据 |

## 收藏、提取与阅读（18）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/v1/collections` | 收藏库（18）。categories 多选取交集（同时属于「技术」和「AI」） |
| `POST` | `/v1/collections` | 保存收藏（19）。201 新建并开始读取正文。200 = 同一规范链接已收藏，返回原条目（保留个人备注） |
| `GET` | `/v1/collections/saved-accounts` | 私有连接管理。列出 YouTube、X、知乎配置状态及已连接账号，未登录返回 401。 |
| `POST` | `/v1/collections/saved-accounts/{provider}/authorize` | YouTube、X 返回一次性 OAuth 授权地址。知乎验证已配置的本人密钥。X、知乎均需 `acceptCharges: true`。 |
| `GET` | `/v1/collections/saved-accounts/{provider}/callback` | YouTube、X 核对当前会话与授权状态后，以 303 返回连接设置。知乎无 OAuth 回调。 |
| `GET` | `/v1/collections/saved-accounts/{provider}/targets` | 返回本人可选择的同步范围和当前版本。 |
| `PUT` | `/v1/collections/saved-accounts/{provider}/targets` | 以 `targetIds` 保存同步范围，传入 `If-Match`。后台定期同步选中范围。 |
| `DELETE` | `/v1/collections/saved-accounts/{provider}` | 以 `If-Match` 断开连接、停止同步，返回远端撤销结果及平台管理入口。 |
| `POST` | `/v1/collections/preview` | 保存前预览（19）：规范链接、来源、建议形式与分类。已收藏过则返回已有条目 |
| `GET` | `/v1/collections/{id}` | 文章阅读器（21）/ 视频（22）/ 受限链接（23） |
| `PATCH` | `/v1/collections/{id}` | 编辑收藏（19 编辑态）。If-Match |
| `DELETE` | `/v1/collections/{id}` | 删除收藏 |
| `POST` | `/v1/collections/{id}/extract` | 重新读取正文（23） |
| `PUT` | `/v1/collections/{id}/reading-position` | 记录阅读位置（段落锚点）。跨设备以最后一次为准 |
| `GET` | `/v1/collections/categories` | 分类（20） |
| `POST` | `/v1/collections/categories` | 添加收藏分类 |
| `PATCH` | `/v1/collections/categories/{id}` | 重命名分类 |
| `DELETE` | `/v1/collections/categories/{id}` | 删除分类。只属于该分类的收藏归入「未分类」 |

## 作品集与 GitHub 候选（10）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/v1/portfolio` | 作品集（24）。首次为空：只显示标题与「添加作品集」。view=preview 为展示预览（去掉隐藏与待复核） |
| `POST` | `/v1/portfolio` | 添加作品集（25）：名称必填，链接选填（GitHub 或其他作品地址） |
| `GET` | `/v1/portfolio/{id}` | 作品详情 |
| `PATCH` | `/v1/portfolio/{id}` | 编辑作品（介绍、分组、置顶、隐藏、媒体）。If-Match |
| `DELETE` | `/v1/portfolio/{id}` | 删除作品 |
| `PUT` | `/v1/portfolio/order` | 调整顺序：桌面拖动后提交完整 id 列表。手机「上移/下移」用 move |
| `POST` | `/v1/portfolio/{id}/move` | 移动作品在列表中的位置 |
| `GET` | `/v1/portfolio/github` | GitHub 主页与公开仓库候选（未加入作品集的） |
| `POST` | `/v1/portfolio/github/connect` | 填写并确认 GitHub 用户名，随后同步公开仓库（结果经 SSE sync 事件通知） |
| `POST` | `/v1/portfolio/from-repo` | 从仓库候选挑选为作品。同一仓库只会有一件作品（200 返回已有） |

## 日记、足迹与健康（10）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/v1/life/journal` | 日记（26）：按日期倒序，突出草稿 |
| `POST` | `/v1/life/journal` | 写日记（27 新建）。默认今天、草稿 |
| `GET` | `/v1/life/journal/{id}` | 读取指定日记或草稿 |
| `PATCH` | `/v1/life/journal/{id}` | 自动保存草稿 / 编辑。If-Match 防止两台设备互相覆盖。412 时 details.current 为另一端的版本 |
| `DELETE` | `/v1/life/journal/{id}` | 删除指定日记 |
| `GET` | `/v1/life/footprints` | 足迹（28）：按日期分组的地点列表。不保存坐标 |
| `POST` | `/v1/life/footprints` | 手动记录足迹（日期 + 地点） |
| `DELETE` | `/v1/life/footprints/{id}` | 删除指定足迹 |
| `GET` | `/v1/life/health` | 健康（29）：一周步数与活动时长。只记录，不做健康判断 |
| `PUT` | `/v1/life/health/{date}` | 手动记录某天的步数 / 活动时长 |

## 账本与导入（10）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/v1/ledger/categories` | 读取账本的收支分类 |
| `GET` | `/v1/ledger/transactions` | 账单明细（30）：按北京时间的月份筛选，按日分组 |
| `POST` | `/v1/ledger/transactions` | 记一笔（33）。金额单位为分 |
| `GET` | `/v1/ledger/summary` | 财务概览（31）：本月支出与分类。分类之和恒等于总额 |
| `GET` | `/v1/ledger/transactions/{id}` | 单笔账单（32） |
| `PUT` | `/v1/ledger/transactions/{id}` | 编辑账单（33）。If-Match |
| `DELETE` | `/v1/ledger/transactions/{id}` | 删除指定账目 |
| `POST` | `/v1/ledger/imports` | 单文件 CSV／XLSX（解码后 ≤ 10 MiB）。201 返回预览，413 超限，422 文件不可读。两份文件分别请求 |
| `POST` | `/v1/ledger/imports/{id}/confirm` | 逐份确认。差 1 分或 1 笔返回 422 BILL_RECONCILIATION_MISMATCH。无官方汇总可人工核对确认。200 返回实际新增、重复及金额，回包丢失可按原 ID 和原键重试 |
| `POST` | `/v1/ledger/imports/{id}/discard` | 放弃该次账单导入 |

## 订阅、个人提醒与 Calends 同步（10）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/v1/subscriptions` | 订阅（34）：按下次续费日排序。Stone House 不会扣款 |
| `POST` | `/v1/subscriptions` | 添加订阅 |
| `GET` | `/v1/subscriptions/{id}` | 订阅详情与续费提醒（35） |
| `PUT` | `/v1/subscriptions/{id}` | 编辑订阅（金额、周期、下次续费日）。If-Match |
| `DELETE` | `/v1/subscriptions/{id}` | 删除本人订阅记录 |
| `PUT` | `/v1/subscriptions/{id}/reminder` | 保存续费提醒（35）：只更新提醒记录，不改订阅、不产生账单。If-Match = reminder.version |
| `GET` | `/v1/subscriptions/calends` | 查询 Calends 只读同步连接状态与已同步订阅计数 |
| `POST` | `/v1/subscriptions/calends/connect` | 校验并保存 Calends 地址与无状态只读 MCP 令牌 |
| `POST` | `/v1/subscriptions/calends/sync` | 立即从 Calends 拉取只读订阅（不覆盖个人提醒） |
| `POST` | `/v1/subscriptions/calends/disconnect` | 断开 Calends 连接并清除令牌 |

## 设备、网络与事件查询（9）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/v1/homelab/devices` | 设备概览（36） |
| `GET` | `/v1/homelab/devices/{id}` | 设备详情（37）：近一小时处理器曲线、设备应用、最近事件 |
| `GET` | `/v1/homelab/apps` | 应用（38） |
| `GET` | `/v1/homelab/apps/{id}` | 应用轻量详情（38 抽屉）：延迟曲线与关联事件 |
| `GET` | `/v1/homelab/events` | 事件与告警（41）/ 消息中的线上告警（43）：同一份事件数据 |
| `GET` | `/v1/homelab/events/{id}` | 事件详情（42）：时间线与（如有真实采样）趋势 |
| `POST` | `/v1/homelab/events/{id}/resolve` | 手动标记已处理（记录为单独的时间线节点，不伪装成自动恢复） |
| `GET` | `/v1/homelab/network` | 路由与代理（39）：只读状态，不返回地址、凭证或开关 |
| `GET` | `/v1/homelab/tailnet` | Tailscale 与 DERP（40）：节点与连接方式 |

## 采集令牌与机器上报（11）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `POST` | `/v1/ingest-tokens` | 创建上报令牌（只返回一次）。用于 Homelab Agent、iOS 快捷指令 |
| `GET` | `/v1/ingest-tokens` | 列出有效的上报令牌元数据 |
| `DELETE` | `/v1/ingest-tokens/{id}` | 撤销指定上报令牌 |
| `POST` | `/v1/ingest/homelab/heartbeat` | Agent 心跳：设备指标 + 本机应用状态。应用转为 down 会自动开启事件，恢复后自动关闭 |
| `POST` | `/v1/ingest/homelab/samples` | 任意时间序列（供事件趋势图引用，series 以 custom: 开头） |
| `POST` | `/v1/ingest/homelab/events` | 通用事件上报（同一 fingerprint 聚合为一个事件） |
| `POST` | `/v1/ingest/homelab/alertmanager` | Prometheus Alertmanager webhook（version 4） |
| `POST` | `/v1/ingest/homelab/uptime-kuma` | Uptime Kuma webhook（application/json） |
| `POST` | `/v1/ingest/homelab/network` | 网络通路与 Tailscale 节点状态（例如由本机脚本读取 tailscale status --json 后上报）。不要上报 IP |
| `POST` | `/v1/ingest/health` | 按有效日期合并传入的健康指标；仅含日期的条目计入 accepted 为 0，重复上报可覆盖当日相应指标 |
| `POST` | `/v1/ingest/footprints` | 以地点名称、可选有效日期记录到访，使用 externalRef 去重。无效日期返回 400，同一标识可修正后再报 |

## 国内边缘节点管理（5）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/v1/bridge/edges` | 国内节点列表（46 连接页） |
| `POST` | `/v1/bridge/edges` | 建立节点；大号独立 QQ 连接显式传 qqAccountRole=main_read_only，永久只读 |
| `POST` | `/v1/bridge/edges/{id}/token` | 签发节点令牌（替换旧令牌）。明文只在首次响应中出现 |
| `POST` | `/v1/bridge/edges/{id}/revoke` | 一键停用：令牌失效、未取走的指令作废、QQ 与微信连接断开 |
| `GET` | `/v1/bridge/edges/{id}` | 读取节点和各渠道的状态 |

## 广州节点通信（9）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/v1/bridge/commands` | 节点长轮询取指令。每条指令只交付一次。空闲时最多挂起 waitMs |
| `POST` | `/v1/bridge/commands/{id}/result` | 回报指令结果。send：accepted / rejected。lookup：delivered / not_delivered / unknown。相同结果可重复回报 |
| `POST` | `/v1/bridge/inbound` | 推送新消息（含本人在手机上发出的消息）。按连接和平台消息 ID 去重。大号按账号、角色与已核对绑定上报 |
| `POST` | `/v1/bridge/qq/media` | 已绑定 QQ 小号节点提交核对过的图片或头像 |
| `POST` | `/v1/bridge/qq/media/jobs` | 领取本连接的有限补读任务 |
| `POST` | `/v1/bridge/qq/media/unavailable` | 登记原消息的媒体已无法取得 |
| `POST` | `/v1/bridge/qq/recovery` | 核对 QQ 登录身份、读取本连接游标及登记缺口。大号请求与成功响应均携带 main_read_only 角色 |
| `POST` | `/v1/bridge/qq/recovery/verify` | 核对当前节点的 QQ 账号及聊天卷绑定 |
| `POST` | `/v1/bridge/status` | 回报 QQ / 微信登录状态。risk 会立即关闭该渠道的本人发送 |

## AI 建议与分级工作台助手（16）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/v1/ai/status` | 智能建议是否开启（关闭时各页面隐藏建议入口，其余功能不受影响） |
| `POST` | `/v1/ai/reply-suggestions` | 回复草稿建议（07）。不会发送。采纳后写入草稿，仍由本人点「发送」 |
| `POST` | `/v1/ai/reply-suggestions/{id}/apply` | 把建议放进草稿：与手动输入相同的版本校验（baseVersion 不一致返回 412） |
| `POST` | `/v1/ai/inbox-triage` | 收件箱分拣建议（02）。截止时间取自业务数据。采纳「转待办」时调用 POST /v1/tasks/from-source {source:{type:"inbox",id}, title} |
| `POST` | `/v1/ai/task-suggestions` | 从消息/邮件预填待办（05）。dueSource=model 的时间需本人确认。保存仍走 POST /v1/tasks/from-source（同一原文只有一条待办） |
| `POST` | `/v1/ai/article-summaries` | 文章要点（21）。仅对已读取正文的收藏生成。受限链接直接返回 unavailable，不调用模型 |
| `GET` | `/v1/ai/assistant/prefs` | 获取 AI 助手配置与模型状态（DeepSeek V4.1 Flash / Anthropic），永不返回明文 API Key |
| `PUT` | `/v1/ai/assistant/prefs` | 更新 AI 助手设置（加密保存 DeepSeek API Key、模型、L1 模块自动执行白名单、月度预算） |
| `POST` | `/v1/ai/assistant/turn` | AI 助手单轮对话：L0 自动只读查询与引用，L1/L2 生成差异预览提案，L3 后端硬阻断 |
| `POST` | `/v1/ai/assistant/attachments` | 上传 HouseBot 附件（单个 ≤ 8 MB，base64），随下一轮 `attachmentIds` 发送后归入该对话，删除对话即删除附件。文本类文件经本地隐私核对后才提供给模型 |
| `DELETE` | `/v1/ai/assistant/attachments/{id}` | 移除尚未发送的附件（已发送的随对话删除，返回 409） |
| `GET` | `/v1/ai/assistant/attachments/{id}/download` | 下载本人上传的附件原件 |
| `POST` | `/v1/ai/assistant/proposals/{id}/commit` | 确认执行变更提案（带版本乐观锁，冲突返回 412，写入可撤销审计日志） |
| `POST` | `/v1/ai/assistant/proposals/{id}/cancel` | 取消待确认的变更提案 |
| `POST` | `/v1/ai/assistant/actions/{id}/undo` | 一键撤销 AI 已执行的写操作（恢复 before_json 快照或删除新建记录） |
| `GET` | `/v1/ai/assistant/audit` | 查看 AI 助手写操作审计日志（支持一键撤销） |

## 个人偏好（2）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/v1/settings` | 本人偏好（45），跨设备同步 |
| `PATCH` | `/v1/settings` | 修改偏好（只传要改的字段。notifications 等对象整体替换） |

## 开发演示控制（10）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `POST` | `/v1/dev/scenarios/{name}/reset` | 重置隔离样例（仅开发环境） |
| `GET` | `/v1/dev/clock` | 查看演示业务时钟 |
| `PUT` | `/v1/dev/clock` | 固定业务时钟（null = 恢复真实时间） |
| `GET` | `/v1/dev/fixtures/autumn-2026.ics` | 17 页演示用课表文件 |
| `PATCH` | `/v1/dev/mock/changke/assignments/{externalId}` | 模拟老师在畅课修改作业（例如截止 23:59 → 13:50），随后走正常同步 |
| `PUT` | `/v1/dev/mock/changke/config` | 模拟畅课故障：单门课失败、授权过期 |
| `POST` | `/v1/dev/jobs/drain` | 立即执行所有到期后台任务 |
| `PUT` | `/v1/dev/mock/chat/{connectionId}/faults` | 为下一次发送/核对注入故障（按顺序消费） |
| `POST` | `/v1/dev/mock/chat/{connectionId}/incoming` | 模拟对方发来一条消息 |
| `GET` | `/v1/dev/mock/chat/{connectionId}/deliveries` | 模拟平台实际收到的消息（核对「一次发送只投递一次」） |

## 契约外的私有运维接口（3）

这三项在源代码使用 `schema.hide`。它们不计入上面的 187 个操作，部署工具和广州监控通过受限入口使用。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/v1/ops/ready/chat` | 回环核对独立聊天库是否就绪。 |
| `GET` | `/v1/ops/push/devices` | 广州监控凭专用身份和挑战值获取登记快照。 |
| `POST` | `/v1/ops/push/expired` | 广州按登记 ID 回告推送订阅已失效。 |

私有状态与推送接口使用各自的访问检查。[聊天就绪检查](../../backend/src/modules/system/routes.ts) · [推送登记与私有回执](../../backend/src/modules/ops/push.ts)
