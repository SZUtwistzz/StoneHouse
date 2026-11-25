# Stone House 变更日志（CHANGELOG）

> 本文件按北京时间倒序统一归口记录 Stone House 的正式生产发布回执、架构里程碑、接口契约演进与全量回归节点。日常规范与架构文档不再重复堆叠历史镜像摘要或阶段测试计数；当前实时线上资源与来源绑定状态请查阅唯一活台账 [docs/ops/production-status.md](docs/ops/production-status.md)。

---

## 2026-11-25

### 11:42 · GitHub 公开仓库首次生产同步

新加坡正式版绑定 `SZUtwistzz`。首次请求返回 `GITHUB_UPSTREAM_ERROR`，在确认上游恢复后通过作品集页面重试。北京时间 11:42:23，正式库连接状态为 `ok`，页面显示 14 个公开仓库。逐项比对正式库与 GitHub 官方接口，14 个仓库的全名和原链接全部一致。下一次 6 小时后台刷新待验。

## 2026-11-24

### 22:12 · 新加坡工作台与广州接收器：QQ 会话打开与图片加载提速发布
- **发布标识**：发布编号 `43ade578319c...`（上一版 `d9fdefd0cbba`）；新加坡工作台镜像 `sha256:636e2bc8ace6...`；广州接收器摘要 `c32ecf3a7761...`。
- **核心改进**：
  - 原 QQ 小号进入群聊首屏直接贴底展示最新消息（首屏贴底偏差 0 px），支持一键跳回进入前的第一条未读并保持补读位置；
  - 图片按原始宽高比占位防抖动，通过 `POST /v1/chat/activity` 上报视口内最多 30 条可见消息优先拉取当前屏幕图片。
- **验收与实测摘要**：
  - 自动化门禁：后端 619 项、前端 181 项、发布管理器 5 项、广州选择器 13 项、独立监控 10 项通过；双会话 SSE/SQLite 集成通过；`check:styles` 64/64、`check:copy` 22/22。
  - 双端模拟：桌面 `1440×900` 与手机 `400×844`（模拟 80 ms 延迟）点击至文字绘制 P90 分别为 `115.1 ms` 与 `114.9 ms`。
  - 生产校验：双 LUKS2 加密卷完成旧 $\rightarrow$ 新 $\rightarrow$ 旧读写兼容验证；匿名读会话/媒体返回 `401`，公网访问广州媒体入口返回 `404`；独立聊天盘实抽缩略图与头像解码正常。详见历史方案 [2026-11-24-qq-chat-opening-and-image-speed.md](docs/archive/plans/2026-11-24-qq-chat-opening-and-image-speed.md)。

### 20:13 · 图文媒体、飞书附件与「中央客厅」品牌图标联合发布
- **发布标识**：发布编号 `d9fdefd0cbba...`（上一版 `b5608ba7fa99`）；新加坡工作台镜像 `sha256:7b6c3fb6ec33...`；广州接收器摘要 `7d7fab335e47...`。
- **核心改进**：
  - 正式站切换为 `Stone-House-Icons.zip` 中的「中央客厅」标志，覆盖登录页、公开作品集、Favicon、Apple Touch Icon 与 PWA 清单；
  - 部署 QQ 图文顺序渲染、同名成员独立头像、单图重试、广州媒体补读与获准群飞书附件下载接口。
- **验收摘要**：后端 613 项、前端 175 项、102 份脱敏样例校验通过；广州原小号在线并解码独立聊天盘图片与头像成功，大号实例保持停止。

### 18:12 · 官方收藏后台同步与 GitHub 公开作品集定时刷新发布
- **发布标识**：发布编号 `b5608ba7fa99...`（上一版 `32cdd21f6bc0` / 镜像 `9e75141e4426`）；新加坡工作台镜像 `sha256:c9f2198e01ae...`。
- **核心改进**：
  - 新增私有收藏账号管理 `/v1/collections/saved-accounts/*`（5 路径 / 6 操作，公网返回 `404`，私有未登录返回 `401`），支持 YouTube 自建列表/喜欢视频（6h）、X 书签（24h）、知乎本人公开收藏夹（24h）增量同步与 `If-Match` 乐观锁保护；
  - 新增 GitHub 公开仓库按绑定用户名每 6 小时后台自动刷新；
  - 恢复广州 NapCat 小号接收器（摘要 `ccc6e0232492...`），严格按两个指定群、@小号及既有私聊过滤收信。
