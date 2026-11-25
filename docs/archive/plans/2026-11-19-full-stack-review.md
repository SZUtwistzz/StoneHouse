# Stone House 全栈审查与整改计划

## 2026-11-20 接手续记

前后端 V1 已完成，正常入口使用同源 `/v1`、SQLite 和 SSE，当前工作集中在各 App API 与个人数据接入。下表把 11 月 19 日发现的 14 项问题对应到今天可执行的回归，保留原评审日期、复现记录与当时的签收条件。各来源在本机、广州和新加坡的实际验收另行记录。[项目现状](../../project-context.md) · [当前接口契约](../../../contracts/README.md)

| 原编号 | 当前实现及可复验范围 |
| --- | --- |
| 01 | Vite 挂载 Fastify。`npm --prefix frontend run test:integration` 加载生产前端，在共享同一 SQLite 的两个服务实例上使用两个独立 jsdom 会话，经过 SSE 检查 13:50 作业移到 14:00 课程前，并检查 24 个主要路由。校园组件另核对搜索、详情与个人提醒。桌面浏览器和 iPhone 真机另验。[集成入口](../../../backend/scripts/check-workbench.mjs) · [校园联调](../../../frontend/src/test/campus-live.test.jsx) |
| 02、04 | 发送、草稿、核对与重试已接工作台 API。后端回归模拟回执丢失、首次核对暂不可用、后台再次核对，以及 A 的迟到回执保留 B。两个登录会话的组件联调核对渠道权限与模拟投递次数。真实服务商的本人收发须到原会话核对。[后端发送回归](../../../backend/test/messaging.test.ts) · [前端 SQLite 联调](../../../frontend/src/test/Messaging.sqlite.test.jsx) |
| 03、14 | 正常工作台按 URL 中的记录 ID 读详情。缺失作业和邮件的回归检查无写入，作品的服务器链接已有 `/portfolio/:id` 路由。订阅、告警分别有提醒版本和切换事件的测试。[校园联调](../../../frontend/src/test/campus-live.test.jsx) · [邮件失效链接](../../../frontend/src/live/Workbench.test.tsx) · [作品详情](../../../frontend/src/live/Collections.test.jsx) · [订阅与告警](../../../frontend/src/test/live-life-homelab.test.jsx) |
| 05、09 | 同一指纹两轮告警中的旧恢复、跨 500 条 SSE 分页和两个服务实例读写同一数据库时的事件顺序均有专项回归。网络 SSE 用例需要能监听本机端口的环境。[告警回归](../../../backend/test/homelab.test.ts) · [事件流回归](../../../backend/test/messaging.test.ts) |
| 06、07、08 | 空账号可设学期、预览和确认导入。测试覆盖离散日期与教室、再次导入零新增，以及畅课整体失效后课程缓存和恢复。深大个人课表快照已有新加坡导入记录，畅课持续同步仍用模拟来源。[导入与来源回归](../../../backend/test/campus.test.ts) · [深大课表](../../../backend/test/szu-timetable.test.ts) · [畅课真实来源核验](../../szu-changke.md) |
| 10、11 | 上报令牌仅首发返回明文，同键重放只给原 ID 与权限。测试另覆盖旧库迁移和幂等缓存过期后的重试。生产 owner 命令已编译为 `dist/cli/create-owner.js`，独立镜像包含 `dist`。从新镜像空卷到实际登录的结果需按具体部署记录。[令牌回归](../../../backend/test/homelab.test.ts) · [迁移回归](../../../backend/test/platform.test.ts) · [建号入口](../../../backend/src/cli/create-owner.ts) · [镜像](../../../backend/Dockerfile) |
| 12、13 | 模型给出的引用均无对应原消息时返回 `unavailable`，保留可编辑草稿。新建停用订阅会排除在月度合计和今日提醒之外。这两项都有针对原问题的集成回归。[AI 引用](../../../backend/test/ai.test.ts) · [订阅](../../../backend/test/life-ledger.test.ts) |

## 2026-11-19 原始评审

**评审日期**　2026-11-19  
**签收意见**　可以继续用虚构数据联调。暂缓签收「同一账号跨设备使用」和「真实账号发送」。

