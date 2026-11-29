# iPhone 后台定位与订票邮件 · 足迹的路线与旅程

足迹页用 iPhone 后台定位绘制「今天」的路线，用已连接邮箱里的订票邮件补全「去过的地方」中的航班、车次与酒店。两类数据都只在工作台内处理，坐标不进入任何模型请求。订票邮件的识别示例来自本机测试数据。iPhone 真机上报与路线显示的验收记录见[生产台账](../../ops/production-status.md)。

## 1. 数据与入口

| 项目 | 约定 |
| --- | --- |
| 写入 | `POST /v1/ingest/locations`，`Authorization: Bearer shi_…`，令牌只授予 `locations`。公网 Host 返回 `404`，只能经获准的私有入口上报。 |
| 格式 | Overland 批量格式（`{"locations":[GeoJSON Feature…]}`，回执 `{"result":"ok"}`）；也接受 OwnTracks HTTP 模式的单条 `_type: location`（回执 `[]`）。单批最多 1000 个点。 |
| 保存什么 | 只保存时间、经纬度（WGS-84）、水平精度、速度，以及 iPhone 给出的出行方式（步行、跑步、骑行、乘车），用来给路线上色；没有出行方式时按速度推断。电量、Wi-Fi 名称、设备标识等字段到达即丢弃。 |
| 去重 | 同一时刻的点只记一次，断网后整批重发不会重复。 |
| 旅程 | 新点到达后重新识别旅程与首次点亮，最多每 10 分钟一次；离开常住城市满 4 小时且过夜即成一段旅程。 |
| 隐私 | 落盘在新加坡主加密卷。家和宿舍附近 200 m 只以偏移光晕显示；精确路线保存一年后自动简化。AI 只能读到城市级旅程与步数。地图与地点名称来自高德，见第 3 节。 |

## 2. 由所有者完成的准备

以下步骤涉及手机、网络与令牌，均由所有者本人操作。

1. **选定 App**：在你所用的 App Store 地区确认能安装 Overland（首选）或 OwnTracks。如果都不可用，告诉我，再评估其他开源记录器。
2. **手机可达的私有入口**：新加坡的 [Tailscale 手机接收器](../../ops/homelab/homelab-heartbeat.md) 支持为单台已配对的 iPhone 开启定位。在手机对应的 `peers[]` 配置中设置 `"locations": true` 并重启接收器。Overland 的 Server URL 使用 `http://<新加坡节点的 MagicDNS 全名>:18765/v1/ingest/locations`，手机通过 Tailscale 加密连接访问。接收器核对来源地址与节点身份，携手机提交的令牌转发到同机工作台。其他私网方式见 [iPhone 足迹手册](ios-footprints.md)。Mac 上的 `localhost:5175` 只供 Mac 使用。
3. **签发 `locations` 令牌**：在 Mac 已登录的 `http://localhost:5175` 标签页控制台运行下面一段。只有首次 `201` 返回明文，重复运行只返回 ID。

```js
void (async () => {
  if (location.origin !== 'http://localhost:5175') throw new Error('请打开私有工作台');
  const slot = 'stonehouse.ui.locationTokenCreationKey';
  const key = sessionStorage.getItem(slot) || crypto.randomUUID();
  sessionStorage.setItem(slot, key);
  const response = await fetch('/v1/ingest-tokens', {
    method: 'POST', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify({ name: 'iPhone 后台定位', scopes: ['locations'] })
  });
  if (!response.ok) throw new Error(`签发失败（HTTP ${response.status}）`);
  const receipt = await response.json();
  if (response.status === 201 && receipt.token) window.prompt(`请将令牌转入本人手机。撤销使用的 ID 为 ${receipt.id}`, receipt.token);
  else window.alert(`该签发动作已完成，ID 为 ${receipt.id}。若原令牌遗失，先撤销再另行签发。`);
})();
```

4. **配置 Overland**：接收地址填第 2 步的完整地址，Access Token 填上一步签发的令牌原文，App 会自动加上 `Bearer`。锁屏记录使用「始终」定位，开启 Tracking Enabled 并选 Logging Mode → All Data。每批可用 200 个点，发送间隔可选 5 分钟。私网断开时定位点保留在手机的 Queued 队列，连接恢复后在发送时补传。同一批点重复上传也能得到成功回执。
   - 如果你的 Overland 版本只能把令牌放在网址参数里，先不要上报，告诉我，再加专用的接收方式，避免令牌出现在访问日志中。
   - OwnTracks 需要能自定义 `Authorization` 请求头；若只能填用户名密码，同样先告诉我。
