# `stonehouse.agent` — 多智能体协同开发与自然语言交互参考手册（v1.0）

> **设计定位**：本手册仿照 **PyTorch / NumPy 官方库文档**的工程范式编写。  
> 你刚刚搭建完成的 Stone House 文档与门禁体系，本质上是一套**面向 Coding Agent 的底层运行时框架（Agent Harness SDK）**。在这套框架下，自然语言不再是随意的“聊天”，而是具有明确**输入张量（Context）、算子调度（Skills & Slash Commands）、设备后端（Model Device）与断言校验（Verification Gates）**的高阶编程语言。

---

## 1. Core Concepts（核心抽象与心智模型）

在使用任何 Coding Agent（Antigravity、Claude Code、Codex、Cursor）操作本仓库前，先将仓库组件映射为以下 **6 个核心原语**：

| 框架原语 | 类比 PyTorch / NumPy | 在 Stone House 中的物理载体 | 作用与调用规则 |
| :--- | :--- | :--- | :--- |
| **`Constitution`（全局宪章）** | `torch.no_grad()` / 全局图约束 | [AGENTS.md](../../AGENTS.md) · [what-we-not-do.md](../what-we-not-do.md) · [SECURITY.md](../../SECURITY.md) | **自动驻留内存**。每次会话自动加载，锁死四环境隔离、7 大业务不变量与合规红线；默认**只读不可改**。 |
| **`Skill`（领域算子包）** | `import torch.nn as nn` | [`.agents/skills/*`](../../.agents/skills/)（软链同步 `.claude/skills/*`） | **按需惰性加载**。共 4 颗算子：`ui-copy`、`contracts-backend`、`integrations-safety`、`ops-release`。可在自然语言中显式点名调用。 |
| **`Context Tensor`（上下文张量）** | `x = torch.tensor(...)` | `@文件路径`（如 `@docs/architecture/design-system.md`） | **显式喂入局部事实**。用精准单文件指针替代长篇口述背景，防止模型瞎猜或全仓乱搜浪费窗口。 |
| **`Device`（执行后端）** | `.to("cuda")` / `.to("mps")` | Claude Code / Antigravity / Codex / Cursor | **异构算力分工**。视觉排版路由给 Claude；契约、后端、桌面端桥接与复杂重构路由给 Antigravity / Codex。 |
| **`Gate`（损失函数与断言）** | `assert torch.allclose(...)` | `check:styles` · `check:copy` · `check-docs.mjs` · `contracts` · `ai:eval` · `test` | **确定性反向传播信号**。Agent 改完代码必须跑门禁；报错即自动触发下一轮修正，直到退出码全为 `0`。 |
| **`Checkpoint`（状态快照）** | `torch.save(state_dict)` | `git checkout -b` + 原子化 `git commit` + 会话重置 | **防退化持久化**。一功能一分支、一闭环一提交、结项即开新对话，绝不在长对话里堆叠无关任务。 |

---

## 2. Device Selection（多 Coding Agent 选型与调度矩阵）

仓库根目录已配置 `CLAUDE.md` $\rightarrow$ `@AGENTS.md` 单一事实源路由，以及 `.claude/skills` $\leftrightarrow$ `.agents/skills` 双端同构映射，你可以随时在多个 Agent 工具间无缝接力，无需手动同步背景：

| Agent 后端 (`device`) | 最擅长的算子类型 | 开工自动读取项 | 推荐使用姿势 |
| :--- | :--- | :--- | :--- |
| **Claude Code** | **前端审美、排版微操、组件拆分、三层文案润色**（`frontend/`） | `CLAUDE.md` $\rightarrow$ `AGENTS.md` + `.claude/skills/stonehouse-ui-copy` | 处理 `1440×900` 与 `400×844` 页面质感、衬线留白、动效与无障碍细节 |
| **Antigravity** | **产品级需求对齐（`/grill-me`）、跨模块架构规划（`/plan`）、全栈闭环、浏览器实测与多子智能体编排** | `AGENTS.md` + `.agents/skills/*` | 从 0 到 1 设计新模块、Web + 桌面端架构演进、复杂异步调研与端到端联调 |
| **Codex / 后端专精会话** | **高密度后端逻辑、Zod/OpenAPI 契约生成、SQLite 迁移、边缘代理与运维脚本**（`backend/` · `deploy/`） | `AGENTS.md` + `.agents/skills/stonehouse-contracts-backend` | 编写严谨的幂等状态机、0 分对账、安全守卫与高覆盖率单测 |
| **Cursor（IDE 内联）** | **单文件局部微调、行级补全、边看界面边改几行样式/文案** | `AGENTS.md` + 当前打开的编辑器标签页 | 已知具体哪一行要改时的秒级手术刀微调 |

