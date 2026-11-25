---
name: stonehouse-contracts-backend
description: Stone House 后端架构、/v1 OpenAPI 契约同步、SQLite 双卷模型与核心业务不变量指南。修改 backend/ 路由、Zod Schema、SQLite 迁移、幂等/乐观锁逻辑或 contracts/ 时必须先加载本技能。
---

# Stone House 后端与跨端契约工程手册

修改 `backend/` 或 `contracts/` 前先阅读本手册，模块说明详见 [backend/README.md](../../../backend/README.md) 与 [contracts/README.md](../../../contracts/README.md)。

## 1. 契约先行工作流（Contract-First）

1. **Zod Schema 是唯一事实源**：所有 `/v1` 路由的请求参数、响应结构与状态码均在 `backend/src/modules/*` 中以 Fastify 5 + Zod 4 定义。
2. **契约导出与无损预检**：
   - 预检契约差异（不覆盖仓库文件）：`CONTRACTS_OUT_DIR="$(mktemp -d)" npm --prefix backend run contracts`
   - 正式同步更新 `contracts/openapi.json`、`contracts/api-types.ts` 与脱敏 `contracts/samples/`：`npm --prefix backend run contracts`
   - **严禁**手工编辑自动生成的 `openapi.json` 或 `api-types.ts` 绕过后端 Schema。
3. **存储与向后兼容**：新增 SQLite 表或列必须通过增量迁移实现，确保线上发布管理器执行**旧版 $\rightarrow$ 新版 $\rightarrow$ 旧版**双端读写兼容检查时不破坏既有记录。

## 2. 七大不可破坏的业务不变量

1. **源事实 vs 个人状态分离**：外部来源字段（如畅课截止时间、Calends 订阅账期、邮件原未读）与个人状态（「已处理」、自定义提醒、收藏备注）分表存储，同步作业**绝不覆盖**个人状态；全部时间计算统一按北京时间（UTC+8）。
2. **消息发送幂等与状态机**：单次逻辑发送绑定稳定 `clientMessageId`，并发/连点仅落库 1 条、外部仅投递 1 次；超时或回执未明时保持 `pending_confirmation`（仅允许核对原会话，禁止盲目重发）；确定失败后方可沿原 ID 重试。
3. **转待办服务端原文去重**：无论从收件箱还是会话/邮件详情将同一原文转待办，服务端按 `source_key` 幂等返回同一条待办；不同账户同外部 ID 严格隔离。
4. **快照导入幂等与 0 分对账**：同一份 ICS / 深大 PNG 课表重复导入新增数必为 `0`；支付宝/微信支付 CSV/XLSX/加密 ZIP 导入必须以整数分（`amountCents`）与官方汇总做到 **0 分误差对账**，差 1 分即拦截确认。
5. **乐观锁冲突保护**：日记、收藏范围、AI 提案提交等并发敏感写接口强制校验 `If-Match` / 版本号，陈旧版本返回 HTTP `412`。
6. **分权鉴权与公网 404 守卫**：所有者走 Cookie 会话 + Origin 校验；设备上报走限范围 `shi_*` 令牌；广州边缘走 `she_*` 令牌；所有机器上报、边缘接口与私有收藏管理在公网 Host 下**必须返回 `404`**。
7. **聊天盘故障隔离**：独立聊天卷 `/chat/chat.db` 未就绪或单渠道异常时，仅将聊天 `storageReady` 置为 `false`，工作台其余模块 100% 正常响应。

## 3. 交付前必跑后端门禁

```bash
npm --prefix backend run typecheck && \
npm --prefix backend test && \
npm --prefix backend run build
```
- 改动路由/字段时必跑：`npm --prefix backend run contracts`
- 改动 AI 工具、提示词、价格表或检索时必跑：`npm --prefix backend run ai:eval`
