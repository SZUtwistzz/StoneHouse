# 从广州监测工作台并通知 iPhone

广州每分钟请求一次 `https://stonehousedesk.cn/v1/health`。证书、HTTP 200、JSON 响应类型和布尔值 `ok: true` 均符合才算成功。连续三次失败进入同一故障，首次成功关闭该故障。告警说明广州访问公网入口的结果，广州本身的网络故障也可能触发。广州停机期间没有观测或推送。每次网络请求最多等待八秒。

## 通知和数据

本人在 iOS 16.4 或更新版本上将 Stone House 添加到主屏幕，从该应用登录公网域名，在设置中主动开启设备通知。工作台的域名会话要求密码和 TOTP。Safari 的 Web Push 使用标准 VAPID 和 APNs，免 Apple Developer Program 会费。Apple 要求网页在收到推送后立即呈现用户可见的通知。[Apple 的 Web Push 指引](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers)

新加坡将本人授权设备的 Apple 端点及推送加密材料封装后写入既有 LUKS 邮箱卷内的 SQLite，最多 32 个有效订阅。广州每分钟通过既有 SSH 隧道拉取完整快照，使用单独令牌，设备清单、失效回报和助手投递队列限私有入口访问。新加坡保存令牌摘要。广州进程向外连接，设备订阅、令牌和 VAPID 私钥保存在广州现有主机 `/var/lib/stonehouse-monitor`。目录权限为 0700，运行账号为独立 UID 65532，文件权限为 0600；广州主机管理员仍有读取权限。

广州向 Apple 的 HTTPS 服务提交加密的 `{"type":"outage"}` 或 `{"type":"recovery"}`。通知服务接收设备端点、VAPID 身份、加密载荷及投递所需请求头。工作台的消息、邮件和账号资料不进入载荷。推送范围限本人设备。手机开启专注模式、关闭通知或离线都会影响实际显示时间。Apple 接受请求后，真机是否显示由本人核对。[Apple 的投递规则与状态码](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers)

## 安装到既有主机

iPhone 第一次登记时，用 Safari 打开域名，点「分享 → 添加到主屏幕」，从 Stone House 图标登录，打开「更多 → 设置 → 工作台状态通知」。先点「允许通知」并同意系统提示，再点「开启通知」。看到「已在此设备开启」后，广州通常会在下一次订阅同步时显示 `registered=true`。[iOS 主屏幕 Web Push 的系统要求](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)

从 Mac 项目根目录操作。新加坡先部署包含订阅接口的工作台，保留生产域名 TOTP、现有 LUKS 挂载和单工作台进程。广州应已有 Docker、Node 22.13 以上的 edge 镜像和工作中的 `stonehouse-tunnel`。Mac 需要项目现有的 SSH 密钥、已核对的主机密钥、免交互 sudo 以及 npm。安装器从锁文件在 Mac 临时目录安装纯 JavaScript 模块，再将代码传到广州。广州使用在用的 edge Node 镜像，新部署独立的 `stonehouse-monitor` Compose 服务。

```sh
deploy/monitor/install.sh
deploy/monitor/status.sh
```

安装器先在广州生成或复用身份，经两个 SSH 会话将公钥和令牌摘要传入新加坡。新加坡脚本核对实际 LUKS 设备后才写入 `/srv/stone-house-private/data/ops-push.json`。重复执行保留既有订阅、游标、私钥和未完成投递。若两端已有配置来自不同身份，安装会停在核对处。正常启用无需再重启新加坡工作台。广州服务随现有 Docker 启动，无需 Mac 保持在线。

`status.sh` 输出数字状态，`last_check` 和 `last_sync` 是 Unix 毫秒。安装器等待本次启动后的健康探测和带随机挑战的订阅同步成功。状态应显示最近的两个时间、`probeFresh=true`、`sync="fresh"`、`failures=0`、`outage=0`。手机授权前 `devices=0`，授权后通常在下一次同步增加一台；关闭后回落。通过公网匿名请求 `/v1/ops/push/config` 应得到 401，访问私有快照路径应得到 404。管理员通过 SSH 查看服务状态即可，无需打印快照或设备密钥。

