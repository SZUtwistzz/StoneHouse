# 深大学生邮箱 · 首次同步后的验收

在 Stone House 项目根目录执行本任务。先读 `AGENTS.md` 和 `docs/project-context.md` 的最新来源记录，用 `contracts/openapi.json` 核对涉及的路由。下述基线核对至 2026-11-21（北京时间）。

2026-11-21 22:14 的新加坡只读核对已确认 1 个 `szu_exmail` 账号为 `ok`，有收件记录，最近成功时间为 22:09。11 月 20 日的登录拒绝是历史记录。请从已连接账号继续。

## 工作入口

从 `/email` 选择深大学生邮箱。阅读 `docs/cloud-mail.md` 的「深圳大学学生邮箱」、`backend/src/connectors/mail/imap.ts` 和 `backend/src/modules/mail/retention.ts`。

## 执行与验收

1. 沿用本人已确认的新加坡个人工作台范围和腾讯企业邮只读 IMAP。比对一封本人指定的测试邮件，核对正文、来源邮箱、当地显示时间和源未读标记。现有账号直接使用原连接。
2. 在桌面和 iPhone 同账号核对该邮件，邮件和收件箱转待办应汇合，原邮箱网页承担回复。对专用密码过期及服务商撤销，用隔离用例或本人指定的测试凭据验收。

## 交付

交付匿名化的两端核对结果，分开记录连接正常、测试邮件已读到、服务商已撤销这三种证据。

定向复验用 `npm --prefix backend test -- test/mail-accounts.test.ts test/mail-providers.test.ts test/mail-sync.test.ts`。如修改前端，在 `frontend/` 运行 `npm run typecheck`、`npm test`、`npm run build`。

把实际环境、操作与脱敏回执记入本来源交接记录。跨端结果分别写明桌面、浏览器模拟和 iPhone 真机。首次真实授权前核对当期平台条款、账号权限、存储地区及适用条件，新增权限或服务商由所有者确认。

[项目学校账号与存储约定](../../cloud-mail.md)