---

## 3. Standard Call Signature（自然语言标准调用语法）

向任何 Coding Agent 发送指令时，遵循以下**五段式函数签名**（日常简单任务可省略缺省项，复杂任务五项齐全可一次命中）：

```text
[1. 环境与分支隔离]  +  [2. 技能与 @上下文绑定]  +  [3. 用户场景与目标结果]
+  [4. 冻结边界（不改什么）]  +  [5. 验收门禁断言]
```

### 参数规范（Parameters）
* **`branch`** *(optional, str)*：新任务起手声明 `先基于 main 切新分支 feat/<name>`。
* **`skills / @refs`** *(list[path])*：精准传入 **1～3 个**最相关的文档或代码入口，**禁止**一次性 `@` 整个大目录。
* **`outcome`** *(required, str)*：用**用户视角的时间、动作与界面/数据结果**描述，不替 AI 写伪代码。
* **`freeze`** *(optional, str)*：显式锁死不允许触碰的层（如 `只改前端视图，冻结 /v1 请求与 contracts/`）。
* **`assert_gates`** *(required, cmd)*：要求 Agent 必须贴出实际运行的门禁命令与真实退出结果。

---

## 4. API Reference & Cookbook（十大细分场景标准调用库）

以下 10 个高频场景覆盖 Stone House 未来迭代的完整生命周期，每个场景均提供**调用签名**与**可直接复制修改的自然语言实战案例**。

---

### `Scenario 01` · 模糊新想法立项与需求对齐（Feature Discovery）

* **适用时机**：脑子里有一个新点子（例如接入深大公文通、增加课堂录播逐字稿总结、改造某个核心流程），但还没想透边界情况。
* **推荐后端**：Antigravity / Claude Code（配合 `/grill-me` 与 `/plan`）
* **禁止行为**：**严禁在需求未对齐前直接说“帮我实现 XXX”**（会导致 AI 脑补大量你不需要的字段和过度设计）。

#### 标准调用案例（接入深大公文通）
```text
我想给 Stone House 的校园模块增加「深圳大学公文通」信息聚合与筛选能力（主要关注教务通知、竞赛讲座和学院通知，重要的可以一键转待办）。

先不要写任何代码。请先读取 @docs/architecture/system-overview.md 和 @docs/what-we-not-do.md，使用 grill-me 模式向我提问，帮我厘清：
1. 数据获取路径放在云端低频拉取还是未来桌面端校园网本地桥接更合规？
2. 它和现有「收件箱」「待办」「今天」的关系边界是什么？
等我们对齐所有设计取舍后，再生成一份实施方案供我审阅。
```

#### 二次追问/微调话术
```text
按你推荐的「桌面端/本机校园网拉取 + /v1/ingest 私有上报」路线走。另外补充一条约束：不要做全文爬虫缓存附件，只存标题、分类、发布单位、发布时间和原文链接。现在给我出具体的实施 Plan。
```

---

### `Scenario 02` · 启动原生桌面端演进（Desktop Harness Architecture）

* **适用时机**：按照双端蓝图，开始搭建 macOS / Windows 桌面端外壳（Electron / Tauri），接入本机文件系统、内置终端、SSH 实验室服务器或系统钥匙串。
* **推荐后端**：Antigravity（复杂架构建议配合 `/boost` 或 `/plan`）
* **必绑上下文**：`@docs/architecture/system-overview.md` · `@SECURITY.md`

#### 标准调用案例（搭建桌面端最小安全底座）
```text
准备启动 Stone House 原生桌面端的第一阶段最小底座（MVP）。
请先精读 @docs/architecture/system-overview.md 第 3 节「双端分工与三条工程约束」以及 @SECURITY.md。

目标：
1. 100% 复用现有的 frontend/ 渲染层与 contracts/，绝不分叉第二套 React 页面代码；
2. 渲染进程严禁直接访问 Node/系统底层 API 或数据库，仅通过严格受限的 Preload/IPC 白名单暴露两个初始能力：读取系统钥匙串状态、选择本地课程工作区目录；
3. 在普通浏览器 Web / iPhone PWA 模式下打开时，桌面专属入口自动无感隐藏，不影响现有 check:* 与集成测试。

请先对比 Electron 与 Tauri 在本项目（含未来内置终端与 SSH 隧道需求）下的工程权衡，与我确认选型后再切分支 feat/desktop-shell-mvp 实施。
```

