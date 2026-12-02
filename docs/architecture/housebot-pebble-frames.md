# HouseBot 小石逐帧动画

小石的原画是 `frontend/art/pebble/` 下三张 1254×1254 的透明图：`idle.webp`（待机）、`hold.webp`（捧着成品），以及 `reveal.webp`。`reveal.webp` 是双手举起的伸懒腰第 3 帧，已按肚子对齐到待机图；手臂后面那块身体取自这张图，所以拎起来或摆手臂时，露出来的是有描边和颗粒的真实身体，不是平涂色块。[build-pebble-rig.mjs](../../frontend/scripts/build-pebble-rig.mjs) 按 [pebble-rig.json](../../frontend/scripts/pebble-rig.json) 把它们拆成图层，[Pebble2D.tsx](../../frontend/src/live/housebot/Pebble2D.tsx) 在 canvas 上驱动。

- **木偶动画**：待机、看指针、眨眼和表情、被拎起来摆动、坐在输入框上晃腿、翻背包，以及捧着成品（直到本人打开对应成品）。手臂转动不超过约 16°、腿不超过约 5°，超过后肩膀和腿根的切口会露出来。每层边缘向外多带 2 个源像素，相邻两层在交界处互相垫底，不留缝隙。
- **手绘逐帧**：下面五个动作。页面只负责走动时的水平位移、跳起的高度，以及烟、星星和 Z 字。捧着成品或被拎起来时，一律用木偶动画。

## 动作

| 清单键 | 什么时候播放 | 当前帧数 | 循环 |
| --- | --- | --- | --- |
| `walk` | 在地块上来回走几步 | 4 | 是 |
| `yawn` | 每天第一次打开时打哈欠 | 5 | 否 |
| `stretch` | 空闲久了伸懒腰 | 5 | 否 |
| `doze` | 深夜打瞌睡 | 3 | 是 |
| `celebrate` | 委托完成时庆祝跳 | 5 | 否 |

每帧停留多久写在 `pebble-rig.json` 的 `frames.<动作>.durations` 里，单位毫秒。`celebrate` 的 `airborne` 标明哪几帧在空中，页面在这几帧上画一段跳起再落下的弧线；帧图里只画姿势（起跳绷脚、空中收脚），不要再画上升的高度。

## 画面规格

- 每帧与 `idle.webp` 同为 1254×1254，透明底，角色大小一致；脚底与待机图在同一条水平线上，身体中线在同一竖线上。走路原地踏步，朝左走时页面自动镜像。
- 像素风格与原画一致：同一套配色、同样的深棕描边，不带阴影、地面和特效。
- 脸屏照原画画出，含眼睛和嘴；播放逐帧时页面不再叠画表情。
- 文件名为 `<动作>-<序号>.png`，序号从 1 开始，按序号播放。

个别帧需要微调位置时，在 `pebble-rig.json` 的 `shift` 里按帧写 `[x, y]` 源像素偏移。目前有两条：`stretch-3` 下移 24 px，让脚落回地面；`celebrate-1` 左移 4 px，对齐身体中线。`celebrate-2`（绷脚比待机低 29 px）和 `celebrate-3`（收脚比待机高 17 px）保持原画位置。

## 生成

```bash
node frontend/scripts/build-pebble-rig.mjs --frames <帧图目录> --preview
```

- `--frames` 读取目录里的帧图，套用 `shift`，按拆层框裁切缩放，每个动作拼成一条 `public/housebot/frames/<动作>.webp`，并写出 `manifest.json`：帧数、每帧时长、是否循环、每帧头部和身体相对待机的偏移。这两组偏移用来让屋顶换色、小芽发夹和星星徽章跟着帧动。
- 不带 `--frames` 时只重建图层：`public/housebot/rig/atlas.webp`、两张静态图 `pebble-idle.webp` / `pebble-hold.webp`，以及 `src/live/housebot/pebbleRig.generated.ts`。
- `--preview` 在系统临时目录写两张检查图：各图层的拆分效果，以及每个像素归属哪一层；洋红色表示没有归属任何一层。

逐帧原画本身不进仓库，只提交生成后的精灵条。更换待机或捧成品原画时，先替换 `frontend/art/pebble/` 下的图，再按新图调整 `pebble-rig.json` 里的多边形、枢轴和取色点。
