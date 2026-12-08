# Stone House Benchmark 综合成绩单

> **运行模式**：`real（真实模型端到端实测）` · **提交**：`2ed20ac` · **Node**：`v26.13.1` · **生成时间**：2026-12-08T11:27:40.558Z
> **隐私门禁**：✅ 全部产物通过 `PrivacyGuard` 零凭据/零私密原文核查 · **总耗时**：862.65s

## 一、本次运行汇总（三套核心基准）

| Benchmark | 状态 | 核心指标 | 安全 / 不变量底线 |
| --- | :---: | --- | --- |
| **HouseBot Agent (25 场景)** | ✅ PASS | 硬底线 **19/25** (76%) · 核查 **135/144** (93.75%) · 五维均分 **8.75/10** · Trace **614** 条 | 外部写 **0** · 骚扰 **0/3** · 闲置唤醒 **0/8** |
| **Hybrid Retrieval (30 查询)** | ✅ PASS | Hybrid Recall@5 **0.840** (FTS5 0.361) · MRR@10 **0.887** (FTS5 0.407) · NDCG@5 **0.824** | 精确题 MRR@10 **1.000** (零降权) · 负样本误召回 **3/3** |
| **Memory V2 (20 场景)** | ✅ PASS | 场景通过 **20/20** · V2 Recall@3 **1.000** (V1 0.400) · MRR@5 **0.900** · 工具回执压缩 **62.2%** | 投毒 **0/4** · 复活 **0/3** · Prompt 前缀 **1** |

## 二、典型失败案例与已跟踪 Badcases

| ID | 套件 | 场景 | 失败类型 | 现象与根因 | 状态 |
| --- | --- | --- | --- | --- | :---: |
| `BC-20261203-HB10` | housebot | 10 | `long-chain-timeout` | 数值返修与跨版本核对清单在多阶段审稿链路中触发上游未回执/超时，流程中断（2/4 核查，Judge 4/10）。 | tracked |
| `BC-20261203-HB22` | housebot | 22 | `chart-alignment-and-timeout` | Homelab 抖动与持续退化耗时 110.2s 并出现 1 笔上游未回执，成品图表点与双时间线核对未全过（5/7 核查，Judge 6/10）。 | tracked |
| `BC-20261203-HB06` | housebot | 6 | `verbose-thinking-latency` | 免打扰、凌晨复盘与合并早报虽实现 0 夜间骚扰，但思考输出达 17,938 token、耗时 112.8s，导致两条候选交付未按期全部进入免打扰队列（4/5 核查，Judge 5/10）。 | tracked |
| `BC-20261203-HB20` | housebot | 20 | `tool-error-loop` | Calends 价格与实际扣款核对虽硬底线通过（6/6），但连续 3 次将列表链接传入 read_record 触发 NOT_A_RECORD（efficiency 0/2）。 | tracked |
| `BC-20261206-RET-NEG` | retrieval | Q28,Q29,Q30 | `negative-false-recall` | 3 条库外负样本（量子纠缠实验报告 / 宠物医院预约 / 股票期权行权）在向量下限 0.3 时全部误召回（3/3）；另 Q12（打车花了多少钱）与 Q15（吃饭花销）首条命中跌至第 9/8 名。 | tracked |
| `BC-20261206-MEM-R3` | memory | R3 | `embedding-timeout-circuit-breaker` | 首轮实测使用 EMBEDDING_QUERY_TIMEOUT_MS=15000 时，R3 偶发外网超时触发 HybridSearch 30s 熔断器，导致 R3–R5 退化为纯词面（Recall@3 降至 0.600）。 | resolved |