在 13:40 把作业截止改成 13:50，后端首页会正确地把作业排到 14:00 的课程之前。同样的操作在桌面页面上只改变本地数据，另一个独立客户端仍把课程排在第一位。更严重的是，断网时会话页面仍会清掉草稿并显示「平台已确认，消息已发送」。

**目标**　使页面上的截止、回执、提醒和告警与它们的原记录一致。  
**现有架构**　React 19、React Router、Vite 前端使用 AppStore 和浏览器存储。Fastify 5、Zod、SQLite、后台任务与 SSE 组成独立后端。后端可以导出与运行时一致的 OpenAPI 契约，当前 UI 没有消费这份契约。  
**评审依据**　项目根目录的 `AGENTS.md`、`Stone-House-UI/HANDOFF.md`、`Stone-House-UI/Stone-House-Design-Plan.md`、`contracts/README.md` 和 11 月 19 日前端验收报告。下文路径从项目根目录起算。P0 阻断核心路径签收，P1 会产生错误业务事实、损害数据或阻断首次使用，P2 影响局部路径。

## P0 · 核心路径

| 编号 | 复验与用户影响 | 代码定位 |
| --- | --- | --- |
| 01 两端的「今天」使用不同的数据 | 在两个独立的 DOM 环境加载生产前端包。桌面通过改期按钮操作后，首页首项变为 13:50 的数据库实验三，手机环境仍显示 14:00 的计算机网络。两边的业务请求记录均为零。另用临时 SQLite 通过后端改期，`GET /v1/today` 的首项正确变化。前端现有双端排序用例检查的是同一份状态渲染出的两块 DOM。 | `frontend/src/store/AppStore.tsx:296`、`:450`；`frontend/src/test/acceptance.test.tsx:149`；`frontend/vite.config.ts:6` |
| 02 消息有虚假回执 | 在阻断网络的生产前端包里打开「设计评审」，发送预置草稿。业务请求为零，气泡却变为 `sent`，并提示「平台已确认」。默认路径在 280 ms 定时器结束后设置成功并按版本清空草稿，重试路径也用定时器判定成功。用户可能因此漏发重要回复。 | `frontend/src/store/AppStore.tsx:752`、`:761`、`:866` |
| 03 失效详情链接可改错对象 | 打开 `/assignments/review-deleted`，标题显示「数据库实验三」。勾选「已处理」后，实际发生变化的是 `asg-db-lab3`。路由查找失败会取第一条，写操作使用回退对象的 ID。订阅提醒、邮件转待办和告警详情也有类似回退，需分别测试各自操作。 | `frontend/src/pages/CampusPages.tsx:679`、`:818`；`frontend/src/pages/LifeAssetsPages.tsx:1163`；`frontend/src/pages/EmailPages.tsx:203`；`frontend/src/pages/HomelabPages.tsx:713` |

## P1 · 数据、恢复与首次使用

