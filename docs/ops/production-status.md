# Stone House 生产环境与外部来源接入活台账（Production Status）

> **全仓唯一实时运维台账**：本文档集中维护腾讯云生产基础设施、加密存储卷状态、各外部来源的线上真实绑定进展及只读巡检方法。历次版本发布的镜像摘要与回归流水已统一归口至 [CHANGELOG.md](../../CHANGELOG.md)。

---

## 1. 腾讯云生产基础设施与存储拓扑

| 资源名称 | 地域与规格 | 角色定位与存储挂载关系 | 关联运维手册 |
| --- | --- | --- | --- |
| **新加坡主工作台主机** | 新加坡三区 · Ubuntu 1 台 | 公网入口 `https://stonehousedesk.cn`（DNSPod 解析，Caddy TLS 80 $\rightarrow$ 443 + HSTS）反代至本机 `127.0.0.1:5175`；同机环回运行无状态订阅服务 `Calends`（`127.0.0.1:8787`）；Mac 可经 `./deploy/open-workbench.sh` 建立 SSH 私有管理隧道 | [服务器运维手册](server-ops.md) · [新加坡工作台手册](cloud-mail.md) |
| **系统盘主加密卷** | 新加坡实例系统盘 · LUKS2 | 宿主机文件卷 `/var/lib/stone-house/mail.luks` 解锁挂载至 `/srv/stone-house-private`（容器内 `/data`），存放工作台主库、只读邮箱库与加密连接凭据；系统盘开启每日自动快照备份（保留 3 天） | [解锁脚本](../../deploy/unlock-volume.sh) |
| **独立私有聊天云盘** | 新加坡三区 · 10 GB 高性能云硬盘 | 独立 LUKS2 加密卷挂载至 `/srv/stone-house-chat`（容器内 `/chat/chat.db`），物理隔离存储飞书、QQ、微信真实会话正文、草稿、头像与聊天媒体；经 `deploy/check-chat-volume.sh` 校验通过后挂载（当前订单有效期需在到期前续费并规划独立冷备） | [聊天卷编排](../../deploy/compose.chat.yaml) · [挂载记录](verification/feishu-disk-attached.jpg) |
| **广州国内边缘节点** | 广州 · Linux 1 台 | 无任何公网业务监听端口，通过“只进不出”SSH 隧道回连新加坡上报入站消息与长轮询指令；部署 NapCat（原 QQ 小号在线）、`wechat-agent`（W1）及独立公网探测 + Apple Web Push 故障监控容器 | [边缘桥接手册](edge-bridge.md) · [故障告警手册](outage-alerts.md) |

---

## 2. 外部来源线上绑定与验收矩阵

> 合规红线与暂停直连范围见 [what-we-not-do.md](../what-we-not-do.md)；各平台详细授权条件见 [接入总表](../integrations/README.md) 与 [逐项需求表](../integrations/requirements.md)。