---

### `Scenario 03` · 跨端全栈功能开发（Contract-First Pipeline）

* **适用时机**：新增或修改业务功能，同时涉及后端 SQLite / Fastify `/v1` 接口与前端页面（例如解决 [design-system.md](design-system.md) 第 5 节留存的跨端待办）。
* **核心铁律**：**必须分两步走（先锁契约，再画界面）**，绝不让 AI 在同一轮同时乱改前后端契约。

#### Step A · 后端与契约先行调用案例（发给 Antigravity / Codex）
```text
基于 main 切新分支 feat/conversations-channel-filter。
请先加载 stonehouse-contracts-backend 技能，并查看 @contracts/README.md 与 @docs/architecture/design-system.md 第 5 节待办。

需求（仅改 backend/ 与同步 contracts/，暂不改 frontend/）：
为 GET /v1/conversations 新增可选查询参数 channel（枚举：wechat | feishu | qq），支持与现有的 filter（attention | all | unread | mentions | direct | group）组合查询：
1. 不传 channel 时行为与现在 100% 一致，保持向后兼容；
2. 更新 Zod Schema 后运行 npm --prefix backend run contracts 同步 openapi.json、api-types.ts 与样例；
3. 在 backend/test/messaging.test.ts 补充按渠道过滤与组合筛选的 SQLite 集成测试。

完成后运行后端全套 typecheck、test、build 并贴出实际输出，提交第一个原子 Commit。
```

#### Step B · 前端消费契约调用案例（发给 Claude Code）
```text
后端已在当前分支完成 GET /v1/conversations 的 channel 筛选参数并同步了 @contracts/api-types.ts。
请先加载 stonehouse-ui-copy 技能，阅读 @frontend/src/live/Messaging.tsx。

需求（仅改 frontend/，严禁修改 backend/ 或 contracts/）：
1. 在消息页顶部分段筛选旁优雅接入「全部 / 微信 / 飞书 / QQ」渠道切换（复用 Segmented 组件，禁止手写内联 style）；
2. 严格遵守三层文案规范（正常渠道不啰嗦状态长句，异常渠道保留单行提示）；
3. 保证 1440×900 桌面与 400×844 手机视口布局不挤压，且草稿保存与发送幂等行为零回退。

完成后运行 frontend 下 typecheck、check:styles、check:copy、test、build 全部门禁并提交 Commit。
```

---

### `Scenario 04` · 纯前端视觉打磨与文案交互微调（UI & Copy Polish）

* **适用时机**：接口数据已经齐全，纯粹觉得某个页面排版不够像 Claude 暖纸风、移动端间距别扭、空态难看或文案有工程味。
* **推荐后端**：Claude Code / Cursor
* **必绑技能**：`stonehouse-ui-copy`

#### 标准调用案例
```text
请加载 stonehouse-ui-copy 技能并对照 @docs/architecture/design-system.md。

当前问题：
打开本地 5173 的「校园 -> 作业详情」页，在 iPhone 400×844 视口下，页头标题与两个状态 Badge（畅课状态、个人已处理）在小屏折行时显得拥挤，且底部操作按钮间距偏紧。

目标与约束：
1. 只改 frontend/ 下的样式与组件布局，绝对不改任何 /v1 接口调用顺序、字段语义或现有可访问名称（注意保留 campus-live.test.jsx 依赖的精确文本匹配）；
2. 使用 tokens.css 设计令牌与 components/ui/ 组件调整呼吸感，手机触控目标 >= 44pt，兼容浅色与 [data-theme="dark"] 深色模式；
3. 零新增内联 style={{}}，不引入任何 L-主 禁用词。

改完后运行 npm --prefix frontend run typecheck && npm --prefix frontend run check:styles && npm --prefix frontend run check:copy && npm --prefix frontend test 验证。
```

---

### `Scenario 05` · 疑难 Bug 定位与不变量回归修复（Reproduce-First Debugging）

* **适用时机**：遇到偶发 Bug、状态不同步、快捷键冲突、时区跨天算错或输入法误触发。
* **核心铁律**：要求 Agent **“先写最小复现测试证明 Bug 存在 $\rightarrow$ 最小改动修复 $\rightarrow$ 测试变绿”**，严禁盲目乱改一通碰运气。

