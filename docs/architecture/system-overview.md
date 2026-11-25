# Stone House 系统架构与 Web + 桌面端双端演进蓝图

> 本文档阐述 Stone House 的顶层技术架构、单向数据边界，以及 **Web / iPhone PWA 云端同源工作台** 与 **原生桌面端本地 Harness** 的协同演进设计。

---

## 1. 整体分层拓扑

Stone House 采用**“同一套契约与设计系统、云端全天候汇聚 + 本机按需增强”**的混合单所有者架构：

```mermaid
flowchart TB
    subgraph Clients["多端统一交互层 (共享 frontend/ 与 contracts/)"]
        Web["Desktop Web (1440x900) & iPhone PWA (400x844)"]
        Desk["Desktop Harness 演进层 (macOS / Windows 原生桌面外壳)"]
    end

    subgraph LocalHarness["本机专属能力层 (Local-First 边界)"]
        Keychain["系统钥匙串 (macOS Keychain / safeStorage)"]
        LocalFS["本地课程/实验工作区文件与内置终端/SSH"]
        LocalAgents["本机守护代理: Mac 5174 个人邮箱 · bills-agent · homelab-agent"]
    end

    subgraph CloudCore["新加坡主生产工作台 (https://stonehousedesk.cn)"]
        Caddy["Caddy TLS + HSTS + 公网路径守卫 (私有路由公网返回 404)"]
        API["Fastify 5 + Zod 4 同源 /v1 API + SSE (/v1/stream)"]
        PrivVol["主加密卷 (LUKS2): 工作台 SQLite/FTS5 + 邮箱缓存 + 加密凭据"]
        ChatVol["独立聊天卷 (10GB LUKS2): 私有会话正文、草稿与媒体"]
        Calends["同机环回 Calends (127.0.0.1:8787): 无状态 MCP 订阅只读同步"]
        Caddy --> API
        API --> PrivVol
        API --> ChatVol
        API --> Calends
    end

    subgraph Edge["广州国内边缘节点 (SSH 隧道只进不出)"]
        QQ["NapCat QQ 小号接收器"]
        WX["wechat-agent (W1 独立进程)"]
        Push["独立公网探测 + Apple Web Push 故障推送"]
    end

    Web -->|"/v1 REST + SSE"| Caddy
    Desk -->|"/v1 同步云端状态"| Caddy
    Desk -->|"IPC 受控有限 API"| LocalHarness
    LocalAgents -->|"限范围 shi_ 令牌 / SSH 隧道"| API
    Edge -->|"限范围 she_ 令牌 (SSH 隧道)"| API
```

---

## 2. 核心设计原则（不可动摇的顶层取舍）

1. **契约唯一事实源（Contract-First）**：
   - `backend/` 中的 Fastify 5 + Zod 4 路由定义是跨端唯一事实源，通过 `npm --prefix backend run contracts` 单向导出 `contracts/openapi.json`、`contracts/api-types.ts` 与脱敏 `contracts/samples/`。
   - 前端（无论是浏览器 Web、iPhone PWA 还是桌面端）严格只读消费服务端计算的截止时间、整数分金额（`amountCents`）、权限位与状态标签，**绝不在客户端重算业务事实**。
2. **源事实与个人状态物理解耦**：
   - 外部同步进来的客观事实（如畅课作业截止时间、Calends 订阅账期、邮件原始未读态）与所有者私人的工作台状态（「已处理」标记、自定义提醒、手写收藏备注）分表独立存储；任何全量或增量同步绝不覆盖个人状态。
3. **故障与存储隔离（Graceful Degradation）**：
   - 单个外部连接失效、第三方 API 限流，或新加坡 10 GB 独立聊天盘尚未解锁挂载时，系统保留上次可读缓存或局部标记 `storageReady: false`，绝不拖垮「今天」、课表、待办与账本等核心模块。

---

## 3. Web 端与原生桌面端（Desktop Harness）的双端分工与演进路线

Stone House 同时面向 **Web / iPhone PWA** 与 **桌面端（macOS / Windows）**，两端并非重复造轮子，而是互补分工：

| 维度 | Web 端 & iPhone PWA（已投产基线） | 原生桌面端 Desktop Harness（演进扩展层） |
| --- | --- | --- |
| **核心使命** | **随时随地「三秒看清下一步」**：跨设备实时同步今天日程、DDL 改期、收件箱、多渠道消息、账本与手机端系统分享/故障推送 | **重度学习与工程「本地作战室」**：突破浏览器沙盒限制，打通深大课程资料、本地代码/实验报告目录、实验室 Linux 服务器与本机隐私数据 |
| **UI 与交互底座** | 直接运行 `frontend/`（React 19 + Claude 风格组件库 + `⌘K`/`⌘J`/`⌘\` 快捷键） | **100% 复用同一套 `frontend/` 渲染层与 `contracts/`**，通过桌面外壳（Electron / Tauri）提供原生窗口、全局唤起与离线体验 |
| **数据与凭据边界** | 依托新加坡双 LUKS2 加密卷实现 7×24 云端在线汇聚（如人不在电脑前时仍持续收信、收 QQ、发 iPhone 故障通知） | 本机敏感凭据（校园内网登录态、SSH 密钥、Mac 个人邮箱、模型 Key）直接调用系统钥匙串（Keychain / `safeStorage`）落盘本机 |
| **深大校园与生产力增强** | 课表快照展示、畅课云端低频只读同步、作业与待办联动 | 借鉴 Dela 的 Harness 思路，按需扩展：<br>1. **课程附件 $\rightarrow$ 本地课程/实验目录一键落盘**；<br>2. **校园网环境直连辅助**（本机完成深大内网系统/公文通/课表快照转换后同步工作台）；<br>3. **内置终端与实验室远端 SSH 项目桥接**；<br>4. **外置模块化 CLI / Skills** 供本地 Agent 安全调用，渲染层严禁直接越过 Preload 访问文件系统或密钥。 |

### 桌面端演进的三条工程约束
1. **单前端代码库**：禁止维护两套分叉的 React 页面代码；桌面专属能力一律通过特性检测（Feature Capability Detection）与受控 Preload/Bridge 接口注入，在 Web/PWA 环境下自动隐藏或平滑降级。
2. **进程严格隔离**：引入 Electron / Tauri 外壳时，前端渲染进程不得直接导入 Node/系统底层模块或直接读取 SQLite/Keychain，一切系统调用必须经过最小化的白名单 IPC 桥。
3. **本机与云端职责清晰**：7×24 小时在线的通知、日历与跨设备待办留在云端 `/v1`；大体积课件缓存、本地 Markdown/实验代码工作区、SSH 终端会话与本机账单文件夹监听留在桌面本机。
