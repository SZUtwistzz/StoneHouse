# 深大畅课 · 接通长期只读采集

在 Stone House 项目根目录执行本任务。先读 `AGENTS.md` 和 `docs/project-context.md` 的最新来源记录，用 `contracts/openapi.json` 核对涉及的路由。下述基线核对至 2026-11-21（北京时间）。

新加坡临时浏览器此前经本人扫码读到 9 门课、24 条作业，7 项待交截止与学生首页一致。22:15 核对发现运行容器 `STONE_SZU_ENABLED` 未启用，工作台没有长期账号配置。请把正常入口到跨天续期走通。

## 工作入口

从私有工作台 `/campus` 查看 `GET /v1/campus/changke` 与 `/v1/campus/changke/courses`。读 `docs/szu-changke.md`、`deploy/enable-changke.sh`、`deploy/compose.changke.yaml`、`backend/src/modules/campus/changke.ts`。

## 执行与验收

1. 核查现有发布配置并在隔离环境验证启用和回退。11 月 20 日交接约定在广州 QQ 部署后由本人另行确认生产启用。QQ 已上线，先核对是否已有这项确认，若尚缺则交付可执行方案供本人确认。沿用新加坡加密卷、已核定的首次允许时间及至少 180 分钟的读取间隔。复用获准的校方学生页面、北京时间和 `/campus` 本人认证流程。遇校方二次验证，由本人在原入口完成。
2. 第一轮用本人当期原网页逐课对照数量、零作业课程、日期精度和待交截止。历史 9/24/7 仅供参照。比对下一次允许的后台读取及跨天后的成功时间，记录真实续期或需要本人验证的状态。
3. 用脱敏用例将截止改到 13:50，验证更新后排在 14:00 课程前，搜索和详情同值。单课失败要保留缓存和覆盖范围，个人提醒与已处理不改变平台提交状态，课表仍有独立的导入时间。

## 交付

交付运行配置状态、首次后台同步和跨天记录的时间及覆盖数。若首次成功而跨天尚未发生，两项分别签收。

定向复验用 `npm --prefix backend test -- test/campus.test.ts test/changke-cloud.test.ts test/changke-socket.test.ts`。如修改前端，在 `frontend/` 运行 `npm run typecheck`、`npm test`、`npm run build`。

把实际环境、操作与脱敏回执记入本来源交接记录。跨端结果分别写明桌面、浏览器模拟和 iPhone 真机。首次真实授权前核对当期平台条款、账号权限、存储地区及适用条件，新增权限或服务商由所有者确认。

[校方场景、权限与历史实测](../../szu-changke.md)
