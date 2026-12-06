# Stone House 变更日志（CHANGELOG）

> 本文件按北京时间倒序统一归口记录 Stone House 的正式生产发布回执、架构里程碑、接口契约演进与全量回归节点。日常规范与架构文档不再重复堆叠历史镜像摘要或阶段测试计数；当前实时线上资源与来源绑定状态请查阅唯一活台账 [docs/ops/production-status.md](docs/ops/production-status.md)。

---

## 2026-12-06

### 17:13 · 新加坡正式版发布 `dbcc5070f6b0`（HouseBot 记忆系统 V2 与「记忆目录」UI、FTS5 + 语义向量混合检索、效率与稳定性加固及足迹地图容错）

- 新加坡从 `main` 提交 `f9c9e21` 发布（涵盖 PR `#102`–`#110`：25 场景真实双模型基准冻结 `#102`、FTS5 + Float32 语义向量 RRF 混合检索与 30 题消融基准 `#103`、HouseBot 重复读压缩 / `NOT_A_RECORD` 提示 / 90s 流式超时 / Critic `workspace:*` 证据透传 / `housebot_repair` 90s 租约与技能复用去冗余 `#104`、用户 Routine `search_public_web` 与收藏 `read_public_page` 恢复 `#105`、真实 `qwen/qwen3-embedding-8b` 消融冻结与工具 `schemaHint` 字段级纠错 / 表格 coerce `#106`、FTS5 `search_rowid_map` $O(N)$ 删除优化与 `Db.afterRollback` 一致性修复 `#107`、足迹高德地图失败降级容错 `#108`、HouseBot 记忆系统 V2 含 SQLite 虚拟 `/memories` 分层树 / `memory_tool` / 混合记忆召回 / 三阶段原子 Dreaming / 结构化检查点 / 回执折叠 / 60+ 轮结构化滚压 / 隐私血缘与分次编辑安全加固及 `memory:eval -- --real` 20/20 冻结 `#109`，以及助手设置页「记忆目录」查看与内联两步确认遗忘 UI `#110`）。
- 新加坡活动发布包为 `dbcc5070f6b0ded4ba065c815e0bf102dd9fbddf87a18f8be426be87f8e56401`，回滚点保留 `fe09b8f68b954c3d4983968d6d8aeb623c7c35617f6952ab5d19ea3b39b278b9`；工作台镜像 `sha256:69bde5c687e1acf8c5e50664a4ebdd32cdab64511276721bc69ba096836ed7de`，畅课镜像与线上逐字节一致 `sha256:6fcb13f65bfa602882b5112c1a7c0533324b34b4cf85298c62f34a7e5abaac5a`。
- 打包阶段经 `./deploy/build-release.sh ... linux/amd64 --changke` 全绿通过后端（104 文件 / 1,240 项）、前端（56 文件 / 470 项 + `test:integration`）、畅课 Python（38 项）、发布管理器（8 项）、边缘接收器（13 项）与监控（11 项）测试；经 `./deploy/push-workbench.sh --bundle` 在新加坡完成 `SHA256SUMS` 与双 LUKS2 加密卷隔离副本 **旧 → 新 → 旧** SQLite 兼容核验（含 `housebot_memory_v2` 增量迁移）后重建 `stone-house-workbench-1` 与 `stone-house-assistant-1`；广州 QQ 接收器核对协议 `v2`（`798ae5c3c7b42fb1e8a338b2eb33328bbed6a415f507871e19a4a0631db27e2c`）。
- 线上真实回执：公网 `https://stonehousedesk.cn/v1/health` 返回 `200`（`env: production`、`clockPinned: false`）、HTTP→HTTPS `308`、匿名 `/v1/auth/session` 与 `/v1/assistant/memory-files` 返回 `401`、公网 `/v1/ops/ready/chat` 与 `POST /v1/ingest/homelab/heartbeat` 返回 `404`、首页入口命中新构建 `/assets/index-gbZBwAaq.js`；新加坡环回 `/v1/health` 返回 `200`、`/v1/ops/ready/chat` 返回 `{"ok":true}`、Calends 返回 `200`、Caddy `active`、双 LUKS2 加密卷挂载正常，`stone-house-workbench-1` 与 `stone-house-assistant-1` 均为 `healthy`；本机 Colima 已停止并清理临时发布包。登录态正式浏览器与真机 iPhone 上的「记忆目录」UI 交互待所有者实机核验。

## 2026-12-03

### 22:08 · 新加坡正式版发布 `92e1673920d5`（足迹地图 IPv4 兜底、冷启动提速与 HTTP/3、委托彻底删除及 HouseBot 搜索/长任务/高能动性全面升级）

