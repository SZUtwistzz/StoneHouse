# 在 Mac 上连接个人邮箱

Stone House 的 Mac 个人工作台可连接 Gmail、QQ 邮箱、网易 163 和深大学生邮箱。你可以搜索邮件、阅读正文、转待办，再从待办返回对应邮件。四种邮箱均为只读，回复请打开服务商网页。新加坡工作台有独立的登录入口、凭据和数据库。[云端部署与真实账号记录](../../ops/cloud-mail.md)

## 1. 设置本机密码

在项目根目录打开终端。首次使用时，先安装项目依赖，再设置你自己的工作台密码。

```sh
npm ci --prefix backend
npm ci --prefix frontend
npm --prefix backend run mail:setup
```

密码输入时隐藏，长度为 12 至 200 个字符。完成后，在项目目录启动工作台。服务已运行时可直接打开连接管理。

```sh
npm --prefix backend run mail:start
```

在这台 Mac 的 Safari 或 Chrome 中打开连接管理。登录、发起 Google 授权和接收回调要用同一个浏览器。保持服务运行时，每五分钟检查各邮箱，Mac 唤醒后也可点「立即同步」。普通的 `npm --prefix frontend run dev` 启动演示工作台。[本机连接管理](http://127.0.0.1:5174/connections)

## 2. 通过 Google OAuth 连接 Gmail

1. 在 Google Cloud 创建个人项目并启用 Gmail API。 [Google Cloud 的 Gmail API 页面](https://console.cloud.google.com/apis/library/gmail.googleapis.com)
2. 打开 Google Auth Platform，在 **Branding** 填写应用名称和联系邮箱，在 **Audience** 选择 **External** 和 **Testing**，将自己的邮箱加入 **Test users**。在 **Data Access** 中加入 `https://www.googleapis.com/auth/gmail.readonly`。这个权限可读整个邮箱，Stone House 将本机同步范围限定为最近 30 天的收件箱。 [配置 OAuth](https://developers.google.com/workspace/guides/configure-oauth-consent) · [权限范围](https://developers.google.com/workspace/gmail/api/auth/scopes)
3. 在 **Clients** 创建 **Web application** 客户端，将下面整行加入 **Authorized redirect URIs**，保存并下载该客户端的 JSON 文件。

   ```text
   http://127.0.0.1:5174/v1/mail/oauth/google/callback
   ```

4. 在 Mac 终端运行下面的命令，在提示中输入下载文件的完整路径。也可用 `npm --prefix backend run mail:google -- "/完整路径/下载文件.json"`。程序会检查客户端类型及回调地址，再加密保存配置。下载的原始 JSON 包含客户端密钥，请放在你的私有目录。

   ```sh
   npm --prefix backend run mail:google
   ```

5. 在「连接管理 → 添加邮箱 → Gmail」点「前往 Google 授权」，在 Google 页面核对选中的账号及读取权限。返回工作台后点「查看邮箱」。External + Testing 配置下，此权限的刷新令牌会在 7 天后到期，可在原连接上重新授权。 [Google 令牌有效期](https://developers.google.com/identity/protocols/oauth2#expiration)

## 3. 用 IMAP 连接 QQ、网易 163 或深大学生邮箱

| 邮箱 | 在服务商页面操作 | 回到本机工作台 |
| --- | --- | --- |
| QQ 邮箱 | 网页右上角头像 → 设置 → 账号与安全 → 安全设置 → 开启第三方服务 → 生成授权码。可备注「Stone House Mac」。 [腾讯官方帮助](https://help.mail.qq.com/detail/106/985) | 添加邮箱 → QQ 邮箱 → 输入完整的 qq.com 或 foxmail.com 地址及专用授权码 → 验证并连接。 |
| 网易 163 | 网页设置 → POP3/SMTP/IMAP → 开启 IMAP 服务 → 新增授权密码。按网页提示验证身份。 [网易官方帮助](https://help.mail.126.com/faqDetail.do?code=d7a5dc8471cd0c0e8b4b8f4f8e49998b374173cfe9171305fa1ce630d7f67ac286624f309a1a7089) | 添加邮箱 → 网易 163 邮箱 → 输入完整的 163.com 地址及专用授权码 → 验证并连接。 |
| 深大学生邮箱 | 通过深圳大学企业微信身份登录腾讯企业邮，在「设置 → 邮箱绑定」生成客户端专用密码。[学校邮箱指南](https://www1.szu.edu.cn/nc/view.asp?id=632) | 添加邮箱 → 深大学生邮箱 → 输入完整的 `@mails.szu.edu.cn` 地址及客户端专用密码 → 验证并连接。 |

服务商签发的客户端授权码可能允许收发邮件。Stone House 用它以只读方式打开 IMAP 收件箱。邮箱登录密码和身份验证码只在服务商页面使用。若工作台提示「邮箱验证未通过」，可在服务商页面核对 IMAP 和专用授权码。只有验证成功，工作台才保存连接。[账号验证](../../../backend/src/modules/mail/accounts.ts) · [IMAP 读取](../../../backend/src/connectors/mail/imap.ts)

## 4. 用一封测试邮件验收

连接后，从原邮箱给自己寄一封无敏感信息的测试邮件。设一个容易识别的主题，写入超过 5,000 字的合成文本，再把唯一关键词放在第 5,000 字之后，避开服务商生成的短摘要。

1. 在连接管理点「立即同步」，进入「邮箱」，核对账号、发件人和标题。新到的未读邮件也会出现在「收件箱」。
2. 搜索末尾关键词，然后主动打开邮件并再次搜索。第二次应能命中缓存的正文。回原邮箱看列表，原邮件应仍显示未读。
3. 在邮件详情点「转待办」，再从「收件箱 → 已处理」打开关联待办。两个入口应显示同一条待办，来源按钮回到这一封邮件。
4. 在原邮箱归档这封测试邮件，再同步。邮件正文、预览及其搜索命中应移除；你建的待办仍可打开，并保留最小来源信息。

## 5. 授权失效、断开和本机保存

- **临时掉线或授权过期。** 邮箱页显示连接状态及最近一次成功同步时间。近 30 天内已经打开过的邮件仍可从缓存阅读。未缓存的邮件可重试，或通过「打开来源邮箱」按账号、主题、发件人与时间定位。重新授权时选择原邮箱。
- **长邮件与附件。** 单封邮件可缓存最多 1 MiB 的文本内容，超过上限时可打开来源邮箱阅读。附件在工作台只显示文件名。HTML 邮件以纯文本展示。
- **主动断开。** 在「连接管理」断开一个账号，工作台立即停止该账号的新读取并清除本机凭据。Gmail 显示服务商撤销结果。对 IMAP 邮箱，以及 Google 撤销未获确认的账号，可按页面提供的入口到服务商处撤销授权。已缓存内容按同一个 30 天窗口到期清理。[Google 授权管理](https://myaccount.google.com/connections)
- **存储位置。** 邮件数据库和加密的 Google 客户端配置位于当前 Mac 用户的 `~/Library/Application Support/Stone House/Mail/`。OAuth 刷新令牌与 IMAP 授权码使用 AES-256-GCM 加密，主密钥保存在 macOS 登录钥匙串。正文和全文索引保存在本机 SQLite，使用当前账户专属的文件权限。启用 FileVault 的 Mac 还具有磁盘加密保护。真实邮件及其收件箱摘要仅在本机处理。
- **使用范围。** 这个入口用于自己有权读取的个人账号。受管邮箱遵从所属组织的要求；公开提供服务前，应重新审查 Google 受限范围审核、隐私告知和数据删除要求。 [Google 用户数据政策](https://developers.google.com/workspace/workspace-api-user-data-developer-policy) · [个人信息保护法](https://www.cac.gov.cn/2021-08/20/c_1631050028355286.htm)

## 6. Mac 个人工作台的验证记录

| 环境 | 实际结果 |
| --- | --- |
| Mac 上的本机服务 | 仅监听 `127.0.0.1:5174`，使用系统时间和独立数据库。首次访问连接管理会提示设置工作台密码。 |
| 首次交付时的自动化回归 | 当时后端 165 项、前端 69 项通过，前后端类型检查、构建和工作台联调通过。覆盖 Gmail 游标失效、IMAP 邮箱标识变化、只读收件和取消正在进行的读取。 |
| 两个独立 Chromium 会话，使用合成邮箱服务 | 1440 × 900 和 400 × 844 下走通三家连接、正文阅读、转待办和回到邮件。列表预览取正文 0 次。打开后命中第 5,000 字之后的关键词，归档并同步后命中消失，两个入口创建的同一条待办保留。 |
| 深大学生邮箱的合成用例 | 账号用例核对学校邮箱域名和只读权限，服务商用例核对所选 IMAP 主机、TLS 和只读收件箱，组件用例核对连接表单。[账号用例](../../../backend/test/mail-accounts.test.ts) · [服务商用例](../../../backend/test/mail-providers.test.ts) · [表单用例](../../../frontend/src/live/RealMail.test.tsx) |
| 本机真实账号与设备 | 上述 Mac 记录未包含四家真实账号的完整验收。真实邮件在原服务商的未读标记、撤销回执和 iPhone 真机结果须按环境另记。新加坡账号记录见[云端运行手册](../../ops/cloud-mail.md)。 |

截图使用虚构邮件。[桌面连接管理](../../ops/verification/mail-connections-desktop.png) · [桌面邮箱](../../ops/verification/mail-list-desktop.png) · [手机尺寸邮箱](../../ops/verification/mail-list-mobile.png) · [手机尺寸正文](../../ops/verification/mail-reader-mobile.png)
