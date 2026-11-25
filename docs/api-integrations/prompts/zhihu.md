# 知乎 · 问答与专栏收藏

在 Stone House 项目根目录执行本任务。先读 `AGENTS.md` 和 `docs/project-context.md` 的最新来源记录，用 `contracts/openapi.json` 核对涉及的路由。下述基线核对至 2026-11-21（北京时间）。

请验收知乎公开问答与专栏的阅读入口。现有代码识别 `zhihu.com` 及其子域名，生产尚无真实条目。

## 本人公开收藏夹直连（2026-11-24）

知乎开放平台已公开访问本人公开收藏夹及夹内内容的服务端接口。单所有者安装使用本人开放平台 Access Secret，前提是本人能在知乎开发者平台开通对应接口并获取凭据。开发者代第三方用户获取资源需另行申请应用与授权。此版本实现本人模式。[知乎开放平台鉴权说明](https://developer.zhihu.com/docs?key=zhihu_oauth_integrated)

1. 所有者在私有部署通过 `saved-client zhihu` 的标准输入导入仅含 `accessSecret` 的 JSON，使用加密的来源配置保存。私有工作台的「连接」页确认费用后启用知乎，再选中要同步的公开收藏夹。官方计价页列出的该组接口价格为每千次成功请求 10 元，每日免费额度以本人控制台为准。发现收藏夹、后台翻页均会请求上游。[官方费用说明](https://developer.zhihu.com/docs?key=billing_price)
2. 来源只向 `https://developer.zhihu.com` 请求，拒绝重定向。Access Secret 置于 `Authorization: Bearer` 请求头，每次请求另附 Unix 秒的 `X-Request-Timestamp`。本人调用只需这两个认证头。工作台用凭据的 SHA-256 指纹辨认授权配置，名称显示「知乎凭据绑定」。该标识只在本地生成。同一配置可重新启用；轮换密钥后按新配置重选范围。[本人访问与应用 OAuth 的区别](https://developer.zhihu.com/docs?key=zhihu_oauth_integrated)
3. `GET /api/v1/user/favlists` 按文档的 `Limit=20` 发现收藏夹，只显示明确为公开的夹。文档给出的请求参数仅有数量上限，因此当前可选范围为该次返回的最多 20 个收藏夹，无法保证枚举账号下更多夹。夹标识使用完整的十进制 `UrlToken`。[公开收藏夹列表](https://developer.zhihu.com/docs?key=user_favlists)
4. `GET /api/v1/user/favlist_contents` 按选择的 `FavlistUrlToken` 请求。第一页 `Offset=0`，每页 20 条，后续使用实际返回的 `Paging.NextOffset`，到 `IsEnd=true` 结束。采集公开回答、文章、问题、想法、视频的来源链接和标题。遇到协议未识别的类型、来源链接或不完整的翻页数据，本轮读取报错，避免把缺页当成用户取消收藏。该接口不给私密收藏夹授权。[收藏夹内容与游标](https://developer.zhihu.com/docs?key=favlist_contents)

本机适配器测试覆盖请求头、公开标志、64 位夹标识、五种条目、分页及费用／鉴权错误。隔离 SQLite 集成测试通过私有设置启用来源、选择收藏夹，随后经调度器读取两页合成官方响应，两条记录均出现在收藏库并有成功时间。两级测试合计 14 项，命令为 `npm --prefix backend test -- test/zhihu-saved.test.ts`。真实 Access Secret、控制台实际额度、选择的文件夹与首轮／定期同步真实回执待所有者在私有部署核验。单篇分享阅读仍按下文验收。

## 工作入口

从 `/collection/new` 预览后保存。查 `backend/src/modules/collections/url.ts`、`backend/src/modules/collections/extract.ts`、`backend/src/modules/collections/service.ts` 和 `backend/src/connectors/web/fetcher.ts`。预览用 `POST /v1/collections/preview`，保存用 `POST /v1/collections`，后台提取后复查详情。

## 执行与验收

1. 选获准展示的公开回答或自有专栏文章，用带追踪参数的同一 URL 验证去重。同一问题的两个不同回答须保留各自原文和笔记。
2. 用只能看到登录提示或付费摘要的样本核对「仅保存链接」。真实允许展示的正文才进入阅读器，核对标题、作者、原文、阅读位置与返回后的筛选。
3. 使用个人工作台或隔离的真实抓取器，从可公开取得且符合来源条款的链接开始。保留每次跳转的地址校验与抓取限制。5173 固定样例用于回归。

## 交付

交付公开文章或回答、受限样例、不同回答不混淆的结果。

定向复验用 `npm --prefix backend test -- test/collections.test.ts`。如修改前端，在 `frontend/` 运行 `npm run typecheck`、`npm test`、`npm run build`。

把实际环境、操作与脱敏回执记入本来源交接记录。跨端结果分别写明桌面、浏览器模拟和 iPhone 真机。首次真实授权前核对当期平台条款、账号权限、存储地区及适用条件，新增权限或服务商由所有者确认。

[收藏契约](../../../contracts/README.md)