5. **验收**：出门走一段后打开足迹，「今天」出现路线和停留点，宿舍附近只有光晕；同一批重发后点数不变。

## 3. 高德地图与地点识别

足迹的「今天」和旅程地图使用高德标准底图，可查看道路、建筑和地名。停留点的名称和类别来自高德逆地理编码。

| 项目 | 约定 |
| --- | --- |
| 高德能看到什么 | 打开地图时，高德能知道你在看哪一块区域。路线、停留点和步数在你的页面上绘制，不发给高德。 |
| 地点识别 | 新出现的停留点由服务器在后台查一次最近的地点（按约 50 米网格缓存，同一处不重复查），会把这个停留点的坐标发给高德。家和宿舍永远不查；你改过名的地点以你为准。没有 Key 时不查，名称来自本地地点表或显示「未命名地点」。 |
| 地图权限 | 高德在独立沙箱里绘图。工作台将显示所需的路线、停留点和模糊区域交给地图，保管登录会话，并通过 `/v1/life/amap-service` 代办 SDK 初始化。JS 安全密钥只在服务器使用。 |
| 没有 Key 时 | 地图换成同样配色的细网格，只画路线和图标，其他功能不受影响。 |
| 坐标 | 存储与上报一律 WGS-84；只在绘制和查询高德时换算成 GCJ-02。 |

**由所有者完成**：

1. 在高德开放平台（lbs.amap.com）控制台创建一个应用，添加两个 Key：
   - 「Web端（JS API）」：同时得到 Key 和安全密钥。可以把域名白名单设为 `localhost`、`127.0.0.1` 和 `stonehousedesk.cn`。
   - 「Web服务」：用于地点识别。
2. 本机模拟联调：写入 `backend/.env.local`（已被 Git 忽略），重启 `npm --prefix frontend run dev`：
   - `AMAP_JS_KEY=…`
   - `AMAP_JS_SECURITY_CODE=…`
   - `AMAP_REST_KEY=…`
3. 新加坡生产：把同样三个变量加进工作台容器的环境变量后重新发布。生产页面的内容安全策略已放行高德的脚本、瓦片与 Worker 域名（`*.amap.com`、`*.autonavi.com`）；首次上线后请在浏览器控制台确认没有被拦截的请求。

## 4. 订票邮件

| 项目 | 约定 |
| --- | --- |
| 看哪些邮件 | 只看已连接邮箱里最近 30 天、发件方属于订票域名的邮件：12306、主要航司、携程 / Trip.com、去哪儿、飞猪、同程、Booking.com、Agoda 等（[规则](../../../backend/src/modules/footprints/bookings.ts)）。其他邮件只记「已跳过」。 |
| 怎么读 | 正文经邮箱原有的只读路径获取，不改变未读状态；在本机用固定规则识别车次、航班、起止城市、出发时间、酒店入住与离店。不发送给任何模型。 |
| 结果 | 未来的行程在地球上显示为淡蓝色光点虚线「即将出发」；出行后与定位识别出的旅程合并，补全航班号与酒店。退票或取消邮件会把同一车次 / 航班标为已取消，不再点亮。 |
| 识别不了时 | 跳过，不猜。可以在足迹页「补录旅程」手动添加。 |

规则用的是常见模板的写法，尚未用真实邮件验收。收到第一封真实车票或机票邮件后，在足迹页核对一次；识别错了或没识别出来，把邮件的发件域名和格式特点告诉我来调整规则（不需要转发邮件正文）。

## 5. 本机验证

```sh
npm --prefix backend test -- test/footprints-ingest.test.ts test/footprints.test.ts test/footprints-map.test.ts
```

测试覆盖：Overland 与 OwnTracks 两种格式、重发去重、多余字段丢弃、错误坐标、越权令牌、公网 `404`、两晚在新城市自动成为旅程并生成首次点亮，以及车票 / 机票 / 酒店 / 退票邮件的识别与合并。
