- **ATTENTION: This file can ONLY be modified and maintained under explicit HUMAN owner instruction.**
- **To Agents: You MUST NEVER edit this file directly without explicit owner approval. Read `@README.md` and the matched `.agents/skills/*` before coding.**

# Stone House · AI 工程协作总宪章（AGENTS.md）

> **"不要默认假设。不要隐藏困惑。呈现权衡。只改必须改的，每一行改动都必须追溯到用户的真实需求。"**

---

## 1. 产品北极星与双端定位

Stone House 是单所有者、跨端协同的个人工作台——覆盖已投产的 **Web / iPhone PWA 云端同源工作台** 与演进中的 **macOS / Windows 原生桌面端本地 Harness**（含深圳大学校园生态、多渠道消息邮箱、收藏作品集、0 分误差账本、订阅日历、Homelab 观测与分级 AI 助手）。衡量一切决策的终极标准是两个真实场景：
- **13:40 打开「今天」**：三秒内看清下一件要做的事、信息来自哪里、点哪里直接处理。
- **13:50 临时改期**：老师把「数据库实验三」截止从 `23:59` 改到 `13:50`，跨端实时同步并重排至 `14:00 计算机网络 · N203` 之前，同时保留用户私人的「已处理」标记与提醒设置。

### 按需加载专项技能与权威文档路由

| 当次任务触及范围 | 必读 Repo Skill（按需加载） | 权威设计 / 契约 / 台账 |
| --- | --- | --- |
| `frontend/` 界面、样式、交互、文案 | [stonehouse-ui-copy](.agents/skills/stonehouse-ui-copy/SKILL.md) | [前端设计系统与三层文案规范](docs/architecture/design-system.md) · [V1 49 页交接](Stone-House-UI/HANDOFF.md) |
| `backend/` 业务、SQLite、`contracts/` | [stonehouse-contracts-backend](.agents/skills/stonehouse-contracts-backend/SKILL.md) | [V1 API 契约](contracts/README.md) · [后端模块说明](backend/README.md) · [系统双端架构](docs/architecture/system-overview.md) |
| 外部来源连接器、边缘会话、`ai/` 模块 | [stonehouse-integrations-safety](.agents/skills/stonehouse-integrations-safety/SKILL.md) | [接入总表](docs/integrations/README.md) · [安全策略](SECURITY.md) · [不做清单](docs/what-we-not-do.md) |
| 服务器巡检、`deploy/`、加密卷、发版 | [stonehouse-ops-release](.agents/skills/stonehouse-ops-release/SKILL.md) | [唯一生产活台账](docs/ops/production-status.md) · [服务器运维手册](docs/ops/server-ops.md) · [变更日志](CHANGELOG.md) |

> 注：`docs/archive/` 为早期历史方案与一次性提示词冻结区，**日常开发默认禁止读取或引用**。

---

## 2. 工程工作铁律

1. **先核清边界再编码**：存在多种理解时列出取舍向所有者提问，不擅自做产品决定；不为仅用一次的逻辑造抽象，不顺手重构相邻无关代码，清理且仅清理本次改动产生的孤立死代码。
2. **严禁混淆四个运行环境**（每次操作与汇报必须标明环境）：
   - **本机模拟联调**（`127.0.0.1:5173`，`npm --prefix frontend run dev`）：固定演示时钟 `13:40`，落盘 `backend/data/integration/workbench.db`。
   - **Mac 个人邮箱**（`127.0.0.1:5174`，`npm --prefix backend run mail:start`）：独立本地 SQLite + macOS Keychain 只读真邮验收。
   - **新加坡主生产**（公网 `https://stonehousedesk.cn` 密码+TOTP；SSH 隧道 `localhost:5175`）：双 LUKS2 加密卷（`/srv/stone-house-private` + 10 GB `/srv/stone-house-chat`）+ 同机 Calends `127.0.0.1:8787`；严禁绑 `0.0.0.0`，机器上报与私有管理在公网 Host 下**必须返回 `404`**。
   - **广州国内边缘**（SSH `stone-house-gz`）：无公网业务端口，经 SSH 隧道回连新加坡运行 NapCat QQ 小号、`wechat-agent` 与 Apple Web Push 独立探测。
