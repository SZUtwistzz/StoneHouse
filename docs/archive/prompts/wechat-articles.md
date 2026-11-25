# 微信公众号 · 文章链接阅读

在 Stone House 项目根目录执行本任务。先读 `AGENTS.md` 和 `docs/project-context.md` 的最新来源记录，用 `contracts/openapi.json` 核对涉及的路由。下述基线核对至 2026-11-21（北京时间）。

请验收用户收藏的公众号文章。现有 `wechat_mp` 识别 `mp.weixin.qq.com`。这个来源处理文章分享，独立于个人微信聊天和微信支付。

## 本人微信收藏直连核查（2026-11-24）

微信官方小程序类型定义中的 `Page.onAddToFavorites` 作用于当前页面的收藏动作，可自定义此次保存的内容。尚未核实面向普通微信读者、允许第三方列出其「我 → 收藏」中的公众号文章的正式接口、申请资质或授权范围。本次未取得微信公众号开发文档相关页面可读正文，无法据此断言平台不存在其他开放渠道。现有入口由用户逐篇分享文章地址。[微信官方小程序 API 定义](https://github.com/wechat-miniprogram/api-typings/blob/master/types/wx/lib.wx.page.d.ts#L177-L180)

## 工作入口

从 `/collection/new` 预览后保存。查 `backend/src/modules/collections/url.ts`、`backend/src/modules/collections/extract.ts`、`backend/src/modules/collections/service.ts` 和 `backend/src/connectors/web/fetcher.ts`。预览用 `POST /v1/collections/preview`，保存用 `POST /v1/collections`，后台提取后复查详情。

## 执行与验收

1. 选一篇自有或获准展示的文章核对标题、署名、段落、配图和原文入口。验证同一文章的分享参数变化、长链接里的文章和图文序号，以及另一篇文章不会被误合并。
2. 遇到关注后可见、登录、验证或已删除页面，保留可回开的原文与备注，采用对应的受限或失败状态。原微信中的查看权限与服务端公开抓取能力分别记录。
3. 使用个人工作台或隔离的真实抓取器，从可公开取得且符合来源条款的链接开始。保留每次跳转的地址校验与抓取限制。5173 固定样例用于回归。

## 交付

交付同文去重、不同文章隔离及读不到原文时的实际页面。

定向复验用 `npm --prefix backend test -- test/collections.test.ts`。如修改前端，在 `frontend/` 运行 `npm run typecheck`、`npm test`、`npm run build`。

把实际环境、操作与脱敏回执记入本来源交接记录。跨端结果分别写明桌面、浏览器模拟和 iPhone 真机。首次真实授权前核对当期平台条款、账号权限、存储地区及适用条件，新增权限或服务商由所有者确认。

[收藏契约](../../../contracts/README.md)

## 2026-11-24 本机公开文章实测

在 Mac 用临时内存 SQLite 和回环 HTTP 接口，分别预览、保存《科技爱好者周刊》第 222 期与中国政府网的政府采购三年行动方案通知。两篇预览均返回 200、首次保存 201、带分享参数复存 200，详情保留原链接、备注和同一条目 ID。后台提取返回「原网页体积超过抓取限制」及 0 个正文块。[周刊原作者及许可](https://www.ruanyifeng.com/blog/2022/09/weekly-issue-222.html) · [通知存档](https://smggzy.sm.gov.cn/smwz/ReadAttachFile.aspx?AttachID=9f8b6534-fba8-9e49-157b-b9ef4c2d0556)

两次 HTTP 回应均为 200、`text/html`、gzip，且没有 `Content-Length`。发起相同请求并统计解压分块，两个页面均在首个越过 3,145,728 字节的分块停止；该次累计 3,162,112 字节，超额分块未加入页面缓冲区，提取器尚未收到完整页面。另测国家图书馆入馆指南、天津美院图书馆服务、南京大学新生接待安排、广外图书馆占座提示，均遇到同一体积限制。深圳应急博物馆参观须知返回完整的 31,925 字节，缺少可显示的文章正文，结果为「仅保存链接」。[国家图书馆](https://app.nlc.cn/share/notice?noticeid=ff80808174c2abcd0174ce91656d711b) · [广外图书馆](https://lib.gdufs.edu.cn/xwzx/bgtg/4.htm) · [深圳应急管理局](https://yjgl.sz.gov.cn/gkmlpt/content/12/12851/post_12851872.html)

按字节检查政府采购通知，`#js_content` 容器在该次解压响应的第 628,153 字节附近已经闭合，3 MiB 内仍未出现 `</body>`。现有受限页回归中，是否需要关注的提示位于正文容器之后。仅依据容器闭合无法核实完整页面可见范围，本次继续采用完整响应判定。[抓取上限](../../../backend/src/connectors/web/fetcher.ts) · [受限判定](../../../backend/src/modules/collections/extract.ts) · [受限回归](../../../backend/test/collections.test.ts)

以同一份通知的中国政府网原发布页做对照，从收藏预览进入同一保存流程，网页来源返回「正文可读」、43 个正文块，复存同 ID，保存并重读阅读位置成功。公众号来源的真实正文正向回执仍待取得。[中国政府网原文](https://app.www.gov.cn/govdata/gov/202407/04/516953/article.html)

在 `backend/` 目录可用以下命令以默认抓取器复查公开链接。命令只显示结果码和块数，页面变化后应以重测结果为准。

```sh
node --import tsx --input-type=module <<'JS'
import { HttpContentFetcher } from './src/connectors/web/fetcher.ts';
import { extract } from './src/modules/collections/extract.ts';
const reader = new HttpContentFetcher();
try {
  for (const link of [
    'https://mp.weixin.qq.com/s/PY6FfxxevyXybqofi9gJfg',
    'https://mp.weixin.qq.com/s/X8fy7VUmU6M_u8x7jEnDuA',
    'https://mp.weixin.qq.com/s/pyciGj5EenC27ig2ZZUAOg',
    'https://app.www.gov.cn/govdata/gov/202407/04/516953/article.html',
  ]) {
    try {
      const result = extract(await reader.fetchPage(link));
      console.log(result.platform, result.status, result.blocks.length);
    } catch (error) {
      console.log(new URL(link).hostname, error.code);
    }
  }
} finally {
  await reader.close();
}
JS
```
