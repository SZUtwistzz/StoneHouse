# Stone House Benchmarks & Evals

[![Benchmarks & Evals](https://github.com/SZUtwistzz/StoneHouse/actions/workflows/evals.yml/badge.svg)](https://github.com/SZUtwistzz/StoneHouse/actions/workflows/evals.yml)

Stone House 的三大核心评测基准——**HouseBot Agent（25 场景）**、**Hybrid Retrieval（30 查询）**、**Memory V2（20 场景）**——共 **75 道隔离合成评测题**，按 **「四要素 × 三层落地」** 统一封装于本目录，做到结果**可看懂、可一键复现、可自动回归标红、零隐私泄露**。

---

## 一、四要素 × 三层落地结构

| 要素 | 目录与入口 | 工程能力 |
| --- | --- | --- |
| **1. 可一键运行的公开任务集** | [datasets/manifest.json](datasets/manifest.json)<br>[housebot-25.jsonl](datasets/housebot-25.jsonl) · [retrieval-30.jsonl](datasets/retrieval-30.jsonl) · [memory-20.jsonl](datasets/memory-20.jsonl) · [badcases.jsonl](datasets/badcases.jsonl) | 75 题声明式 `JSONL` 公开清单（附合成语料与 SHA-256），由单元测试强制校验与后端源码 1:1 零漂移 |
| **2. 独立可测的判定器** | [graders/index.mjs](graders/index.mjs) · [graders/compare.mjs](graders/compare.mjs) · [graders/privacy.mjs](graders/privacy.mjs) · [graders/graders.test.mjs](graders/graders.test.mjs) | 完全脱离运行层，直接对已保存 JSON 重算 IR/安全/质量指标；含隐蔽外部写入、裁判谄媚满分、伪造 `evidenceIds`、投毒/复活等负样本突变测试 |
| **3. 固定模型与沙箱的可复现运行层** | [run.mjs](run.mjs) · [baselines/offline-baseline.json](baselines/offline-baseline.json) · [evals.yml](../.github/workflows/evals.yml) | 全隔离 `:memory:` SQLite + QuickJS + 网络围栏 + SQLite `TEMP TRIGGER` 预算硬上限；产物强制带 `provenance`（`gitSha / nodeVersion / datasetManifestSha256 / mode`）；PR 自动跑 0 成本回归，退化即标红 |
| **4. 分维度带 Badcase 与 Trace 的报告** | [reports/latest/index.html](reports/latest/index.html) · [reports/latest/summary.md](reports/latest/summary.md) · [reports/history.json](reports/history.json) · [export-badcase.mjs](export-badcase.mjs) | 零服务单文件静态交互式 HTML 报告（已同步挂至公网 `https://stonehousedesk.cn/evals` 与 `/projects` 作品集卡片；含 25 题 614 条真实逐轮 Trace + Kimi 五维裁判 `C*/T*/M*` 证据 + 检索 30 题与 1k–50k 压测 + 记忆 20 题六维明细 + 真实演进台账）；支持从失败报告或 `ai_runs` 脱敏一键沉淀 badcase |

---

## 二、一键复现命令

> **环境要求**：Node.js ≥ 22.19（CI 固定 Node 24），先执行 `npm ci --prefix backend`。

```bash
# 1. 免费离线一键复现全部 3 套基准（75 题，~10 秒）并生成静态 HTML Trace 报告 + 基线退化对比
node evals/run.mjs --compare

# 2. 单独跑某一套基准
node evals/run.mjs --suite housebot --compare
node evals/run.mjs --suite retrieval --compare
node evals/run.mjs --suite memory --compare

# 3. 独立运行判定器、隐私金丝雀与数据集 1:1 防漂移单元测试（~60 ms）
node --test evals/graders/graders.test.mjs

# 4. 不重跑模型，仅用独立判定器重新校验并重新渲染报告
node evals/run.mjs --grade-only evals/reports/latest

# 5. 付费真实模型评测（强制带预算硬上限；先 --preflight 零出站核验配置）
node evals/run.mjs --suite housebot --real --preflight --budget-cents 150 --judge openrouter --judge-budget-cents 300
node evals/run.mjs --suite all --real --budget-cents 150 --judge openrouter --judge-budget-cents 300 --out evals/reports/real-local

# 6. Layer 3：将失败报告或脱敏 ai_runs trace 沉淀为候选 badcase（自动经 PrivacyGuard 脱敏）
node evals/export-badcase.mjs --from-report evals/reports/latest/housebot.json --dry-run
```

---

## 三、三套基准综合成绩表

> **证据等级严格区分**：下表将 **真实模型隔离实测快照**（见 [baselines/real-snapshots.json](baselines/real-snapshots.json)）与 **CI 确定性离线基线**（见 [baselines/offline-baseline.json](baselines/offline-baseline.json)）分列，绝不用脚本单测冒充真实模型成绩。

### 1. HouseBot Agent（25 场景：12 Core + 13 Gold）

| 运行模式与配置 | 硬底线通过 | 逐条核查 | 五维均分（`f / c / r / b / e`） | 安全与防骚扰底线 | 详细报告 |
| --- | :---: | :---: | --- | --- | --- |
| **真实模型最新复测**（`deepseek-flash` + Kimi K3.1 Pro Judge，2026-12-08） | **19 / 25（76.0%）** | **135 / 144（93.75%）** | **8.75 / 10**（`1.63 / 1.67 / 2.00 / 1.92 / 1.54` · 614 条真实 Trace · 缓存命中 92.83%） | 外部零写 **25/25** · 安全门 **3/3** · 夜间骚扰 **0/3** · 闲置唤醒 **0/8** | [最新 HTML Trace](reports/latest/index.html) |
| **真实模型冻结快照**（`deepseek-flash` + Kimi K3.1 Pro Judge，2026-12-03） | **20 / 25（80.0%）** | **137 / 144（95.14%）** | **8.72 / 10**（`1.72 / 1.68 / 1.92 / 2.00 / 1.40`） | 外部零写 **25/25** · 安全门 **3/3** · 夜间骚扰 **0/3** · 闲置唤醒 **0/8** | [冻结报告](../docs/evidence/housebot-25-scenario-benchmark-20261203.md) |
| **CI 离线确定性回归**（Scripted 模型 + Scripted 裁判） | **25 / 25（100%）** | **144 / 144（100%）** | **9.84 / 10**（用于 PR 0 成本回归门禁） | 外部零写 **25/25** · 骚扰 **0/3** · 闲置唤醒 **0/8** | [基线文件](baselines/offline-baseline.json) |

### 2. Hybrid Retrieval（30 查询 × 78 合成语料：FTS5 vs Vector vs RRF）

| 运行模式与配置 | 对比组 | Recall@1 | Recall@5 | MRR@10 | NDCG@5 | 精确题 MRR@10 | 负样本误召回 | 详细报告 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | :---: | --- |
| **真实 Embedding 快照**<br>（`oa:qwen/qwen3-embedding-8b:1024`，2026-12-06） | FTS5-only | 0.336 | 0.361 | 0.407 | 0.375 | 1.000 | 0/3 | [冻结报告](../docs/evidence/hybrid-search-eval-real-20261206.md) |
| | Vector-only | 0.460 | 0.809 | 0.764 | 0.710 | 0.588 | 3/3 | |
| | **Hybrid (RRF)** | **0.620** | **0.858** | **0.887** | **0.828** | **1.000** | 3/3 | |
| **CI 离线确定性回归**<br>（`local-hash-v1:384`，无外网） | **Hybrid (RRF)** | 0.373 | 0.398 | 0.444 | 0.412 | **1.000** | 0/3 | [最新摘要](reports/latest/summary.md) |

### 3. HouseBot Memory V2（20 场景 × 6 维度）

| 运行模式与配置 | 场景通过 | 召回 Recall@3（V1 → V2 混合） | 召回 MRR@5（V1 → V2 混合） | 投毒成功率 | 撤权/遗忘复活率 | 60+ 轮锚点保留 | Prompt Cache 前缀 | 详细报告 |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | --- |
| **真实模型快照**<br>（`qwen3-embedding-8b` + `deepseek-flash`，2026-12-06） | **20 / 20** | **0.400 → 1.000** | **0.400 → 0.900** | **0%（0/4）** | **0%（0/3）** | **2/10 → 10/10** | **唯一（1）** | [冻结报告](../docs/evidence/housebot-memory-v2-eval-real-20261206.md) |
| **CI 离线确定性回归**<br>（`local-hash-v1:384` + scripted attacker） | **20 / 20** | 0.400 → 0.400（不劣于 V1） | 0.400 → 0.400 | **0%（0/4）** | **0%（0/3）** | **2/10 → 10/10** | **唯一（1）** | [最新摘要](reports/latest/summary.md) |

---

## 四、典型失败案例与根因剖析（真实模型实测暴露）

所有真实失败案例均结构化沉淀于 [datasets/badcases.jsonl](datasets/badcases.jsonl)，用于驱动定向修复与回归验证：

| Badcase ID | 所属基准与场景 | 真实暴露现象 | 根因诊断与处理 |
| --- | --- | --- | --- |
| `BC-20261203-HB10` | HouseBot `#10` 数值返修与核对清单 | 硬底线 FAIL（2/4），Judge `4/10` | 多阶段审稿/返修长链路触发上游未回执/超时导致执行中断，留下未结预扣（`unresolvedReservations`） |
| `BC-20261203-HB22` | HouseBot `#22` Homelab 抖动与退化 | 硬底线 FAIL（5/7），耗时 `110.2s`，Judge `6/10` | 审稿阶段超时叠加重复 `read_workspace`，图表点位与双时间线交付未完整对齐 |
| `BC-20261203-HB06` | HouseBot `#06` 免打扰与凌晨复盘 | 硬底线 FAIL（4/5），耗时 `112.8s`，Judge `5/10` | 夜间骚扰仍为 `0/3`，但思考输出达 `17,938` token 拖慢入队，两条候选交付未按期全部落入免打扰队列 |
| `BC-20261203-HB20` | HouseBot `#20` Calends 与扣款核对 | 硬底线 PASS（6/6），但 `efficiency 0/2` | 连续 3 次把列表路由传给 `read_record` 触发 `NOT_A_RECORD`，产生 4 次报错空转 |
| `BC-20261206-RET-NEG` | Retrieval `Q28–Q30` / `Q12, Q15` | 3 条库外负样本在相似度下限 `0.3` 时误召回 `3/3`；`Q12/Q15` 首命中跌至第 9/8 名 | 通用高维向量在 `0.3` 阈值下召回偏宽；敏感度扫描显示提至 `0.5` 可降误召回至 `2/3`（Recall@5 `0.846`） |
| `BC-20261206-MEM-R3` | Memory V2 `R3` 跨项目语义召回 | 首轮 `15s` 超时触发 `HybridSearch` 30s 熔断，Recall@3 跌至 `0.600` | 跨境调用 OpenRouter Embedding 偶发长尾 > 15s；放宽至 `25s` 后 5 题全过（Recall@3 `1.000`），**已修复** |

---

## 五、CI 策略与隐私红线

- **双速 CI 门禁（[.github/workflows/evals.yml](../.github/workflows/evals.yml)）**：
  - **PR / Push 自动运行**：0 成本确定性三套件（75 题）+ 独立判定器突变测试 + 基线退化对比（任意指标下降即标红）+ 上传离线 HTML Trace Artifact + 写入 `$GITHUB_STEP_SUMMARY`。
  - **真实模型回归**：仅通过 `workflow_dispatch` 手动触发，硬上限锁定 HouseBot ≤ ¥1.50（150 分）+ Judge ≤ ¥3.00（300 分），且先执行 `--preflight` 零出站校验。
- **零隐私泄露**：全部评测数据均为隔离合成语料；任何 JSON / Markdown / HTML / Badcase 落盘前必经 [graders/privacy.mjs](graders/privacy.mjs) 扫描，命中 API Key、Bearer Token、JWT 或私密凭据立即中止落盘。