| 领域与来源 | 线上生产实况（新加坡 / 广州） | 本地源码能力基线 | 下一步真实环境动作 |
| --- | --- | --- | --- |
| **个人邮箱**（Gmail / QQ / 深大企业邮 / 163） | **4 个账号在线正常同步**（Gmail×2、QQ×1、深大×1）；163 未绑定 | 大邮箱分页、原未读状态保持、转待办去重、撤权流转与 163 IMAP 适配已全量通过 | 已接入账号稳定运行；163 按需绑定 · [本机邮箱](../integrations/campus-and-mail/personal-mail.md) · [云端邮箱](cloud-mail.md) |
| **深大教务课表** | **已上线**（9 门课、12 个排课时段，重复导入新增为 `0`） | 支持标准 ICS 与深大教务 PNG + 课程卡原文转换预览导入 | 已稳定投产 |
| **深大畅课（LMS）** | 11 月 25 日新加坡正式版已绑定 1 个长期账号。15:58:30 已通过校方验证，课程与作业等候首轮成功读取 | 两次后台读取至少间隔 180 分钟，课程与作业同步保留个人提醒和已处理状态 | 核对 18:56:54 排期后的实际回执、逐课覆盖与待交截止，再验跨天续期 · [畅课手册](../integrations/campus-and-mail/szu-changke.md) |
| **QQ 消息（广州 NapCat）** | **原小号在线**。接收两个指定群、@小号及既有私聊，图文与头像存于独立聊天卷。本人仅授权已有私聊的纯文本回复。11 月 29 日 18:21 修复接收器误拒绝私聊后，已核实广州运行时的授权范围。大号实例已停用 | 连接管理可开启或关闭私聊回复。广州活动版本在隔离测试中完成一次私聊调用并取得模拟回执，群聊调用为零。首屏贴底、回到首条未读、图片优先拉取与断线缺口补读均已上线 | 核对本人下一次私聊的真实 QQ 消息编号，以及真机 iPhone 会话浏览与图片加载 · [QQ 读取](../integrations/messaging/qq-chat-read.md) · [QQ 发送](../integrations/messaging/qq-chat-send.md) |
| **飞书消息** | 新加坡已绑定 OwnWay 的 Stone House 自建应用，状态正常。飞书 1.0.1 于 11 月 25 日 17:49 发布 | 1 个真实账号，只读，截至 17:52 已同步 4 个会话共 10 条消息，11 项同步记录均成功，包含单聊、群聊和群列表。个人发送已关闭 | 生产令牌续期等待自然到期后核验 · [飞书手册](../integrations/messaging/feishu-chat.md) |
| **个人微信（广州 W1）** | 尚未绑定真实登录态 | 独立进程 `wechat-agent.mjs`、模拟驱动、`recallOf` 撤回同步与风控持久熔断已完成全链路验证 | 待选定 W2 真实驱动并按小号 48h 只读观察期方案推进 · [微信节点](../integrations/messaging/wechat-edge.md) |
| **Calends 订阅日历** | **1 个正常只读连接在线**，已同步 3 条 Calends 订阅；12 色订阅可视化与真实品牌图标已随 `022a2c6dfa2b` 上线 | 同机环回无状态 MCP 只读同步 + 工作台独立续费提醒 + 12 色订阅可视化 | 持续运行 |
| **官方收藏与作品集**（YouTube / X / 知乎 / GitHub / `/projects`） | 私有管理接口、公开作品集 `/projects`（含 CS336 项目）、11+1 自动归类与 3D 知识星图已随 `022a2c6dfa2b` 上线。公开目录现可直接试玩 [CS61A Ants](https://stonehousedesk.cn/projects/cs61a/) 和查询 [CS61B NGordnet 词频](https://stonehousedesk.cn/projects/cs61b/)。GitHub 已绑定 `SZUtwistzz`，首次成功同步 14 个公开仓库；YouTube 已完成首轮同步，4 个清单共 5 条收录，去重后 2 个视频；X 已完成首轮同步，「我的书签」共 6 条，已在收藏库逐条匹配；知乎已绑定并保存 4 个公开收藏夹，首轮遇到额度或频率限制，已读完 1 个夹并暂存 2 条，尚未发布到收藏库 | YouTube（6h）、X 书签（24h）、知乎公开收藏夹（24h）增量同步与 GitHub 公开仓库定时刷新就绪 | GitHub 与 YouTube 待核对下一次 6 小时后台刷新；X 待核对下一次 24 小时后台刷新；知乎待后台续读后核对首轮去重条数 · [收藏连接](../integrations/life-and-collections/saved-connections.md) |
| **支付宝 / 微信支付账单** | 新加坡生产浏览器已在登录态实测账本页与 AI 助手的「导入月账单」入口。2026-11-25 发布后只读核对，正式库有 0 笔交易、0 个导入批次 | CSV / XLSX / GBK / 加密 ZIP 内存解析、**0 分误差对账**（差 1 分即拦截）与 `deploy/bills-agent` 本地目录监听就绪 | 用本人导出的真实账单批次核对 0 分对账与重复导入去重 · [账单手册](../integrations/life-and-collections/bills-automation.md) |
| **iPhone 健康、足迹 & 分享** | 11 月 29 日新加坡为已配对的 iPhone 开启 Overland 私网补传。19:56 已收到当天 200 个真机定位点。21:56 发布高德底图修复，已在登录后的 Mac Safari 当天足迹核对路名和地点标注。初始化曾返回 502，刷新后成功。公开地标逆地址查询通过 | 本机联调验证了定位令牌鉴权与重发去重。PWA 系统分享表单已就绪 | iPhone 地图手势、长时锁屏补传、PWA 主屏图标和分享菜单待真机核对 · [足迹配对](../integrations/life-and-collections/location-tracking.md) · [健康](../integrations/life-and-collections/apple-health.md) · [iOS 分享](../integrations/life-and-collections/ios-share.md) |
| **Homelab 观测 & 故障推送** | 11 月 26 日 23:46 新加坡正式版 `5d76afaeb33e` 已上线多盘存储、真实独显优先过滤与 24h 云端 Tailscale 观测/接收器。新加坡服务器已上报三卷真实容量（系统盘 `/` 58.9 GB、主加密卷 3.8 GB、聊天加密卷 9.7 GB），广州服务器已上报系统盘 `/` 38.7 GB。新加坡节点 `stonehouse-sg` 已加入 Tailnet，启用常驻 `stonehouse-tailscale-derp`（含主动 RTT 探测）与 `stonehouse-homelab-receiver`（端口 `18765` 仅绑 Tailscale 地址，同时承接 Windows 与 iPhone 上报及锁屏静默 `/iphone/ping`），Mac 上旧网络观测器与旧 iPhone 接收器已停用。红米 K70 待加入私网。 | 两台服务器使用 systemd 每 60 秒采集，个人 Mac 使用 LaunchAgent；新加坡 24h 独立观测 Tailnet 并承接 Windows/iPhone 采样，不再依赖 Mac 常开。广州至 iPhone 的 Apple Web Push 已有独立真机验证。 | Windows 解压运行新版 `StoneHouse-Windows-Monitor-v2.zip` 切换至新加坡多盘上报；iPhone 按手册在 Shadowrocket 固定 `*.tailscale.com` 分流并配置 `/iphone/ping` 快捷指令 · [设备接入与状态口径](homelab/homelab-heartbeat.md) |
| **HouseBot 单流全天候助手** | **12 月 6 日 17:13 随 `dbcc5070f6b0` 上线**（`stone-house-workbench-1` 与 `stone-house-assistant-1` 均 `healthy`，回滚点 `fe09b8f68b95`）；DeepSeek V4.1 Flash 在线可用，匿名 `/v1/assistant/memory-files` 返回 `401` | 首页与 `⌘J` 共享单一永续主对话流、一句话 Routine、记忆系统 V2（`/memories` 分层树、`memory_tool`、混合召回、三阶段原子 Dreaming、结构化检查点与助手设置「记忆目录」UI）、FTS5 + 向量 RRF 混合检索、L1 直发 / L2 预览 / L3 硬阻断 | 正式浏览器与真机 iPhone PWA 核对助手设置「记忆目录」查看与忘记交互，及开启外部 Embedding 时的向量召回效果 |

---

## 3. 生产数据库只读安全盘点标准方法

巡检新加坡线上连接状态时，**严禁触发第三方重连、读取个人消息/邮件正文或手工写入数据库**。统一经既有 SSH 隧道以 SQLite 只读模式（`mode=ro`）统计非演示连接元数据：

```sql
SELECT provider, adapter, status, can_read, can_send_as_self, COUNT(*) AS accounts,
       MAX(strftime('%Y-%m-%d %H:%M', last_success_at / 1000,
                    'unixepoch', '+8 hours')) AS latest_success_beijing
FROM connections
WHERE is_demo = 0
GROUP BY provider, adapter, status, can_read, can_send_as_self
ORDER BY provider, status;
```

- 课表快照数量核对 `courses`（`ics_snapshot`）与关联 `course_meetings` 计数；
- 长期畅课状态需同时核对容器环境变量 `STONE_SZU_ENABLED` 与 `szu_profile` 表行数；
- 每次完成线上镜像切换或真实账号首绑验收后，更新本页第 2 节状态行，并将当次镜像摘要与详细测量数据追加至 [CHANGELOG.md](../../CHANGELOG.md)。
