# 足迹离线底图

足迹页的夜景地图只从工作台自己的地址读取底图，不请求任何第三方瓦片服务。底图是一份 PMTiles 文件，按需截取常去区域，数据来自 OpenStreetMap（经 Protomaps 每日构建）。

| 项目 | 约定 |
| --- | --- |
| 文件 | `basemap.pmtiles`，放在 `TILES_DIR`；未设置时为数据库所在目录下的 `tiles/`（本机模拟联调即 `backend/data/integration/tiles/`）。 |
| 读取 | 登录后 `GET /v1/life/tiles` 列出已安装的底图，`GET /v1/life/tiles/basemap.pmtiles` 按字节范围读取。未登录返回 `401`。 |
| 没有底图时 | 地图照常画路线、停留点和光晕，背景换成细网格，不报错。 |
| 生成 | 由所有者在本机运行 `deploy/tiles/build-tiles.sh <输出目录> [范围] [最大缩放]`，默认范围是深圳与香港、最大缩放 15。脚本需要 `pmtiles` 命令行工具，只下载所选范围。 |

坐标全程为 WGS-84，与定位上报一致，不做 GCJ-02 转换。