- 新加坡从 `main` 提交 `bafb5f2` 发布（涵盖 PR `#95`–`#98`：高德地图代理 IPv4 优先与初始化重试 `#95`、委托与例行任务支持彻底删除含契约/内联二次确认/L2 对话删除 `#96`、冷启动会话预热/路由预加载/稳定 `vendor` 拆包/SSE 在线免全刷/SW 公开静态资源缓存与 Caddy HTTP/3 `#97`，以及 Serper/Tavily/Brave/SearXNG 多源 IPv4 搜索、干净主人直问自由检索、上下文与轮次扩容、收藏库轻量概览、`ownerClause` 误杀修复与高能动性系统提示词 `#98`）。
- 新加坡活动发布包为 `92e1673920d5c6b71d9181e9cf3a1f33ae0975d35acd69809f437d1316aff743`，回滚点保留 `d05e025fb0774539639cd2722cc346aee658e09c818a0ce64649bf814724c7c3`；工作台镜像 `sha256:f74a0871982f2b30b5692dae245349770fc34a125fe89cf2471d104a302e8a48`，畅课镜像与线上逐字节一致 `sha256:6fcb13f65bfa602882b5112c1a7c0533324b34b4cf85298c62f34a7e5abaac5a`。
- 打包阶段经 `./deploy/build-release.sh ... linux/amd64 --changke` 通过全量后端（101 文件 / 1,188 项 + `ai:eval` 6/6）、前端（55 文件 / 465 项 + `test:integration`）、畅课 Python（38 项）、发布管理器（8 项）、边缘接收器（13 项）与监控单测；经 2 MB 6 路并发分片上传至新加坡，通过 `SHA256SUMS` 与双 LUKS2 加密卷隔离副本 **旧 → 新 → 旧** SQLite 兼容核验并激活 `stone-house-workbench-1` 与 `stone-house-assistant-1`；广州 QQ 接收器经 `./deploy/push-workbench.sh --reconcile` 核对协议 `v2`（`798ae5c3c7b42fb1e8a338b2eb33328bbed6a415f507871e19a4a0631db27e2c`）。
- 同步更新新加坡 `/etc/caddy/Caddyfile` 启用 `protocols h1 h2 h3` 并平滑重载（UDP 443 已监听，响应头下发 `alt-svc: h3=":443"; ma=2592000` 与 `strict-transport-security: max-age=31536000`）。
- 线上真实回执：公网 `https://stonehousedesk.cn/v1/health` 返回 `200`（`env: production`、`clockPinned: false`）、HTTP→HTTPS `308`、匿名 `/v1/auth/session` 返回 `401`、公网 `/v1/ops/ready/chat` 与 `POST /v1/ingest/homelab/heartbeat` 返回 `404`；新分包入口（`/assets/index-pLcpQvoa.js` + `/assets/vendor-DR9NqDMm.js`、`/theme-init.js` 会话预热、`/sw.js` `stonehouse-static-v1`）在线实测命中；新加坡环回 `/v1/health` 返回 `200`、`/v1/ops/ready/chat` 返回 `{"ok":true}`、Calends 返回 `200`、Caddy `active`、双 LUKS2 加密卷挂载正常，`stone-house-workbench-1` 与 `stone-house-assistant-1` 均为 `healthy`；本机 Colima 已停止并清理临时发布包。真机 iPhone 与腾讯云安全组 UDP 443 放行状态待所有者实机核验。

### 19:55 · 新加坡正式版发布 `d05e025fb077`（HouseBot 单一永续对话流全天候智能体、一句话 Routine 与去摩擦 L1 直发上线）

- 新加坡从 `main` 提交 `d74dbd4` 发布（涵盖 PR `#87`–`#93`：单流 UI 组件与分段气泡 `#87`、全工作台 6 处读盲区补齐 / 11 项写工具 / DeepSeek DSML 泄漏清洗与会话标题修复 `#88`、单流运行时迁移 `housebot_single_stream_v1` / 游标流 API / 对话式 Routine 工具 / 分段 SSE / 纯只读巡检免草稿直发 / 主动投递器 `#89`、智能体架构定义与手册 `#90`、HouseBot 首页与 `⌘J` 同源单流接线 `#91`、演示时钟对齐与集成选择器修复 `#92`，以及 920px 宽栏舒展布局、确认卡去噪与主对话流亲口 L1 新增免拍板直出居中事件条 `#93`）。
- 新加坡活动发布包为 `d05e025fb0774539639cd2722cc346aee658e09c818a0ce64649bf814724c7c3`，回滚点保留 `69e57d7346641a7ee53450ea4b98a7f4f0246633709f9ca3e6700728589e3342`；工作台镜像 `sha256:ba449201f1325e79aa36373de1f70c99f0cc2e4cae1c43ebde792bb8f630662c`，畅课镜像与线上逐字节一致 `sha256:6fcb13f65bfa602882b5112c1a7c0533324b34b4cf85298c62f34a7e5abaac5a`。
- 打包阶段经 `./deploy/build-release.sh ... linux/amd64 --changke` 通过全量后端（99 文件 / 1175 项）、前端（55 文件 / 458 项）、全栈 `test:integration`、畅课 Python（38 项）、发布管理器（8 项）与监控单测；经 `./deploy/push-workbench.sh --bundle` 在新加坡通过 `SHA256SUMS` 与双 LUKS2 加密卷隔离副本 **旧 → 新 → 旧** SQLite 兼容核验（含 `housebot_single_stream_v1` 迁移）后重建 `stone-house-workbench-1` 与 `stone-house-assistant-1`；广州 QQ 接收器已核对协议 `v2`（`798ae5c3c7b42fb1e8a338b2eb33328bbed6a415f507871e19a4a0631db27e2c`）。
- 线上真实回执：公网 `https://stonehousedesk.cn/v1/health` 返回 `200`（`env: production`、`clockPinned: false`）、HTTP→HTTPS `308`、匿名 `/v1/auth/session` 返回 `401`、公网 `/v1/ops/ready/chat` 与 `POST /v1/ingest/homelab/heartbeat` 返回 `404`；新加坡环回 `/v1/health` 返回 `200`、`/v1/ops/ready/chat` 返回 `{"ok":true}`、Calends 返回 `200`、Caddy `active`、双 LUKS2 加密卷挂载正常，`stone-house-workbench-1` 与 `stone-house-assistant-1` 均为 `healthy`；本机 Colima 已停止并清理临时发布包。

