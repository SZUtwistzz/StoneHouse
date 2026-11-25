---
name: stonehouse-ops-release
description: Stone House 四运行环境隔离、新加坡双 LUKS2 加密卷、广州 SSH 隧道、安全打包发布与 Homelab 运维手册。执行服务器巡检、修改 deploy/ 脚本、构建发布镜像或排查线上告警时必须先加载本技能。
---

# Stone House 跨机运维与安全发布手册

执行任何远程连接、镜像构建或 `deploy/` 改动前必读，完整步骤见 [docs/ops/server-ops.md](../../../docs/ops/server-ops.md) 与唯一活台账 [docs/ops/production-status.md](../../../docs/ops/production-status.md)。

## 1. 四运行环境严格区分（每次操作必标环境）

| 环境 | 访问入口 | 存储与密钥边界 | 操作准则 |
| --- | --- | --- | --- |
| **本机模拟联调** | `127.0.0.1:5173` | `backend/data/integration/workbench.db`（模拟时钟 `13:40`） | 日常开发与回归，不触碰真实账号 |
| **Mac 个人邮箱** | `127.0.0.1:5174` | 独立本地 SQLite + macOS Keychain | 本机真实邮箱只读核验 |
| **新加坡主生产** | 公网 `https://stonehousedesk.cn`<br>私有隧道 `localhost:5175` | 双 LUKS2 卷：`/srv/stone-house-private` + `/srv/stone-house-chat`；同机 Calends `127.0.0.1:8787` | 严禁将 `5175` / `8787` 绑至 `0.0.0.0`；机器上报与私有管理公网必返 `404` |
| **广州边缘节点** | SSH `stone-house-gz` | NapCat、`wechat-agent`、Web Push 独立监控 | 无公网业务端口，仅通过 SSH 隧道回连新加坡 |

## 2. 零密钥泄漏与安全巡检红线

- **严禁调试展开**：对 `deploy/open-workbench.sh`、`deploy/unlock-volume.sh`、`deploy/import-*.sh`、`deploy/edge-*.sh` 等涉及密钥的脚本，**绝对禁止使用 `sh -x` 或 `bash -x`**。
- **零凭据输出**：严禁在终端回显、日志、测试或文档中打印 Keychain 密码、LUKS 密钥、TOTP 密钥、`CREDENTIALS_KEY`、OAuth/API Token、Cookie 或真实私聊/邮件正文。
- **生产数据库只读巡检**：线上盘点连接状态一律使用 SQLite `mode=ro` 只读统计计数与时间戳，未经所有者明确许可严禁在线上重启第三方会话、触发付费读取或手工改动生产库。

## 3. 标准安全发布与回滚流程

1. **禁止手工覆写线上容器或数据库文件**。
2. **必须走发布管理器**：新加坡工作台发布统一经 `SHA256SUMS` 清单校验与 `deploy/workbench-release.py`（自动在加密卷隔离副本上执行 **旧版 $\rightarrow$ 新版 $\rightarrow$ 旧版** SQLite 读写兼容校验后再切换容器）；广州边缘接收器统一经 `deploy/edge/receiver-release.py` 与 `select-receiver.sh` 切换。
3. **部署与采集脚本回归检查**：
   ```bash
   node --test deploy/homelab-agent/collector.test.mjs deploy/bills-agent/watch-bills.test.mjs deploy/monitor/monitor.test.mjs
   python3 -B -m unittest discover -s deploy -p 'test_szu_changke_*.py'
   python3 -B deploy/test_workbench_release.py
   python3 -B -m unittest deploy/edge/test_receiver_release.py
   ```
4. **台账归口更新**：生产镜像切换完成后，仅增量更新 [docs/ops/production-status.md](../../../docs/ops/production-status.md) 当前状态，并将镜像摘要与实测回执追加至 [CHANGELOG.md](../../../CHANGELOG.md)，不再往 `AGENTS.md` 或 `README.md` 塞流水账。