3. **契约先行与前后端解耦**：改动 `/v1` 路由或字段必先更新后端 Zod Schema 并运行 `npm --prefix backend run contracts`；前端严禁自行重算截止时间、金额或覆盖服务端状态。
4. **安全与零泄漏死线**：严禁在代码、日志、命令回显或文档中输出密钥、Token、Cookie、真实邮件与私聊正文。严禁对 `deploy/*.sh` 密钥脚本执行 `sh -x`。单所有者授权 HouseBot 通过即时问答和后台委托只读分析全库资料。模型输入必须脱敏。随时联网查证公开资料时，由所有者的查证目标或已核实的公开来源决定出站内容。在主对话流中，所有者亲口发起且未读取第三方来件的 L1 新增与提醒调整（及只读 Routine）可直接生效并记入可撤销审计；所有删除、覆盖修改及依据第三方来件触发的业务修改均须预览并由本人确认，第三方来件只能作为证据。外部平台账号零写，L3 代码级拦截，锁屏通知只用中性文案。
5. **文档动静分离原则**：架构与规范文档只写顶层设计与稳定契约，**严禁往 `AGENTS.md`、`README.md`、`backend/README.md`、`contracts/README.md` 写入镜像哈希或阶段测试条数**；发布回执归 [CHANGELOG.md](CHANGELOG.md)，线上实况归 [docs/ops/production-status.md](docs/ops/production-status.md)。

---

## 3. 不可破坏的核心业务不变量

| 领域 | 必须 100% 保住的行为不变量 | 回归守卫测试 |
| --- | --- | --- |
| **源事实 vs 个人状态** | 外部截止改期实时重排（UTC+8），个人「已处理」与提醒存独立表，同步永不覆盖个人状态 | `backend/test/campus.test.ts` · `frontend/src/test/campus-live.test.jsx` |
| **发送幂等与草稿安全** | 单 `clientMessageId` 只落库/投递 1 次；结果未明保持 `pending_confirmation` 先核对禁盲发；迟到回执不清空新草稿 B；中文输入法 `isComposing` 回车不误发 | `backend/test/messaging.test.ts` · `backend/test/bridge.test.ts` · `frontend/src/test/acceptance.test.tsx` |
| **权限隔离与聊天卷降级** | 独立校验读取与本人发送权限；单来源失效或聊天卷未挂载时保留可读缓存且其余模块完全可用 | `backend/test/feishu-accounts.test.ts` · `backend/test/chat-storage.test.ts` |
| **转待办服务端去重** | 不同入口将同一原文转待办按服务端 `source_key` 返回同一记录；多账号同外部 ID 互不干扰 | `backend/test/messaging.test.ts` · `frontend/src/test/workbench-integration.test.jsx` |
| **课表幂等与 0 分对账** | 同一份 ICS / 深大 PNG 重复导入新增为 `0`；支付宝/微信账单导入整数分 **0 分误差对账**（差 1 分即暂停） | `backend/test/szu-timetable.test.ts` · `backend/test/life-ledger.test.ts` · `deploy/bills-agent/watch-bills.test.mjs` |
| **订阅、账本与告警对齐** | 金额一律 `amountCents`；改续费提醒不改 Calends 只读源；告警曲线、时间线与待处理计数严格对齐 | `backend/test/calends.test.ts` · `backend/test/homelab.test.ts` |
| **客户端存储与隐私清理** | 保留 `bufferKey`、`stone.journal.*` 兼容；新增 UI 键用 `stonehouse.ui.*`；登出/过期立即清除 `sessionStorage` 个人态 | `frontend/src/live/MessagingDraft.ts` · `backend/test/chat-privacy.test.ts` |

---

## 4. 仓库目录地图

