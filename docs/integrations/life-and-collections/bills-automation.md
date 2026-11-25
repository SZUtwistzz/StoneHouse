# Stone House · 支付宝与微信支付个人账本的官方 API 核查

**2026-11-24 现行范围**　只验收软件官方开放 API 自动同步本人全账户收支。两家平台目前均未查到普通个人工作台可申请、可覆盖跨商户消费和个人转账的完整授权方案。文件导入和监听已停止作为接入任务，下文保留历史实现与隔离测试记录。

- **支付宝**提供商家对账、已知流水号的单笔消费查询和特定合作产品。淘宝开放平台的交易记录查询标明须授权并在聚石塔内调用；资金存管流水适用签约产品的监管户或托管子户。本项目尚无这些产品的准入凭据或个人全账本数据范围说明。[商家对账](https://github.com/alipay/alipay-sdk-net-all/blob/master/v3/docs/AlipayDataBillAccountlogApi.md) · [交易记录查询](https://developer.alibaba.com/docs/api.htm?apiId=11100) · [资金存管账户类型与产品码](https://github.com/alipay/alipay-sdk-net-all/blob/master/v2/AlipaySDKNet.Standard/Domain/AlipayFincoreFunddsAccountlogWitnessQueryModel.cs)
- **微信支付**的交易账单与资金账单按商户身份申请。公开文档未给出消费者授权个人工作台读取本人微信钱包全量收支的权限。[微信支付下载账单开发指引](https://pay.wechatpay.cn/doc/v3/merchant/4013071218)

## 历史方案与验收记录（已停止交接）

本文说明 Stone House 个人账本如何对支付宝与微信支付个人账单做到 **0 分误差交叉对账**，以及在严格遵守平台条款前提下的**本机极简自动化采集方案**。

---

## 1. 官方 API 权限边界核查结论

| 平台 | 个人消费者官方账单 API 现状 | 官方接口实际适用范围 | 合规结论 |
| --- | --- | --- | --- |
| **支付宝** | **无个人消费者 OAuth 账单下载接口** | 开放平台 `alipay.data.dataservice.bill.downloadurl.query`、`alipay.data.bill.accountlog.query` 仅面向**企业/商户主体**（需签约商户产品、商户 PID 与应用证书） | 严禁使用逆向协议、模拟登录或爬虫抓取个人账单；采用官方「导出账单到邮箱」+ 本机自动监控代理 |
| **微信支付** | **无个人消费者 OAuth 账单下载接口** | 微信支付 V3 `/v3/bill/tradebill`、`/v3/bill/fundflowbill` 仅面向**微信支付商户号（mchid）**（需商户 APIv3 证书与私钥） | 严禁使用逆向或爬虫；采用微信官方「下载账单用于个人对账（XLSX/CSV）」+ 本机自动监控代理 |

---

## 2. 0 分误差自动对账与易错账目处理规则

后端解析器（`backend/src/modules/ledger/csv.ts`）和预览接口（`POST /v1/ledger/imports`）会在入账前按**整数分**对每份账单执行强制交叉核对，并向 `ImportView` 返回向后兼容的 `reconciliation` 字段：

### 2.1 官方文件头交叉核对
- 自动提取账单文件头（或尾注）中的官方汇总元数据：
  - **微信支付**：`共N笔记录`、`收入：N笔 X.XX元`、`支出：N笔 Y.YY元`、`中性交易：N笔 Z.ZZ元`
  - **支付宝**：`共N笔记录`、`已收入/收入：N笔 X.XX元`、`已支出/支出：N笔 Y.YY元`、`不计收支：N笔 Z.ZZ元`
- 将「官方文件头汇总」与「本次解析结果（入账明细 + 已跳过明细）」逐项按分比对：
  - **0 分一致**：`reconciliation.matched === true`，前端预览区展示 `✓ 与官方账单头核对一致（差 ¥0.00）`。
  - **有官方汇总且差 1 分或 1 笔**时，网页列出差异并禁用「确认导入」。直接调用 `POST /v1/ledger/imports/:id/confirm` 返回 HTTP 422、`BILL_RECONCILIATION_MISMATCH`。导入仍是预览，账本金额保持原值。可以放弃这次导入，核对原账单后重新导出文件。
  - **文件头无官方汇总**时，由本人在网页核对明细后确认。升级前缺少 `reconciliation` 的旧预览也可以人工确认。自动监听遇到以上两种情况都暂停。

### 2.2 真实账单易错边界处理
| 场景 | 常见算错风险 | Stone House 当前规则 |
| --- | --- | --- |
| **部分退款** | 支付宝原支出状态变为「退款成功」时被整笔跳过，导致净支出反而变成正收入；同一订单多次部分退款因同单号被去重丢漏 | 双阶段关联配对：检测到同一订单号/商户单号存在金额小于原支出的退款收入行时，**保留原支出 + 保留全部部分退款收入行**（净支出 = 原支出 − 退款），并对同单号多笔不同时间/金额的部分退款自动区分去重键 |
| **全额退款** | 微信原支出为「已全额退款」但退款行仅标「已退款」，导致原支出被跳过而退款行被当成真实收入多算一笔 | 双阶段配对冲销：原支出已全额退款/交易关闭/满额退款成功时，自动识别并跳过配对的退款收入行（`已全额退款（配对冲销）`），净影响严格为 `¥0.00` |
| **花呗 / 信用卡还款** | 消费时已记过一笔支出，还款若标记为「支出」会导致整月支出翻倍 | 除跳过「不计收支」外，若还款记录（花呗还款、信用卡还款、白条/借呗还款）误标为「支出」，强制跳过（`内部资金划转（还款防重复计入）`），同时纳入全量明细对账口径 |
| **余额宝 / 零钱通 / 提现 / 充值** | 内部资金腾挪被当成消费或收入 | 申购、赎回、转入、转出、提现、充值均归类为不计收支跳过；**余额宝/零钱通收益发放**（`收/支 = 收入`）正常计入收入 |
| **亲属卡 / 亲情卡** | 误判为转账漏算 | `收/支 = 支出` 时正常计为本人支出，`收/支 = /`（他人代付）归为中性跳过 |
| **转账退还** | 原支出「对方已退还」跳过，但退还入账行被误算成收入 | 配对冲销原退还转账与对应的「转账退还」收入行（`转账退还（配对冲销）`），净影响为 `¥0.00` |
| **组合支付（红包 / 立减金）** | 实付金额与抵扣混淆或 0 元单污染明细 | 按账单实付列精确到分入账，保留支付方式原文（如 `零钱(立减金抵扣¥2.00)`、`招商银行信用卡(1234)&红包`），0.00 元全额抵扣单自动跳过 |

---

## 3. 极简省时自动化流：邮箱收账单 → 监控目录 → 0 分校验自动入账

在无法使用个人 OAuth 账单 API 的前提下，推荐如下省时链路（每次只需在 App 点一次「导出到邮箱」）：

1. **在支付宝 / 微信支付导出账单至个人邮箱**（获得 `.csv`、`.xlsx` 或加密 `.zip`）。
2. **将账单附件落入本机监控目录**（例如 `~/StoneHouseBills/inbox`；可在 macOS 邮件 App 配置规则，将来自支付宝/微信账单发件人的附件自动保存到该目录，或直接拖入目录）。
3. **运行零依赖本机监控代理 `deploy/bills-agent/watch-bills.mjs`**：
   - **私有入口强校验**：仅允许连接 `http://127.0.0.1:5175` / `http://localhost:5175`（Mac SSH 隧道或本机工作台），**严禁通过公网域名 `stonehousedesk.cn` 自动导入**。
   - **ZIP 内存解压**：如放入的是官方加密 `.zip`，通过环境变量 `STONE_BILLS_ZIP_PASSWORD` 或 `--zip-password` 传入解压密码，脚本调用本机 `unzip -p -P` **仅在内存中解压提取 `.csv`/`.xlsx`**，明文密码和解压明文文件均不落盘、不写入日志。
   - **0 分误差门禁**：先调 `POST /v1/ledger/imports` 预览，**仅当 `reconciliation.matched === true` 时才自动调用 `/confirm` 入账**；存在任意 1 分差异或缺少官方汇总头时自动暂停并记录 `pending_review`，等待本人在 `/ledger` 人工核对。
   - **指纹去重**：对账单内容计算 SHA-256 指纹写入 `~/.config/stonehouse-bills/state.json`（权限 `0600`），已入账文件不会重复提交。

### 常用命令

```bash
# 1. 试运行（只预览和 0 分核对，不自动确认入账）
node deploy/bills-agent/watch-bills.mjs \
  --dir ~/StoneHouseBills/inbox \
  --url http://127.0.0.1:5175 \
  --once --dry-run

# 2. 单次扫描自动入账（若包含加密 ZIP，建议用环境变量传密码，仅内存使用）
STONE_BILLS_ZIP_PASSWORD='你的解压密码' \
node deploy/bills-agent/watch-bills.mjs \
  --dir ~/StoneHouseBills/inbox \
  --url http://127.0.0.1:5175 \
  --once

# 3. 持续后台监控模式（每 30 秒扫描一次）
node deploy/bills-agent/watch-bills.mjs \
  --dir ~/StoneHouseBills/inbox \
  --url http://127.0.0.1:5175 \
  --watch --interval 30
```

> 如工作台启用了真实登录会话，可通过环境变量 `STONE_BILLS_COOKIE` 传入本机私有会话 Cookie（同样不落盘、不进日志）。

### macOS `launchd` 开机常驻示例

参考模板：[deploy/bills-agent/cn.stonehousedesk.bills-agent.plist.example](../../../deploy/bills-agent/cn.stonehousedesk.bills-agent.plist.example)

```bash
mkdir -p ~/StoneHouseBills/inbox ~/.config/stonehouse-bills
cp deploy/bills-agent/cn.stonehousedesk.bills-agent.plist.example \
   ~/Library/LaunchAgents/cn.stonehousedesk.bills-agent.plist
# 将 plist 中的 REPLACE_WITH_USER 替换为当前 macOS 用户名后加载：
launchctl load -w ~/Library/LaunchAgents/cn.stonehousedesk.bills-agent.plist
```

---

## 4. iPhone 快捷指令自动化（Apple Pay 交易触发）与官方账单协同路径

如果希望日常消费**零延迟入账**，后续可采用「快捷指令实时记录 + 官方账单周期 0 分对账」双轨协同：

1. **实时层（iOS 快捷指令「交易」自动化）**：
   - iOS 17+ 快捷指令支持「交易（Apple Pay 刷卡/NFC）」自动触发，可直接获取商户名、卡片与金额。
   - 通过私有入口（如 Tailscale / 私有隧道 + 独立范围令牌）调用记账接口快速写入当笔消费，适合即时查看今日支出。
2. **精准对账层（支付宝 / 微信官方账单定期导入）**：
   - Apple Pay 仅覆盖刷卡场景，不含微信扫码/转账/支付宝花呗/部分退款；因此每周或每月末仍以支付宝与微信支付官方账单作为**最终财务事实源（Source of Truth）**。
   - 后续可在导入预览阶段增加「同日同金额手动/快捷指令记录匹配提示」，在保持官方账单 0 分误差的同时避免与 Apple Pay 快捷指令记录重复计入。