| 编号 | 证据与后果 | 代码定位 |
| --- | --- | --- |
| 04 自动核对只执行一次 | 模拟平台已收到消息、回执丢失，第一次查询暂时不可用。推进队列 24 小时后，查询次数为 1，核对任务为 `done`，消息仍待确认。随后手动核对立即得到 `sent`。当前任务执行期间尝试以相同去重键排入下一次查询，队列忽略了这次入队。 | `backend/src/modules/messaging/service.ts:466`、`:490`；`backend/src/platform/jobs.ts:72`、`:116` |
| 05 旧恢复通知关闭了新告警 | 从通用上报 API 依次输入同一指纹的 12:00 触发、12:05 恢复、13:00 再次触发，然后重放 12:05 的恢复。新事件变为已恢复，时间线显示「12:05 已恢复 → 13:00 首次触发」。待处理列表因而漏掉仍在发生的故障。 | `backend/src/modules/homelab/service.ts:352`、`:378` |
| 06 新账号无法导入自己的第一份课表 | 在仅有 owner 行的空业务库里，合法 ICS 预览和课表读取都返回 404「学期不存在或无权访问」。导入必须先找到学期，生产初始化只建 owner，项目中创建学期的逻辑只在演示种子中。前端 17 页读取固定快照，生产包也没有文件选择控件。 | `backend/src/modules/campus/import.ts:175`；`backend/src/modules/campus/courses.ts:48`；`backend/scripts/create-owner.ts:46`；`frontend/src/pages/CampusPages.tsx:997` |
| 07 课表导入制造上课日期并覆盖教室 | 一份 ICS 只有 11 月 2 日 A 教室、11 月 16 日 B 教室两场同名同时间课程。预览无警告，将其合并为第 10–12 周。确认后查询这三个周一，11 月 2、9、16 日的课表全显示 A 教室。中间一周凭空多出一节，最后一周教室错误。 | `backend/src/modules/campus/ics.ts:175`；`backend/src/modules/campus/import.ts:111` |
| 08 畅课整体失效，旧截止仍标为实时 | 令模拟畅课账号授权过期并执行正常同步，连接返回 `needs_reauth`。六条作业中五条仍标为 `freshness: live`，只有此前单门同步失败的一条标为缓存。全局拉取失败没有更新各课程状态，作业只读课程状态来判定数据新鲜度。 | `backend/src/modules/campus/sync.ts:70`；`backend/src/modules/campus/assignments.ts:125` |
| 09 SSE 断线超过 500 条会漏事件 | 断线期间写入 501 条事件，用真实 stream 路由处理函数和内存响应接收器恢复连接，然后写入第 502 条。接收序列末尾是 499、500、502，第 501 条没有发送。后续游标已越过它，客户端可能持续显示旧截止或旧回执。 | `backend/src/modules/system/routes.ts:61`；`backend/src/platform/events.ts:38` |
| 10 一次性上报令牌明文进入通用响应缓存 | 静态审查：创建接口给令牌主表保存哈希，但会返回完整令牌。该路由使用默认幂等中间件，而中间件将整个成功响应写入 SQLite，重放时原样返回。额外的明文副本违反接口「只返回一次」的约定。修复需同时保留同一动作不会创建第二把令牌的性质。 | `backend/src/modules/ingest/routes.ts:55`；`backend/src/platform/http.ts:205`、`:221` |
| 11 生产镜像缺少首次建号工具 | 静态审查：README 让操作者在新环境运行 `npm run owner:create`。该命令依赖 `tsx` 和 `scripts/create-owner.ts`；镜像会裁掉开发依赖，最终阶段只复制生产依赖、编译后的服务和 package.json。按镜像内文档流程无法创建第一个可登录账号。 | `backend/Dockerfile:8`、`:13`；`backend/package.json:16`；`backend/tsconfig.build.json:4` |

## P2 · 局部业务路径

| 编号 | 证据与用户影响 | 代码定位 |
| --- | --- | --- |
| 12 AI 回复没有依据仍可采纳 | 注入只引用不存在的 `m999` 的脚本模型。回复接口返回 200、`status: ok`、`basedOnMessageIds: []`，采纳接口也返回 200。用户不能从建议回到任何原消息。应保留有效的混合引用，在有效引用为零时降级。 | `backend/src/modules/ai/service.ts:165`、`:169` |
| 13 创建停用订阅却开启了提醒 | 用 `active:false` 新建每月 12 元、次日续费的测试订阅，返回 201、`active:true`、`reminder.dueToday:true`。创建 SQL 没有写 active；月度合计和首页提醒会纳入这笔订阅。 | `backend/src/modules/ledger/subscriptions.ts:108`、`:157` |
| 14 作品搜索结果的链接回到首页 | 创建作品的 API 返回 `/portfolio/<id>`，搜索也复用该链接。生产前端访问这种路径后落在 `/today`，标题为「今天」。路由目前只注册作品列表与新建。 | `backend/src/modules/portfolio/routes.ts:139`、`:168`；`frontend/src/App.tsx:94`、`:128` |

## 11 月 19 日已验证的范围

