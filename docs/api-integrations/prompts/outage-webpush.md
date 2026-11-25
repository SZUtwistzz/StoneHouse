# Apple Web Push · 故障与恢复到机验收

在 Stone House 项目根目录执行本任务。先读 `AGENTS.md` 和 `docs/project-context.md` 的最新来源记录，用 `contracts/openapi.json` 核对涉及的路由。下述基线核对至 2026-11-21（北京时间）。

广州每分钟探测工作台公网 HTTPS。11 月 21 日 18:37:58 Apple 对本人设备测试推送返回 201，本人确认 iPhone 收到，22:14 新加坡有 1 台有效登记。请只补故障与恢复各自到机的证据。

## 工作入口

在 iPhone 主屏幕 Stone House 的 `/settings` 打开通知状态。读 `docs/outage-alerts.md`、`deploy/monitor/monitor.mjs`、`backend/src/modules/ops/push.ts` 和 `frontend/public/sw.js`。

## 执行与验收

1. 复用现有 VAPID、设备和广州监控身份，核对最后成功探测与私有隧道订阅同步。三个连续失败打开一次故障，第一次成功恢复，持续故障的重试归同一事件。
2. 选自然故障或可单独注入合成探测结果的隔离演练。涉及本人手机真实投递时使用约定的时间及设备。保持正式工作台在线，区分测试投递、真实 Apple 接受和本人锁屏实际显示三种证据。
3. 验故障与恢复的顺序、Apple 回执、iPhone 显示时间及 404/410 撤销处理。载荷沿用既有故障类型，登记端点、设备密钥和 VAPID 私钥留在现有存储。

## 交付

交付同一事件的探测、Apple 和设备三组时间。注明自然故障或合成触发。已有单条测试推送无需重复开通。

定向复验用 `node --test deploy/monitor/monitor.test.mjs`。如修改前端，在 `frontend/` 运行 `npm run typecheck`、`npm test`、`npm run build`。

把实际环境、操作与脱敏回执记入本来源交接记录。跨端结果分别写明桌面、浏览器模拟和 iPhone 真机。首次真实授权前核对当期平台条款、账号权限、存储地区及适用条件，新增权限或服务商由所有者确认。

[告警运行手册](../../outage-alerts.md) · [Apple Web Push](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers)
