# QQ 邮箱 · 已连接账号的阅读验收

在 Stone House 项目根目录执行本任务。先读 `AGENTS.md` 和 `docs/project-context.md` 的最新来源记录，用 `contracts/openapi.json` 核对涉及的路由。下述基线核对至 2026-11-21（北京时间）。

新加坡有 1 个 QQ 邮箱 IMAP 连接为 `ok`，库内已有邮件记录。请验证这一个邮箱从收信到转待办的真实路径。

## 工作入口

在 `/connections` 查看 QQ 邮箱，在 `/email` 选本人账号。阅读 `backend/src/connectors/mail/imap.ts`、`backend/src/modules/mail/accounts.ts` 和 `docs/personal-mail.md`。

## 执行与验收

1. 沿用 `imap.qq.com` 的 TLS 和只读 INBOX，按最近 30 天同步。选一封本人指定的测试邮件，对照源邮箱核实正文、未读标记及打开来源邮箱的账号。
2. 从两个入口转同一封邮件应得到同一待办，重复同步应只有一份。用测试专用授权码或隔离用例验证失效和重连，保留在用账号的正常同步。回复入口指向 QQ 邮箱网页。

## 交付

交付账号数、脱敏消息标记、最近成功时间及页面核对结果。QQ 聊天用独立的消息连接。

定向复验用 `npm --prefix backend test -- test/mail-providers.test.ts test/mail-accounts.test.ts test/mail-sync.test.ts`。如修改前端，在 `frontend/` 运行 `npm run typecheck`、`npm test`、`npm run build`。

把实际环境、操作与脱敏回执记入本来源交接记录。跨端结果分别写明桌面、浏览器模拟和 iPhone 真机。首次真实授权前核对当期平台条款、账号权限、存储地区及适用条件，新增权限或服务商由所有者确认。

[腾讯邮箱帮助](https://help.mail.qq.com/detail/106/985) · [本机邮箱手册](../../personal-mail.md)
