# Stone House 外部来源接入总清单（`docs/integrations/`）

> 本目录汇总 Stone House 所有外部数据源的官方权限核实依据、首次授权方式、合规边界与专项操作手册。
> - **线上实时绑定与运行状态**：见唯一活台账 [../ops/production-status.md](../ops/production-status.md)
> - **暂停直连与明确不做红线**：见 [../what-we-not-do.md](../what-we-not-do.md)
> - **分批授权上线指引**：见 [owner-rollout-plan.md](owner-rollout-plan.md) · [逐项需求与合规证据](requirements.md) · [HTTP 接口逐项索引](http-api.md)

---

全天候助手可以根据工作台事件、回顾时刻和已授权目录的变化推进委托。[全天候个人助手使用手册](personal-assistant.md)

## 1. 接入分类原则

1. **私有账号直连来源**：在私有工作台「连接」页（`localhost:5175/connections`）完成本人授权、确认平台费用（如适用）并勾选同步清单；撤回授权时自动清理来源专属内容并保留手写备注。
2. **边缘桥接来源（广州节点）**：QQ 与微信经广州边缘节点在“只进不出”SSH 隧道内上报入站消息与媒体，严格执行小号先行、白名单过滤、发送限速与风控持久熔断。
3. **本机与设备单向上报来源**：iPhone 健康/足迹与 Homelab 监控探针均使用最小范围 `shi_*` 令牌向私有入口上报（公网域名一律返回 `404`）。

---

## 2. 邮箱、消息与深圳大学校园生态

| 来源 | 接入协议与合规边界 | 专项运行手册 |
| --- | --- | --- |
| **Gmail / QQ 邮箱 / 深大企业邮 / 163** | Gmail 走只读 OAuth；其余走专用密码/授权码 TLS IMAP 只读同步（保持原邮箱未读状态） | [Mac 本机邮箱](campus-and-mail/personal-mail.md) · [新加坡云端邮箱](../ops/cloud-mail.md) |
| **深大教务课表** | 标准 ICS 或深大教务桌面版 PNG + 课程卡原文转换，预览差量后幂等导入（重复确认新增为 `0`） | [课表转换入口](../../frontend/src/live/SzuImageImport.tsx) |
| **深大畅课（LMS）** | 本人账号私有套接字低频只读同步课程与作业 DDL，强制执行 $\ge 180$ 分钟最小轮询间隔 | [畅课核验与运维手册](campus-and-mail/szu-changke.md) |
| **飞书消息** | 企业自建应用用户 OAuth v3 换令牌与刷新、获准群附件下载，独立校验读取与本人回复权限 | [飞书接入与验收手册](messaging/feishu-chat.md) |
| **QQ 消息（广州 NapCat）** | 广州节点登录指定小号（白名单群/@小号/既有私聊），图文与头像存入 10 GB 独立聊天加密卷；大号实例停用且代码层禁发（`403`） | [QQ 读取与图文手册](messaging/qq-chat-read.md) · [QQ 本人发送边界](messaging/qq-chat-send.md) · [广州边缘桥接](../ops/edge-bridge.md) |
| **个人微信（广州 W1）** | 独立进程 `wechat-agent.mjs`，支持 `recallOf` 撤回同步、只读观察期与风控持久熔断 | [微信边缘架构](messaging/wechat-edge.md) · [微信只读手册](messaging/wechat-chat-read.md) · [微信发送边界](messaging/wechat-chat-send.md) |

---

## 3. 收藏、作品集、生活记录与账单

| 来源 | 接入协议与合规边界 | 专项运行手册 |
| --- | --- | --- |
| **YouTube / X / 知乎官方收藏** | 本人授权后按所选播放列表/书签/公开收藏夹定时增量同步（X 与知乎需显式确认平台计费） | [收藏连接使用说明](life-and-collections/saved-connections.md) · [应用凭据与回调配置](life-and-collections/saved-clients.md) |
| **GitHub 公开仓库 & `/projects`** | 按绑定用户名每 6 小时刷新公开仓库候选；`/projects` 独立静态托管公开课程/工程作品 | [公开作品集视图](../../frontend/src/pages/PublicPortfolioPage.tsx) |
| **公开网页 & iPhone 系统分享** | SSRF 防护抓取 + Readability 衬线排版；抖音/小红书/B站/公众号无个人收藏列表官方接口，保持**暂停直连**，单链受限时诚实降级为「仅保存链接」 | [iPhone 分享手册](life-and-collections/ios-share.md) · [各平台核实证据](requirements.md) |
| **支付宝 / 微信支付账单** | 无消费者全量实时流水官方个人接口（暂停直连）；本人会话按月选择官方导出的 CSV/XLSX（外层 ZIP 先本机解压），逐份预览及确认。差 1 分或 1 笔拦截，按批次重试 | [月账单导入手册](life-and-collections/bills-automation.md) |
| **Apple 健康 & iPhone 足迹** | iPhone 本地授权后通过快捷指令携带 `shi_` 限范围令牌经私有入口幂等上报 | [Apple 健康手册](life-and-collections/apple-health.md) · [iPhone 足迹手册](life-and-collections/ios-footprints.md) |
| **iPhone 后台定位 & 订票邮件** | 开源后台定位 App（Overland，备选 OwnTracks）携带 `locations` 令牌经私有入口批量上报；只存时间、经纬度、精度、速度与出行方式。地图底图与停留点名称来自高德（家和宿舍不查）。已连接邮箱里来自 12306、航司、携程等订票方的邮件，在本机按规则识别为行程，不外发模型 | [后台定位、高德地图与订票邮件手册](life-and-collections/location-tracking.md) |

---

## 4. 订阅日历、Homelab 与分级 AI

| 来源 | 接入协议与合规边界 | 专项运行手册 |
| --- | --- | --- |
| **Calends 订阅日历** | 新加坡同机环回 `127.0.0.1:8787/mcp` 无状态只读同步，个人续费提醒分表独立保存 | [Calends 客户端实现](../../backend/src/connectors/calends/client.ts) |
| **Homelab 探针与监控 Webhook** | `deploy/homelab-agent` 心跳/指标/通路/代理测速/Tailscale DERP 采集，以及 Alertmanager / Uptime Kuma 告警归并恢复与 Apple Web Push 故障推送 | [心跳](../ops/homelab/homelab-heartbeat.md) · [指标](../ops/homelab/homelab-samples.md) · [事件](../ops/homelab/homelab-events.md) · [通路](../ops/homelab/network-paths.md) · [代理测速](../ops/homelab/proxy-probe.md) · [Tailscale](../ops/homelab/tailscale-derp.md) · [Alertmanager](../ops/homelab/alertmanager.md) · [Uptime Kuma](../ops/homelab/uptime-kuma.md) · [故障推送](../ops/outage-alerts.md) |
| **DeepSeek V4.1 Flash / Anthropic Claude** | `⌘J` 打开 HouseBot 对话与 `/settings#ai` 预算治理，强制执行 L0–L3 边界与私有邮件/聊天禁外发保护 | [HouseBot 对话实现](../../backend/src/modules/ai/assistant.ts) · [安全策略](../../SECURITY.md) |
