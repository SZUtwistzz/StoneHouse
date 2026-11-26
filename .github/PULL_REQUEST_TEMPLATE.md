## 1. 目标与用户场景（Why & Outcome）

- **要解决的真实场景 / 问题**：
- **影响端范围**：[ ] Web (`1440×900`) · [ ] iPhone PWA (`400×844`) · [ ] Desktop Harness · [ ] `/v1` 后端契约 · [ ] 边缘/运维

## 2. 关键改动与契约/存储影响（Changes & Compatibility）

- **主要变更摘要**：
- **`/v1` 契约与 SQLite 影响**：（如无改动写「无」；如有改动请确认已运行 `npm --prefix backend run contracts` 且满足旧 $\rightarrow$ 新 $\rightarrow$ 旧读写兼容）

## 3. 实跑质量门禁回执（Verification Gates）

> 未实际运行的检查请勿勾选，严禁凭推测标记通过。

- [ ] 前端门禁：`npm --prefix frontend run typecheck && npm --prefix frontend run check:styles && npm --prefix frontend run check:copy && npm --prefix frontend test && npm --prefix frontend run build`
- [ ] 后端门禁：`npm --prefix backend run typecheck && npm --prefix backend test && npm --prefix backend run build`（含按需 `contracts` / `ai:eval`）
- [ ] 部署/边缘测试：对应 `node --test` / `python3 -B -m unittest`
- [ ] 文档与死链门禁：`node scripts/check-docs.mjs`

## 4. 证据等级与安全自检（Evidence & Safety）

- **本次验证达到的最高证据等级**：`单元/组件测试` / `本地集成测试` / `本机浏览器` / `真机 iPhone` / `线上真实回执`
- **仍待真机或生产核对的事项**：
- [ ] 确认未泄漏任何密钥、Token、Cookie 或真实邮件/私聊正文，且未向静态规范文档混入镜像摘要流水账
