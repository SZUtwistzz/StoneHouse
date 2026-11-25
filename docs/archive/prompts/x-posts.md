# X · 本人书签自动读取与公开帖文链接

在 X 中点「加入书签」后，Stone House 可通过本人授权的 X API v2 读取「我的书签」。2026-11-24 已在本机合成环境验证适配器。生产首次授权、实际可读条数、费用以及后台更新到达时间仍待验收。[适配器](../../../backend/src/connectors/saved/x.ts) · [隔离测试](../../../backend/test/x-saved.test.ts)

## 本人书签的授权与费用

所有者在私有工作台配置一次应用、完成 X 授权并选中「我的书签」后，后续更新由工作台后台拉取。Mac 私有入口与新加坡 SSH 隧道使用不同的回调地址，均按手册中 X 一列完整登记。[配置文件与回调地址](../../saved-clients.md#登记回调)

使用已获准的 X 开发者应用，在开发者控制台启用用户 OAuth 2.0，登记工作台为该环境生成的完整回调地址。选择应用时核对所有者身份、回调及权限，密钥由所有者通过工作台的私有配置入口提供。读取范围为 `tweet.read`、`users.read`、`bookmark.read`，持续同步另需 `offline.access`。授权码使用 S256 PKCE，公开客户端提交客户端 ID，机密客户端向令牌端点提交 HTTP Basic 身份验证。授权资料和书签索引属于本人私有工作台数据，生产落在新加坡主加密卷。[X 授权说明](https://docs.x.com/fundamentals/authentication/oauth-2-0/user-access-token) · [权限对照](https://docs.x.com/fundamentals/authentication/guides/v2-authentication-mapping)

X 对读取返回的资源计费。按本次核对的价目，使用本人拥有的开发者应用读取本人书签，符合 Owned Reads 条件时为每条 **0.001 美元**。例如 100 条首次计费的书签为 0.10 美元。身份查询另按适用端点计价。启用前由本人核对开发者控制台中的书签读取资格、当前单价、余额和预算上限，再决定是否启用。跨天重读可能再次计费。[X 官方价目及适用条件](https://docs.x.com/x-api/getting-started/pricing#owned-reads) · [用量与计费去重](https://docs.x.com/x-api/fundamentals/post-cap)

## 后台读取与断开

1. 通过 `GET /2/users/me` 确认当前授权账号，使用其数字 ID 作为唯一清单「我的书签」的标识。
2. 调用 `GET /2/users/{id}/bookmarks`，每页最多 100 条，将 `meta.next_token` 原样作为下一次的 `pagination_token`。保留字符串形式的帖文 ID，生成 `https://x.com/i/status/{id}` 原文链接。索引使用「X 帖文 + ID」作标题，默认响应可能带回的受保护帖文正文不进入书签索引。已明确删除或不可见的单条帖文可略过，页级故障会中止本次读取。[X 书签接口](https://docs.x.com/x-api/users/get-bookmarks) · [X 错误和部分结果](https://docs.x.com/x-api/fundamentals/response-codes-and-errors)
3. X 公布的每用户限额为书签读取 180 次/15 分钟、身份查询 75 次/15 分钟。遇到 `429` 时适配器把可用的等待时间交给调度层。收到 `402` 时应核对可用额度。每页单独读取，上游故障和撤权回执仅返回分类，不记录私人响应或凭据。[X 限流表](https://docs.x.com/x-api/fundamentals/rate-limits)
4. 断开连接时使用官方 `POST https://api.x.com/2/oauth2/revoke`，优先撤销刷新令牌，仅持有访问令牌时撤销该令牌。网络中断时可由本人在 X 的「已连接的应用」核对并撤销。撤权只影响工作台对账号的授权，X 中已有的书签由本人管理。[X 撤权说明](https://docs.x.com/fundamentals/authentication/oauth-2-0/user-access-token)

## 验收

在项目根目录运行 `npm --prefix backend test -- test/x-saved.test.ts`。本机测试用注入的 HTTP 响应验证只读授权、刷新与撤销、本人身份、跨页、空书签、部分不可读和限流。全程无需 X 账号或余额。真实环境在获准费用并完成统一部署后验收。由本人完成一次授权，在 X 新增一条书签，等待正常后台更新，在 Stone House 核对相同帖文 ID。交接记录填写授权范围、首次到达时间、条数和控制台费用，私人书签内容保留在本人设备和工作台。

2026-11-24 本机适配器测试 15/15 通过。另在内存 SQLite 工作台验证了费用确认、授权和同步。费用未确认时返回 400。确认后，工作台经私有回调核对 S256，列出「我的书签」。选中后，后台分两页读取，收藏库显示两条记录。断开后收到模拟撤权成功回执。工作台路由、调度、数据库及适配器均使用仓库实现，X 的授权和 API 响应使用合成数据。此轮 X API 费用为零。

## 单条公开帖的手动收藏

原有手动入口仍可单独验收。下述公开链接基线核对至 2026-11-21（北京时间）。

请验收用户主动分享的 X 帖文。现有规范化识别 `x.com` 与 `twitter.com` 的状态链接，生产无该来源的收藏。

## 工作入口

从 `/collection/new` 预览后保存。查 `backend/src/modules/collections/url.ts`、`backend/src/modules/collections/extract.ts`、`backend/src/modules/collections/service.ts` 和 `backend/src/connectors/web/fetcher.ts`。预览用 `POST /v1/collections/preview`，保存用 `POST /v1/collections`，后台提取后复查详情。

## 执行与验收

1. 选一条获准使用的公开帖，用相同状态 ID 的两个域名及含追踪项的链接核对去重。若使用平台的官方嵌入能力，先检查展示、归属和删除规则是否适合当前页面。外部 HTML 按不可信输入处理。
2. 对照公开、受保护和不可用帖文的查看入口与显示状态。读不到正文时保留作者可核实的信息、链接与备注。再次打开或重新提取时仍以可公开访问的范围为准。
3. 使用个人工作台或隔离的真实抓取器，从可公开取得且符合来源条款的链接开始。保留每次跳转的地址校验与抓取限制。5173 固定样例用于回归。

## 交付

交付公开帖与受限帖各一条的实际可见字段、条目 ID 与去重结果。账号时间线同步需要单独的产品决定。

定向复验用 `npm --prefix backend test -- test/collections.test.ts`。如修改前端，在 `frontend/` 运行 `npm run typecheck`、`npm test`、`npm run build`。

把实际环境、操作与脱敏回执记入本来源交接记录。跨端结果分别写明桌面、浏览器模拟和 iPhone 真机。首次真实授权前核对当期平台条款、账号权限、存储地区及适用条件，新增权限或服务商由所有者确认。

[X 官方 oEmbed](https://docs.x.com/x-for-websites/oembed-api) · [收藏契约](../../../contracts/README.md)
