# 抖音 · 短视频分享链接

在 Stone House 项目根目录执行本任务。先读 `AGENTS.md` 和 `docs/project-context.md` 的最新来源记录，用 `contracts/openapi.json` 核对涉及的路由。下述基线核对至 2026-11-21（北京时间）。

请验收抖音分享文字到视频详情的路径。工作台识别抖音域名和视频类型，新加坡尚无真实条目。

## 本人收藏夹直连核查（2026-11-24）

移动／网站应用的公开 OpenAPI 清单及小程序权限说明中，尚未核实 Stone House 可申请“列出授权用户自己的视频收藏夹及条目”的权限。现有入口为用户主动分享的视频链接。[移动／网站 OpenAPI 清单](https://developer.open-douyin.com/docs/resource/zh-CN/dop/develop/openapi/)

| 容易混用的能力 | 官方资料对应的对象 |
| --- | --- |
| 旧版 `video.list`、目前的查询作者视频列表 | 授权作者发布的作品。企业机构号的经营授权另有主体及绑定要求。[历史作品列表文档](https://open.douyin.com/platform/resource/docs/openapi/video-management/douyin/search-video/account-video-list/) · [企业机构账号官方公告](https://developer.open-douyin.com/forum/bulletin/post/6a182361d899f6771e27fc82) |
| `item.like`、视频点赞数据 | 未核实名为 `item.like` 的当前可申请权限、适用资质或返回个人列表的语义。开放平台已说明的视频点赞数据返回指定视频的点赞数量。[视频互动数据](https://developer.open-douyin.com/capacity-center-page/capacity-detail/7448483112163590181) |
| 经营任务中的点赞视频、收藏视频 | 小程序在合规任务内读取用户对指定关联视频的完成状态。授权对象、事件范围均受任务配置约束。[抖音经营任务](https://developer.open-douyin.com/docs/resource/zh-CN/mini-app/open-capacity/operation/douyin-business-tasks) |

## 工作入口

从 `/collection/new` 预览后保存。查 `backend/src/modules/collections/url.ts`、`backend/src/modules/collections/extract.ts`、`backend/src/modules/collections/service.ts` 和 `backend/src/connectors/web/fetcher.ts`。预览用 `POST /v1/collections/preview`，保存用 `POST /v1/collections`，后台提取后复查详情。

## 执行与验收

1. 用一条获准分享的视频测试 `v.douyin.com` 短链与目标视频页，保存后对照同一视频的来源、公开标题、原链接及本人描述。点击「观看原视频」应落到正确内容。
2. 再验已下架或仅在 App 中可见的视频。仅展示可取得且获准使用的元信息，缺描述时保留个人填写入口。复验短链先存、原链接先存两种顺序，保留第一次的备注。
3. 使用个人工作台或隔离的真实抓取器，从可公开取得且符合来源条款的链接开始。保留每次跳转的地址校验与抓取限制。5173 固定样例用于回归。

## 交付

交付视频详情、短长链接去重及不可见视频状态。产品范围为收藏描述和原视频入口。

定向复验用 `npm --prefix backend test -- test/collections.test.ts`。如修改前端，在 `frontend/` 运行 `npm run typecheck`、`npm test`、`npm run build`。

把实际环境、操作与脱敏回执记入本来源交接记录。跨端结果分别写明桌面、浏览器模拟和 iPhone 真机。首次真实授权前核对当期平台条款、账号权限、存储地区及适用条件，新增权限或服务商由所有者确认。

[收藏契约](../../../contracts/README.md)
