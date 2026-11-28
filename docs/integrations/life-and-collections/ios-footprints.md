# iPhone 足迹 · 单次到访与重试

一次到访对应一个 `externalRef`。iPhone 在首次发送前，把确认过的地点、日期、备注和 UUID 存为本机文件。断网或丢失回执后，从同一个文件重发。再次去同一地点时选「新建到访」，生成新的 UUID。

11 月 24 日 14:09 的生产只读盘点未见快捷指令来源足迹。下文的上报和双视口结果均来自本机合成数据。本人 iPhone 可达的私有入口、首次真机上报与桌面核对仍待确认。[逐来源生产盘点](../../ops/production-status.md)

## 1. 数据与入口

| 项目 | 约定 |
| --- | --- |
| 写入 | `POST /v1/ingest/footprints` 经获准的私有入口使用，只授予 `footprints`。公网 Host 对这条路由返回 `404`。 |
| 读取与手动录入 | 登录后打开 `/footprints`。`GET /v1/life/footprints` 按日期分组，手动录入调用 `POST /v1/life/footprints`；当天页面 `GET /v1/life/footprints/day` 在 `visits` 中一并列出这些到访。 |
| 单次上报 | 一个 `visits` 数组元素包含 `place`（1–100 字符）、`date`（公历 `YYYY-MM-DD`）、选填 `detail`（最多 200 字符）和 `externalRef`（最多 100 字符）。通用接口每批最多 50 条。快捷指令始终保存本人确认的日期，离线上报也按实际到访日归组。兼容调用省略日期时，服务端取收件时的北京时间当日。 |
| 去重 | 首次写入返回 `{"ok":true,"accepted":1}`，同一所有者、同一来源复用原标识返回 `accepted:0`，保留首次写入的内容。兼容调用可省略或传入空白标识，这类请求每次都可能新增。快捷指令必须生成非空 UUID。 |
| 数据范围与落盘 | 这条快捷指令只收用户输入的地点名称，全程无需定位权限，请求体与待发文件不含定位对象、经纬度或轨迹。连续路线由后台定位另行上报（[后台定位手册](location-tracking.md)），与本入口互不影响。生产记录写在新加坡工作台主 LUKS2 卷 `/srv/stone-house-private`，容器内库为 `/data/mail.db`。手机上的待发文件位于「我的 iPhone」，成功后删除。 |

## 2. 本机隔离验证与令牌签发

先在仓库根目录运行以下命令。测试创建临时令牌和内存数据库，模拟同源私有 Host、无凭据公网 Host、越权、撤销、重放和跨日归组。命令无需连接生产或提供 Cookie。

```sh
npm --prefix backend test -- test/footprint-shortcut.test.ts test/life-ledger.test.ts
```

### 在已登录的私有工作台签发

确认手机私有路径后，所有者在 Mac 已登录的 `http://localhost:5175` 标签页使用以下浏览器控制台示例。浏览器随同源请求携带会话，签发需要 `Idempotency-Key`。原标签页内重跑使用同一个创建标识。首次 `201` 才提供明文，重复的 `200` 只返回令牌 ID 和范围。

```js
void (async () => {
  if (location.origin !== 'http://localhost:5175') throw new Error('请打开私有工作台');
  const slot = 'stonehouse.ui.footprintTokenCreationKey';
  const key = sessionStorage.getItem(slot) || crypto.randomUUID();
  sessionStorage.setItem(slot, key);
  const response = await fetch('/v1/ingest-tokens', {
    method: 'POST', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify({ name: 'iPhone 足迹快捷指令', scopes: ['footprints'] })
  });
  if (!response.ok) throw new Error(`签发失败（HTTP ${response.status}）`);
  const receipt = await response.json();
  if (response.status === 201 && receipt.token) {
    window.prompt(`请将令牌转入本人手机。撤销使用的 ID 为 ${receipt.id}`, receipt.token);
  } else {
    window.alert(`该签发动作已完成，ID 为 ${receipt.id}。若原令牌遗失，先撤销再另行签发。`);
  }
})();
```

令牌只用在手机发送动作的 `Authorization` 请求头。交接只登记 ID、权限、HTTP 状态及新增条数。需要撤销时，在同一私有页面执行下一段，输入需要撤销的 `itk_…` ID。成功后可重新签发，已暂存的到访仍使用原文件重发。

```js
void (async () => {
  if (location.origin !== 'http://localhost:5175') throw new Error('请打开私有工作台');
  const id = window.prompt('要撤销的足迹令牌 ID');
  if (!id?.startsWith('itk_')) return;
  const response = await fetch('/v1/ingest-tokens/' + encodeURIComponent(id), {
    method: 'DELETE', credentials: 'same-origin'
  });
  if (!response.ok) throw new Error(`撤销失败（HTTP ${response.status}）`);
  sessionStorage.removeItem('stonehouse.ui.footprintTokenCreationKey');
  window.alert('令牌已撤销');
})();
```

## 3. 配置快捷指令「记录 Stone House 足迹」

在「文件」中创建 `我的 iPhone/StoneHouse/待发足迹`。新建快捷指令，首个动作「从菜单中选取」设置两个选项。「新建到访」和「重发暂存」各自产生一个 `待发文件` 变量；在「结束菜单」后统一执行发送动作。

### 新建到访

