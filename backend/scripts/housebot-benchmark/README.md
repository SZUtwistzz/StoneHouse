# HouseBot 配对回放

在本机临时 SQLite 中对同一组虚构任务运行基线和候选版本。`regressions` 保留设备评审、阅读更正、订阅对账三个已知案例及原判分器。`holdout` 是单独封存的十二个新案例。开发时可以运行免费检查。

```bash
npm --prefix backend run assistant:benchmark:test
npm --prefix backend run assistant:benchmark -- offline --suite regressions
npm --prefix backend run assistant:benchmark -- offline --suite holdout
```

## 运行一组配对

基线和候选均使用各自 checkout 的后端源码、依赖、原生 Pi、工具、保护检查与计费器。先在对应 checkout 安装 `backend` 依赖。下面的 `BASE`、`CANDIDATE` 指向各自的仓库根目录，`RUN` 指向一个全新的本机私有目录。发起真实调用前须已有本组费用授权。

```bash
npm --prefix backend run assistant:benchmark -- init --suite holdout --out "$RUN" --baseline "$BASE" --total-cents 6000
npm --prefix backend run assistant:benchmark -- arm --out "$RUN" --arm baseline --live
npm --prefix backend run assistant:benchmark -- arm --out "$RUN" --arm candidate --checkout "$CANDIDATE" --live
npm --prefix backend run assistant:benchmark -- report --out "$RUN"
```

`init` 完全离线，冻结用例顺序、初始输入摘要、逐例截止、协议、价格、基线版本与回放器摘要。无需等候选版本完成即可启动基线。候选启动时登记独立的提交和产品源码树。两个版本均使用自适应调度、同一 DeepSeek 模型、同一日历和一次重复。可以在运行中查询 `report`。

真实调用只使用环境变量 `DEEPSEEK_API_KEY`，也可在 `arm` 后加 `--key-env-file "/path/to/backend/.env.local"` 从现有文件读取该项。隔离进程只接收这一项凭据。公开检索和网页均来自案例内的冻结副本。计费清单登记模型解析、SDK 版本、汇率及峰价。每一百万个输入／输出 token 的峰价分别为 0.30 / 1.20 美元，`deepseek-flash` 对应的服务版本为 `DeepSeek-V4.1-Flash-1017`，核对日期为 2026-12-01。[DeepSeek 官方计价](https://api-docs.deepseek.com/quick_start/pricing/)

## 截止、调度与账本

外部变化按其精确时间进入工作台。运行器同时在每个半点轮询原生调度器，同一轮的业务时钟保持固定，租约、15 秒排序等待和请求耗时按真实经过时间计算。原生回顾和委托可并行，SQLite 串行核准两者的费用预留。截止瞬间到达的证据先入库，随后从只读 SQLite 副本评分。进入截止瞬间后不再启动新轮次。截止快照的摘要与评分回执一同保留，临时世界随后删除。

示例总额为人民币 6000 分，两臂各用 3000 分，每臂的十二例共用一个 SQLite 账本。逐请求先在同一事务中记入最坏预扣，再允许 SDK 请求。回报用量后以峰价计算预算占用，保留产品按业务时间计得的金额供对照。无用量回执的请求保留全部预扣。例如，前一例已占用 1200 分，下一例从剩余 1800 分开始。单个请求预扣被拒后，该工作在下一次外部事件或六个虚拟小时后可再试，同期其他可负担请求继续执行。

每臂通过原子建目录领取唯一执行权，重复启动和崩溃后重放会被拒绝。中断时可用 `report` 读取已完成案例与尚未结算的预扣。运作受预算限制但完整到达截止的案例记为 `budget_limited`。认证、网络或模型不可用记为 `unavailable`，其评分为 `null`。尚无配对或未启动时，成功数及变化也为 `null`。

新运行给每次预留记录 SDK 是否进入实际传输、是否收到 HTTP 响应。实际传输出错或已收到响应却缺少用量回执，连续影响三轮后停用该世界的模型请求，标记 `provider_unavailable`。传输开始后取消且无法分清原因时记为 `unknown`。连续三轮异常中含此类情况时以 `transport_unknown` 停止。进入传输前取消记为 `not_sent`。Pi 在新预留前耗尽本地轮次仍保留 `INVALID_OUTPUT`。以上情况都保留已有的未结算预扣。

`report` 从每题的截止回执统计覆盖率。模型回报正 token 用量且完成结算的题数见 `withPositiveUsage`，其中可评分的题数见 `scoredWithPositiveUsage`。每版同时列出已出回执但无正用量的 `withoutPositiveUsage`，及其中受预算限制的 `budgetLimitedWithoutPositiveUsage`。配对的 `withCaseReceipts` 要求双方都有截止回执，`withPositiveUsage` 要求双方均有正用量，`observed` 要求双方均有评分。待出回执的案例单列于 `pending`。

每例回执记录截止、通过项、误报完成、明确阻塞、救场、请求阶段、时间、tokens 与费用。Pi 在校验前报告 `run_script` 的字段存在性，追踪保留字段布尔值和校验结果。文件名、脚本、交付正文、真实提示词和工具参数值均不写入输出。