#### 标准调用案例
```text
发现一个问题：【描述你看到的现象，例如：在日记编辑器里连续快速输入并切换页面再切回来时，偶发提示 412 版本冲突】。

请按以下严格顺序排查与修复（遵循最小改动原则，不重构无关代码）：
1. 先阅读 @AGENTS.md 第 3 节核心不变量及日记相关前后端代码，定位根本原因并向我简要说明失败路径；
2. 先在对应 test 文件中补一条能够稳定复现该问题的回归测试（确认修复前它会失败）；
3. 用最少的代码修复根因，确保不破坏 If-Match 跨设备真实并发冲突保护；
4. 跑通相关单测与全量门禁，贴出证据等级说明。
```

---

### `Scenario 06` · 外部数据源接入与边缘节点联调（Integrations & Edge）

* **适用时机**：修改飞书、邮箱、深大畅课、官方收藏（YouTube/X/知乎）、账单导入或广州 QQ/微信边缘节点逻辑。
* **推荐后端**：Antigravity / Codex
* **必绑上下文**：`stonehouse-integrations-safety` + `docs/integrations/` 下对应的**单篇专项手册**

#### 标准调用案例（微信边缘节点 W2 驱动对接）
```text
请先加载 stonehouse-integrations-safety 技能，并精读 @docs/integrations/messaging/wechat-edge.md、@docs/integrations/messaging/wechat-chat-send.md 与 @SECURITY.md。

目标：
在广州边缘目录 deploy/edge/wechat-drivers/ 下评估并接入新的只读测试驱动适配层：
1. 严格遵守小号先行、48 小时只读观察期默认关闭本人发送（can_send_as_self=0）；
2. 保持每 3 秒 1 条 / 每小时 60 条的发送限速器与收到风控码立即持久熔断（不自动恢复）的不变量；
3. 严禁在日志、测试固件或错误消息中打印任何登录二维码明文凭据、Cookie 或真实聊天正文。

请先列出驱动接口契约与安全自检点，确认后再编码并跑通 wechat-edge 相关全部测试。
```

---

### `Scenario 07` · 工作台停靠式 AI 助手调优（L0–L3 Governance & `ai:eval`）

* **适用时机**：给 `⌘J` 右侧 AI 助手增加新的内部查询/写入工具、优化回答引用准确度、调整提示词或更新模型价格表。
* **必绑上下文**：`stonehouse-integrations-safety` · `@backend/src/modules/ai/tools.ts` · `@backend/test/chat-privacy.test.ts`

#### 标准调用案例（给 AI 助手增加订阅续费查询工具）
```text
请加载 stonehouse-integrations-safety 与 stonehouse-contracts-backend 技能，阅读 @backend/src/modules/ai/assistant.ts 与 @backend/src/modules/ai/tools.ts。

需求：
为停靠式 AI 助手新增一个 L0 只读查询工具，用于回答「未来 30 天有哪些订阅要续费、大概多少钱」：
1. 金额与日期一律读取服务端业务库（Calends 只读源 + 个人订阅表），严禁让大模型心算金额汇总，回答必须附带可跳转 /subscriptions 的 citations；
2. 严守 L3 红线与隐私保护：不得触碰任何真实邮件正文或私有聊天库（确保 chat-privacy.test.ts 100% 通过）；
3. 在脱敏评测集中新增 1 条对应测试样例，运行 npm --prefix backend run ai:eval（仅跑本地脚本评测，不要加 --yes 调真实付费 API）验证全部通过。
```

---

### `Scenario 08` · 代码重构与性能优化（Behavior-Preserving Refactor）

* **适用时机**：某个 `.tsx` 或 `.ts` 文件涨到上千行难以维护、首屏包体积变大、或列表滚动掉帧，需要内部重组但**对外行为零变化**。
* **核心铁律**：**锁死现有测试不许删改断言**，用既有测试网证明重构前后等价。

#### 标准调用案例
```text
当前 @frontend/src/live/LifeFinance.tsx 文件职责偏重，包含账本流水、财务图表和分类筛选。
请基于 main 切分支 refactor/split-life-finance 做纯结构拆分：

硬约束（零行为变更）：
1. 拆分出独立的子视图组件，但对外导出的组件名、Props、所有 /v1 请求路径与调用时机、DOM 可访问角色与文本保持 100% 不变；
2. 禁止顺手修改任何现有测试断言（src/test/finance-viz.test.jsx 与 live-life-homelab.test.jsx 必须原封不动直接通过）；
3. 检查 vite build 产物 chunk 大小，确认未引入循环依赖或增加首屏体积，跑通 check:styles 与 check:copy。
```

