# 小红书 · 分享笔记收藏

在 Stone House 项目根目录执行本任务。先读 `AGENTS.md` 和 `docs/project-context.md` 的最新来源记录，用 `contracts/openapi.json` 核对涉及的路由。下述基线核对至 2026-11-21（北京时间）。

请验收小红书分享笔记在 Stone House 的实际可见范围。现有代码识别 `xiaohongshu.com`、`xhslink.com`，新加坡暂无该来源收藏记录。

## 本人收藏夹直连核查（2026-11-24）

小红书公开开发者资料中可核实商家自研小程序、服务商及商家对第三方应用的授权流程。已公开的这些资质和授权对象覆盖商家应用的所选业务能力。普通账号允许第三方列出自己的笔记收藏夹、按夹读取条目的权限、申请资质与分页协议均未核实。Stone House 当前接收用户主动分享的笔记链接。[小红书小程序开放平台](https://miniapp.xiaohongshu.com/doc/DC214380) · [第三方平台授权流程](https://miniapp.xiaohongshu.com/third/api-3rd-doc/guideAuth)

## 工作入口

从 `/collection/new` 预览后保存。查 `backend/src/modules/collections/url.ts`、`backend/src/modules/collections/extract.ts`、`backend/src/modules/collections/service.ts` 和 `backend/src/connectors/web/fetcher.ts`。预览用 `POST /v1/collections/preview`，保存用 `POST /v1/collections`，后台提取后复查详情。

## 执行与验收

1. 选一篇允许分享的笔记，分别用带标题的分享文本、短链和对应原链接预览保存。核对跳转后的笔记标识、来源和标题，两种地址在能确认同一条笔记时应定位同一收藏。
2. 打开一个需要 App 或登录的笔记。保留可回开的原分享入口与私人备注，按实际允许的内容展示，无正文就显示「仅保存链接」。核对去追踪后的规范键、原入口可用性与作者自填标题互不干扰。
3. 使用个人工作台或隔离的真实抓取器，从可公开取得且符合来源条款的链接开始。保留每次跳转的地址校验与抓取限制。5173 固定样例用于回归。

## 交付

交付能读取的字段、受限样例和短链去重结果。样例对外只留脱敏标识。

定向复验用 `npm --prefix backend test -- test/collections.test.ts`。如修改前端，在 `frontend/` 运行 `npm run typecheck`、`npm test`、`npm run build`。

把实际环境、操作与脱敏回执记入本来源交接记录。跨端结果分别写明桌面、浏览器模拟和 iPhone 真机。首次真实授权前核对当期平台条款、账号权限、存储地区及适用条件，新增权限或服务商由所有者确认。

[收藏契约](../../../contracts/README.md)
