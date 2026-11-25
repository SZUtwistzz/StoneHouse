---
name: stonehouse-integrations-safety
description: Stone House 外部来源合规接入、L0-L3 AI 权限治理与广州 QQ/微信边缘节点风控保护规范。接入或修改第三方连接器（邮箱/畅课/飞书/QQ/微信/收藏/账单）及 backend/src/modules/ai/ 时必须先加载本技能。
---

# Stone House 外部来源合规与 AI 安全治理手册

涉及外部平台连接器（`backend/src/connectors/`、`deploy/edge/`）或 AI 模块（`backend/src/modules/ai/`）前必读，边界红线详见 [SECURITY.md](../../../SECURITY.md) 与 [docs/what-we-not-do.md](../../../docs/what-we-not-do.md)。

## 1. 外部来源接入四步合规审查

1. **官方接口核实**：严禁为缺乏官方个人授权接口的平台（抖音/小红书/B站/公众号收藏夹列表、支付宝/微信支付个人实时全量流水、QQ 大号全量私聊）编写逆向爬虫或灰产桥接；未获官方个人权限的平台一律保持暂停直连（详见 [docs/integrations/requirements.md](../../../docs/integrations/requirements.md)）。
2. **落盘与授权告知**：首次接入必须明确数据落盘位置（新加坡主加密卷 vs 10 GB 独立聊天加密卷 vs Mac Keychain）、刷新频率（如畅课 $\ge 180$ 分钟最小间隔）与潜在平台扣费（如 X / 知乎需显式确认 `acceptCharges: true`）。
3. **读写权限硬分离**：服务端基于当前授权独立校验 `can_read` 与 `can_send_as_self`（支持飞书只读、QQ 大号 `main_read_only` 强制禁发返回 `403`）；撤回授权时立即清理平台专属缓存但保留用户手写备注。
4. **SSRF 与输入防护**：公开网页提取必须经过 SSRF 内网/保留地址拦截（生产环境严禁开启 `FETCH_ALLOW_FAKE_IP`）。

## 2. 国内边缘节点（QQ / 微信）防风控铁律

- **小号先行与观察期**：坚持独立小号/明确授权先行，新接入默认执行只读观察期，仅同步白名单群、直接 `@` 消息与既有私聊。
- **严格限速与持久熔断**：本人发送仅限既有会话纯文本（群聊发送默认关闭），严格执行发送限速（每 3 秒 $\le 1$ 条、每小时 $\le 60$ 条）；一旦捕获任何风控/限制信号，**立即持久熔断并关闭发送能力，严禁自动恢复**。

## 3. 停靠式 AI 助手 L0–L3 代码级治理

- **隐私禁外发死线**：已接入的真实个人邮箱正文与飞书/QQ/微信私有聊天内容**严禁外发给任何外部模型**（改动必过 `backend/test/chat-privacy.test.ts`）。
- **四级权限硬边界**（定义于 `backend/src/modules/ai/tools.ts`）：
  - **L0（自动只读查询）**：仅读结构化业务库，回答必附可溯源 `citations`。
  - **L1（可撤销写入预览）**：待办/记账/提醒/草稿等默认出差异预览卡，确认后写可一键回滚的审计日志（支持用户在 `/settings#ai` 按模块开白名单）。
  - **L2（强制二次确认）**：删除待办、改删账单、批量分拣、标记告警已处理，永不自动执行。
  - **L3（代码级硬阻断）**：向外部平台真实发消息/发邮件、读取或篡改密码/TOTP/LUKS/主密钥/OAuth Token——任何提示词均不可绕过。
- **评测门禁**：改动 AI 逻辑后运行脱敏脚本评测 `npm --prefix backend run ai:eval`（未经所有者指示不加 `-- --yes` 消耗真实付费额度）。
