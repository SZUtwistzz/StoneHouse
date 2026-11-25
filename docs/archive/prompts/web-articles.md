# 公开网页与个人博客 · 原生阅读

在 Stone House 项目根目录执行本任务。先读 `AGENTS.md` 和 `docs/project-context.md` 的最新来源记录，用 `contracts/openapi.json` 核对涉及的路由。下述基线核对至 2026-11-21（北京时间）。

请用一篇本人自有或明确允许复用的公开长文验收原生阅读。独立后端有真实 HTTP 抓取和 Readability，5173 用固定样例，新加坡生产库尚无收藏条目。

## 工作入口

从 `/collection/new` 预览后保存。查 `backend/src/modules/collections/url.ts`、`backend/src/modules/collections/extract.ts`、`backend/src/modules/collections/service.ts` 和 `backend/src/connectors/web/fetcher.ts`。预览用 `POST /v1/collections/preview`，保存用 `POST /v1/collections`，后台提取后复查详情。

## 执行与验收

1. 选一篇带小标题、代码和配图的文章，比对作者、段落和原文入口。在允许显示的范围内保留排版，核对代码可复制，重新加载可恢复阅读位置。
2. 再验一个受限页和一个暂时不可达的链接。分别呈现「仅保存链接」和抓取失败，允许补备注与重试。对同文章带追踪参数的第二个链接复用条目，保住第一次的笔记与多选分类。
3. 使用个人工作台或隔离的真实抓取器，从可公开取得且符合来源条款的链接开始。保留每次跳转的地址校验与抓取限制。5173 固定样例用于回归。

## 交付

交付真实来源对照、阅读进度在两个独立客户端的结果，以及受限状态的证据。

定向复验用 `npm --prefix backend test -- test/collections.test.ts`。如修改前端，在 `frontend/` 运行 `npm run typecheck`、`npm test`、`npm run build`。

把实际环境、操作与脱敏回执记入本来源交接记录。跨端结果分别写明桌面、浏览器模拟和 iPhone 真机。首次真实授权前核对当期平台条款、账号权限、存储地区及适用条件，新增权限或服务商由所有者确认。

[Mozilla Readability](https://github.com/mozilla/readability) · [收藏契约](../../../contracts/README.md)

## 2026-11-24 本机公开来源验收

在 Mac 用一次性内存 SQLite、合成工作台所有者和只监听回环地址的工作台运行真实网页抓取器。逐条调用收藏预览、保存、等待后台提取、读取详情，再用同一内容的另一种分享地址复存。下表中经过公开网络的各例均得到预览 200、首次保存 201、复存 200，条目 ID 与第一次的备注一致。正文与视频元信息按本次详情回执分别列出。

| 来源 | 样本与本次回执 |
| --- | --- |
| 网页 | Python 官方教程《Data Structures》返回正文 137 块，含 40 个代码块，作者字段为空。写入段落索引 1 后另一次 HTTP 请求读回同一位置；带追踪参数再次保存保留原备注。[教程](https://docs.python.org/3/tutorial/datastructures.html) · [授权](https://docs.python.org/3/license.html) |
| 哔哩哔哩 | Blender 开放影片《Big Buck Bunny》的公开分享页返回视频标题、作者及 10:35 的时长。显式第一分 P 与默认地址复用同一条目。多分 P 和短链跳转另以固定样本验证。[视频](https://www.bilibili.com/video/BV1Fb4111732/) |
| 微信公众号 | 《科技爱好者周刊》第 222 期及中国政府网政府采购通知两个页面均超过默认 3 MiB 抓取上限。详情显示读取失败并保留原文链接，正文 0 块；同文添加分享参数后仍去重。[周刊作者发布页及许可](https://www.ruanyifeng.com/blog/2022/09/weekly-issue-222.html) · [通知的政府网站存档](https://smggzy.sm.gov.cn/smwz/ReadAttachFile.aspx?AttachID=9f8b6534-fba8-9e49-157b-b9ef4c2d0556) |
| 知乎 | 注明 CC BY-SA 4.0 的 ATR 百科专栏在本机匿名抓取时返回受限，详情显示「仅保存链接」，正文 0 块。[专栏及授权说明](https://zhuanlan.zhihu.com/p/714444577) |
| X | 官方 oEmbed 文档中的美国内政部公开示例帖在本机超时。详情保留原链接和备注，两个域名的同一状态 ID 去重；本次无可读正文回执。[官方示例](https://docs.x.com/x-for-websites/oembed-api) |
| YouTube | Blender 官方《Big Buck Bunny》页面在本机超时，详情显示读取失败，可进入原视频。短网址与 watch 地址指向同一收藏。[视频](https://www.youtube.com/watch?v=aqz-KE-bpKQ) |
| 小红书、抖音 | 现有固定样本分别复验整段分享文字、短链跳转、同条去重与受限降级。本轮未取得两平台有明确复用许可的真实样例。 |

另用带英文括号的百科地址复验桌面粘贴和 iPhone 分享预填。修复前两个入口均会截去路径中的右括号；修复后可去掉分享文字包住链接的括号并保留文章名称中的括号。公网百科页面在本机超时。已有历史条目保留原记录，首次截断时遗失的字符无法由现存数据还原。

固定样本回归为 `npm --prefix backend test -- test/collections.test.ts` 46 项、`npm --prefix frontend test -- src/live/Collections.test.jsx` 13 项。个人常读资料、生产库保存记录和 iPhone 共享表单操作待本人在对应环境验收。[iPhone 分享指南](../../ios-share.md)
