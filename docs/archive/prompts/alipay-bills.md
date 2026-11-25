# 支付宝 · 本人全账户收支的官方 API

**2026-11-24 现行结论**　需要通过支付宝官方 API 持续同步本人的消费、转账及收入。公开资料尚未证实普通个人开发者可为此场景申请完整数据权限，现阶段暂停接入。以下文件导入事项仅保留为历史记录。

| 核对对象 | 官方资料说明的适用范围 |
| --- | --- |
| 会员授权与商家对账 | 会员授权接口返回获准的会员信息。商家账务接口用于商家对账，另有特殊场景的协议参数。用户登录授权本身未包含全账本权限。[会员授权](https://github.com/alipay/alipay-sdk-net-all/blob/master/v3/docs/AlipayUserInfoApi.md) · [商家账务明细](https://github.com/alipay/alipay-sdk-net-all/blob/master/v3/docs/AlipayDataBillAccountlogApi.md) |
| 用户消费记录 | 官方 SDK 中 `alipay.user.bill.detail.query` 查单条账单须提供内部流水号，`alipay.user.bill.stat.query` 返回收支汇总。淘宝开放平台另列 `alipay.user.trade.search`，要求授权及聚石塔内调用。本项目能否获准使用、数据是否完整均待平台确认。[单笔明细](https://github.com/alipay/alipay-sdk-net-all/blob/master/v2/AlipaySDKNet.Standard/Domain/AlipayUserBillDetailQueryModel.cs) · [汇总结果](https://github.com/alipay/alipay-sdk-net-all/blob/master/v2/AlipaySDKNet.Standard/Response/AlipayUserBillStatQueryResponse.cs) · [淘宝开放平台的调用条件](https://developer.alibaba.com/docs/api.htm?apiId=11100) |
| 金融合作场景 | `alipay.fincore.fundds.accountlog.witness.query` 区分监管户、托管子户与签约产品码。公开资料未证实此类合作授权适用于个人记账应用。[资金存管查询参数](https://github.com/alipay/alipay-sdk-net-all/blob/master/v2/AlipaySDKNet.Standard/Domain/AlipayFincoreFunddsAccountlogWitnessQueryModel.cs) |

## 历史文件导入任务（已停止交接）

在 Stone House 项目根目录执行本任务。先读 `AGENTS.md` 和 `docs/project-context.md` 的最新来源记录，用 `contracts/openapi.json` 核对涉及的路由。下述基线核对至 2026-11-21（北京时间）。

请用本人主动从支付宝导出的小范围账单验证真实格式。现有产品通过文件快照导入，新加坡生产库尚无支付宝导入批次。

## 工作入口

从 `/ledger` 的「导入账单（CSV / XLSX）」进入。查 `backend/src/modules/ledger/csv.ts`、`backend/src/modules/ledger/routes.ts`、`frontend/src/live/LifeFinance.tsx`。接口是 `POST /v1/ledger/imports` 和 `POST /v1/ledger/imports/{id}/confirm`。

11 月 24 日本地核对，网页读取支付宝原始 CSV，加密 ZIP 先在本机解包。监听程序会暂停不匹配的账单；手动确认的差额拦截列在[本轮接入前待修项](../requirements.md)。本人确认前仅使用合成账单。

## 执行与验收

1. 在当前支付宝个人端核对实际导出格式和字段。用脱敏副本保留编码、表头和交易语义，检查 GBK/UTF-8、交易订单号的长数字、带逗号的字段、收支、退款和不计收支。每项按分计算，记录跳过原因。
2. 从本人文件预览，按选定期间与来源的口径核对笔数、收入和支出。取消只保留原账本。授权确认后核对预览与实际增量，重复确认、同文件重导和重叠日期都不重复计入。
3. 若真实导出与解析器不匹配，按该文件修兼容并保住微信支付旧样例。个人账单留在本人设备或已确认的新加坡加密卷，仓库只存脱敏样例。

## 交付

交付文件类型和编码、预览/确认的笔数与合计、二次新增数，以及退款或跳过行的处理依据。

定向复验用 `npm --prefix backend test -- test/life-ledger.test.ts`。如修改前端，在 `frontend/` 运行 `npm run typecheck`、`npm test`、`npm run build`。

把实际环境、操作与脱敏回执记入本来源交接记录。跨端结果分别写明桌面、浏览器模拟和 iPhone 真机。首次真实授权前核对当期平台条款、账号权限、存储地区及适用条件，新增权限或服务商由所有者确认。

[账单预览样例](../../../contracts/samples/30-import-preview.json)
