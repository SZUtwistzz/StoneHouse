# 微信驱动适配器契约

`wechat-agent.mjs` 只依赖下面这个接口。换服务商只需新增一个 `<名字>.mjs`，导出 `createDriver(env)`，并用 `STONEHOUSE_WECHAT_DRIVER=<名字>` 选择。驱动适配器运行在广州节点的 `wechat-edge` 容器里，只连接 compose 内网中的驱动服务，不对外开放端口。

| 方法 | 说明 | 要求 |
| --- | --- | --- |
| `start({ onEvent, onStatus })` | 建立与驱动的连接（WebSocket / webhook 接收 / 同步轮询），之后持续回调 | 断线自动重连；**被踢、要求验证、要求扫码时不得自动重登**，只回报状态 |
| `self()` | 当前登录账号的 wxid；未登录返回 `null` | 工作台只转发与 `STONEHOUSE_WECHAT_WXID` 一致的账号 |
| `onStatus(status, { nickname })` | `online` / `need_scan` / `need_verify` / `kicked` / `risk_limited` / `offline` / `starting` | `need_verify`、`kicked`、`risk_limited` 会触发本人发送熔断 |
| `onEvent(raw)` | 每条平台消息回调一次 RawEvent（见下） | 至少一次投递；重复无妨，发件箱按会话 + `newMsgId` 去重 |
| `sendText(to, text)` | 发送纯文本，返回 `{ newMsgId, serverTime? }` | **必须同步返回平台 `newMsgId`（十进制字符串）**。失败按下表抛 `DriverError`（从 `driver-error.mjs` 导入） |
| `findSent({ to, text, after })` | 在原会话里找本人 `after` 之后发出的同文消息 | 返回 `{ found: { newMsgId, at } \| null, covered }`；只有确认查询覆盖了 `after` 之后的全部消息时 `covered` 才为 `true` |
| `getContact(id)`（可选） | 备注名 > 昵称，用于会话标题 | 查不到返回 `null` |
| `logout()`（可选） | 一键停用时退出 iPad 登录 | |

## RawEvent

```js
{
  newMsgId: '7312345678901234567', // 十进制字符串；用 parseJsonBig 解析驱动 JSON，绝不能经过 Number
  msgType: 1,                      // 1 文本 · 3 图片 · 34 语音 · 43 视频 · 47 表情 · 49 appmsg · 10000 系统 · 10002 sysmsg（含撤回）
  from: 'wxid_xxx' | 'xxx@chatroom',
  to: 'wxid_xxx' | 'xxx@chatroom',
  content: '...',                  // 群聊他人消息保留平台原样的 "wxid_sender:\n正文" 前缀
  createTime: 1763880000,          // 秒
  msgSource: '<msgsource>…<atuserlist>…</atuserlist></msgsource>', // 可选，用于识别 @我
  senderName: '群昵称',             // 可选，驱动能直接给出群成员显示名时填写
}
```

## DriverError

| `kind` | 含义 | 节点回报 |
| --- | --- | --- |
| `offline` | 驱动未连接，消息确定没有发出 | `rejected`，可重试 |
| `rejected` | 平台明确拒绝（非风控） | `rejected`，不可重试 |
| `risk` | 平台以风控、异常、限制为由拒绝 | `rejected` + `riskSignal`，节点与工作台同时关闭本人发送 |
| `timeout` 或其他异常 | 不知道是否发出 | 不回报，工作台转「待确认」并用 `findSent` 核对，**绝不重发** |

## 选型时必须实测的三条契约（W2）

1. `sendText` 同步返回 `newMsgId`。
2. 手机上本人发出的消息会作为事件同步到驱动（`from === self`）。
3. 驱动自己发出的消息是否会作为事件回声，回声里的 `newMsgId` 是否与 `sendText` 返回值一致。

不满足第 1、2 条的驱动直接淘汰。第 3 条决定回执能否完全按 ID 确认：一致时，工作台按 `source_key` 精确合并回声；不一致或没有回声时，回执只来自 `sendText` 的返回值。

`mock.mjs` 是测试和本机演练用的参考实现。
