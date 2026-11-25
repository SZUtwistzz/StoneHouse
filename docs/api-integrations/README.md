# Stone House 来源接入清单

想了解接下来要接哪几个 App、一次需要提供哪些配置、接完在桌面和 iPhone 能看到什么，见[分批接入与验收计划](owner-rollout-plan.md)。

**截至 2026-11-24，正式版已提供 YouTube、X、知乎三种本人收藏的后台同步，以及 GitHub 公开仓库的定时刷新。** 请从下表查阅每个平台能读取的对象、首次授权条件与证据等级。普通消费者账单、QQ 大号既有会话和部分国内平台的本人收藏读取权限仍未获得官方资料证实。新加坡正式版已上线。三家真实账号仍待本人授权，付费读取另行确认。[现行逐项需求与验收结果](requirements.md#本轮-method-与验收结果) · [私有连接入口](../saved-connections.md)

最近生产只读盘点为北京时间 11 月 24 日 14:09，新加坡运行镜像为 `9e75141e4426`。4 个邮箱正常同步、教务课表已有 9 门课、Calends 已有 3 条订阅，DeepSeek 有 2 条成功记录。广州 QQ 小号有历史收信，巡检时接收器已退出。Apple Web Push 已有到机回执。这些既有接入本轮搁置。生产收藏和账单的历史条目数均为零。[逐来源生产盘点](../project-context.md#11-月-24-日生产只读盘点)

QQ 小号的广州收信范围包括私聊、两个指定群及其他群直接提及。图文和头像在独立聊天卷保存。收藏更新支持访问授权刷新、限流等待和错误恢复；GitHub 逐页读取公开仓库；飞书附件按群授权下载。每项真实绑定、图片及回执见[联合发布记录](../project-context.md)。

## 本轮如何对接

- 官方账号数据从私有「连接」页选择来源、确认实际权限及费用并完成授权，再选择要同步的清单。日常使用在来源 App 正常收藏即可。真实验收比较平台条目、工作台自动到达时间及下一轮增量；已撤回的来源按平台和工作台的回执核对。[收藏连接](../saved-connections.md) · [配置与回调](../saved-clients.md)
- 设备来源依赖本机授权、采集或原系统发送的事件。手机、监控节点与工作台之间仍需获准的私有路径和独立凭据。本机隔离环境中，五类机器上报用公网 Host 返回 404，私有 Host 缺凭据返回 401。[上报鉴权](../../backend/src/modules/ingest/routes.ts)
- 下方保留 34 份专项说明的索引。旧版文件导入、逐篇分享和第三方桥接仅作历史证据。本轮发布与 QQ 小号范围见[联合发布回执](../project-context.md#11-月-24-日图文与品牌联合发布)。[完整需求表](requirements.md) · [既往接入计划](../superpowers/plans/2026-11-24-remaining-api-integrations.md) · [历史任务模板](antigravity-neon.md)

## 邮箱、消息和校园

| 来源与接入方式 | 生产回执与本机实现 | 当前状态与来源手册 |
| --- | --- | --- |
| Gmail · OAuth，只读 Gmail API | 生产：新加坡 2 个正常连接，已有邮件记录，近 30 天 INBOX 元数据同步。本地源码：已补齐读取、转待办、撤权状态流转与大图/长列表分页隔离回归。 | 已接入，本轮搁置。历史验收手册 · [Gmail 阅读、转待办与撤权验收](prompts/gmail.md) |
| QQ 邮箱 · TLS IMAP | 生产：1 个正常连接，已有邮件记录。本地源码：已加固专用授权码只读 IMAP 原未读保持与跨入口同步回归。 | 已接入，本轮搁置。历史验收手册 · [QQ 邮箱的原未读状态和跨入口验收](prompts/qq-mail.md) |
| 深大学生邮箱 · 腾讯企业邮 IMAP | 生产：1 个正常连接（11-21 22:09 同步成功），库内已有邮件。本地源码：已补齐企业邮异常重连、阅读与双端一致性隔离回归。 | 已接入，本轮搁置。历史验收手册 · [深大学生邮箱的阅读及双端验收](prompts/szu-mail.md) |
| 网易 163 · TLS IMAP | 生产：真实绑定数为 0。本地源码：已完善 163 IMAP ID/授权码只读适配与连接表单隔离回归。 | 待发版后首次真账号授权 · [163 首次授权与收信](prompts/netease-163.md) |
| 飞书 · 用户 OAuth、IM 接口 | 生产：组织允许获准会话在新加坡保留最多 30 天；运行镜像含 v2 换令牌与 verifier、聊天库就绪，绑定数仍为 0（此前曾遇 20049/20027）。本地源码：已接飞书 v3 换令牌与刷新，按实授权限绑定，已隔离复验。 | 待本人重新授权与组织权限核对 · [飞书验收记录](../feishu-chat.md) · [只读绑定和首轮同步](prompts/feishu-read.md) · [本人回复与话题回执，待发送权限](prompts/feishu-send.md) |
| QQ 大号既有会话、小号 | 腾讯官方机器人能接收发给机器人的消息及获准的群事件。普通大号的全部私聊、各群 @ 本人的消息及两指定群全量所需的个人账号 API 未核实。既有小号有生产收信回执，11 月 24 日 18:12 已恢复广州接收器。 | 所有者指定广州使用 NapCat，最终选择原小号。大号实例已停；小号本人回复限既有私聊，详见[权限与实测](../qq-chat-send.md)。[账号接入方法](../qq-chat-read.md) · [历史小号读取](prompts/qq-chat-read.md) · [历史发送](prompts/qq-chat-send.md) |
| 个人微信 · 原生会话 | 微信聊天 W1 节点曾用合成数据验证读取与发送状态，真实聊天来源独立于微信文章收藏和微信支付。 | 待所有者自行处理。[历史微信节点手册](../wechat-edge.md) · [历史读取](prompts/wechat-chat-read.md) · [历史发送](prompts/wechat-chat-send.md) |
| 深大教务课表 | 生产快照已有 9 门课、12 个时段，历史重放新增为 0。 | 已接入，本轮搁置。[课表入口](../../frontend/src/live/SzuImageImport.tsx) |
| 深大畅课 | 历史临时授权学生网页读到 9 门课、24 条作业。长期浏览器读取在生产关闭，本机有逐课覆盖与跨日续期回归。 | 本人账号可申请的学校官方接口尚待核实。[畅课实测](../szu-changke.md) · [既有网页读取专项](prompts/szu-changke.md) |

新加坡实例中的 Gmail 与飞书使用 SSH 隧道下的 `localhost:5175` 私有回调。新加坡系统盘的加密卷存储工作台与邮箱，独立聊天卷存储真实聊天正文、草稿与索引。按渠道核对读取、本人发送和平台回执。[邮箱运行手册](../cloud-mail.md) · [飞书验收记录](../feishu-chat.md) · [QQ 五项收信实测](../superpowers/plans/2026-11-20-qq-secondary-receive-only.md) · [畅课实测](../szu-changke.md)

## 作品集与收藏

| 来源 | 当前方式、可见对象与刷新 | 回执与专项 |
| --- | --- | --- |
| YouTube | Google OAuth 只读。本人自建播放列表、「喜欢的视频」首轮后每 6 小时刷新。官方限制「稍后观看」和观看历史。 | 本机模拟 Google，真实频道与生产自动到达待验。[YouTube](prompts/youtube.md) |
| X | 本人 OAuth 加持续访问权限，仅「我的书签」，首轮后每日刷新。启用需确认平台费用。 | 本机模拟 X 已验证两页读入、显示与撤权，真实费用及到达时间待验。[X](prompts/x-posts.md) |
| 知乎 | 本人 Access Secret 读取所选公开收藏夹，首轮后每日刷新。当前按示例发现最多 20 个夹，按夹内游标继续读取。启用前确认费用。 | 本机工作台使用合成官方响应验证两页两条成功到达。真实凭据与额度待验。[知乎](prompts/zhihu.md) |
| GitHub 公开作品集 | 本人配置一个公开用户名，GitHub REST 首次立即读取，之后每 6 小时刷新公开仓库候选。本人选入作品的介绍、顺序单独保存。 | 匿名实读 8 个公开候选，定时与重启用隔离作业验证。生产配置、周期时间待验。[GitHub](prompts/github-public.md) |
| 抖音 | 已核实作者作品和指定视频的点赞／收藏任务状态。本人收藏夹列表、当前 `item.like` 权限与资质未核实。 | 暂停直连。[抖音](prompts/douyin.md) |
| 小红书 | 已核实商家小程序及服务商授权，个人笔记收藏夹及成员枚举权限未核实。 | 暂停直连。[小红书](prompts/xiaohongshu.md) |
| 哔哩哔哩 | 已核实账号授权、公开用户与稿件数据，普通用户视频收藏夹权限未核实。 | 暂停直连。[哔哩哔哩](prompts/bilibili.md) |
| 微信公众号文章 | 普通读者微信「我 → 收藏」的文章列表权限未核实。小程序收藏回调处理当前页面。 | 暂停直连。[公众号文章](prompts/wechat-articles.md) |
| 公开网页与个人博客 | 公开 HTML 可提取已知网址的内容，个人跨站收藏清单缺少已核实的授权来源。 | 历史公开网页验证包含 Python 教程标题、段落及代码。[网页及博客](prompts/web-articles.md) |
| iPhone 分享表单 | 历史入口可将一个链接预填到工作台。 | 历史 Chrome 核对覆盖登录恢复、取消、确认与去重，未取得 iPhone 真机回执。[历史分享手册](../ios-share.md) · [历史专项](prompts/ios-share.md) |

私有账号清单和收藏驻留私有工作台。新加坡实例使用主加密卷，Mac 实例使用独立的本机存储；平台授权、选择和撤回按平台分别记录。[同步作业](../../backend/src/modules/collections/saved-sync.ts) · [逐平台验收](requirements.md#本轮-method-与验收结果)

## 生活、账单与设备

| 来源或操作 | 当前接入范围与生产／本机证据 | 状态与专项 |
| --- | --- | --- |
| 支付宝个人账本 | 商家账务、已知单笔明细与用户收支汇总已有官方材料，搜索交易的专门接口有申请及环境限制。普通个人开发者持续读取本人完整收支的资格与范围未核实。 | 暂停个人账本直连。历史文件对账有 0 分回归。[支付宝](prompts/alipay-bills.md) · [历史对账证据](../bills-automation.md) |
| 微信支付个人账本 | 微信支付官方交易账单及资金账单面向商户对账，消费者完整钱包流水的授权途径未核实。 | 暂停个人账本直连。历史 CSV／XLSX 对账在差 1 分时阻止入账。[微信支付](prompts/wechatpay-bills.md) |
| Apple 健康 | iPhone 取得所选健康指标的本地权限后按日汇总，通过独立私有入口上报；生产无 Apple 来源汇总。 | 设备授权、自动触发、真实对数和到达时间待验。[健康手册](../apple-health.md) · [健康专项](prompts/apple-health.md) |
| iPhone 足迹 | 现有设备端入口可将本人确认的到访经私有网络上报，重放会去重；生产无设备来源足迹。 | 无人值守触发与真机回执尚未核实。[足迹手册](../ios-footprints.md) · [足迹专项](prompts/ios-footprints.md) |
| Homelab 设备及应用 | 生产：真实设备、应用各为 0。本地源码：已完成采集端（`deploy/homelab-agent`）CPU/内存/磁盘及 HTTP/TCP/systemd/Docker 探针、私有入口鉴权与空值不伪造 0 隔离回归。 | 待发版后在真实主机部署采集端核对 · [Homelab 心跳手册](../homelab-heartbeat.md) · [一台设备和一个应用的真实心跳](prompts/homelab-heartbeat.md) |
| Homelab 自定义指标 | 生产：自定义采样点为 0。本地源码：已完成 `custom:` 序列采集、源时间戳/标签保留与不可达源不伪造 0 隔离回归。 | 待发版后接真实自定义指标源核对 · [Homelab 指标手册](../homelab-samples.md) · [真实指标与对应事件曲线](prompts/homelab-samples.md) |
| Homelab 通用事件 | 生产：无真实来源事件。本地源码：已完成通用事件 CLI/输入文件、时区规范化、指纹触发/恢复与私有入口防泄漏隔离回归。 | 待发版后接真实监控源验证触发与恢复 · [Homelab 事件手册](../homelab-events.md) · [通用监控源的事件与恢复](prompts/homelab-events.md) |
| 路由与代理 | 生产：无真实通路。本地源码：已完成网络通路探测（ok/degraded/down）、延迟采集、敏感地址/凭据清洗与陈旧状态展示隔离回归。 | 待发版后接真实节点验证通路与陈旧状态 · [网络通路手册](../network-paths.md) · [真实通路与陈旧数据](prompts/network-paths.md) |
| Tailscale 与 DERP | 生产：无真实节点。本地源码：已完成 `tailscale status` 直连/DERP 中继/空闲/离线转换、未知延迟不伪造 0 与敏感字段清洗隔离回归。 | 待发版后接本人 tailnet 核对 · [Tailscale/DERP 手册](../tailscale-derp.md) · [接本人 tailnet 的只读状态](prompts/tailscale-derp.md) |
| Prometheus Alertmanager | 生产：无该来源事件。本地源码：已加固 Alertmanager Webhook 解析、事件指纹归并与恢复闭环隔离回归。 | 待发版后接真实 Alertmanager receiver 核对 · [Alertmanager 手册](../alertmanager.md) · [接真实 receiver 与单条恢复](prompts/alertmanager.md) |
| Uptime Kuma | 生产：无该来源事件。本地源码：已加固 Uptime Kuma JSON Webhook 解析、测试通知返回接受 0 条与 down/up 恢复回归。 | 待发版后接真实监测项 down/up 核对 · [Uptime Kuma 手册](../uptime-kuma.md) · [一个监测项真实 down/up](prompts/uptime-kuma.md) |
| Calends 订阅日历 | 生产：11-24 已有 1 个正常 Calends 连接，工作台存有 3 条 Calends 订阅。本地源码：已完成无状态 MCP 只读同步（4 个接口，个人提醒独立不覆盖）与 `/connections` 连接配置卡片。 | 接入已完成，订阅功能完善另列 · [Calends 客户端](../../backend/src/connectors/calends/client.ts) · [Compose 配置](../../deploy/compose.calends.yaml) |
| 工作台故障 → Apple Web Push | 广州已有独立探测、订阅同步和推送，本人 iPhone 收到过测试通知（Apple HTTP 201）。 | 已接入，本轮搁置。[告警手册](../outage-alerts.md) · [历史故障演练](prompts/outage-webpush.md) |
| DeepSeek V4.1 Flash / Anthropic Claude | 生产：11-24 已有 2 条 DeepSeek 成功记录；真实邮件及私有聊天有外发保护。本地源码：已完成 DeepSeek V4.1 Flash 分级 AI 助手（7 个接口、L0–L3 治理、`⌘J` 停靠面板、预算与一键撤销审计）与脚本模型 6/6 评测回归（外部费用为零）。 | DeepSeek 本轮搁置；如另需 Anthropic，按独立权限与预算核对 · [AI 助手实现](../../backend/src/modules/ai/assistant.ts) · [合成样例上的真实模型质量、等待时间与成本](prompts/anthropic.md) |

## 内部接口与核验依据

- **当前契约。** 私有账号收藏共用来源列表、发起授权、回调、选项读写和断开。其他模块及具体字段、状态码与样例随契约生成。[OpenAPI 原件](../../contracts/openapi.json) · [脱敏样例](../../contracts/samples) · [HTTP 方法索引](http-api.md)
- **11 月 21 日历史核对。** 22:14 公网健康返回生产环境及真实时钟。22:14–22:15 经现有 SSH 对新加坡工作台 SQLite 以只读方式查询非演示连接的服务商、状态、读写能力、最近成功时间，以及各来源的行数或有无记录。运行镜像为 `adf108aef391`，私有聊天库就绪接口返回 200。广州隧道为 active，接收器、NapCat 和监控容器均在运行。统计只取状态与计数。此次没有发起授权、触发来源同步、读取个人正文、重启或发信。[环境与核对记录](../project-context.md) · [生产装配](../../backend/src/cli/cloud-mail.ts)
- **账号之外的能力。** 腾讯云主机、加密卷、DNSPod、Caddy/Let's Encrypt 和密码加 TOTP 支撑部署与访问。教务快照已有实测，手动日记和订阅提醒使用工作台记录。AsterGate 用途待定，智能家居、摄像头、报销在产品计划中暂缓。[部署记录](../cloud-mail.md) · [已确认的产品范围](../../Stone-House-UI/Stone-House-Design-Plan.md)

下次交接时，可在新加坡的工作台库用 SQLite 只读连接（`mode=ro`）执行下列统计。每行对应一种实际连接状态。课表数量来自 `courses` 的 `ics_snapshot` 记录与关联的 `course_meetings`。长期畅课还需同时核对运行容器的 `STONE_SZU_ENABLED` 和 `szu_profile` 行数。

```sql
SELECT provider, adapter, status, can_read, can_send_as_self, COUNT(*) AS accounts,
       MAX(strftime('%Y-%m-%d %H:%M', last_success_at / 1000,
                    'unixepoch', '+8 hours')) AS latest_success_beijing
FROM connections
WHERE is_demo = 0
GROUP BY provider, adapter, status, can_read, can_send_as_self
ORDER BY provider, status;
```

**2026-11-24 自动收藏开发前的本地回归记录（历史）。** 当时导出的 OpenAPI 涵盖 **147 条路径、175 个操作**（关闭开发路由后 **138 条路径、165 个操作** + 3 个私有运维接口）与 **96 份脱敏样例**。全仓库隔离回归全部通过：后端类型检查通过、`npm --prefix backend test` **34 个测试文件 469/469 通过**（含 `wechat-edge.test.ts` 20/20、`ai-assistant.test.ts`、`calends.test.ts`）、`npm --prefix backend run ai:eval` **6/6 通过**（脚本模型，外部调用费用为零）；前端类型检查、`check:styles`（**65/65**）、`check:copy`（**22/22**）与 `npm test` **22 个测试文件 152/152 通过**；边缘与部署回归通过 `node --test`（Homelab 采集器、账单监听、故障监控）**32/32**、畅课 Python 单测 **30/30**、工作台发布单测 **4/4**、边缘接收器发布单测 **10/10**。上述结果均来自本机隔离环境，尚未发布至新加坡/广州生产；线上现有状态以各来源行「生产」记录为准。[回归用例](../../backend/test) · [AI 评测脚本](../../backend/scripts/ai-eval.ts) · [环境与复验总览](../project-context.md)
