# Stone House Demo Assets · 自动化质量、溯源与零隐私审计报告

- **生成时间**：`2026-12-08T05:38:17.307Z`
- **录制环境**：生产同构隔离沙箱（编译后 `backend/dist` + `frontend/dist` + 独立合成 SQLite + 真实 `DeepSeek V4.1 Flash (deepseek-flash)`）
- **画幅标准**：`1280x720 @ 2x DPR (sidebar collapsed)`
- **总体结论**：✅ **全部门禁通过（零隐私泄漏 · 全部素材达标 · 全链路真实执行可溯源）**

## 1. 视频与 GIF 硬指标校验（`ffprobe`）

| 编号 | 素材名 | 原耗时 → 成片耗时 | GIF（`gifski`） | MP4（H.264 `yuv420p` + `faststart`） | 状态 |
| --- | --- | --- | --- | --- | --- |
| 01 | `01-plan-and-multidomain-stream` | 30.82s → 17.37s | 960×540 @ 15fps · **1.24 MB** | 1280×720 @ 30fps · **0.62 MB** · faststart=true | ✅ PASS |
| 02 | `02-l0-l3-taint-governance` | 40.73s → 21.88s | 960×540 @ 15fps · **1.51 MB** | 1280×720 @ 30fps · **0.71 MB** · faststart=true | ✅ PASS |
| 03 | `03-memory-and-wasm-skills` | 18.31s → 14.06s | 960×540 @ 15fps · **1.06 MB** | 1280×720 @ 30fps · **0.55 MB** · faststart=true | ✅ PASS |
| 04 | `04-live-sse-reschedule-and-docked-agent` | 37.75s → 21.06s | 960×540 @ 15fps · **1.39 MB** | 1280×720 @ 30fps · **0.97 MB** · faststart=true | ✅ PASS |
| 05 | `05-workbench-7-domains-tour` | 18.63s → 18.53s | 960×540 @ 15fps · **1.19 MB** | 1280×720 @ 30fps · **0.49 MB** · faststart=true | ✅ PASS |
| Hero | `00-stonehouse-hero-demo.mp4` | 总长 103.23s | — | 1280×720 @ 30fps · **3.58 MB** · faststart=true | ✅ PASS |

## 2. 真实模型与工具执行可溯源校验（反摆拍证据）

| 编号 | 伴随 Trace 文件 | 真实 LLM 调用次数 | 总 Token | 真实成本 (CNY) | 助手轮次 | L1/L2 审计行 | 记忆文件数 | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 01 | `01-plan-and-multidomain-stream.trace.json` | 7 | 154,593 | ¥0.0418 | 1 | 0 | 2 | ✅ PASS |
| 02 | `02-l0-l3-taint-governance.trace.json` | 9 | 174,433 | ¥0.0250 | 3 | 1 | 2 | ✅ PASS |
| 03 | `03-memory-and-wasm-skills.trace.json` | 2 | 36,606 | ¥0.0058 | 1 | 0 | 2 | ✅ PASS |
| 04 | `04-live-sse-reschedule-and-docked-agent.trace.json` | 8 | 176,445 | ¥0.0285 | 1 | 0 | 2 | ✅ PASS |
| 05 | `05-workbench-7-domains-tour.trace.json` | 实机 API 巡检（5 域 200 OK） | — | ¥0.0000 | — | — | — | ✅ PASS |

## 3. 零隐私与零凭据泄漏扫描

- **扫描范围**：Showcase SQLite 全表（0 行）+ 4 份 `*.trace.json` + 4 份录制态完整浏览器 DOM 快照
- **扫描规则**：生产域名（`stonehousedesk.cn`）、真实 API Key（`sk-...`）、Bearer Token、私有加密卷路径（`/srv/stone-house-*`）、非合成域名邮箱、中国大陆 11 位手机号、真实会话 Cookie
- **命中次数**：**0**