| 验证 | 本次结果 |
| --- | --- |
| 前端类型、组件回归、生产构建 | `npm run typecheck`、`npm test`、`npm run build` 均通过，17/17 个测试。包含 49 个页面或状态的主区域检查。 |
| 后端类型、集成回归、编译 | 类型检查与编译通过。85 项测试中 84 项通过，包括原消息转待办去重、迟到回执保留后写草稿、重复导入既有样例等。剩余一项在监听本机 TCP 端口时收到 `EPERM`，未执行到 SSE 行为断言。第 09 项是另做的无端口路由级验证。 |
| 契约与 AI | 将运行时 OpenAPI 与 `contracts/openapi.json` 统一对象键序后比对，107 个路径及完整文档一致。通过 `node --import tsx scripts/ai-eval.ts` 执行同一评测脚本，脚本模型 6/6 通过。 |
| 证据边界 | 前端交互使用打包后的应用与独立 jsdom 存储环境。内嵌浏览器未能连接，本次未对桌面母版做像素签收，也未做 iPhone 真机、真实模型或渠道回执验证。后端复现使用临时内存 SQLite 和模拟连接器。畅课、聊天、GitHub 当前注册的均为模拟适配器，真实来源重新授权的代码返回 501。 |

## 11 月 19 日提出的整改顺序与签收条件

先用模拟渠道把两个真实浏览器客户端连到同一后端，独立验证产品行为，再切换真实账号。沿用现有 `contracts/api-types.ts`、SQLite 队列、版本号、原消息 ID 与 SSE。演示入口保留明确标识。以下任务可分别交付与复验。

- [ ] **阻止写错对象（03、14）。** Gemini Neon 修复资源详情的显式 ID 解析，并对齐作品路由。给 `frontend/src/test/acceptance.test.tsx` 增加「删除后的链接」「空列表」「合法后端 href」三组用例。失效页无写入口，既有记录逐项不变；合法作品进入其自身详情。
- [ ] **接通账户和「今天」（01）。** Gemini Neon 在前端接入同源 `/v1`、会话与服务端 DTO，业务读写使用服务端记录和版本。先贯通今日、作业、搜索，再逐模块替换本地演示读写。验收时让两个独立浏览器上下文登录同一测试账号，从后端触发 13:50 改期；两端首页、搜索和详情一致，原有个人提醒保留，刷新仍成立。
- [ ] **接通发送与核对（02、04）。** Claude Code 令运行中的核对任务使用现有队列 `rescheduleAt` 完成下一次查询；在 `backend/test/messaging.test.ts` 验证首次查询不可用、第二次查到已送达、平台投递总数为 1。Gemini Neon 将发送、草稿、核对与重试接到对应 API。断网时保留草稿；A 超时后写 B，再刷新和收到 A 回执，B 仍在。
- [ ] **修复通知恢复（05、09）。** Claude Code 在 `backend/test/homelab.test.ts` 固定两轮同指纹告警，重复的旧恢复不应改变第二轮状态。在 `backend/test/messaging.test.ts` 增加离线 501 条及紧随其后的新事件，恢复后的序号完整且无重复。在允许监听端口的环境重跑现有 SSE 网络测试。
- [ ] **贯通首次课表导入与来源状态（06、07、08）。** 在 `backend/test/campus.test.ts` 用空账号验证设置学期、预览、确认和再次导入；用两条离散 VEVENT 验证 11 月 9 日无课、11 月 16 日教室为 B。Gemini Neon 接入文件选择及预览接口。再令畅课全局失效，逐条检查作业标为缓存、仍保留上次成功时间，成功同步后恢复标记。
- [ ] **补齐生产初始化和令牌处理（10、11）。** Claude Code 给生产镜像打包可直接用 Node 运行的 owner 命令；用空数据卷实际创建并登录首个账号。在 `backend/test/homelab.test.ts` 验证令牌创建的首次响应、同键重试和持久化，数据库仅保留不可用于认证的值，同一动作最多产生一把有效令牌。
- [ ] **补齐 AI 和订阅边界（12、13）。** Claude Code 在 `backend/test/ai.test.ts` 验证全部引用无效时返回 `unavailable`，并保留手写草稿入口；在 `backend/test/life-ledger.test.ts` 验证新建停用订阅不会出现在月度合计和今日提醒中。

交付时分别记录组件测试、真实浏览器双客户端、iPhone 真机、平台回执的结果。此次审查只新增本报告。
