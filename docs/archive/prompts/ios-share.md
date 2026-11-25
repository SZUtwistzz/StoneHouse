# iPhone 系统分享 · 送入收藏预览

在 Stone House 项目根目录执行本任务。先读 `AGENTS.md` 和 `docs/project-context.md` 的最新来源记录，用 `contracts/openapi.json` 核对涉及的路由。下述基线核对至 2026-11-21（北京时间）。

11 月 24 日本地源码已有分享参数预填、登录恢复与收藏预览；共享表单快捷指令已有[配置步骤](../../ios-share.md)。待新版本获准发布，从本人 iPhone 的 Safari 和常用 App 各分享一次，核对后保存。

## 工作入口

读 `Stone-House-UI/PAGES.md` 第 19 页、`frontend/src/live/Collections.tsx`、`frontend/public/manifest.webmanifest`、`backend/src/modules/collections/routes.ts`。沿用 `/collection/new`、`POST /v1/collections/preview` 和 `POST /v1/collections`。

## 执行与验收

1. 先在目标 iPhone 核实可用的分享方式。可用 Apple 快捷指令接收共享表单输入并打开工作台的预填页，复用现有登录、预览、分类和本人点击保存。只接受可收藏的 HTTP(S) 链接，分享输入按外部文本处理。
2. 覆盖 Safari 网页、带标题的 App 分享文字、取消、重复、失效会话。登录后能继续刚才的预览，私人分享参数与工作台凭据应避开日志和外部跳转。
3. 从真机系统菜单实际触发两种输入，再用桌面同账号核对收藏 ID 和备注，重复分享应定位原条目。

## 交付

交付本人可安装或逐步配置的分享入口、入口名称、真机操作与同一收藏的两端回执。

定向复验用 `npm --prefix frontend test -- src/live/Collections.test.jsx`。如修改前端，在 `frontend/` 运行 `npm run typecheck`、`npm test`、`npm run build`。

把实际环境、操作与脱敏回执记入本来源交接记录。跨端结果分别写明桌面、浏览器模拟和 iPhone 真机。首次真实授权前核对当期平台条款、账号权限、存储地区及适用条件，新增权限或服务商由所有者确认。

[Apple 共享表单快捷指令](https://support.apple.com/en-gb/guide/shortcuts/apd163eb9f95/9.0/ios/26) · [页面说明](../../../Stone-House-UI/PAGES.md)
