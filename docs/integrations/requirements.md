# 接入方式与逐项验收

2026-11-24。所有者要求在来源平台一次授权或配置后，由工作台自动更新本人所选数据。收藏的正常动作是本人在来源 App 收藏，稍后在工作台看到同一条。首轮与定期同步均需有来源、条数和成功时间。新加坡正式版已完成 20:13 的联合发布核对。三家收藏账号尚待授权，付费调用另行确认。[正式回执](../ops/production-status.md)。生产基线取自北京时间 14:09 的只读盘点。[生产盘点](../ops/production-status.md) · [连接使用说明](life-and-collections/saved-connections.md) · [接口索引](http-api.md)

## 本轮 method 与验收结果

| 来源 | 一次配置后的自动范围 | 已有证据与待验事项 |
| --- | --- | --- |
| YouTube | Google 用户 OAuth 只读授权，选择本人创建的播放列表或「喜欢的视频」。首次同步后每 6 小时刷新；官方接口限制「稍后观看」及观看历史。 | 本机工作台和模拟 Google 验证授权、选择与分页。真实频道授权、生产首轮及后续新增到达时间待验。YouTube 与 Gmail 的 Google Cloud 项目独立。[YouTube 专项](../archive/prompts/youtube.md) |
| X | 本人 OAuth 与持续访问权限，选「我的书签」后每日刷新。平台开发者应用须具备书签权限，启用前确认计费。 | 本机从授权、两页书签到断开已走通，来源响应使用合成数据。真实应用资格、支出额度与生产同步时间待验。[X 专项](../archive/prompts/x-posts.md) |
| 知乎 | 私有部署配置本人 Access Secret，确认费用并选择公开收藏夹后每日刷新。公开夹发现当前按官方示例请求 20 个；所选夹内容按游标翻页。 | 本机从费用确认、公开夹选择、后台读取两页到收藏库成功时间均已验。私密夹不在授权范围，支持的条目为回答、文章、问题、想法及视频。本人额度、实际夹和生产周期回执待验。[知乎专项](../archive/prompts/zhihu.md) |
| GitHub 作品集 | 配置一个公开用户名，使用 GitHub REST API 立即获取公开仓库，之后每 6 小时刷新。作品展示由本人选入，仓库发现可在浏览器关闭后运行。 | 匿名公开请求读到 8 个候选；独立数据库、实际作业与合成 REST 验过到期刷新、重启、限流及保留手写介绍。14:09 生产盘点的仓库数为 0，本人账号的定时回执待验。[GitHub 专项](../archive/prompts/github-public.md) |

三种账号收藏在私有工作台的「连接」中启用，清单初始为空。后台只读所选范围，一轮读取完整后更新收藏。生产授权凭据和收藏索引留在新加坡主加密卷，Mac 私有实例有独立存储。真实验收在本人授权并选择范围后进行，以本人在平台正常收藏、工作台自动发现及下个周期的结果为准。交接记录保留脱敏数量、时间、授权范围与费用状态。[私有配置](life-and-collections/saved-clients.md) · [同步作业](../../backend/src/modules/collections/saved-sync.ts)

YouTube 与 X 对读列表或翻页时的 401 会尝试刷新一次。X 对计费不足和限流给出不同的恢复方式，知乎用免费额度查询验证密钥并保留发现范围之外的旧选择。GitHub 刷新遇到仓库列表 404 或异常分页链接会保留原有候选；本人档案不存在单独处理。公开 GitHub API 已用一个公开示例账号分两页取回 8 个不同仓库。飞书本人附件显示与指定群按需下载的授权条件见[飞书使用说明](messaging/feishu-chat.md)。

## 其他内容来源的官方权限

以下来源仍在需求清单。公开开发者材料尚未证实 Stone House 能申请相应个人数据范围，当前停止该项直连开发；已有链接处理的证据见本文历史段。