## 中断、恢复和停用

广州每台设备按故障和恢复顺序投递，429、服务端错误、网络中断均保留待发项，遵守 Retry-After 并退避。探测与投递状态持久化在 SQLite。持续故障只生成一个故障事件，同一事件重试复用相同 Web Push Topic。Apple 的 Topic 能合并尚未交付的重试。当 Apple 已接收、广州尚未记录确认时断电，重试仍可能造成重复到机，无法以服务端计数证明手机恰好显示一次。[Web Push 消息替换语义](https://www.rfc-editor.org/rfc/rfc8030#section-5.4)

新加坡不可达时，广州保留上次有效快照。接受新快照后会删除已退订设备、取消对应未投递项。404、410 使本地立即清理订阅，再按登记 ID 向新加坡确认；旧订阅失效回执不能清除重新登记的设备。已移除的登记只保留随机 ID，以免旧快照将它恢复。订阅新增和删除跨区传播取决于 SSH 隧道和下次同步。若 `last_check` 正常增长而 `last_sync` 长时间停滞，应先在广州核对 `systemctl is-active stonehouse-tunnel` 和新加坡私有入口。新加坡恢复旧数据库后，广州以新请求的随机挑战核对快照是否刚刚生成。即使版本号回退或重复，也按当前完整清单更新；已撤销的登记 ID 会再次向新加坡注销。备份之后新增且在恢复中丢失的订阅，需要本人在设置重新登记。若未曾同步，状态为 `sync="never"`；上次成功快照已过期或本轮同步失败时为 `sync="stale"`。`registered=false` 表示尚无可用设备。

本人设备可在设置关闭通知；手机在 iOS 设置中撤销授权也会让设备退订。暂停整个广州监控时，从 Mac 使用下列命令，保留持久状态。重新执行安装脚本可恢复服务。

```sh
ssh -T stone-house-gz 'sudo -n bash -s' <<'GZ'
set -eu
release=$(readlink -f /opt/stonehouse-monitor/current)
docker compose --env-file "$release.env" -f "$release/compose.yaml" stop monitor
GZ
```

若广州身份或系统盘永久丢失，需要先核对权限，在新加坡明确替换已登记的监控身份，然后在各 iPhone 上重新订阅。该流程会更改推送身份，安装器不会自行替换。现有方案没有增购备份或第三个监测点。

## 本机隔离演练

在已安装后端开发依赖的 Mac 上运行。测试使用临时目录、虚构设备、公网地址替身及回环 HTTP 服务。无需生产停机、真实订阅或手机通知权限。

```sh
npm --prefix deploy/monitor ci --ignore-scripts --no-audit --no-fund
npm --prefix deploy/monitor test
node deploy/monitor/main.mjs drill --dry-run --offline
npm --prefix backend test -- test/ops-push.test.ts test/domain-access.test.ts
```

覆盖正常到故障的三次探测、持续故障归同一事件及重试复用 Topic、故障严格先于恢复送达、断开同步后的广州重启、迟到快照与取消授权、临时推送失败（429/503）与恢复、永久失效（404 与 410 自动撤销并阻止旧快照复活）、跨进程身份复用、Apple 载荷加密、HTTP 重定向与流式响应大小限制、后端 32 设备上限与 `/expired` 幂等鉴权，以及隔离合成演练门禁。

## 故障与恢复隔离演练（不中断正式工作台）

用于在不停止新加坡工作台、不改动线上状态库的前提下，以同一事件 ID 取得「一次故障 + 一次恢复」到机的完整三组时间戳（探测时间 / Apple HTTP 回执时间 / iPhone 锁屏实际显示时间）。

### 隔离边界与三级证据

- **零线上影响**：`deploy/monitor/drill.sh` 在广州以 `--rm --read-only` 一次性容器执行，挂载 `/var/lib/stonehouse-monitor:/data:ro`，演练状态完全位于内存 SQLite（`:memory:`）；正式 `stonehouse-monitor` 容器、`/var/lib/stonehouse-monitor/monitor.db` 与新加坡工作台保持在线且不写入任何状态。默认不向新加坡上报 404/410 撤销（除非显式传入 `--ack-expired`）。
- **明确授权门禁**：默认执行 `--dry-run`，仅在本地校验订阅合法性、VAPID JWT 与 `aes128gcm` 载荷加密，**绝不向 Apple 发包**。只有显式同时传入 `--live --confirm-live-push=AUTHORIZED` 才会向 Apple 发送真实推送；当登记设备多于 1 台时必须指定 `--device-id <UUID>`（或 `--all-devices`）。
- **区分三种证据**：
  1. `simulated-delivery`：`--dry-run` 干跑输出，仅证明链路编排与加密逻辑，不代表 Apple 接收或手机显示；
  2. `apple-accepted-awaiting-iphone-check`：`--live` 实发后由广州打印的 Apple HTTP 201、响应 `Date` 头、`apns-id` 及北京时间回执；
  3. **iPhone 真机锁屏实测**：本人在约定时间于真机锁屏/通知中心核对「Stone House 暂时无法访问」与「Stone House 已恢复访问」各自的实际显示时间。

### 约定时间后的真机演练步骤

仅在本人确认演练时间窗口、且 iPhone 已关闭会静音通知的专注模式后执行：

1. **升级广州监控发布版（如尚未包含 `drill.mjs`）并核对基线**：
   ```sh
   deploy/monitor/install.sh
   deploy/monitor/status.sh
   ```
   确认 `probeFresh=true`、`sync="fresh"`、`failures=0`、`outage=0`、`devices>=1`。
2. **只读列出登记设备 UUID 并做一次零推送干跑**（不向 Apple 发包，不打印端点或密钥）：
   ```sh
   deploy/monitor/drill.sh --list-devices
   deploy/monitor/drill.sh --dry-run --device-id <本人设备UUID>
   ```
   核对输出中 `checks` 全部为 `true`、`productionStateUntouched: true`。
3. **在约定时间执行成对「故障 + 恢复」实机演练**：
   ```sh
   deploy/monitor/drill.sh --live --confirm-live-push=AUTHORIZED \
     --device-id <本人设备UUID> --recovery-delay-ms 65000
   ```
   - 演练在内存状态机内依次注入 `baseline(ok) → failure×3(打开事件并立即发 outage) → sustained failure(验证同一事件不重复发包) → 等待 65 秒 → recovery(关闭同一事件并发 recovery)`。
   - 终端会输出脱敏 JSON，包含同一 `incident`、成对 `topic`（`outage-<incident>` / `recovery-<incident>`）、每次探测北京时间 `probeAtBeijing`、Apple 请求与回执时间 `appleSentAtBeijing` / `appleReceivedAtBeijing`、`appleHttpStatus`、`appleDateHeader` 与 `apnsId`。
   - 同步在 iPhone 锁屏/通知中心记录两条通知的标题与显示时间，并检查系统通知顺序为先「Stone House 暂时无法访问」、后「Stone House 已恢复访问」。
4. **演练后复核线上监控未受影响**：
   ```sh
   deploy/monitor/status.sh
   ```
   确认正式监控仍为 `failures=0`、`outage=0`、`pending=0`、`probeFresh=true`。

### 三组时间戳记录模板（自然故障或合成演练通用）

| 事件类型与通知标题 | 触发方式与事件 ID | 广州探测时间（北京时间） | Apple HTTP 状态与回执时间（北京时间） | iPhone 锁屏显示时间（北京时间） |
| --- | --- | --- | --- | --- |
| 故障 · `Stone House 暂时无法访问` | 合成演练 / 自然故障 · `<incident>` | `probeAtBeijing` | `HTTP 201` · `appleReceivedAtBeijing`（`Date` / `apns-id`） | 本人真机实测填写 |
| 恢复 · `Stone House 已恢复访问` | 同上同一 `<incident>` | `probeAtBeijing` | `HTTP 201` · `appleReceivedAtBeijing`（`Date` / `apns-id`） | 本人真机实测填写 |

> 说明：正常生产运行（`main.mjs run`）现在也会在自然故障打开、恢复及每次 Apple 投递时输出相同格式的脱敏单行 JSON 日志（不含端点、密钥或令牌），若通过自然故障验收可直接从广州容器日志提取同一事件的探测与 Apple 回执时间。

### 回退步骤

- **演练本身无需数据回退**：`drill.sh` 使用 `--rm` 容器和 `/data:ro` 只读挂载，退出后广州 `/var/lib/stonehouse-monitor/monitor.db`、正式容器与新加坡工作台均无任何状态残留。
- **如需回退广州监控代码到上一发布版**：`install.sh` 保留 `/opt/stonehouse-monitor/releases/` 下的不可变历史发布目录，可执行：
  ```sh
  ssh -T stone-house-gz 'sudo -n bash -s' <<'GZ'
  set -euo pipefail
  ls -lt /opt/stonehouse-monitor/releases
  # 将 <PREV_RELEASE> 替换为上一发布版哈希后执行：
  # prev=/opt/stonehouse-monitor/releases/<PREV_RELEASE>
  # docker compose --env-file "$prev.env" -f "$prev/compose.yaml" up -d --pull never monitor
  # ln -sfn "$prev" /opt/stonehouse-monitor/current
  GZ
  deploy/monitor/status.sh
  ```

## iPhone 上的助手交付通知

从 iPhone 主屏幕打开 Stone House，在「设置 → 通知 → 助手交付通知」点「开启通知」。这台设备可分别开关助手通知与工作台故障通知，两项授权共用一个 Apple 订阅。新授权从下一次交付生效。锁屏文案只提示成果、修订、建议或待确认事项，正文与附件在登录后的原待办中查看。

新加坡与任务交付一起记录通知和当时已授权的设备。广州经私有隧道领取短期投递租约，对 Apple 使用每次交付固定的 Web Push Topic，手机通知也使用固定标签。广州先在本地记录 Apple 接受回执，再向新加坡确认。隧道中断后，广州用原回执续办。临时错误按退避时间重试，Apple 返回 404 或 410 后停用对应助手订阅。工作台故障监测独立运行。若广州在 Apple 接受与本机落盘之间断电，Apple 可能再次收到同一 Topic。

启用免打扰和早报时，先升级广州中继，再升级新加坡工作台。新版中继领取时声明 `protocol: 2`，旧版工作台也可向它交付原待办。新加坡先升级或广州回退时，旧中继继续心跳。开启免打扰的普通通知会等中继升级，夜间紧急提醒也只发给新版中继。主人关闭免打扰后，旧中继可继续领取尚未汇总的原待办。早报与打开 HouseBot 的通知由新版中继投递。

夜间紧急提醒每次领取前重新核对原件。最迟发送时间取本次租约的 90 秒、主人预览的有效期及该变更的截止或上课时刻中的最早值。持续故障以最近一次有效采样后的 20 分钟为证据期限。广州在写入推送前再次核对发送时间，对 Apple 使用 `TTL: 0`，离线设备不会缓存这次穿透提醒。

真机验收使用一条实际完成的委托。记下锁屏出现通知的时间，点通知并在需要时完成密码与验证码登录，核对原待办标题、成果版本与附件。在本机「助手交付通知」中可分别查看 Apple 最近接受推送的时间和本机从通知打开原待办的时间。工作台按同一个逐设备交付 ID 关联两项回执。离线测试产生的模拟回执只用于本机回归，锁屏展示时间由本人核对。
