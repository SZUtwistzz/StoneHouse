# Gmail · 已连接账号的阅读验收

在 Stone House 项目根目录执行本任务。先读 `AGENTS.md` 和 `docs/project-context.md` 的最新来源记录，用 `contracts/openapi.json` 核对涉及的路由。下述基线核对至 2026-11-21（北京时间）。

新加坡有 2 个 Gmail 账号为 `ok`、只读，两账号所在来源已存邮件记录。请从现有连接验证本人实际阅读和转待办的体验。

## 工作入口

从 `/email` 按账号筛选。需要复核 OAuth 时用 Mac 隧道的 `localhost:5175/connections`。查看 `backend/src/connectors/mail/google.ts`、`backend/src/modules/mail/sync.ts` 和 `frontend/src/live/WorkbenchMail.tsx`。

## 执行与验收

1. 沿用 `gmail.readonly` 和近 30 天 INBOX 窗口，用本人指定的一封测试邮件核对列表、`GET /v1/mail/{id}/body` 和 Google 原邮件。记录两个账号是否正确隔离，以及工作台阅读后 Gmail 的未读标记。
2. 从邮件和收件箱分别转待办，核对只建一条且可回原邮件。用隔离账号或替代服务商验证令牌失效、恢复及撤销回执，生产账号的断开由本人选择。

## 交付

交付按账号脱敏的测试结果、最后同步时间、原邮箱核对结果，以及仍需本人操作的那一步。

定向复验用 `npm --prefix backend test -- test/mail-providers.test.ts test/mail-sync.test.ts`。如修改前端，在 `frontend/` 运行 `npm run typecheck`、`npm test`、`npm run build`。

把实际环境、操作与脱敏回执记入本来源交接记录。跨端结果分别写明桌面、浏览器模拟和 iPhone 真机。首次真实授权前核对当期平台条款、账号权限、存储地区及适用条件，新增权限或服务商由所有者确认。

[Google Gmail 权限](https://developers.google.com/workspace/gmail/api/auth/scopes) · [项目云端邮箱记录](../../cloud-mail.md)