| 来源与目标 | 已核实的官方对象和当前缺口 |
| --- | --- |
| 抖音本人收藏视频 | 旧版 `video.list` 与作者作品相关；指定经营任务可查用户对指定视频的收藏状态。当前名为 `item.like` 的权限及个人收藏夹枚举资质未核实。[抖音专项](../archive/prompts/douyin.md) |
| 小红书本人笔记收藏夹 | 商家小程序和服务商有业务授权流程。普通用户的收藏夹及其条目列表权限未核实。[小红书专项](../archive/prompts/xiaohongshu.md) |
| 哔哩哔哩本人视频收藏夹 | 官方开放平台提供应用授权、公开用户与稿件信息。个人收藏夹列表和夹内视频的授权权限未核实。[哔哩哔哩专项](../archive/prompts/bilibili.md) |
| 微信「我 → 收藏」中的公众号文章 | 已核实的小程序收藏回调作用于当前页面。允许第三方列出读者本人微信收藏文章的官方接口与资质未核实。[公众号专项](../archive/prompts/wechat-articles.md) |
| 网页、个人博客 | 原站公开 HTML 可用于阅读已知页面；现有实现没有可授权读取的跨站个人收藏清单。若存在具体书签服务，需对该服务单独核实。[网页与博客专项](../archive/prompts/web-articles.md) |

## 账本与个人消息

本人按月从一个或两个支付平台选择官方账单。账本页与助手共用单文件预览、确认、放弃接口。后端独立核对每份的金额和笔数，重叠交易按来源去重，部分失败按导入 ID 恢复。前端双入口、iPhone 选取和生产账单核对待验。[月账单导入与恢复](life-and-collections/bills-automation.md)

| 来源与目标 | 官方能力与当前处理 |
| --- | --- |
| 支付宝本人完整消费、转账、收入 | 会员授权、商家对账、已知流水的单笔查询与汇总有文档。可搜索交易的专门接口另有聚石塔等条件，普通个人开发者资格与本人全账户覆盖均未证实。本轮暂停。[支付宝专项](../archive/prompts/alipay-bills.md) |
| 微信支付本人钱包流水 | 微信支付已开放商户交易账单及资金账单。可给第三方持续读取本人消费者钱包完整流水的授权未核实，本轮暂停。[微信支付专项](../archive/prompts/wechatpay-bills.md) |
| QQ 大号既有私聊、各群直接 @ 大号、两指定群全量 | 腾讯机器人 API 的身份是机器人，覆盖发给该机器人的私聊、群中对它的提及，以及获准开启全量事件的群。项目未核实个人大号可用的官方接口。11 月 24 日广州独立 NapCat 核对了大号及两个群。随后所有者取消大号接入，生产改用原小号和原连接，正文经隧道进入新加坡加密聊天盘。[账号选择与接入方法](messaging/qq-chat-read.md) |
| 个人微信聊天 | 阅读及本人发送由所有者自行处理。公众号文章收藏、微信支付钱包均为独立需求。[微信阅读历史](../archive/prompts/wechat-chat-read.md) · [本人发送历史](../archive/prompts/wechat-chat-send.md) |

## 设备、校园及其他来源

