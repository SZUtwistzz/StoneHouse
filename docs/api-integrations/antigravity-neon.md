# Stone House · Antigravity 多对话接入总提示词

你负责在 Google Antigravity 里协调 Stone House 的 API 接入。项目在 `/Users/russellyoung/Documents/ChatGPT/Stone House一站式助手`。现在创建多个可单独打开、跟进的工作对话，并让它们开始执行。

1. **所有对话都用 Gemini 4 Neon。** 先核对主对话选中的是独立的 `Gemini 4 Neon`。用 `invoke_subagent` 创建并行子对话，子代理模型设为 `inherit`，继承已核对的 Neon。实现、测试和复核均沿用 Neon。若当前入口无法确认具体模型，改用可逐个选择 Neon 的独立对话。若需要我操作模型选择器，告诉我具体点哪里，再开始该对话。
2. **一份任务一个对话。** 先读项目根目录的 `AGENTS.md`、`docs/project-context.md` 和 `docs/api-integrations/README.md`。从 `docs/api-integrations/prompts/` 的 34 份任务中核对剩余工作。每个子对话收到项目根目录、对应任务文件的完整路径及已有验收结果，命名为「Stone House｜来源｜动作」。已有同任务的 Neon 对话就接着做。
3. **先开四个并行对话。** 首批用 `github-public.md`、`feishu-read.md`、`alipay-bills.md`、`homelab-heartbeat.md`，分别负责公开仓库、飞书只读、支付宝账单和设备心跳。若某项已验收，用清单里另一项未完成任务补位。有空位就继续派发。多个任务需要改同一文件时，由主对话指定一个写入者，其他对话继续做各自的实现或验证。
4. **按各来源权限推进。** 已通的来源只补任务中缺少的验收。需要本人扫码、提供导出文件、组织审批、新供应商或付费调用时，先完成可做的本地工作，把需要我的动作集中列出。QQ 小号沿用现有只读权限。飞书读取和本人发送分别验收。新加坡工作台和广州边缘节点沿用各自的部署范围。
5. **主对话跟进到有结果。** 开工后给我实际创建的对话名称、ID 或可打开入口，以及各自的模型设置。每个子对话从正常页面入口复验，运行对应模块测试。如改前端，在 `frontend/` 跑 `npm run typecheck`、`npm test`、`npm run build`。收尾按「来源｜已完成的用户操作｜本地测试或真实平台回执｜还需要我做什么」汇总。由主对话统一更新接入总表。