### 14:08 · 新加坡正式版发布 `69e57d734664`（全站视觉重构、HouseBot thinking 与结构化成品/技能库上线）

- 新加坡从 `main` 提交 `e2e35d8` 发布（涵盖 PR `#75`–`#85`：前端加载/思考/动效/浮层/色彩与侧栏去重重构 `#80`–`#83`，HouseBot 对话思考与工具轨迹透明化 `#75`、结构化成品与跨版本核对清单 `#76`、个人 QuickJS 技能库 `#77`、安静纸感排版与首屏主题脚本过生产 CSP `#79`、DeepSeek thinking 模式全链路开启与跨源 L2 预览 `#84`，及本机评测与 Kimi K3.1 Pro LLM-as-a-Judge `#78`/`#85`）。
- 新加坡活动发布包为 `69e57d7346641a7ee53450ea4b98a7f4f0246633709f9ca3e6700728589e3342`，回滚点保留 `a9fd3918e3f91d234ed83535c257469a99600f2ffa8b786b878b99f985b7cafb`；工作台镜像 `sha256:306566592571e3fb8ac22a800d8758a764f74c6e9f9b93aa39dfa1d0f83ee793`，畅课镜像与线上逐字节一致 `sha256:6fcb13f65bfa602882b5112c1a7c0533324b34b4cf85298c62f34a7e5abaac5a`。
- 打包阶段经 `./deploy/build-release.sh ... linux/amd64 --changke` 通过全量后端（97 文件 / 1157 项）、前端、集成、畅课 Python、发布管理器与监控单测；经 8 路并发 4 MB 分片上传，在新加坡通过 `SHA256SUMS` 与双 LUKS2 卷隔离副本 **旧 → 新 → 旧** SQLite 读写兼容核验（含 `housebot-deliverables`、`housebot-skills` 增量迁移）后平滑重建 `stone-house-workbench-1` 与 `stone-house-assistant-1`；广州 QQ 接收器经 `./deploy/push-workbench.sh --reconcile` 核对至协议 `v2`（`798ae5c3c7b42fb1e8a338b2eb33328bbed6a415f507871e19a4a0631db27e2c`）。
- 线上真实回执：公网直连 `https://stonehousedesk.cn/v1/health` 返回 `200`（`0.26s`，`env: production`、`clockPinned: false`）、HTTP→HTTPS `308`、匿名 `/v1/auth/session` 与 `/v1/mail` 返回 `401`、公网 `/v1/ops/ready/chat` 与 `POST /v1/ingest/homelab/heartbeat` 返回 `404`；新加坡环回 `/v1/health` 返回 `200`、`/v1/ops/ready/chat` 返回 `{"ok":true}`、Calends 返回 `200`、Caddy `active`、双 LUKS2 加密卷挂载正常，`stone-house-workbench-1` 与 `stone-house-assistant-1` 均为 `healthy`；本机 Colima 已停止并清理临时发布包。

## 2026-11-29

### 21:56 · 新加坡足迹恢复高德底图和地名

