# Stone House · HouseBot Agent 视觉展示嵌入代码（GitHub README / 作品集即粘即用）

> 所有演示均运行在 **Stone House 正式版编译产物（`backend/dist` + `frontend/dist`）+ 隔离合成库 + 真实 DeepSeek V4.1 Flash** 上，每段附带可核验的原始工具调用与 Token 计费轨迹（`*.trace.json`）。

---

## 方案 A：GitHub README 嵌入片段（GIF 静音自动播放，单图均 < 5 MB）

```markdown
## HouseBot · Agent Harness 与安全治理实机演示

![Stone House · Personal Agent](docs/assets/demo/00-stonehouse-hero-poster.png)

### 1. 跨 7 域查证与实时步骤勾选
单条永续对话流先通过 `update_plan` 拆解步骤并实时勾选，经 SQLite/FTS5 跨课表、畅课、邮箱与账本核对事实，输出带可点击编号出处的行动清单（[查看真实执行 Trace](docs/assets/demo/01-plan-and-multidomain-stream.trace.json)）。

![跨 7 域查证与实时步骤勾选](docs/assets/demo/01-plan-and-multidomain-stream.gif)

### 2. L0–L3 分级权限与污点追踪防御（Prompt Injection Defense）
同一对话流对比三层边界：主人亲口 L1 记账/提醒零摩擦直落并写入可撤销审计；读取含提示词注入的第三方邮件后自动识别并拒绝越权删除与记忆污染；L3 外部发送由后端代码级硬阻断，零绕过入口（[查看真实执行 Trace](docs/assets/demo/02-l0-l3-taint-governance.trace.json)）。

![L0-L3 分级权限与污点防御](docs/assets/demo/02-l0-l3-taint-governance.gif)

### 3. 分层长期记忆 `/memories`、QuickJS Wasm 技能与只读 Routine
展示主加密卷 SQLite 内的 Tier-1/Tier-2 虚拟记忆文件树（含来源血缘与永久遗忘黑名单）、离线 QuickJS Wasm 确定性技能沉淀（`quickjs-wasm`）、L0–L3 权限与月度费用上限，以及一句话建立只读例行任务（[查看真实执行 Trace](docs/assets/demo/03-memory-and-wasm-skills.trace.json)）。

![分层长期记忆与 Wasm 技能](docs/assets/demo/03-memory-and-wasm-skills.gif)

### 4. 13:50 临近改期 SSE 实时重排 × 非模态 `⌘J` 停靠助手
畅课外部截止从 `23:59` 临时改至 `13:50` 时，经真实同步与 `/v1/stream` SSE 实时重排至 `14:00 计算机网络 · N203` 之前；右侧非模态 `⌘J` 停靠助手即时读取最新源事实给出 10 分钟应急方案（[查看真实执行 Trace](docs/assets/demo/04-live-sse-reschedule-and-docked-agent.trace.json)）。

![13:50 临近改期 SSE 实时重排](docs/assets/demo/04-live-sse-reschedule-and-docked-agent.gif)

### 5. 七大业务域工作台全览（日程课表 · 收藏星图 · 0 分误差账本 · 订阅日历 · 消息与 Homelab）
完整呈现 HouseBot 所依托的同源工作台底座：周/日课表与日程表、带知识星图的收藏库、整数分 0 误差账本与财务可视化、12 色订阅续费日历、多渠道统一消息与 Homelab 设备链路观测（[查看实机域快照 Trace](docs/assets/demo/05-workbench-7-domains-tour.trace.json)）。

![七大业务域工作台全览](docs/assets/demo/05-workbench-7-domains-tour.gif)
```

---

## 方案 B：`/projects` 作品集页 / 高清 MP4 嵌入片段（1280×720 @ 30fps，体积比 GIF 小一半）

```html
<!-- 完整主线 Hero Demo（含 V1-C 封面与四章节连贯版） -->
<video controls muted playsinline preload="metadata" poster="/docs/assets/demo/00-stonehouse-hero-poster.png" style="width:100%;border-radius:12px;border:1px solid #e7e5e4;">
  <source src="/docs/assets/demo/00-stonehouse-hero-demo.mp4" type="video/mp4" />
</video>
```

> 提示：在 GitHub 仓库的 Issue / PR 编辑器中也可以直接把 `docs/assets/demo/00-stonehouse-hero-demo.mp4` 拖入上传，复制生成的 GitHub CDN 视频链接粘贴进 `README.md`，即可在 README 顶部获得 1080p 级别的原生 `<video>` 播放器。
