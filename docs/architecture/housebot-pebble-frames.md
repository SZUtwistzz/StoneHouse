# HouseBot 小石逐帧动画

小石默认由分层木偶动画驱动（[build-pebble-rig.mjs](../../frontend/scripts/build-pebble-rig.mjs) 把原画拆层，[Pebble2D.tsx](../../frontend/src/live/housebot/Pebble2D.tsx) 在 canvas 上驱动）。下面五个动作可以换成手绘逐帧动画：放好文件并登记到清单后，页面自动用逐帧版本，其余动作仍走木偶动画。

## 动作

| 清单键 | 什么时候播放 | 建议帧数 | 循环 |
| --- | --- | --- | --- |
| `walk` | 在地块上来回走几步 | 4–6 | 是 |
| `yawn` | 每天第一次打开时打哈欠 | 4–6 | 否 |
| `stretch` | 空闲久了伸懒腰 | 4–6 | 否 |
| `doze` | 深夜打瞌睡 | 2–4 | 是 |
| `celebrate` | 委托完成时庆祝跳 | 4–6 | 否 |

## 画面规格

- 每一帧的画布与拆层所用的待机原画**同尺寸**，角色**大小和位置一致**：脚底在同一条水平线上，身体中线在同一竖线上。走路时原地踏步即可，左右移动由页面负责；朝左走时页面会自动镜像。
- 透明底 PNG，不带阴影和地面，像素风格与原画一致（同一套配色、同样的深棕描边）。
- 脸屏照原画画出（含眼睛），播放逐帧动画时页面不再叠画表情。
- 同一个动作的所有帧横向拼成一条精灵条：宽 = 单帧宽 × 帧数，高 = 单帧高，帧与帧之间不留空。

## 放置与登记

1. 把精灵条放到 `frontend/public/housebot/frames/`，文件名用清单键，例如 `walk.png`。
2. 在同目录的 `manifest.json` 里登记：

```json
{
  "actions": {
    "walk": { "src": "walk.png", "frames": 6, "fps": 10, "loop": true },
    "celebrate": { "src": "celebrate.png", "frames": 5, "fps": 12, "loop": false }
  }
}
```

`fps` 省略时为 10，`loop` 省略时为 `true`。没有登记的动作继续用木偶动画。

## 更换拆层原画

更换待机原画（例如换成更高清的版本）时：把新图放进 `frontend/public/housebot/`，在 [pebble-rig.json](../../frontend/scripts/pebble-rig.json) 中改 `sources` 和 `size`，按新图调整各层多边形、枢轴和取色点，再运行：

```bash
node frontend/scripts/build-pebble-rig.mjs --preview
```

脚本输出 `public/housebot/rig/atlas.png` 和 `src/live/housebot/pebbleRig.generated.ts`，`--preview` 额外在系统临时目录写一张各层预览图，用来检查拆分是否干净。逐帧动画的画布尺寸要与新的待机原画一致。