- 新加坡从 `main` 提交 `c2ec081980e0` 发布。活动包为 `d6dbc65b92ac90f499ee5be5f14055276f23d10432e71de7ce9f5dc61196422b`，回滚点为 `5563a327ccb81f4168e0b07b4a16328611c9b28858e665e696995d30fab710e0`。发布管理器通过完整包校验和旧版 → 新版 → 旧版 SQLite 兼容检查，广州接收器协议 v2 已对账。[底图修复 #52](https://github.com/SZUtwistzz/StoneHouse/pull/52)
- 公网工作台健康检查返回 200，地图文档、脚本与样式的摘要均与发布镜像一致。匿名读取地图配置返回 401，公网访问私有聊天卷就绪检查返回 404。
- 已登录的 Mac Safari 在当天足迹的灰底上识别到 0 个中文标注。更新后首次核对时，高德初始化曾返回 HTTP 502。刷新后初始化返回 HTTP 200、高德业务码 10000。同一窗口的地图内识别到 13 个中文标注，扩大窗口后连续两次识别到 34 个，还核对了沿道路方向显示的路名。只登记计数。iPhone 真机上的地图手势和长时锁屏补传仍待验收。

### 19:43 · 新加坡接收器支持已配对 iPhone 补传足迹

- 新加坡从 `main` 提交 `5272426248bd` 更新了接收器。既有 Tailscale 私网端口 `18765` 只为已配对的 iPhone 开启定位上报。接收器核对来源地址与节点身份，再用手机提交的定位令牌转发到同机工作台。定位点保存在主加密卷。[功能变更 #50](https://github.com/SZUtwistzz/StoneHouse/pull/50)
- 本机隔离联调使用 Overland 测试数据，首次写入 1 个点，重发新增 0 个点。错误权限返回 `403`，撤销令牌后返回 `401`。新加坡在隔离网络中通过 6 项接收器测试。
- 线上实测，未配对的 Mac 经私网域名上报返回 `403`，公网域名的同一路径返回 `404`，工作台健康检查返回 `200`。
- 发布时生产库有 0 个 Overland 定位点。本人在 iPhone 上发送后，19:56 从主加密卷只读确认当天已收到 200 个点，本次配对的定位令牌已有使用记录。Mac Safari 打开生产「足迹」后，今日路线视图、高德地图画布、地点图钉与当前位置标记均已加载。

### 18:21 · 修复广州接收器误拒绝已授权 QQ 私聊

- 17:56 和 17:57 的两条私聊指令都在广州返回 `SEND_SCOPE_NOT_ALLOWED`。接收器启动时重复解析权限，把已授权的私聊范围变成了空集合。现在由执行发送指令的接收器统一解析一次，启动日志也从实际生效的权限读取。两条失败指令均已终止。[修复 #47](https://github.com/SZUtwistzz/StoneHouse/pull/47)
- 新加坡从 `main` 提交 `0197344bb516` 发布。当前包为 `5563a327ccb81f4168e0b07b4a16328611c9b28858e665e696995d30fab710e0`，回滚点为 `c9b9ca436b55f269595fa632a47f66a3a9e3d60883e701d6ea9192c6dcb597ef`。广州活动接收器摘要为 `798ae5c3c7b42fb1e8a338b2eb33328bbed6a415f507871e19a4a0631db27e2c`。正式包通过逐文件校验、加密卷副本升级与回退检查、787 项后端测试、352 项前端测试及 SQLite 联调。
- 广州核对了在线账号与原小号的绑定。用活动接收器文件和相同 Node 镜像在断网容器中运行实际启动入口，模拟 QQ 接口收到一次私聊文本调用，工作台侧收到对应的模拟消息编号，群聊调用为零。18:23 查询时，上线后尚无本人发起的新指令。

### 17:52 · QQ 小号私聊回复、伯克利课程作品集与足迹高德标准地图

- 新加坡从 `main` 提交 `ad4f48034421` 发布，活动包 `c9b9ca436b55f269595fa632a47f66a3a9e3d60883e701d6ea9192c6dcb597ef`，工作台镜像 `sha256:e13b6a89d492b05a894a72f7b231d984c9ef6746252b93d65f2f6b42f2fe48f7`。可回滚至本次先行上线课程与 QQ 开关的 `238761c8b7354de4ab670a3e439dd9e79a9abce13a9941f99f729087a45e9f35`。两个版本均通过发布包逐文件校验、加密卷隔离副本升级和回退验证。广州接收器已与活动包对账。
- 正式浏览器在连接管理为原广州小号开启已有私聊回复。新加坡和广州都核对了私聊范围，服务端对群聊和机器人会话返回禁发，待处理发送指令为 0。本次没有向真实联系人投递消息。见[私聊开关 #43](https://github.com/SZUtwistzz/StoneHouse/pull/43)和[连接详情兼容 #45](https://github.com/SZUtwistzz/StoneHouse/pull/45)。
- 公开作品集目录可进入两门课。[CS61A Ants](https://stonehousedesk.cn/projects/cs61a/) 在正式浏览器从第 4 回合推进到第 5 回合，单步操作显示对应的 Python 源码。[CS61B NGordnet](https://stonehousedesk.cn/projects/cs61b/) 对 1977 年的 hardware 和 software 分别返回相对频率 1.4244386221055754E-5、1.4526754248556052E-5。
- 登录后的足迹配置返回高德标准样式。正式容器对公开地标的逆地址查询成功，高德返回 10000，实际地名识别函数在独立内存库中识别到地点。上线时生产库有 0 个定位点和 0 段旅程，真实路线、图钉及地图瓦片仍待首次 iPhone 位置上报验收。见[高德连接修复 #44](https://github.com/SZUtwistzz/StoneHouse/pull/44)。
- 最终构建通过 786 个后端测试、352 个前端测试及 SQLite 集成。广州公网直连健康接口和两门课程均返回 200。新加坡匿名访问会话和邮箱返回 401，公网聊天卷探针和机器上报入口返回 404，环回聊天卷探针返回 200。

## 2026-11-28

### 21:57 · 新加坡正式版发布 `6d31bdafd5d8`（畅课双镜像修复与提交状态解析、Gmail/飞书公网域名 OAuth 回调与路由地球仪/Shadowrocket 同步）

- 候选提交 `184afa6`（含已合入 `main` 的 `#30` 地球仪构图/NYC 3D 坐标与 Shadowrocket 只读同步工具、`#31` `stonehousedesk.cn` 公网 2FA 域名入口 Gmail OAuth 授权与回调、`#32` 畅课真实深大 DOM 校准/僵死会话自动恢复/临时失败保留 `can_read`/退避收敛至 6h/`/connections` 重试入口与 `--changke` 门禁、`#33` 飞书公网域名 OAuth 回调/全权限平滑升级与发送者姓名自愈）。
- 新加坡活动发布包 `6d31bdafd5d8734d4d2dfe99c09c81cef2cb52f2245d11be8ac69b94327c6cf8`（回滚点保留 `cada830ba8b670fbc186a698d03cc5a423addc09c468eb8b9f70c2cbf9db19e4`），工作台镜像 `sha256:6c9040bc0cd9f3ca48a13ddac581cef8c9b8c4803645dfed849123ae114e93e3`，**同步重建并上线新版畅课镜像 `sha256:6fcb13f65bfa602882b5112c1a7c0533324b34b4cf85298c62f34a7e5abaac5a`**（容器内 `szu_changke_service.py` 摘要 `fc6d3afe900d…`、`szu_changke_login.py` 摘要 `6cbe8720ebe6…` 与 `main` 逐字节一致）。
- 打包阶段经 `./deploy/build-release.sh ... linux/amd64 --changke` 完成全量前后端、集成、畅课 Python（38 项）、发布管理器与监控单测及容器内构建校验；经 8 路并发 4 MB 分片上传并在新加坡完成 `SHA256SUMS` 与双 LUKS2 卷隔离副本 **旧 → 新 → 旧** SQLite 读写兼容核验后重建激活双容器；广州端活跃 `agent.mjs` 摘要仍为 `5c4a864926d7…`（与本版逐字节一致），因广州 QQ 小号处于风控掉线状态保留原运行容器。
- 线上真实回执：公网直连 `https://stonehousedesk.cn/v1/health` 返回 `200`（`0.42s`，`env: production`、`clockPinned: false`）、HTTP→HTTPS `308`、匿名 `/v1/auth/session` 与 `/v1/mail` 返回 `401`、公网 `/v1/ops/ready/chat` 与 `POST /v1/ingest/homelab/heartbeat` 返回 `404`；新加坡环回 `/v1/health` 返回 `200`、`/v1/ops/ready/chat` 返回 `{"ok":true}`、Calends 返回 `200`、Caddy `active`、双 LUKS2 加密卷挂载正常，`stone-house-changke-1` 内 `stone-changke` / `selenium-standalone` / `novnc` 全部 `RUNNING`；本机 Colima 已停止并清理临时构建包。

### 13:09 · 新加坡正式版发布 `b9bc55aa297c`（应用页 v1、24 小时日程、路由星空地球仪与代理测速、Motion 动效与统一日期时间选择器）

- 候选提交 `9aed962`（含已合入 `main` 的 `#19` 应用页 v1 暖纸墨线重构与服务过期口径、`#20` Tailscale DERP RTT 修复、`#21`/`#24`/`#27`/`#28` 路由与代理测速/质量分/星空地球仪与星空加密、`#23` 课程表升级 24 小时「日程」含 `calendar_v1` 增量建表、`#25` Motion 弹簧动效底座、`#26` 统一日期/时间选择器）。
- 新加坡活动发布包 `b9bc55aa297c11e57304d792ae93d251fde904f28b5bbe0c8ef6cc2e4385269a`（回滚点保留 `5d76afaeb33ef5bb671e49a54cbd76d49d66424a2c1c7633354a0122bd40614c`），工作台镜像 `sha256:fcbf9bd78fe8c9f72c308213cdb0ee9f4ae3a055d0e35b98ac3a141eb58c8519`，沿用生产畅课镜像 `sha256:5c751a3024d1bebb1c069e4128eafe88e5ee61cc9079892448c5bf4655042fd1`。
- 打包阶段全量后端、前端、集成与部署脚本测试及容器内 `private-journal` 测试通过；远端完成 `SHA256SUMS` 校验与加密卷隔离副本 **旧 → 新 → 旧** SQLite 读写兼容核验并平滑切换容器；因广州 QQ 小号处于平台风控掉线状态且本版 `agent.mjs` 摘要未变（`5c4a864926d7…`），经所有者确认先行激活新加坡主工作台，广州 `--reconcile` 待 QQ 渠道恢复或调整后再行补齐。
- 线上真实回执：广州公网直连 `https://stonehousedesk.cn/v1/health` 返回 `200`（`0.29s`，`env: production`、`clockPinned: false`）；新加坡 Caddy 公网 Host 核验 `HTTP→HTTPS 308`、匿名 `/v1/auth/session` / `/v1/calendar` / `/v1/homelab/apps` 均返回 `401`、公网 `POST /v1/ingest/homelab/heartbeat` 与 `GET /v1/ops/ready/chat` 均返回 `404`；新加坡环回 `/v1/ops/ready/chat` 返回 `{"ok":true}`、Calends 返回 `200`、双 LUKS2 加密卷挂载正常；本机 Colima 已停止并清理临时构建包。

## 2026-11-27

### 00:05 · 新加坡正式版发布 `5d76afaeb33e`（多盘存储、真实独显优先与 24h 云端 Tailnet/iPhone 观测枢纽）

- 候选提交 `af0fad5`（PR #18）：后端新增 `homelab_device_disks` 增量迁移与 `/v1/ingest/homelab/heartbeat` 多盘 `disks[]` 契约、设备概览多盘汇总 + 紧缺分区标红与详情全卷展示、Windows `DriveType=3` 本地固定盘采集与虚拟显卡过滤（优先展示真实独显）、Linux `diskPaths[]` 按 `st.dev` 去重多卷采集、`windows-receiver.mjs` 单进程多端 Hub（含 iPhone 锁屏静默 `POST /iphone/ping`）及 `tailscale-derp` 主动 RTT 探测（`--until-direct=false`）。
- 新加坡活动发布包 `5d76afaeb33ef5bb671e49a54cbd76d49d66424a2c1c7633354a0122bd40614c`（回滚点保留 `022a2c6dfa2be1633c36a4a1837170bc4dd80dd963525c73fb36e5deadb1188a`），工作台镜像 `sha256:a91b473ca024c1d8ad6bede4f530d0fe71a5eb6ef956dbb8eac2623f70fc5b94`，沿用生产畅课镜像 `sha256:5c751a3024d1bebb1c069e4128eafe88e5ee61cc9079892448c5bf4655042fd1`；广州 QQ 接收器协议 `v2` 对账一致（`5c4a864926d7…`）。
- 线上真实回执：公网 `https://stonehousedesk.cn/v1/health` 返回 `200`、HTTP→HTTPS `308`、匿名 `/v1/auth/session` 返回 `401`、公网 `POST /v1/ingest/homelab/heartbeat` 返回 `404`、环回 `/v1/ops/ready/chat` 返回 `{"ok":true}`；新加坡服务器三卷（`/`、`/srv/stone-house-private`、`/srv/stone-house-chat`）与广州服务器系统盘已实采入库；新加坡节点 `stonehouse-sg` 已加入 Tailnet 并启起 24h `stonehouse-tailscale-derp` 与 `stonehouse-homelab-receiver` 服务，Mac 旧观测器已停用。

## 2026-11-26

### 23:48 · 「课程表」升级为「日程」（分支 `feat/calendar`）

- 后端：新增 `calendar_categories` / `calendar_events` / `calendar_event_skips` 三表（模块迁移 `calendar_v1`，软删除 + `version`），`GET /v1/calendar?view=day|3day|week|month` 在服务端按北京时间展开课程、重复日程、畅课作业与有时间的待办，并只给今天最近的一个截止标 `urgent`；日程增删改支持「仅这一次 / 这一次及以后 / 全部」与删除撤销；分类预设 学习 / 健身 / 生活 / 社交，可自建、改色、删除（日程归入「其他」）。`/v1/today` 时间线新增 `kind: event`，自定义日程可以成为「下一件事」。演示周补了健身、自习、聚餐等示例，刻意避开 11-19，13:40 / 13:50 验收时间线不变。
- 前端：侧栏「日程」提到「今天」下方，路由 `/calendar/:view`（旧 `/timetable/*` 跳转）；桌面 24 小时周 / 日 / 月视图，空白处拖拽新建、拖动换时间、拖底边改时长（15 分钟对齐，重复日程先问范围），重叠并排并在编辑窗一行提示；iPhone 为日（可滑周条）/ 3 日 / 月（月格 + 当天列表），长按空白或「＋」新建；`←` `→` `T` `D` `W` `M` 经快捷键注册表。卡片为纯浅色块（无左竖线、无描边、无阴影），`--cal-*-{dot,bg,hover,fg,sub}` 浅深两套且文字对比 ≥ 4.5:1，过去整张淡化、悬停深一档、编辑中墨色细圈；设计规范记为第四处局部视觉例外。
- 证据：变基到含 #18–#21 的 `main` 后，后端单测与 SQLite 集成（55 文件 / 733 项，含 `calendar.test.ts` 18 项）、前端单测（37 文件 / 313 项，含 `calendar-live.test.jsx` 4 项）、构建态双端集成验收、`check:styles` / `check:copy` / `check-docs.mjs` 与契约导出比对全部通过；本机模拟环境浏览器核对了 1440×900 与 400×844、深浅色。未在真机或线上验证，未发布。

### 12:46 · 新加坡正式版发布 `022a2c6dfa2b`（含 `#1`~`#15` 与 SQLite `temp_store=MEMORY` 修复）

- 候选提交 `6cff11b`（含合并至 `main` 的 `#13` 畅课按课导航与提交状态解析、`#14` 设备概览墨线线路图、`#15` 首屏分包/纯内存 SWR/按域 SSE/`/v1/workbench/chrome`/静态资源 `immutable` 缓存与 Caddy 压缩，以及为只读发布兼容校验补齐的 `PRAGMA temp_store = MEMORY`）。
- 新加坡活动发布包 `022a2c6dfa2be1633c36a4a1837170bc4dd80dd963525c73fb36e5deadb1188a`（回滚点保留 `c79cab9443bd762ff09e802367d973cfedb9548129a8154d5633483b327d4b0d`），工作台镜像 `sha256:9b0416dbd78202ebca92d79685f3f0a6cd9f02ba95b10b74624388452d9dd30c`，畅课镜像 `sha256:5c751a3024d1bebb1c069e4128eafe88e5ee61cc9079892448c5bf4655042fd1`。
- 经 `SHA256SUMS` 与 `workbench-release.py apply` 完成旧版 → 新版 → 旧版隔离 SQLite 读写兼容校验（容器内 `private-journal.test.ts` 与崩溃冒烟通过）；广州接收器经 `./deploy/push-workbench.sh --reconcile` 核对至协议 `v2`（`37e84adc8e6e027086db5a8835a1e5ba2faaa62c6237314f88c55778b74fa168`）；新加坡 `/etc/caddy/Caddyfile` 校验重载生效（`605d1bbb8af8…`）。
- 线上公网验收通过：`https://stonehousedesk.cn/v1/health` 返回 `200`（`env: production`、`clockPinned: false`）、HTTP→HTTPS 返回 `308`、匿名访问 `/v1/auth/session` / `/v1/workbench/chrome` / `/v1/mail` 均返回 `401`、公网 `/v1/ops/ready/chat` 与 `/v1/collections/saved-accounts` 返回 `404`、新加坡环回 `/v1/ops/ready/chat` 返回 `{"ok":true}`；`GET /` 命中 `content-encoding: zstd`，主 JS 线上传输由 `284 KB` 降至 `143 KB`，字体 `.woff2` 命中 `private, max-age=31536000, immutable`。本机 Colima 已停止并清理临时构建产物。

### 11:17 · 页面首屏加载与跨页切换性能优化（分支 `perf/page-load-optimization`，PR #15，已合并发布）

- 传输与静态缓存：`deploy/Caddyfile` 对除 `/v1/stream`（SSE）外的路径开启 `zstd gzip` 压缩；`backend/src/platform/mail-frontend.ts` 扩展 manifest 闭环白名单至 `.vite/manifest.json` 的 `assets` 字段，使带哈希的 `.woff2`/`.webp`/`.svg`/`.png`/`.jpg`（含带 `.app` 的品牌图标）命中 `private, max-age=31536000, immutable`，伪造文件名与安装入口仍维持 `private, no-store`。
- 后端聚合与重列表优化：新增 `GET /v1/workbench/chrome`（同步更新 `contracts/` 契约与样例），一次返回侧栏三项角标计数、外观与 AI 助手开关以替代壳层 5 个并发重请求；收藏列表/概览去掉大字段 `content` 查询，会话列表批量预加载消除 N+1，邮箱列表未读统计优化为单次扫描。
- 前端缓存与按域 SSE：`frontend/src/live/api.tsx` 引入有界纯内存 LRU SWR 缓存（不落盘任何 Web Storage，登出/过期/`401/403/404/410` 立即清空，跳过 `freshOnly` 与 `viewKey`）；`Session.tsx` 修复 SSE 首次 `open` 双重刷新并将 46 个事件按业务域局部失效（60 秒 Homelab 设备心跳不再重刷其它页面），窗口回切增加 10 秒节流。
- 路由分包与壳层轻量化：首屏仅保留核心外壳与「今天」，其余业务域按路由拆分为独立异步 chunk，离线演示页面隔离至 `DemoRoutes.tsx` 并从生产包 Tree-Shake 剔除，AI 助手剥离主包并后台预热；首屏主 JS 由 `949 KB` 降至 `438.77 KB`（gzip `136.6 KB`），主 CSS 由 `159 KB` 降至 `99.05 KB`。
- 证据：后端单测与 SQLite 集成（53 文件 / 700 项）、前端单测（35 文件 / 299 项）、构建态双端集成验收（24 个代码分割路由与 SSE 同步）、`check:styles` / `check:copy` / `check-docs.mjs` 与临时目录契约导出全部通过。未在真机或线上生产验证。

## 2026-11-25

### 21:19 · iPhone 观测绑定到新注册的私网节点

Mac 采集器已将 iPhone 18 Pro 绑定到 21:16 新注册的 iOS 节点。21:19:47 新加坡正式版接纳网络观测，设备视图显示「网络离线」。21:24:43 正式版接纳该节点的中继连接观测，设备视图更新为「网络在线」。

新加坡发布 `c79cab9443bd`，在 `98e8aa41071e` 的当前配置与畅课镜像上恢复已验证的设备工作台镜像 `c2ca74600277`。广州接收器版本核对通过。[设备状态](docs/ops/production-status.md)

### 21:02 · Windows 主机自动上报硬件

Windows 经 Tailscale 向 Mac 发送 CIM 硬件读数，再由 Mac 的私有 SSH 隧道上报新加坡。Windows 安装程序在生产接纳首个样本后启用当前用户的登录启动项。正式库收到 21:01:07、21:01:10 和 21:02:12 三次采样，设备视图显示在线、Ryzen 7 7800X3D、RTX 4060 Ti、31.2 GiB 可见内存及 283.1 GiB 系统卷。

新加坡发布 `1b53ad04462c`，基于正在运行的 `1b26ccafcadd` 补回设备清单和硬件字段。工作台保留当前畅课版本，广州接收器版本核对通过。正式版匿名读取设备返回 401，公网心跳入口返回 404。[设备接入说明](docs/ops/homelab/homelab-heartbeat.md)

### 21:00 · 账本：月 / 季 / 年、一句话记一笔、细分类与同期对比（分支 `feat/ledger-periods-quick-entry`，未发布）

- `/v1/ledger/summary` 与 `/transactions` 接受 `period=month|quarter|year&anchor=…`。概况新增按日 / 周 / 月分桶、均值，以及与上一周期相同天数的同期对比。旧的 `month`、`daily`、`previousMonth` 字段保留。
- 支出分类扩为 15 类。分类引擎依次参考本人的商户记忆、支付宝交易分类与微信转账类型、商户关键词。迁移 `016_ledger_category_memory` 新增交易对方、原始分类、分类来源和 `ledger_category_rules`。改分类会记住商户，可一并改同一商户的其他记录。历史重分要先预览再确认，只改自动归类的记录，不改金额。
- 记一笔改为账本页内浮层，一句话解析出金额、标题、分类、时间和账户，只有金额必填。导入账单一次最多 12 份，不限月份，导入后跳到能装下全部文件的月、季或年。
- 迁移前已入库的微信转账没有保存原始交易类型，重分时无法按「转账」自动归入人情转账。本人修正一次后，同一对方的其他记录可以一起改。
- 证据：后端与前端单测、本地集成测试、本机浏览器（1440×900、400×844、深色）。未在真机或线上验证。

### 20:41 · 正式版设备概览接入真实主机与私网状态

新加坡发布 `bf3ff60e3bec`，前版 `16b5baf0d5bd`。以当前生产镜像为基础加入设备清单、硬件型号与网络观测，广州接收器及畅课镜像沿用生产摘要。清单一次接纳六台，Mac、新加坡和广州分别获得心跳 HTTP 200，Windows 取得网络直连回执。两台手机尚无网络观测。公网匿名读取设备返回 401，公网机器清单和心跳均返回 404。

发布前以 `830df8f` 加已发布的飞书授权客户端重建基线，核对生产后端 117 个 JavaScript 文件及浏览器静态资源；运行时前端资源一致，Vite 构建清单含本机路径差异。基线回归通过 657 项后端、213 项前端测试及跨端联调。Linux/amd64 容器内 8 项 SQLite 私有日志测试和崩溃恢复冒烟通过。发布管理器完成旧版→新版→旧版数据库副本核验，广州接收器保持协议 2。[当前设备回执](docs/ops/production-status.md)

### 17:49 · OwnWay 飞书只读接入新加坡正式版

工作台发布编号 `16b5baf0d5bd`，前版 `a513ecc78cfc`。授权码交换改用飞书 v2 JSON 接口，继续校验 S256、一次性 state、登录会话和实际权限范围；续期仍走 v3。OwnWay 的真实授权回调已成功，新加坡确认一个只读绑定，截至 17:52 已同步 4 个会话共 10 条消息，单聊、群聊、群列表及历史核对的同步记录均成功。飞书自建应用 1.0.1 启用了查询群列表所需的机器人能力，飞书发布页显示本次权限范围无变更。[飞书接入手册](docs/integrations/messaging/feishu-chat.md)

### 17:10 · 正式版作业页显示首次读取排期

当本人已登录畅课且首份作业列表尚未返回，作业页使用连接状态显示下次最早读取时间，并提供校园来源入口。已完整读取且筛选结果为零时才显示原有空态。正式包 `a513ecc78cfc`，工作台镜像 `ba58880a5c42`，界面提交 `70d7af4`。发布管理器完成加密卷副本兼容核验，采集容器保持原启动时间，校方验证记录和 18:56:54 排期保留。正式域名健康检查返回 200。桌面和手机尺寸的本机浏览器使用合成的待同步响应核对了文案和时间。

### 15:50 · 新加坡启用深圳大学畅课长期只读服务

发布编号 `99301d24d7e5`，前版 `c096455e199f`。沿用正式工作台镜像 `4f9ceca34fc7`，加入已核对采集脚本的畅课镜像 `3d3ba36cdb2d`。发布包校验、加密卷副本兼容检查与广州接收器版本核对通过。本人授权连接后即可首次读取，服务配置的最早时间为北京时间 15:49:49，后续至少间隔 180 分钟。

正式工作台经 Unix 套接字查询采集器返回 HTTP 200，专用浏览器就绪，Mac 隧道可打开验证窗口。公网健康检查返回 200，匿名读取畅课连接返回 401，公网聊天盘探测与边缘指令入口均返回 404。上线时长期账号为 0，首次真实同步与跨天续期分别验收。

15:56:46 已绑定账号首次尝试同步，15:56:54 校方要求本人验证。15:58:30 正式库记录验证通过，课程、作业尚无入库记录。下一次只读同步已排在 18:56:54（北京时间）。

### 14:58 · 新加坡工作台上线月账单导入与订阅页更新

- 候选提交 `ee5744470f70fa7dc430318e286571a1e2a12a35`。新加坡活动发布包 `c096455e199fafa2f2c43a06da70f52961b144fc120c20b920083b3034179004`，运行镜像 `sha256:4f9ceca34fc7ec715be1a3e36e11b65cd1a650e3ca1c226b8ea9c1eccee1dbc0`。发布管理器保留回滚点 `43ade578319c808c2c3ef17cb6f70fda7b7254cad111d00250030b1f230587ec`，对应镜像 `sha256:636e2bc8ace60bfb87aaa5f42570ff9c227f8166ebfa653666705c08da7d7ac9`。
- 发布包 11 项校验通过。发布管理器在主加密卷的数据库副本与合成聊天库上完成旧版 → 新版 → 旧版兼容检查。新加坡主服务和私有聊天就绪接口均返回 `200`，双卷已挂载。广州现有接收器运行协议 v2，容器内脚本与发布包摘要相符。
- 广州公网以及 Mac 指定新加坡地址的 HTTPS 抽验均得到健康 `200`、匿名会话 `401`、聊天就绪与收藏账号管理入口 `404`。生产数据库只读统计为交易 0 笔、导入 0 批。通过新加坡私有隧道的既有登录会话打开正式账本，页面正常呈现，账本页与展开的 AI 助手各有一个「导入月账单」按钮。此次抽验未提交账单。
- 打包时后端 655 项、前端 212 项及跨端联调通过。本机 Chrome 桌面视口导入合成账单新增 2 笔，移动视口重导新增 0 笔、重复 2 笔。iPhone 真机 PWA 与本人真实账单另行验收。

### 13:28 · 知乎公开收藏夹首次生产读取

新加坡正式版已保存 4 个公开收藏夹。首轮读完 1 个夹并暂存 2 条内容后，连接记录为 `quota`，尚无成功同步时间。复核时知乎用户数据当日限免额度剩余 997/1000，系统计划于北京时间 11 月 26 日 13:28:15 续读。

### 12:54 · X 书签首次生产同步成功

北京时间 12:54:18，新加坡正式版自动重试成功。「我的书签」共 6 条，按 X 条目 ID 去重后为 6 条，均已匹配到收藏库条目。连接状态正常，下一次同步计划于 11 月 26 日 12:54:18 执行。

### 12:38 · X 书签生产授权与首轮读取

新加坡正式版已完成 X 授权并保存「我的书签」。首轮读取收到平台计费错误（HTTP 402）。截至北京时间 12:38，正式库中有 1 个已选清单、0 条已入库书签，尚无成功同步时间。后台已安排 12:53:18 重试。

### 12:27 · YouTube 首轮生产同步

北京时间 12:27:51，新加坡正式库记录 YouTube 首轮同步成功。已选 4 个清单，分别收录 1、2、1、1 条，按视频 ID 去重后对应收藏库中的 2 个条目。下一轮后台同步计划于 18:27:51 执行。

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