- **补充本地可视化能力（待单独发版）**：
  - 完成订阅与账单 Calends 式 12 色高饱和可视化图表（手写 SVG 零新依赖，`check:styles` 65 $\rightarrow$ 64，见 [2026-11-24-finance-subscription-viz.md](docs/archive/plans/2026-11-24-finance-subscription-viz.md)）；
  - 完成 `/collection` 顶部 WebGL 3D 知识星图与无障碍 2D 降级星图（懒加载独立 chunk，见 [2026-11-24-collection-overview-3d.md](docs/archive/plans/2026-11-24-collection-overview-3d.md)）。

### 全站 Claude 风格前端重构收官（PR-2a · PR-0 至 PR-10）
- 完成暖纸底 `#FAF9F5` + 衬线标题排版体系、`frontend/src/components/ui/` 17 个基础组件、`⌘K` 搜索 / `⌘J` 停靠式 AI 助手 / `⌘\` 侧栏折叠统一快捷键注册表；
- 落地 `L-主` / `L-源` / `L-设` 三层文案治理与自动化防回退门禁（内联样式从 `910` 压降至 `64`，主界面禁用词命中从 `81` 压降至 `22`）。详见 [design-system.md](docs/architecture/design-system.md) 与归档记录 [2026-11-23-frontend-claude-style-refresh.md](docs/archive/plans/2026-11-23-frontend-claude-style-refresh.md)。

---

## 2026-11-22 ~ 2026-11-23

- **停靠式分级 AI 助手（7 操作）**：接入 DeepSeek V4.1 Flash（默认）与 Anthropic Claude，落地 L0 自动只读查询（带 `citations`）、L1 可撤销预览与模块白名单、L2 强制二次确认、L3 代码级硬阻断，配齐月度预算与一键撤销审计。
- **Calends 订阅只读同步（4 操作）**：通过同机环回 `127.0.0.1:8787/mcp` 无状态只读同步订阅条目，与个人续费提醒完全解耦。
- **微信边缘节点 W1 与撤回同步**：完成 `deploy/edge/wechat-agent.mjs` 独立进程、模拟驱动、`recallOf` 消息撤回替换与风控持久熔断（Vitest 20/20）。
- **公开作品集 `/projects` 与 34 项外部来源隔离回归**：上线免登录静态展示页 `/projects`；完成支付宝/微信支付 CSV/XLSX/GBK/加密 ZIP **0 分误差对账**与 `deploy/bills-agent` 本地监听、深大畅课 180 分钟最小间隔只读服务、Homelab 采集器与监控 Webhook 全链路单测。

---

## 2026-11-20 ~ 2026-11-21

- **新加坡公网域名与双加密卷投产（2026-11-21）**：绑定 `https://stonehousedesk.cn`（Caddy TLS + HSTS + 密码与手机 TOTP 双因素认证），挂载系统盘邮箱加密卷与 10 GB 独立 LUKS2 聊天盘 `/srv/stone-house-chat`，切换镜像 `adf108aef391`；跑通广州独立探测 $\rightarrow$ 本人 iPhone Apple Web Push（HTTP 201）真机故障通知与 QQ 小号 `edge-0.2.0` 五项真实收信。
- **V1 双端工作台基线完成（2026-11-20）**：确认桌面 `1440×900` 与 iPhone `400×844` 49 页视图、同源 `/v1` Fastify 5 + Zod 4 + SQLite/FTS5 后端、OpenAPI 契约导出链路及「13:40 打开今天 / 13:50 老师改期双端实时重排」核心闭环。
