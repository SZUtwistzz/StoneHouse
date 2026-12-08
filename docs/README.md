# Stone House 文档中心导航（`docs/`）

> 本目录采用 **AI-Native 四层领域分类架构**，严格分离「长期架构规范」「外部来源接入契约」「实时生产与运维手册」与「历史冻结归档」，确保人类开发者与 AI 编程助手在最小上下文开销下直达唯一事实源。

---

## 1. 全局宪章与顶层边界

- **[AGENTS.md](../AGENTS.md)**：全体人类与 AI 编程助手的最高协作约定、四环境隔离红线、7 条核心不变量与交付验收门禁
- **[SECURITY.md](../SECURITY.md)**：双 LUKS2 加密卷隔离、公网 `404` 私有路径守卫、L0–L3 AI 代码级硬阻断与零密钥泄漏纪律
- **[what-we-not-do.md](what-we-not-do.md)**：产品功能边界与明确不做清单（深大校园合规底线、无官方接口平台暂停直连原则、单所有者隐私红线）
- **[CHANGELOG.md](../CHANGELOG.md)**：历次生产发布镜像摘要、架构里程碑与全量回归记录归口

---

## 2. 顶层架构与前端设计规范（`docs/architecture/`）

- **[`stonehouse.agent` 多智能体协同开发与自然语言交互参考手册](architecture/agentic-workflow-manual.md)**：类 PyTorch 官方文档体例的 Vibe Coding 标准语法、多 Agent 选型路由、10 大细分场景实战案例库与纠偏原语
- **[HouseBot 单一永续对话流全天候智能体定义](architecture/housebot-agent-definition.md)**：单流永续交互模型、T0–T3 克制参谋型主动投递、L0–L3 去摩擦确认边界、一句话 Routine、四层上下文与轻量化 Always-On 支柱
  - **[三大核心 Benchmark 统一评测中心（`evals/`）](../evals/README.md)**：75 题公开 JSONL 任务集、独立判定器与突变测试、可复现运行层、CI 基线回归门禁与零服务静态 HTML Trace 报告（[最新 HTML 报告](../evals/reports/latest/index.html)）
  - **[HouseBot 25 场景基准测评快照（2026-12-03）](evidence/housebot-25-scenario-benchmark-20261203.md)**：DeepSeek Flash 被测 + Kimi K3.1 Pro 外部裁判的双真全量结果（硬底线 20/25 · 逐条核查 137/144 · 五维均分 8.72/10）、逐题成绩单、FAIL 根因与效率短板，作为后续优化的对照基线
  - **[HouseBot Memory V2 20 场景真实模型评测快照（2026-12-06）](evidence/housebot-memory-v2-eval-real-20261206.md)**：`qwen3-embedding-8b` + `deepseek-flash` 实测（20/20、Recall@3 `0.400 → 1.000`、投毒 0%、复活 0%、60+ 轮锚点 `10/10`）与[离线基线](evidence/housebot-memory-v2-eval.md)
- **[混合检索召回消融基准快照（2026-12-06）](evidence/hybrid-search-eval-20261206.md)**：FTS5-only vs Vector-only vs Hybrid（RRF k=60）在 78 条合成语料、30 题四类场景上的离线基线与 1k–50k 规模耗时/内存
  - **[混合检索真实语义模型消融快照（2026-12-06 · Qwen3-Embedding-8B）](evidence/hybrid-search-eval-real-20261206.md)**：OpenRouter `qwen/qwen3-embedding-8b`（1024 维）实测对比（总 Recall@5 `0.361 → 0.858`、MRR@10 `0.407 → 0.887`、同义口语 Recall@5 `0.063 → 0.646`、中英概念 Recall@5 `0.036 → 1.000`）与阈值权衡