---

### `Scenario 09` · 生产环境巡检、安全打包发布与回滚（Production Ops）

* **适用时机**：将本地验证通过的代码部署至新加坡主工作台或广州边缘节点，或用只读 SQL 盘点线上连接状态。
* **推荐后端**：Antigravity / Codex
* **必绑技能**：`stonehouse-ops-release` + `@docs/ops/server-ops.md` + `@docs/ops/production-status.md`

#### 标准调用案例 A：线上只读安全巡检
```text
请加载 stonehouse-ops-release 技能并按 @docs/ops/production-status.md 第 3 节的只读盘点规范执行：
经既有 SSH 隧道以 SQLite mode=ro 只读统计新加坡生产库当前非演示连接的状态与最近成功同步时间，并检查双 LUKS2 卷挂载与公网/私有健康端点状态。
硬红线：严禁执行 sh -x，严禁回显任何密钥或读取任何个人邮件/聊天正文，严禁重启线上容器或触发第三方重连。
```

#### 标准调用案例 B：正式镜像安全发布与台账归口
```text
准备将当前 main 分支正式发版至新加坡生产工作台。
请严格加载 stonehouse-ops-release 技能并遵循 @docs/ops/server-ops.md：
1. 发版前先在本机跑完前后端与部署器的全套自动化门禁，确认全部通过；
2. 构建镜像并校验 SHA256SUMS，必须通过 deploy/workbench-release.py 完成隔离副本「旧 -> 新 -> 旧」SQLite 兼容校验后切换容器；
3. 核对公网 https://stonehousedesk.cn（匿名访问私有/上报路由必须返回 404，会话接口返回 401）与隧道内健康检查；
4. 文档归口：仅将本次发布编号、镜像摘要与实测指标追加到 @CHANGELOG.md 顶部，并按需更新 @docs/ops/production-status.md 对应状态行——严禁往 README.md 或 AGENTS.md 写镜像哈希！最后运行 node scripts/check-docs.mjs 并提交 Commit。
```

---

### `Scenario 10` · 架构演进与经验固化（Evolving Skills & Docs）

* **适用时机**：你在迭代中发现某个 Agent 反复犯同一种错误（比如总喜欢用某个废弃写法），或者你正式敲定了一项新的长期规则，想让以后所有 AI 永久记住。
* **推荐工具**：Antigravity `/learn` 或显式更新对应 `SKILL.md`

#### 标准调用案例
```text
刚才我们在调试桌面端 IPC 时踩了一个坑：【简述坑点，例如：Preload 暴露的文件选择接口必须限制在用户授权的工作区子目录内，禁止传入任意绝对路径】。

请帮我将这条经验固化到仓库的 AI 知识体系中：
1. 将该安全约束精炼为 3 行以内写入 @.agents/skills/stonehouse-integrations-safety/SKILL.md（必要时同步补充 @SECURITY.md）；
2. 不要写具体日期或啰嗦的排查流水账，保持高信噪比规范体例；
3. 运行 node scripts/check-docs.mjs 确认格式、软链与全仓相对链接 100% 通过后提交 docs Commit。
```

---

### `Scenario 11` · GitHub PR 提交、评审与合并 Ship（Branch $\rightarrow$ PR $\rightarrow$ Ship）

* **适用时机**：任何功能、修复或文档改造在本地分支通过门禁后，推送到私有仓库 `SZUtwistzz/StoneHouse` 走标准 PR 评审与 Squash 合入主干。
* **关联模板**：[`.github/PULL_REQUEST_TEMPLATE.md`](../../.github/PULL_REQUEST_TEMPLATE.md)

#### Step A · 让 Agent 推送分支并按标准模板发起 PR
```text
当前分支改动与本地门禁已确认通过。
请按 AGENTS.md 第 5 节的 PR 规范执行：
1. 检查 git status 与 git diff origin/main，确认没有混入无关文件或任何敏感凭据；
2. 推送当前分支到 origin，并使用 gh pr create --base main --template .github/PULL_REQUEST_TEMPLATE.md 创建 PR，如实填写实跑过的门禁命令、契约影响与证据等级；
3. 把生成的 GitHub PR 链接发给我审阅，在我明确回复批准前不要自行 merge。
```

