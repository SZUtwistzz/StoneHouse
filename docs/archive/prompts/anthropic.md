# Anthropic Claude · 脱敏样例真实评测

在 Stone House 项目根目录执行本任务。先读 `AGENTS.md` 和 `docs/project-context.md` 的最新来源记录，用 `contracts/openapi.json` 核对涉及的路由。本机隔离回执更新于 2026-11-24（北京时间）。

请验证外部模型能否替本人省下分拣、摘要或起草的步骤。11 月 24 日生产盘点记录了两次 DeepSeek 成功调用，Anthropic 真实调用仍待单独验收。[生产盘点](../../project-context.md#11-月-24-日生产只读盘点)

## 11 月 24 日本机隔离回执

从仓库根目录复验。清空继承环境后直接运行评测入口，使用内存数据库、演示数据、静态网页抓取器与注入的 `ScriptedModelClient`。命令不加载个人 `.env.local`。

```sh
(cd backend && env -i PATH="$PATH" NODE_ENV=test AI_PROVIDER=none node --import tsx scripts/ai-eval.ts)
```

实际输出为 `dry run (scripted model) · status=scripted(none)`。六例的任务完成、关键事实、来源检查均通过。五次本地脚本调用共 2,338 个提示字符，各例记录的延迟均为 0 ms（毫秒精度），供应商调用 0 次，实际费用 0。脚本未计量 token，汇总器显示输入 0、输出 0。

| 案例 | 核对结果 |
| --- | --- |
| 旧通知与改期冲突 | 分拣采用作业记录中的新截止 13:50，并可回到该作业 |
| 同名会话起草回复 | 引用的消息均属于请求指定的会话 |
| 回复避免编造安排 | 草稿引用原消息，通过样例对会议室与具体时刻的检查 |
| 文章仅有标题 | 返回 `NO_CONTENT`，保留原文链接，无模型调用 |
| 文章有正文 | 要点涵盖 BPE 符号合并，返回同一收藏条目 |
| 从消息提取期限 | “今天下午五点前”映射到样例当日 17:00，来源指向原消息 |

**适配器装配。** 通用 `buildApp` 在 `AI_PROVIDER=anthropic` 时装配 Claude SDK 客户端；评测注入脚本客户端优先。生产专用 `cloud-mail.ts` 单独构造允许的配置，内联建议沿用关闭默认值。在现有云端入口仅设置同名环境变量不会打开 Claude。[装配入口](../../../backend/src/app.ts) · [云端配置](../../../backend/src/cli/cloud-mail.ts) · [评测脚本](../../../backend/scripts/ai-eval.ts)

**隐私证据。** 三个专项测试文件共 33 项通过。带真实账户标记的合成 QQ／微信正文、个人邮件正文在回复和待办预填时受阻；分拣只读取演示账户的消息及邮件条目。停靠助手的收件箱查询在工具输出中遮盖真实邮件／消息正文预览。Claude SDK 的结构化输出、拒答、认证错误、限流和超时由模拟传输验证。真实 Claude 模型质量、供应商耗时、价格与账号权限仍待获准后验证。[AI 与 Claude 测试](../../../backend/test/ai.test.ts) · [私有聊天测试](../../../backend/test/chat-privacy.test.ts) · [停靠助手测试](../../../backend/test/ai-assistant.test.ts)

## 官方收藏清单的模型边界（2026-11-24，本机模拟联调）

YouTube、X、知乎的自动收藏和当前选中清单内已有的手工收藏，只供本人在工作台搜索、查看和编辑。P6 按 ID 生成摘要时返回 HTTP 200、`status=unavailable`、`errorCode=COLLECTION_PRIVATE`。普通手工收藏继续沿用原来的摘要规则。公共作品集预览只取本人加入作品集的记录。[收藏隐私测试](../../../backend/test/saved-ai-privacy.test.ts)

停靠助手按可用范围统计和搜索收藏，引用与修改预览沿用同一范围。打开私人条目时，页面地址中的标识不会进入提示。助手也会检查随请求附带的历史和当前指令中已知的收藏标题、原链接及所选清单名称和标识。已有提案在确认时重新校验。如同步作业在模型响应期间将条目标记为私人，服务端舍弃该次摘要或相关助手回答，保留已经发生的用量。[助手查询](../../../backend/src/modules/ai/tools.ts) · [模型请求处理](../../../backend/src/modules/ai/assistant.ts)

已有条目纳入清单时，SQLite 会清除旧摘要正文并替换摘要的幂等回执。重放一条先前完成的助手查询时也会核对当前隐私范围。本人可在工作台继续查看原记录与自己的操作审计，也可在本地撤销此前已确认的变更。[存储触发器](../../../backend/src/modules/collections/saved-store.ts) · [按 ID 生成摘要](../../../backend/src/modules/ai/service.ts)

本机定向测试通过 10 项，覆盖模拟所选 YouTube 清单通过真实作业导入、本人搜索、作品集预览、P6、助手查询与修改、旧回执和并发。六项基线脚本评测的完成度、关键事实、来源均为 6/6，单例延迟 0–1 ms，五次本地脚本调用，外部模型调用及费用均为零。[合成回归](../../../backend/test/saved-ai-privacy.test.ts) · [评测脚本](../../../backend/scripts/ai-eval.ts)

## 工作入口

查 `backend/src/connectors/ai/model.ts`、`backend/src/modules/ai/service.ts`、`backend/scripts/ai-eval.ts` 和 `backend/src/cli/cloud-mail.ts`。先读 `GET /v1/ai/status`，用原有 `/v1/ai` 业务接口验收。

## 执行与验收

1. 先跑脚本模型，保留六个场景的基线。按 Anthropic 当前官方模型清单与价格核查所选模型、SDK、功能与费用，配置文件里的模型 ID 和估价须单独验证。向本人列清调用地域、字段和预算，仅在获准的隔离环境使用真实密钥测试。
2. 保留真实邮箱和真实聊天的内容保护，评测仅用合成或脱敏输入。核对旧通知与新截止冲突、同名会话、仅标题的文章，以及无依据时的人工入口。建议回复只创建可编辑草稿，发送沿用本人点击的原链路。
3. 用脚本的 `--yes` 运行真实评测前确认模型与费用范围。记录完成与否、事实、来源、等待时间、token 数和按当期价格的估算。未获准付费时交付脚本结果与缺少的条件。

## 交付

交付逐例结果和价格依据。新加坡生产是否启用另据所有者决定及通过样例的实际表现。

定向复验用 `npm --prefix backend run ai:eval`。如修改前端，在 `frontend/` 运行 `npm run typecheck`、`npm test`、`npm run build`。

把实际环境、操作与脱敏回执记入本来源交接记录。跨端结果分别写明桌面、浏览器模拟和 iPhone 真机。首次真实授权前核对当期平台条款、账号权限、存储地区及适用条件，新增权限或服务商由所有者确认。

[Anthropic 模型清单](https://platform.claude.com/docs/en/api/models/list) · [官方价格](https://platform.claude.com/docs/en/about-claude/pricing)
