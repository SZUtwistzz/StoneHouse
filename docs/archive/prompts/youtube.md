# YouTube · 自动读取本人清单

首次在 Google 授权、选择清单后，Stone House 可通过 YouTube Data API v3 读取本人创建的播放列表和「喜欢的视频」。自建列表以当前频道拥有的列表为准，喜欢的视频以 Google 对当前授权返回的 `myRating=like` 结果为准。YouTube 对「稍后观看」和观看历史返回专门的不可访问错误。下面的结果来自本机适配器测试，首次真实账号同步及持续调度需从统一连接入口另行验收。[自建播放列表](https://developers.google.com/youtube/v3/docs/playlists/list) · [喜欢的视频](https://developers.google.com/youtube/v3/docs/videos/list) · [稍后观看的官方限制](https://developers.google.com/youtube/v3/docs/playlistItems/list#errors)

## 配置与本人授权

1. 在**独立于现有 Gmail 接入的 Google Cloud 项目**启用 YouTube Data API v3，创建 Web 应用 OAuth 客户端，登记所用工作台的精确回调。Mac 个人工作台使用 `http://127.0.0.1:5174/v1/collections/saved-accounts/youtube/callback`，新加坡工作台使用从 Mac 访问的私有隧道 `http://localhost:5175/v1/collections/saved-accounts/youtube/callback`。应用管理员通过工作台的私有配置流程导入客户端。Google 撤权会使同一用户在该项目下其他客户端取得的令牌也失效。[工作台客户端配置](../../../backend/src/platform/saved-clients.ts) · [Google Web 应用授权与撤权](https://developers.google.com/identity/protocols/oauth2/web-server)
2. 本人在工作台发起 YouTube 连接，在 Google 选择所需账号与频道，核对权限为 `https://www.googleapis.com/auth/youtube.readonly`，确认后返回原工作台。授权请求携带 state、S256、精确回调及离线访问参数。首次连接需要 Google 签发刷新令牌，才能在本人离开后继续读取。Google 项目若处于外部应用「测试」状态，此范围的刷新令牌通常只有 7 天有效期；持续运行前应核对项目发布状态、适用审核和账号政策。[Google OAuth 令牌有效期](https://developers.google.com/identity/protocols/oauth2#expiration)
3. 在连接中选定要同步的自建播放列表或「喜欢的视频」。新加坡部署读取前，请确认本人允许在新加坡私有加密卷保存频道标识、清单名称、成员关系及可读视频的标题与链接。列表成员关系本身也属于个人数据。统一服务应按所有者隔离这些数据，避免进入公开作品集、网页提取任务、外部模型和业务日志。[YouTube 开发者政策](https://developers.google.com/youtube/terms/developer-policies)

## 读取、配额和撤回

- `channels.list(mine=true)` 识别当前频道，`playlists.list(mine=true)` 分页列出自建清单。`playlistItems.list` 每页最多读取 50 个成员，再用一次 `videos.list(id=…)` 按当前授权核实视频标题与可见性。响应保留清单顺序，视频按稳定 ID 生成原文链接；已删除或当前不可读的条目跳过。这也适用于有成员却没有可读视频的页，其后续游标仍有效。
- 「喜欢的视频」使用 `videos.list(myRating=like)`，每页一次请求。上述 list 方法每次请求各消耗 1 个配额单位。普通自建清单的非空成员页通常消耗 2 个单位；若整批视频详情明确返回 `videoNotFound`，适配器才逐个复核本页的 ID，最多额外 50 次，遇配额错误立即停止。配额与限速返回独立状态，向调度方传递 Google 给出的 `Retry-After`。实际可用配额见所属项目控制台。[YouTube 配额说明](https://developers.google.com/youtube/v3/determine_quota_cost)
- 工作台内撤回时，适配器向 Google 固定撤权端提交刷新令牌；仅余访问令牌时使用该值。收到成功回执或 Google 明确告知该令牌已失效，才确认远端撤回。由此同意取得的数据应尽快清除，最迟为工作台内撤回后 7 个日历日。用户也可从 Google 账号撤回；统一服务需定期核对，尽快清除相关授权数据，最迟为该次撤回后 30 个日历日。其余受限期约束的 API 元数据应在 30 天内刷新或删除。[Google 账号连接管理](https://myaccount.google.com/connections) · [YouTube 开发者政策 III.E](https://developers.google.com/youtube/terms/developer-policies)

同步作业至少每 7 天复核频道与已选列表的名称，也会在清单失效后重新枚举本人列表。改名会更新显示，已移除的列表从选择中清理，其余选择继续读取。单次读取失败会保留上次完整结果。频道／清单或条目数据持续 30 天无法重新验证时，工作台清理该绑定的来源数据，并提示重新授权。[同步实现](../../../backend/src/modules/collections/saved-sync.ts)

## 本机验收

`npm --prefix backend test -- test/youtube-saved.test.ts` 使用注入的合成 HTTP 传输，覆盖 S256 与离线授权、刷新令牌延用、拒绝越权、撤回与重复撤回、本人频道、自建列表多页、喜欢的视频、缺失与删除的视频、配额及失效目标。未发出真实 Google 业务请求或计费请求。真实账号首次授权、私有清单实授范围、后台再次同步、撤权后清理及双端展示均需独立回执。[适配器](../../../backend/src/connectors/saved/youtube.ts) · [专项测试](../../../backend/test/youtube-saved.test.ts)

## 已有的公开视频手动收藏路径

在 Stone House 项目根目录执行本任务。先读 `AGENTS.md` 和 `docs/project-context.md` 的最新来源记录，用 `contracts/openapi.json` 核对涉及的路由。下述基线核对至 2026-11-21（北京时间）。

请验收 YouTube 视频的个人收藏。现有代码可把 `youtu.be` 与常规 watch 地址归到同一视频，生产暂无条目。

## 工作入口

从 `/collection/new` 预览后保存。查 `backend/src/modules/collections/url.ts`、`backend/src/modules/collections/extract.ts`、`backend/src/modules/collections/service.ts` 和 `backend/src/connectors/web/fetcher.ts`。预览用 `POST /v1/collections/preview`，保存用 `POST /v1/collections`，后台提取后复查详情。

## 执行与验收

1. 用一条获准分享的视频，对照短链与 `watch?v=` 在两端打开的目标。核对公开标题、可用简介、时长和手写说明。元信息缺失时留空或让本人填写。
2. 用受限、已移除视频测试原文入口和可读状态，重复收藏保留笔记。若确需新平台 API 配额或账号权限，先提交最少字段、条款和依赖，由所有者决定。
3. 使用个人工作台或隔离的真实抓取器，从可公开取得且符合来源条款的链接开始。保留每次跳转的地址校验与抓取限制。5173 固定样例用于回归。

## 交付

交付同视频 ID 去重、原视频跳转和不可用视频状态。

定向复验用 `npm --prefix backend test -- test/collections.test.ts`。如修改前端，在 `frontend/` 运行 `npm run typecheck`、`npm test`、`npm run build`。

把实际环境、操作与脱敏回执记入本来源交接记录。跨端结果分别写明桌面、浏览器模拟和 iPhone 真机。首次真实授权前核对当期平台条款、账号权限、存储地区及适用条件，新增权限或服务商由所有者确认。

[YouTube API 服务条款](https://developers.google.com/youtube/terms/api-services-terms-of-service) · [收藏契约](../../../contracts/README.md)
