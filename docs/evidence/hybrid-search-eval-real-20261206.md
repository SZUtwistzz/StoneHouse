# 混合检索召回消融基准（FTS5 vs 向量 vs RRF）

> 运行模式：**--real（真实 Embedding：oa:qwen/qwen3-embedding-8b:1024）** · 生成于 2026-12-06T06:56:03.370Z · `npm --prefix backend run search:eval -- --real`

## 1. 运行条件

| 项 | 值 |
| --- | --- |
| 语料 | 合成个人语料 78 条（course / assignment / task / collection / portfolio / journal / transaction / email），隔离内存库，不读任何工作台数据 |
| 查询 | 30 条（正样本 27 · 负样本 3），分级相关性 2/1 |
| Embedding | `oa:qwen/qwen3-embedding-8b:1024` · 1024 维 · 外部 HTTP（入参先经 redactSecrets） |
| 融合 | RRF `score = Σ wᵢ / (k + rankᵢ)`，k = 60，w_fts = 1，w_vec = 1；向量候选相似度下限 0.3 |
| 候选池 | FTS5 与向量各取 max(limit, 50)，评测取 Top-10 |
| 机器 | darwin arm64 · Apple M5 × 10 · Node v26.13.1 |

## 2. 总体指标（27 条正样本）

| 对比组 | Recall@1 | Recall@5 | MRR@10 | NDCG@5 | 负样本误召回 | 检索 p50 (ms) | 检索 p95 (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| FTS5-only | 0.336 | 0.361 | 0.407 | 0.375 | 0/3 | 0.052 | 0.373 |
| Vector-only | 0.460 | 0.809 | 0.764 | 0.710 | 3/3 | 0.060 | 0.096 |
| Hybrid (FTS5 + Vector RRF) | 0.620 | 0.858 | 0.887 | 0.828 | 3/3 | 0.102 | 0.244 |

检索耗时为每题重复 20 次的进程内耗时，查询向量已缓存（不含网络）；冷启动查询向量化另计：p50 533.57 ms · p95 2959.63 ms。Recall@k = Top-k 中相关条数 / 相关总数（多相关题的 Recall@1 上限 < 1）。

## 3. 分场景指标

| 场景 | 对比组 | n | Recall@1 | Recall@5 | MRR@10 | NDCG@5 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| ① 精确子串 / 编号 | FTS5-only | 8 | 0.917 | 1.000 | 1.000 | 1.000 |
| ① 精确子串 / 编号 | Vector-only | 8 | 0.375 | 0.833 | 0.588 | 0.635 |
| ① 精确子串 / 编号 | Hybrid (FTS5 + Vector RRF) | 8 | 0.917 | 1.000 | 1.000 | 1.000 |
| ② 同义词与口语改写 | FTS5-only | 8 | 0.063 | 0.063 | 0.125 | 0.077 |
| ② 同义词与口语改写 | Vector-only | 8 | 0.333 | 0.646 | 0.780 | 0.647 |
| ② 同义词与口语改写 | Hybrid (FTS5 + Vector RRF) | 8 | 0.333 | 0.646 | 0.780 | 0.666 |
| ③ 中英混合技术概念 | FTS5-only | 7 | 0.036 | 0.036 | 0.143 | 0.074 |
| ③ 中英混合技术概念 | Vector-only | 7 | 0.607 | 1.000 | 0.929 | 0.913 |
| ③ 中英混合技术概念 | Hybrid (FTS5 + Vector RRF) | 7 | 0.607 | 1.000 | 0.929 | 0.931 |
| ④ 模糊语义与负样本 | FTS5-only | 4 | 0.250 | 0.250 | 0.250 | 0.250 |
| ④ 模糊语义与负样本 | Vector-only | 4 | 0.625 | 0.750 | 0.800 | 0.628 |
| ④ 模糊语义与负样本 | Hybrid (FTS5 + Vector RRF) | 4 | 0.625 | 0.750 | 0.800 | 0.628 |

## 4. 建索引（78 条）

| 项 | 值 |
| --- | --- |
| FTS5 写入 | 3.32 ms |
| 向量回填（含 Embedding 计算与网络） | 4850.48 ms · 新算 78 条 · 跳过 0 条 |
| 单次建索引内存增量 | RSS 19.72 MB · Heap 3.53 MB · ArrayBuffers 0.00 MB |
| SQLite 向量 BLOB | 78 行 · 0.30 MB |
| 查询矩阵常驻内存 | 0.30 MB |

## 6. 相似度下限敏感度（Hybrid）

| 下限 | Recall@5 | MRR@10 | 精确题 MRR@10 | 负样本误召回 |
| ---: | ---: | ---: | ---: | ---: |
| 0.2 | 0.858 | 0.887 | 1.000 | 3/3 |
| 0.3 | 0.858 | 0.887 | 1.000 | 3/3 |
| 0.4 | 0.858 | 0.887 | 1.000 | 3/3 |
| 0.5 | 0.846 | 0.887 | 1.000 | 2/3 |
| 0.6 | 0.670 | 0.759 | 1.000 | 2/3 |

在同一评测集上扫描，仅作参考，存在对 30 题过拟合的风险。

## 7. 逐题明细（首个相关结果名次，— 为 Top-10 未命中）

| # | 场景 | 查询 | 相关 | FTS5 | Vector | Hybrid | Hybrid Top-3 |
| --- | --- | --- | --- | ---: | ---: | ---: | --- |
| Q01 | 精确子串 / 编号 | CS2031 | c-db, a-db3, a-db2 | 1 | 2 | 1 | c-db, a-db3, a-db2 |
| Q02 | 精确子串 / 编号 | 2026111809300042 | tx-sbux | 1 | 6 | 1 | tx-sbux, e-weekly, t-reserv |
| Q03 | 精确子串 / 编号 | 数据库实验三 | a-db3 | 1 | 1 | 1 | a-db3, a-db2, c-db |
| Q04 | 精确子串 / 编号 | N203 | c-net | 1 | 3 | 1 | c-net, e-weekly, e-github |
| Q05 | 精确子串 / 编号 | Wireshark | a-net2 | 1 | 2 | 1 | a-net2, e-github, e-weekly |
| Q06 | 精确子串 / 编号 | 梧桐山 | j-hike | 1 | 1 | 1 | j-hike, tx-didi, tx-rent |
| Q07 | 精确子串 / 编号 | Dependabot | e-github | 1 | 1 | 1 | e-github, e-weekly, t-reserv |
| Q08 | 精确子串 / 编号 | 页面置换 | a-os4 | 1 | 5 | 1 | a-os4, t-vpn, t-reserv |
| Q09 | 同义词与口语改写 | 简历修改 | t-resume, j-anxious | — | 1 | 1 | t-resume, t-vpn, j-anxious |
| Q10 | 同义词与口语改写 | 买咖啡支出 | tx-sbux, tx-luckin | — | 1 | 1 | tx-sbux, tx-luckin, t-laundry |
| Q11 | 同义词与口语改写 | 深圳实习准备 | t-fall, e-offer, t-resume | — | 1 | 1 | e-offer, t-resume, t-fall |
| Q12 | 同义词与口语改写 | 打车花了多少钱 | tx-didi | — | 9 | 9 | e-ticket, e-bank, t-reserv |
| Q13 | 同义词与口语改写 | 锻炼身体 | t-gym, tx-gymcard, col-neck | — | 1 | 1 | tx-gymcard, t-vpn, t-mom |
| Q14 | 同义词与口语改写 | 租房 | tx-rent, col-rent | 1 | 1 | 1 | col-rent, tx-rent, t-vpn |
| Q15 | 同义词与口语改写 | 吃饭花销 | tx-meituan, tx-canteen | — | 8 | 8 | t-vpn, e-bank, t-laundry |
| Q16 | 同义词与口语改写 | 借的书快到期了 | e-lib, t-library | — | 1 | 1 | e-lib, t-vpn, t-reserv |
| Q17 | 中英混合技术概念 | 向量检索 | col-rag, j-interview, t-paper, e-weekly | 1 | 1 | 1 | j-interview, e-weekly, col-rag |
| Q18 | 中英混合技术概念 | 超时挂账 | t-reserv | — | 1 | 1 | t-reserv, e-lib, t-vpn |
| Q19 | 中英混合技术概念 | embedding 模型 | col-rag | — | 2 | 2 | e-weekly, col-rag, e-bank |
| Q20 | 中英混合技术概念 | 大模型推理优化 | col-llm | — | 1 | 1 | col-llm, t-paper, e-weekly |
| Q21 | 中英混合技术概念 | 倒排索引 inverted index | col-fts, j-interview | — | 1 | 1 | col-fts, j-interview, col-rag |
| Q22 | 中英混合技术概念 | React 新版本有什么变化 | col-react | — | 1 | 1 | col-react, e-github, t-vpn |
| Q23 | 中英混合技术概念 | transformer 分类作业 | a-ml, pf-senti | — | 1 | 1 | a-ml, e-weekly, col-llm |
| Q24 | 模糊语义与负样本 | 上次面试没答好的那个问题 | j-interview, e-offer | — | 1 | 1 | e-offer, t-fall, t-group |
| Q25 | 模糊语义与负样本 | 寒假回家 | t-flight | 1 | 1 | 1 | t-flight, t-vpn, e-lib |
| Q26 | 模糊语义与负样本 | 脖子酸怎么缓解 | col-neck | — | 1 | 1 | col-neck, t-mom, t-vpn |
| Q27 | 模糊语义与负样本 | 晚上睡不着 | j-insomnia, col-sleep | — | 5 | 5 | t-reserv, t-mom, t-vpn |
| Q28 | 模糊语义与负样本 | 量子纠缠实验报告 | （负样本） | ✓ 空 | 误召回 5 | 误召回 5 | t-group, a-db3, a-net2 |
| Q29 | 模糊语义与负样本 | 宠物医院预约 | （负样本） | ✓ 空 | 误召回 5 | 误召回 5 | t-mom, e-lib, tx-hospital |
| Q30 | 模糊语义与负样本 | 股票期权行权 | （负样本） | ✓ 空 | 误召回 5 | 误召回 5 | e-ticket, e-bank, t-vpn |

## 8. 限制因素

- 真实模型 `oa:qwen/qwen3-embedding-8b:1024` 的结果依赖该模型与端点；更换模型需重建向量（按 model 键隔离，不混用）。
- 语料仅 78 条、30 题，相关性由作者标注；指标用于对照趋势，不代表生产召回率。
- FTS5 基线沿用现网行为：≥ 3 字整句短语 MATCH，< 3 字回退 LIKE；多词查询（含空格）在 FTS5 中按整句匹配。
- 向量检索为进程内暴力余弦（O(N·D)），50k × 1024 维约 195.31 MB 常驻；更大规模需 ANN 或降维。
- 邮件只嵌入主题（元数据），正文仍只走 FTS5；聊天消息不进入向量库（独立聊天卷）。
- 耗时与内存随机器负载波动；内存增量在 gc 后采样。
