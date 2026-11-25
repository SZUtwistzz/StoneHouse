# 网易 163 · 首次只读收信

2026-11-24 北京时间 14:09 的生产盘点未见网易 163 绑定。其他四个邮箱账号已在生产收信。首次绑定只需新增本人的 `@163.com` 账号，使用独立授权码。[逐来源生产回执](../../project-context.md#11-月-24-日生产只读盘点)

## 本人首次连接

先选择邮件的保存位置。两个工作台各自保存连接和数据。若选新加坡，先确认该账号及其中邮件允许在该地区处理，并核对当期网易条款及适用要求。

| 需要 | 连接入口和存储位置 |
| --- | --- |
| 仅在自己的 Mac 收信 | [Mac 连接管理](http://127.0.0.1:5174/connections)。邮件和全文索引在本机 SQLite，授权码加密保存，主密钥在 macOS 钥匙串。首次启动见[本机邮箱手册](../../personal-mail.md)。 |
| 需要新加坡工作台持续收信 | 从 Mac 经既有 SSH 隧道进入[私有连接管理](http://localhost:5175/connections)。邮件、索引和授权码密文保存在新加坡主加密卷，系统盘备份保留 3 天。网易说明 IMAP 支持海外使用，具体账号仍可能遇到异地验证。[云端邮箱手册](../../cloud-mail.md) · [网易海外 IMAP 说明](https://help.mail.126.com/faqDetail.do?code=d7a5dc8471cd0c0e8b4b8f4f8e49998b374173cfe9171305fa1ce630d7f67ac2c6556555ccf05465) |

1. 本人登录网易邮箱网页版，在「设置 → POP3/SMTP/IMAP」开启 IMAP/SMTP，按网易页面提示完成身份核验。首次开启会显示授权码一次，可直接用于 Stone House。若服务已开启，点「新增授权密码」，给工作台单独生成一个。[网易开启协议说明](https://help.mail.126.com/faqDetail.do?code=d7a5dc8471cd0c0e8b4b8f4f8e49998b374173cfe9171305fa1ce630d7f67ac2a5feb28b66796d3b) · [网易新增授权码说明](https://help.mail.126.com/faqDetail.do?code=d7a5dc8471cd0c0e8b4b8f4f8e49998b374173cfe9171305fa1ce630d7f67ac286624f309a1a7089)
2. 在选定工作台的「连接管理 → 添加邮箱 → 网易 163 邮箱」填写完整地址，将授权码直接粘贴到「客户端授权码」，点「验证并连接」。邮箱登录密码和短信验证码只在网易页面使用。网易的授权码可能同时允许发信，Stone House 只用 IMAP 读取近 30 天的收件箱列表，打开邮件才读取正文。[连接表单](../../../frontend/src/live/MailConnections.tsx) · [账号验证](../../../backend/src/modules/mail/accounts.ts)
3. 在该连接查看最近成功时间，进入「邮箱」按账号选一封近 30 天、原本未读的无敏感测试邮件。打开后回网易看列表，核对它仍为未读。「立即同步」完成后仍只有一封。从邮件和工作台「收件箱」分别转待办，应返回同一条待办。回执只记时间、条数及结果。[首次验收详解](../../personal-mail.md#4-用一封测试邮件验收)

如遇临时拒绝或限流，到网易页面核对安全提示，稍后在同一连接重试。若专用码已失效，用原邮箱「重新授权」。停用时，在工作台只断开这个连接，再到网易的客户端授权管理中撤销本次专用码。工作台断开会停止新读取并清除保存的凭据，已缓存的邮件按 30 天窗口清理。[账号断开实现](../../../backend/src/modules/mail/accounts.ts) · [缓存保留与清理](../../personal-mail.md#5-授权失效断开和本机保存)

## 本机合成回归 · 2026-11-24

| 证据 | 实际结果 |
| --- | --- |
| 后端 API、内存 SQLite 和合成 IMAP 传输 | `npm --prefix backend test -- test/mail-accounts.test.ts test/mail-providers.test.ts test/mail-sync.test.ts`，3 个文件共 100 项通过。网易用例覆盖授权后关闭发送权限、`imap.163.com:993` 的 TLS 配置、客户端 ID、只读 `EXAMINE INBOX` 和 `BODY.PEEK`。重复同步后仅一封，两个入口转待办取得相同 ID，临时失败保留上次成功时间，撤权只影响该账号。 |
| 前端组件 | `npm --prefix frontend test -- src/live/RealMail.test.tsx`，27 项通过。网易表单提交至 `POST /v1/mail/accounts/imap`，临时错误提示、授权码输入清空及重填均已验证。 |

本轮证据来自合成服务、内存数据库及组件测试。真实账号首轮成功时间、网易端的未读标记、实际撤权结果和 iPhone 真机体验，待本人选择环境并授权后记录。