1. 用「要求输入」取得地点名称、到访日期及可选备注。日期选用日期类型，按本人确认的北京时间日历日格式化为 `yyyy-MM-dd`。用「显示提醒」展示三项并开启取消按钮。取消时结束，不生成文件。
2. 为本次到访生成一个 UUID。可在快捷指令中仅用内置动作完成，做法见下节。把结果命名为 `visitRef`。
3. 用「词典」创建 `visitItem`，填入文本类型的 `date`、`place`、`detail` 和 `externalRef`；`externalRef` 的值选 `visitRef`。外层词典的 `visits` 类型设为「数组」，数组内只有这个词典。用词典生成 JSON 可保留地名里的引号与换行。
4. 将外层词典作为「从输入中获取文本」的输入，再用「设定名称」命名为 `<visitRef>.json`。「存储文件」固定到上述本机目录，关闭询问位置与覆盖。将保存结果设为 `待发文件`。存储失败时结束，避免发送尚未落盘的数据。

### 用内置动作生成 UUID

1. 添加「文本」 `0123456789abcdef`，按「每个字符」拆分文本，结果设为 `hex`。同样拆分 `89ab`，结果设为 `variant`。
2. 将模板 `xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx` 按字符拆分，接「重复每一项」。当「重复项目」为 `x`，用「从列表中获取项目」从 `hex` 随机取一项；为 `y` 时从 `variant` 随机取一项；其他字符用「文本」输出「重复项目」本身。把条件结果作为本次循环的最后输出。
3. 用「合并文本」连接「重复结果」，自定义分隔符留空。这 36 个字符即 `visitRef`，例如 `967ad3f2-a462-4d15-ab85-11f410a2a675`。重试分支直接选择已保存文件。[Apple 快捷指令列表动作](https://support.apple.com/guide/shortcuts/use-list-actions-apd4dcacc115/ios) · [Apple 快捷指令重复动作](https://support.apple.com/guide/shortcuts/apdc11deb2c1/ios)

### 重发暂存

1. 用「获取文件夹内容」读取 `我的 iPhone/StoneHouse/待发足迹`，筛选 `.json`。文件夹为空时提示「没有待重发足迹」并结束。
2. 用「从列表中选取」选择文件。可临时从文件读取词典，显示已存地点及日期供本人核对。将选中的**原文件**设为 `待发文件`，然后结束菜单。这个分支不重新询问地点或生成 UUID。

### 从文件发送并核对回执

1. 在「结束菜单」后添加「获取 URL 内容」。URL 填手机实际可达且已获准的私有地址，加上 `/v1/ingest/footprints`。方法选 `POST`，请求体选「文件」，变量选 `待发文件`。表头 `Content-Type` 填 `application/json`，`Authorization` 填 `Bearer ` 加本人足迹令牌。令牌可在发送时由本人输入，避免出现在共享指令或待发 JSON 中。
2. 从返回词典分别读取布尔值 `ok` 和数值 `accepted`。只有 `ok` 为真且存在数值 `accepted` 等于 `0` 或 `1` 时，才用「删除文件」删除这一个 `待发文件`。`1` 显示「已记录到访」，`0` 显示「上次已记录」。配置判断时，`0` 是有效值，缺失的键不能当成 `0`。
3. 断网、动作被中止、回执不完整或返回 HTTP 错误时，保留文件。下次启动选「重发暂存」。`401` 时核对令牌是否已撤销，`403 TOKEN_SCOPE` 时核对是否误用了健康令牌；更换令牌后仍重发同一文件。若日期输入有误且得到 `400 VALIDATION_FAILED`，修正该待发 JSON 中的日期并保留原 UUID 后再发。

## 4. 手机私有路径

健康和足迹可复用同一条手机私有路径，各自签发对应范围的令牌。现有 Mac SSH 隧道的 `localhost:5175` 仅在 Mac 上可用，直接填到 iPhone 指向的是手机自身。公网工作台屏蔽 `/v1/ingest/*`。公网 Host 的 `404` 可由第 2 节的本机测试复验。

| 路径 | 使用条件与待定事项 |
| --- | --- |
| 已有手机私网 | 优先核对是否已有本人 iPhone 可达的受限入口。使用需经批准的加密连接，后端原有私有 Host 和同源检查继续生效。 |
| 经 Mac SSH 隧道中转 | 仅在 Mac 开机且手机可达时可用。新开中转监听前须确认传输保护、允许访问的设备及使用期限。外出时可先保留待发文件。 |
| Tailscale 私网接入 | 如选择该方案，需所有者先确认服务商、两端设备、监听地址和允许访问的设备范围。当前手册不代表该路径已部署。 |

## 5. 验收记录

| 环境与证据 | 11 月 24 日结果（北京时间） |
| --- | --- |
| 本机后端路由集成测试，内存 SQLite | 第 2 节命令通过 31/31 项。覆盖首次与重复上报、同一 UUID 并发重放 `0/1`、同地独立到访、有效闰日、非闰年 2 月 29 日整批拒绝并能使用原 UUID 修正后写入。既有用例覆盖手动来源、北京时间跨日、`403` 越权、`401` 撤销和 `404` 公网 Host。 |
| 本机实际 Chrome，1440×900 和 400×844 | 两个独立会话登录同一隔离工作台。向回环 HTTP 接口先发、重放、再发新 UUID，新增数依次 `1 / 0 / 1`。桌面从 `/footprints` 提交一条同日手动记录后，两端均显示同一天内「快捷指令」2 条、「手动记录」1 条。 |
| 本人 iPhone 与生产桌面 | 待获准私有入口和本人配置。首次在成功后暂时保留该文件，重启指令从暂存重发，再到同一地点新建一次，依次核对 `1 / 0 / 1`。恢复成功清理步骤。用同账号桌面核对两条独立的「快捷指令」记录，交接只填条数、来源及脱敏回执。 |
