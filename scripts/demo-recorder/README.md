# Stone House · 生产同构 Demo 自动化录制管线

面向 Agent 开发实习展示的一键可复现视觉资产采集与审计管线：直接运行编译后的生产产物（`backend/dist` + `frontend/dist`）+ 独立脱敏合成 SQLite + 真实 LLM（DeepSeek V4.1 Flash），全程与线上生产库（`/srv/stone-house-private`、`/srv/stone-house-chat`）及本机模拟库物理隔离。

## 一键重跑步骤

```bash
# 1. 构建前后端生产产物（如尚未构建）
npm --prefix backend run build && npm --prefix frontend run build

# 2. 安装录制器独立依赖（使用本机 Google Chrome，无需下载额外浏览器；需要 ffmpeg + gifski）
npm --prefix scripts/demo-recorder ci || npm --prefix scripts/demo-recorder install

# 3. 录制全部 4 段微演示（GIF + MP4 + Poster + 原始 trace.json）并拼接 Hero MP4
node scripts/demo-recorder/record-all.mjs

# 4. 仅重录单段（例如只重录 03，并自动重拼 Hero MP4）
node scripts/demo-recorder/record-all.mjs --only 03

# 5. 运行自动化硬指标、真实执行溯源与零隐私泄漏审计
node scripts/demo-recorder/audit-assets.mjs
```

## 产物目录

默认输出到 [`docs/assets/demo/`](../../docs/assets/demo/)：
- `00-stonehouse-hero-demo.mp4`：四章节连贯版主线 Hero Demo（1280×720 @ 30fps，H.264 `yuv420p` + `faststart`）
- `01..04-*.gif` / `.mp4` / `-poster.png` / `.trace.json`：4 段单论点微演示双轨成片与同次真实执行轨迹
- [`AUDIT_REPORT.md`](../../docs/assets/demo/AUDIT_REPORT.md)：自动化 `ffprobe`、Token/成本溯源与零隐私扫描报告
- [`README_EMBED.md`](../../docs/assets/demo/README_EMBED.md)：GitHub README 与 `/projects` 作品集页可直接粘贴的嵌入代码