#### Step B · 你在 GitHub 看完 Diff 满意后的一句话 Ship 指令
```text
PR 已审阅通过，执行 squash merge 并删除远端/本地特性分支，切回 main 拉取最新代码。
```

---

## 5. Exception Handling（AI 走偏信号识别与急救中断原语）

在 Vibe Coding 过程中，一旦观察到 Agent 出现以下 **5 种典型异常（Runtime Warnings）**，立即按下暂停并发送右侧的**急救纠偏原语**：

| 异常信号（Symptom） | 根本原因（Root Cause） | 立即发送的急救原语（Recovery Prompt） |
| :--- | :--- | :--- |
| **过度工程警告**<br>AI 开始新建一堆 `Factory`、`Manager`、`AbstractAdapter` 或加没要求过的配置项 | 触发了大模型的“企业级样板代码惯性” | `停一下。回到 AGENTS.md 最小改动原则：不要为只用一次的逻辑造抽象层，删掉新增的中间包装类，直接在现有模块内用最直白的函数解决，重新给我看 diff。` |
| **范围蔓延警告**<br>你让它修消息页一个按钮，它顺手把旁边 5 个文件的格式和命名全改了 | 缺少边界锁，破坏了 Git Blame 与评审聚焦度 | `请用 git checkout 还原所有与本次按钮问题无关的文件改动。严格保证每一行 diff 都直接服务于本次请求。` |
| **前端越权警告**<br>前端拿不到某个后端字段，AI 开始在 React 里自己拿时间戳硬算截止或拼假状态 | 违反了前后端同源事实解耦原则 | `停！严禁在前端重算或伪造服务端业务事实。如果当前 /v1 契约缺这个字段，前端先做诚实降级展示，并告诉我后端需要补什么字段，我们走契约先行流程改后端。` |
| **口头通关警告**<br>AI 回复“理论上已经修好了 / 相关测试应该都能过”，但没贴命令输出 | 偷懒跳过了确定性反馈闭环 | `不要推测。请实际在终端运行对应的 typecheck、check:* 与 test 命令，把真实命令和退出输出贴出来；没跑过的验证一律标为未验证。` |
| **上下文浑浊警告**<br>同一个聊天窗口已经聊了 30 多轮、跨越了 3 个不同模块，AI 开始忘掉前面的约定或反复改出新 Bug | 上下文窗口信噪比衰减（Context Rot） | 先让它：`把目前已通过测试的干净改动做一次 git commit，未完成的半成品 git stash 或还原。` $\rightarrow$ **直接关掉旧窗口，新开一个干净会话继续**（或执行 `/compact`）。 |

---

## 6. One-Page Quick Reference（日常迭代一页纸速查卡）

```text
┌────────────────────────────────────────────────────────────────────────────┐
│                   Stone House · Vibe Coding 标准生命周期                    │
├────────────────────────────────────────────────────────────────────────────┤
│  1. 开工隔离   git status 确认干净 ──▶ git checkout -b feat/<topic>        │
│                                                                            │
│  2. 意图对齐   • 大改动 / 新模块 ──▶ /grill-me 拷问边界 ──▶ /plan 审阅方案  │
│                • 小微调 / 修 Bug ──▶ 指明 @单篇文档 + 用户场景 + 冻结边界   │
│                                                                            │
│  3. 算力路由   • 后端/契约/运维/桌面桥接 ──▶ Antigravity / Codex           │
│                  (先改 Zod ──▶ npm --prefix backend run contracts)         │
│                • 界面/排版/动效/三层文案 ──▶ Claude Code / Cursor          │
│                                                                            │
│  4. 门禁断言   • 前端必过: typecheck + check:styles + check:copy + test    │
│                • 后端必过: typecheck + test + build (+ contracts / ai:eval)│
│                • 文档必过: node scripts/check-docs.mjs                     │
│                                                                            │
│  5. PR 与 Ship • 原子提交: git commit -m "feat(scope): 简明意图与取舍"      │
│                • 发起评审: git push -u origin HEAD && gh pr create (带模板) │
│                • 审阅合入: 所有者确认后 gh pr merge --squash --delete-branch│
│                • 一个 PR 合入后 ──▶ 切回 main 新开干净聊天窗口进下一任务！  │
└────────────────────────────────────────────────────────────────────────────┘
```
