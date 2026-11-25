# 订阅品牌图标素材

这个目录里的文件是各订阅服务的官方 App 图标或品牌图形，**只用来在 Stone House 订阅页上认出是哪个服务**（规范例外见 [design-system.md](../../../../docs/architecture/design-system.md) §1.1）。商标归各品牌所有。

## 入库规则

- 一个品牌一个文件，`key` 必须已在 [brands.ts](../../components/viz/brands.ts) 中注册，并在 [brands.css](../../components/viz/brands.css) 中有配色。两种文件：
  - `<key>.svg`：只有品牌图形（正方形 viewBox、透明背景），底板颜色由 `brands.css` 的 `--plate` 提供；
  - `<key>.webp` / `<key>.app.svg`：完整的 App 图标（自带底色），铺满圆角方块显示。
- 只从官方品牌资源页、维基共享资源，或已注明出处的开源项目（如 Calends）获取，并且每个文件都经过所有者确认。SVG 要清洗：去掉脚本、事件属性、`foreignObject`、外链、DOCTYPE/实体和编辑器元数据，处理后重新解析确认仍是合法 XML。SVG 单个 ≤ 12 KB、WebP 单个 ≤ 32 KB（`brands.test.js` 会检查）。
- 拿不到官方图标的品牌不入库，不手绘仿制；这些服务继续显示首字母色块。

## 来源记录

获取日期均为 2026-11-25。商标与品牌图形归各品牌所有，不随本仓库的任何开源许可授出。

### 来自 [imetn/calends](https://github.com/imetn/calends/tree/2e3a3b5b54fc982ac2c1bc9ce9c17465b89df759/app/public)（提交 `2e3a3b5`）

