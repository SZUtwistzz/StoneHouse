# 哔哩哔哩 · 视频与分 P 链接

在 Stone House 项目根目录执行本任务。先读 `AGENTS.md` 和 `docs/project-context.md` 的最新来源记录，用 `contracts/openapi.json` 核对涉及的路由。下述基线核对至 2026-11-21（北京时间）。

请验收 B 站视频收藏。现有代码识别 `bilibili.com`、`b23.tv` 和分 P 参数，生产尚无该来源记录。

## 本人收藏夹直连核查（2026-11-24）

哔哩哔哩开放平台列有开发者身份认证、应用创建、用户授权、用户公开资料及稿件数据等能力。尚未在官方开放文档中核实普通第三方应用可申请的“本人收藏夹列表＋夹内条目”权限、适用资质和授权后翻页规则。公开 BV 视频可回开，公开收藏夹的网页也只能证明该页可见。Stone House 当前接收用户分享的具体视频和分 P 链接。[哔哩哔哩开放平台文档](https://openhome.bilibili.com/doc)

## 工作入口

从 `/collection/new` 预览后保存。查 `backend/src/modules/collections/url.ts`、`backend/src/modules/collections/extract.ts`、`backend/src/modules/collections/service.ts` 和 `backend/src/connectors/web/fetcher.ts`。预览用 `POST /v1/collections/preview`，保存用 `POST /v1/collections`，后台提取后复查详情。

## 执行与验收

1. 选一条允许分享的多 P 视频，对照 BV 链接、`b23.tv` 短链和带追踪参数的同一分 P。真正对应同一视频同一分 P 的链接应复用收藏，指向另一分 P 的入口须保留选中的内容。
2. 在视频详情核对平台标题、可读简介、原视频以及本人的时间点备注。原站未提供时长或拒绝访问时，字段可为空。再次抓取及从手机返回不覆盖手写描述。
3. 使用个人工作台或隔离的真实抓取器，从可公开取得且符合来源条款的链接开始。保留每次跳转的地址校验与抓取限制。5173 固定样例用于回归。

## 交付

交付短链去重、分 P 跳转、来源简介缺失和两端打开原视频的核对结果。

定向复验用 `npm --prefix backend test -- test/collections.test.ts`。如修改前端，在 `frontend/` 运行 `npm run typecheck`、`npm test`、`npm run build`。

把实际环境、操作与脱敏回执记入本来源交接记录。跨端结果分别写明桌面、浏览器模拟和 iPhone 真机。首次真实授权前核对当期平台条款、账号权限、存储地区及适用条件，新增权限或服务商由所有者确认。

[收藏契约](../../../contracts/README.md)