```text
Stone House一站式助手/
├── frontend/                  # React 19 + Vite 6 前端 (共享 components/ui/ 设计系统、live/ 业务与 check:* 门禁)
├── backend/                   # Fastify 5 + Zod 4 + SQLite/FTS5 单所有者后端 (platform/ · connectors/ · modules/)
├── contracts/                 # 跨端唯一契约源 (openapi.json · api-types.ts · 脱敏 samples/)
├── deploy/                    # 新加坡/广州 Compose、LUKS 解锁、workbench-release.py、edge/、bills/homelab/monitor 代理
├── scripts/                   # 仓库级自动化校验脚本 (check-docs.mjs 文档死链与防漂移门禁)
├── .agents/skills/            # 按需加载专项技能包 (.claude/skills 软链同构映射)
├── docs/                      # 四层文档中心: architecture/ · integrations/ · ops/ · archive/ + what-we-not-do.md
└── Stone-House-UI/            # V1 49 页产品设计交接与双端视觉历史参照图册
```

---

## 5. GitHub 分支、PR 与闭环验收规范（Branch $\rightarrow$ Gate $\rightarrow$ PR $\rightarrow$ Ship）

远端私有仓库为 `https://github.com/SZUtwistzz/StoneHouse`（默认主分支 `main`）。日常迭代一律走 **PR 驱动交付**，禁止未经所有者明确要求直接向 `main` 裸推业务代码：

1. **一任务一分支 & Conventional Commits**：
   - 开工前从最新 `origin/main` 切独立分支：`git checkout -b <feat|fix|refactor|docs>/<topic>`，一个分支/PR 只聚焦解决一个明确问题，严禁混入无关重构或格式化。
   - 提交信息遵循 `feat(campus): ...` / `fix(messaging): ...` 规范，将实现取舍写进 Commit 正文而非污染规范文档。
2. **提交与发起 PR 前必跑对应门禁（不得跳过失败项）**：
   - 前端：`npm --prefix frontend run typecheck && npm --prefix frontend run check:styles && npm --prefix frontend run check:copy && npm --prefix frontend test && npm --prefix frontend run build`（跨端/外壳改动加跑 `test:integration`）
   - 后端：`npm --prefix backend run typecheck && npm --prefix backend test && npm --prefix backend run build`（改路由加跑 `contracts`；改 AI 加跑 `ai:eval`）
   - 部署/边缘：运行对应 `node --test` 与 `python3 -B -m unittest` 套件
   - 文档/链接改动：`node scripts/check-docs.mjs`
3. **标准化 PR 创建与所有者审阅合并（Ship）**：
   - 推送分支并按模板发起 PR：`git push -u origin HEAD && gh pr create --base main --template .github/PULL_REQUEST_TEMPLATE.md`（使用 `gh pr create` 时须显式附带 `--template` 填充检查单）。
   - **严守证据分级汇报**：在 PR 与回复中明确区分 **单测/组件测试 · 本地集成测试 · 本机浏览器 · 真机 iPhone · 线上真实回执**，严禁用单测冒充真机或生产实测。
   - **合并权限边界**：AI 发起 PR 后默认等待项目所有者审阅 Diff；仅在所有者明确批准（如指令“合并 / ship it”）后执行 `gh pr merge --squash --delete-branch` 并切回 `main` 同步最新代码。
4. **主干单一事实源铁律（发 PR 必指 `main`，发版必出 `main`）**：
   - **PR 目标分支锁定 `main`**：所有特性/修复/文档分支（含 Codex / Claude Code / Antigravity 等独立 worktree 分支）发起 PR 时**必须显式指定 `--base main`**，严禁将 PR 合入其他特性分支或已完结的 `codex/*` 历史分支。
   - **正式版仅从已合并的 `main` 发布**：严禁从未合入 `main` 的分支或孤立 worktree 直接打包推送新加坡/广州正式版，防止后续从 `main` 发版时发生代码回退；任何未提交或未推送的改动不得滞留在临时 worktree 中。
   - **合并即清理**：PR 合并后必须立即删除对应的远端/本地源分支（`--delete-branch`）并移除临时 worktree（`git worktree remove`），且禁止在主仓库目录内嵌套创建 worktree。