| 来源 | 自动化发生在哪里 | 已有证据及剩余条件 |
| --- | --- | --- |
| Apple 健康 | iPhone 本地取得本人授权的步数、锻炼分钟数，按日汇总后通过获准的私有网络上报。 | 本机工作台读取到 6,543 步、28 分钟；仅有浏览器与隔离上报证据。iPhone 健康权限、设备自动化触发、可达路径及实际到达时间待验。[健康手册](life-and-collections/apple-health.md) |
| iPhone 足迹 | 现有入口接收设备上本人确认的地点与日期。本地设备触发和授权条件单独核对，持续云端轨迹读取未核实。 | 同次重放与再次到访的本机接纳数为 1、0、1。无人值守到访的真机触发与到达时间待验。[足迹手册](life-and-collections/ios-footprints.md) |
| Homelab、路由与告警 | 本人主机／网络节点采集，或由 Alertmanager、Uptime Kuma 推送事件；独立范围凭据走获准的私有入口。 | 已在回环环境验证故障与恢复、过期停报、真正的 0 和未知延迟；Kuma 测试通知新增事件数为 0。实际节点、规则与原监控回执待核。[设备](../archive/prompts/homelab-heartbeat.md) · [指标](../archive/prompts/homelab-samples.md) · [事件](../archive/prompts/homelab-events.md) · [通路](../archive/prompts/network-paths.md) · [Tailscale](../archive/prompts/tailscale-derp.md) · [Alertmanager](../archive/prompts/alertmanager.md) · [Kuma](../archive/prompts/uptime-kuma.md) |
| 飞书、网易 163 | 飞书使用用户 OAuth 与获准会话读取范围。163 使用账户专用授权码，经 TLS IMAP 只读收信。 | 本地已验飞书 v3 及刷新、163 重复同步与转待办。两个来源生产均未绑定，实际授权与首轮回执待验。飞书本人发送单独审批。[飞书读取](../archive/prompts/feishu-read.md) · [本人回复](../archive/prompts/feishu-send.md) · [163](../archive/prompts/netease-163.md) |
| 深大畅课 | 本人通过私有连接页授权后，新加坡专用浏览器可读取学生网页上的本学期课程、作业与个人有效截止，两次后台读取至少间隔 180 分钟。 | 隔离环境验证逐课覆盖从 5/6 更新为 6/6，私人已处理及提醒保留。正式账号首轮与跨天结果以生产台账为准。[畅课手册](campus-and-mail/szu-changke.md) · [生产台账](../ops/production-status.md) |
| Anthropic | 模型由工作台在获准场景调用。 | 脱敏脚本模型的事实、引用、完成度均为 6/6。真实模型、地区和预算尚待批准，外部真实运行未验。[Anthropic 专项](../archive/prompts/anthropic.md) |

广州 QQ 小号已于 18:12 恢复，按指定群、直接 @ 和私聊收信。已有私聊回复已获准并在两端核对。[接入说明](messaging/qq-chat-read.md) · [发送权限](messaging/qq-chat-send.md)

## 已接入，本轮搁置

| 来源 | 最近可核实的生产回执 |
| --- | --- |
| [Gmail](../archive/prompts/gmail.md)、[QQ 邮箱](../archive/prompts/qq-mail.md)、[深大学生邮箱](../archive/prompts/szu-mail.md) | 2 + 1 + 1 个非演示账号最近同步成功。 |
| [教务课表](campus-and-mail/szu-changke.md) | 已导入 9 门课、12 个时段。 |
| [Calends 订阅](../../backend/src/modules/ledger/calends.ts) | 已同步 3 条。订阅功能完善另列。 |
| [DeepSeek](../../backend/src/connectors/ai/model.ts)、[Apple Web Push](../archive/prompts/outage-webpush.md) | 有 2 次模型成功记录及本人 iPhone 接到测试通知的历史回执。 |

## 历史实现与本机回执

| 旧入口 | 已有证据 |
| --- | --- |
| 文章、视频链接与 iPhone 分享 | 公开 Python 教程及哔哩哔哩视频可读取。七个真实公众号文章页面中六个超过 3 MiB、一个受限，未取得正文成功回执。X／YouTube 的匿名网页抓取当时超时，小红书／抖音当时仅有固定样本。Chrome 中已验 `#share=` 登录恢复、取消新增 0、确认新增 1 和重复去重；无 iPhone 真机回执。[历史分享入口](life-and-collections/ios-share.md) |
| 账单目录监听 | 隔离 Chrome 和 API 都实测差 1 分禁止确认、入账 0 笔，缺官方汇总暂停自动确认。监听器的自动确认与本人按次确认分别验收。[账单对账记录](life-and-collections/bills-automation.md) |
| QQ 大号第三方桥接 | 独立接收器、回环 OneBot 与临时双库核对到实时 3 条、补读 1 条。小号和大号交叉绑定返回 409。两个选定群属于既往需求，本次没有登录大号或启用第三方客户端。[历史隔离记录](messaging/qq-chat-read.md) |