App 图标（`brands/*.webp`）的逐个原始出处见上游 [brands/SOURCE.txt](https://github.com/imetn/calends/blob/2e3a3b5b54fc982ac2c1bc9ce9c17465b89df759/app/public/brands/SOURCE.txt)：多数为 App Store 512px 图标或品牌官网图标，已由上游缩到 ≤256px 并去除元数据。AI 图形（`ai/*.svg`）来自 [lobe-icons](https://github.com/lobehub/lobe-icons)（MIT）。

| 文件 | 上游文件 | 上游出处 | 处理 |
| --- | --- | --- | --- |
| `115.webp` | `brands/115.webp` | App Store 官方图标 | 原样（改名） |
| `aliyun-drive.webp` | `brands/alipan.webp` | App Store 官方图标 | 原样（改名） |
| `apple-developer.webp` | `brands/appledev.webp` | App Store 官方图标 | 原样（改名） |
| `apple-music.webp` | `brands/applemusic.webp` | App Store 官方图标 | 原样（改名） |
| `baidu-netdisk.webp` | `brands/baidupan.webp` | App Store 官方图标 | 原样（改名） |
| `bilibili.webp` | `brands/bilibili.webp` | 品牌官网图标 | 原样（改名） |
| `claude.webp` | `brands/claude.webp` | App Store 官方图标 | 原样（改名） |
| `coze.webp` | `brands/coze.webp` | App Store 官方图标 | 原样（改名） |
| `dedao.webp` | `brands/dedao.webp` | App Store 官方图标 | 原样（改名） |
| `devin.webp` | `brands/devin.webp` | 品牌官网图标 | 原样（改名） |
| `doubao.webp` | `brands/doubao.webp` | App Store 官方图标 | 原样（改名） |
| `duolingo.webp` | `brands/duolingo.webp` | App Store 官方图标 | 原样（改名） |
| `icloud.webp` | `brands/icloud.webp` | 品牌官网图标 | 原样（改名） |
| `ideogram.webp` | `brands/ideogram.webp` | App Store 官方图标 | 原样（改名） |
| `iqiyi.webp` | `brands/iqiyi.webp` | App Store 官方图标 | 原样（改名） |
| `jd-plus.webp` | `brands/jd.webp` | 品牌官网图标 | 原样（改名） |
| `kimi.webp` | `brands/kimi.webp` | App Store 官方图标 | 原样（改名） |
| `kling.webp` | `brands/kling.webp` | App Store 官方图标 | 原样（改名） |
| `leigod.webp` | `brands/leigod.webp` | App Store 官方图标 | 原样（改名） |
| `mango-tv.webp` | `brands/mgtv.webp` | 品牌官网图标 | 原样（改名） |
| `mi-cloud.webp` | `brands/micloud.webp` | 品牌官网图标 | 原样（改名） |
| `microsoft-365.webp` | `brands/microsoft365.webp` | Wikimedia Commons | 原样（改名） |
| `mubu.webp` | `brands/mubu.webp` | App Store 官方图标 | 原样（改名） |
| `netease-music.webp` | `brands/netease.webp` | App Store 官方图标 | 原样（改名） |
| `netflix.webp` | `brands/netflix.webp` | App Store 官方图标 | 原样（改名） |
| `processon.webp` | `brands/processon.webp` | App Store 官方图标 | 原样（改名） |
| `qidian.webp` | `brands/qidian.webp` | 品牌官网图标 | 原样（改名） |
| `qq-music.webp` | `brands/qqmusic.webp` | App Store 官方图标 | 原样（改名） |
| `qq-vip.webp` | `brands/qqvip.webp` | App Store 官方图标 | 原样（改名） |
| `quark.webp` | `brands/quark.webp` | App Store 官方图标 | 原样（改名） |
| `qwen.webp` | `brands/qwen.webp` | App Store 官方图标 | 原样（改名） |
| `setapp.webp` | `brands/setapp.webp` | 品牌官网图标 | 原样（改名） |
| `shimo.webp` | `brands/shimo.webp` | App Store 官方图标 | 原样（改名） |
| `spotify.webp` | `brands/spotify.webp` | App Store 官方图标 | 原样（改名） |
| `suno.webp` | `brands/suno.webp` | App Store 官方图标 | 原样（改名） |
| `taobao.webp` | `brands/taobao.webp` | 品牌官网图标 | 原样（改名） |
| `tencent-comic.webp` | `brands/tencentcomic.webp` | 品牌官网图标 | 原样（改名） |
| `tencent-video.webp` | `brands/tencentvideo.webp` | 品牌官网图标 | 原样（改名） |
| `termius.webp` | `brands/termius.webp` | App Store 官方图标 | 原样（改名） |
| `weiyun.webp` | `brands/weiyun.webp` | App Store 官方图标 | 原样（改名） |
| `baidu-wenku.webp` | `brands/wenku.webp` | 品牌官网图标 | 原样（改名） |
| `weread.webp` | `brands/weread.webp` | App Store 官方图标 | 原样（改名） |
| `wps.webp` | `brands/wps.webp` | App Store 官方图标 | 原样（改名） |
| `yhd.webp` | `brands/yhd.webp` | App Store 官方图标 | 原样（改名） |
| `youku.webp` | `brands/youku.webp` | App Store 官方图标 | 原样（改名） |
| `youtube.webp` | `brands/youtube.webp` | App Store 官方图标 | 原样（改名） |
| `zhihu.webp` | `brands/zhihu.webp` | App Store 官方图标 | 原样（改名） |
| `zhipu.webp` | `brands/zhipu.webp` | App Store 官方图标 | 原样（改名） |
| `perplexity.svg` | `ai/perplexity.svg` | lobe-icons（MIT） | 原为单色，加品牌填充色；去掉 `width`/`height`/`style`/`title` |
| `cursor.svg` | `ai/cursor.svg` | lobe-icons（MIT） | 原为单色，加品牌填充色；去掉 `width`/`height`/`style`/`title` |
| `github-copilot.svg` | `ai/githubcopilot.svg` | lobe-icons（MIT） | 原为单色，加品牌填充色；去掉 `width`/`height`/`style`/`title` |
| `microsoft-copilot.svg` | `ai/copilot.svg` | lobe-icons（MIT） | 原为单色，加品牌填充色；去掉 `width`/`height`/`style`/`title` |
| `windsurf.svg` | `ai/windsurf.svg` | lobe-icons（MIT） | 原为单色，加品牌填充色；去掉 `width`/`height`/`style`/`title` |
| `trae.svg` | `ai/trae.svg` | lobe-icons（MIT） | 原为单色，加品牌填充色；去掉 `width`/`height`/`style`/`title` |
| `manus.svg` | `ai/manus.svg` | lobe-icons（MIT） | 原为单色，加品牌填充色；去掉 `width`/`height`/`style`/`title` |
| `runway.svg` | `ai/runway.svg` | lobe-icons（MIT） | 原为单色，加品牌填充色；去掉 `width`/`height`/`style`/`title` |
| `elevenlabs.svg` | `ai/elevenlabs.svg` | lobe-icons（MIT） | 原为单色，加品牌填充色；去掉 `width`/`height`/`style`/`title` |
| `lovable.svg` | `ai/lovable.svg` | lobe-icons（MIT） | 原为单色，加品牌填充色；去掉 `width`/`height`/`style`/`title` |
| `v0.svg` | `ai/v0.svg` | lobe-icons（MIT） | 原为单色，加品牌填充色；去掉 `width`/`height`/`style`/`title` |
| `replit.svg` | `ai/replit.svg` | lobe-icons（MIT） | 原为单色，加品牌填充色；去掉 `width`/`height`/`style`/`title` |

### 来自维基共享资源

| 文件 | 原始文件 | 处理 |
| --- | --- | --- |
| `chatgpt.svg` | [File:OpenAI logo 2025 (symbol).svg](https://commons.wikimedia.org/wiki/File:OpenAI_logo_2025_(symbol).svg) | 图形改为白色（配黑色底板），viewBox 补成正方形 |
| `gemini.svg` | [File:Google Gemini icon 2025.svg](https://commons.wikimedia.org/wiki/File:Google_Gemini_icon_2025.svg) | 原样 |
| `youtube-music.svg` | [File:Youtube Music icon.svg](https://commons.wikimedia.org/wiki/File:Youtube_Music_icon.svg) | 去掉 Illustrator 声明、实体与 metadata |
| `midjourney.svg` | [File:Midjourney Emblem.svg](https://commons.wikimedia.org/wiki/File:Midjourney_Emblem.svg) | 补 viewBox |
| `poe.svg` | [File:Poe by Quora icon.svg](https://commons.wikimedia.org/wiki/File:Poe_by_Quora_icon.svg) | viewBox 补成正方形 |
| `google-one.svg` | [File:Google One logo.svg](https://commons.wikimedia.org/wiki/File:Google_One_logo.svg) | viewBox 补成正方形 |
| `dropbox.svg` | [File:Dropbox Icon.svg](https://commons.wikimedia.org/wiki/File:Dropbox_Icon.svg) | viewBox 补成正方形 |
| `onedrive.svg` | [File:Microsoft OneDrive Icon (2025 - present).svg](https://commons.wikimedia.org/wiki/File:Microsoft_OneDrive_Icon_(2025_-_present).svg) | viewBox 补成正方形 |
| `apple-tv.app.svg` | [File:AppleTVLogo.svg](https://commons.wikimedia.org/wiki/File:AppleTVLogo.svg) | 原样（自带图标底色） |
| `prime-video.app.svg` | [File:Amazon Prime Video logo (2024).svg](https://commons.wikimedia.org/wiki/File:Amazon_Prime_Video_logo_(2024).svg) | 原样（自带图标底色） |
| `grok.app.svg` | [File:Grok-icon.svg](https://commons.wikimedia.org/wiki/File:Grok-icon.svg) | viewBox 补成正方形（自带图标底色） |
