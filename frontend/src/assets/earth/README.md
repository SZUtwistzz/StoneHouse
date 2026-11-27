# 地球贴图

`earth-blue-marble-2048.jpg` 是「路由与代理」地球仪的地表贴图。

- **原始来源**：NASA Visible Earth，Blue Marble Next Generation（地形与海底地形，2004 年 12 月）。NASA 影像属于公有领域。
- **本文件取自**：开源库 three-globe 的 npm 包附带的副本 `three-globe@2.41.12/example/img/earth-blue-marble.jpg`（经 cdn.jsdelivr.net 下载），因为 NASA 原站在开发环境里连不上。
- **处理**：用 macOS `sips` 从 4096×2048 缩到 2048×1024，JPEG 质量 62，约 350 KB。
- 只在打开 `/routes` 时随地球仪分包懒加载，不进首屏。