- **[系统架构与 Web + 桌面端双端演进蓝图](architecture/system-overview.md)**：同源 `/v1` 契约体系、源事实与个人状态解耦，以及 **Web/iPhone PWA 云工作台 + 原生桌面端本地 Harness** 协同演进设计
- **[Claude 风格前端设计系统与三层文案规范](architecture/design-system.md)**：暖纸色彩与衬线排版令牌、`components/ui/` 基础组件库、`⌘K`/`⌘J`/`⌘\` 快捷键协议、`L-主`/`L-源`/`L-设` 三层文案治理与门禁标准
- **关联跨端契约与历史视觉参照**：[V1 OpenAPI 契约与样例](../contracts/README.md) · [后端模块说明](../backend/README.md) · [V1 49 页设计交接](../Stone-House-UI/HANDOFF.md) · [页面清单](../Stone-House-UI/PAGES.md)

---

## 3. 外部来源接入手册（`docs/integrations/`）

- **总纲与索引**：
  - [外部来源接入总清单](integrations/README.md) · [逐项需求与合规证据](integrations/requirements.md) · [HTTP 接口逐项索引](integrations/http-api.md) · [所有者分批授权上线计划](integrations/owner-rollout-plan.md)
- **深大校园与个人邮箱（`campus-and-mail/`）**：
  - [Mac 本机个人邮箱工作台](integrations/campus-and-mail/personal-mail.md) · [深圳大学畅课只读同步](integrations/campus-and-mail/szu-changke.md)
- **多渠道消息与国内边缘会话（`messaging/`）**：
  - [飞书 OAuth 与附件](integrations/messaging/feishu-chat.md) · [QQ 账号读取与图文](integrations/messaging/qq-chat-read.md) · [QQ 小号本人回复权限](integrations/messaging/qq-chat-send.md) · [微信边缘节点 W1 架构](integrations/messaging/wechat-edge.md) · [微信会话只读同步](integrations/messaging/wechat-chat-read.md) · [微信本人发送与风控熔断](integrations/messaging/wechat-chat-send.md)
- **收藏、账单与个人设备数据（`life-and-collections/`）**：
  - [官方收藏连接使用说明](integrations/life-and-collections/saved-connections.md) · [收藏平台客户端与回调配置](integrations/life-and-collections/saved-clients.md) · [iPhone PWA 系统分享](integrations/life-and-collections/ios-share.md) · [支付宝/微信账单 0 分对账自动化](integrations/life-and-collections/bills-automation.md) · [Apple 健康汇总上报](integrations/life-and-collections/apple-health.md) · [iPhone 足迹上报](integrations/life-and-collections/ios-footprints.md)

---

## 4. 生产运维与 Homelab 可观测性（`docs/ops/`）

- **核心生产与跨机运维**：
  - **[生产环境与外部来源接入活台账（唯一实时状态源）](ops/production-status.md)**
  - [服务器连通、SSH 隧道、打包发布与回滚手册](ops/server-ops.md) · [新加坡工作台部署与加密卷恢复](ops/cloud-mail.md) · [广州国内边缘节点桥接手册](ops/edge-bridge.md) · [独立探测与 Apple Web Push 故障告警](ops/outage-alerts.md)
- **Homelab 采集与监控集成（`ops/homelab/`）**：
  - [设备与应用心跳探针](ops/homelab/homelab-heartbeat.md) · [自定义时序指标采集](ops/homelab/homelab-samples.md) · [通用监控事件接入](ops/homelab/homelab-events.md) · [网络通路与延迟探测](ops/homelab/network-paths.md) · [Tailscale 与 DERP 状态](ops/homelab/tailscale-derp.md) · [Prometheus Alertmanager 归并](ops/homelab/alertmanager.md) · [Uptime Kuma Webhook 接入](ops/homelab/uptime-kuma.md)
- **实测截图证据目录**：[`ops/verification/`](ops/verification/)

---

## 5. 历史归档冻结区（`docs/archive/`）

- **[归档目录说明（AI 默认勿读）](archive/README.md)**：存放已收官的阶段性施工计划（`plans/`）、首版前端评审（`reviews/`）与早期 34 份一次性接入提示词（`prompts/`）。
