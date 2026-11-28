# Stone House 前端设计系统与三层文案长期规范（Claude 风格标准）

> 本文档是 Stone House 桌面端（`1440×900`）与 iPhone PWA（`400×844`）长期生效的前端视觉、组件复用、交互快捷键与文案分层权威规范。所有新增或修改的前端页面均须遵守本规范；早期重构执行过程记录见历史归档 [2026-11-23-frontend-claude-style-refresh.md](../archive/plans/2026-11-23-frontend-claude-style-refresh.md)。

---

## 1. 核心美学与排版语言

Stone House 的界面辨识度来自三件事：**衬线标题与阅读排版**、**用留白与 1px 细线分组替代卡片堆叠**、**极度克制的陶土橙强调色**（不使用商业闭源字体，不挪用第三方商标资产；唯一例外是订阅服务的识别图标，见 1.1）。

### 1.1 色彩与表面令牌（`frontend/src/styles/tokens.css`）
- **画布与文字**：浅色采用暖纸底 `#FAF9F5`、墨色正文 `#1F1E1B`、浮起输入与浮层底 `#FFFFFF`（`--bg-raised`）、`1px` 极细分隔线 `rgba(31,30,27,.08)`（`--border-hairline`）；同时提供完整的 `[data-theme="dark"]` 深色映射。
- **登录前零闪烁外观**：`frontend/index.html` 在 `<head>` 内同步读取 `localStorage['stonehouse.ui.appearance']`（`light | dark | system`）挂载 `data-theme`，退出登录时保持用户外观偏好不闪白。
- **克制的强调色与对比度**：
  - 常规主按钮统一采用**墨色**（近黑底配白字，满足 WCAG AA $\ge 4.5:1$）；
  - **陶土橙**（品牌色 `#D97757` 及可达标的发送专用色 `--btn-send-*`）每屏最多用于一处核心焦点：品牌标志、消息/AI 发送动作、或当天最紧急的截止状态（如 `13:50` 临近截止）。
- **六处有意设计的局部视觉例外**：
  1. **财务、账本与订阅可视化**（`/subscriptions`、`/subscriptions/:id`、`/finance`、`/ledger`）：暖纸底之上采用白卡 `.viz-card` 承载手写 SVG 图表（`frontend/src/components/viz/`），订阅与分类使用 12 色饱和色板 `--viz-c0…c11`，柱图与累计线保持墨色单色。账本概况图按周期画「每日 / 每周 / 每月支出」柱与虚线均值，并配一句与上一周期**同期**（相同天数）对比的话，不画难以读懂的累计对比曲线。
     - **订阅品牌图标例外**：订阅页（卡片、列表、月历、气泡、续费时间线、详情）可以显示对应服务的官方 App 图标，**仅用于识别是哪个服务**。图标按订阅名在前端本地匹配（[brands.ts](../../frontend/src/components/viz/brands.ts)），随前端一起打包，不在运行时请求外站；识别出品牌时，卡片和气泡改用品牌色（[brands.css](../../frontend/src/components/viz/brands.css)）。Claude 的品牌色与陶土强调色太接近，所以单独调淡，不和强调色抢视线。识别不到的服务，以及账本分类图标，仍然用首字母色块。素材来源记录在 [frontend/src/assets/brands/README.md](../../frontend/src/assets/brands/README.md)。
  2. **收藏库顶部知识星图**（`/collection`）：顶部采用深色夜空卡（`--sky-*`，浅/深主题一致），按需懒加载 WebGL 3D `StarMap3D`，在 `prefers-reduced-motion` 或无 WebGL 环境自动平滑降级为同布局 2D `StarMap2D`。
  3. **设备概览线路图**（`/devices`）：顶部是一张直接画在纸面上的墨线布线图（[components/homelab/](../../frontend/src/components/homelab/)），没有卡片底。设备分「云端 / 随身」两层，挂在一条「私有网络」总线上：直连画实线，中继画虚线并在总线上加菱形，离线画灰色点线，从没接入的设备画成虚线轮廓。只用墨色令牌，深色主题自动翻转。有待处理告警的设备外圈是陶土橙，这是本页唯一的橙色焦点。动效只有三处：载入时总线与连线接通一次、直连链路上的慢速光点、告警外圈的脉冲；开启减弱动态效果时全部静止，告警外圈保留为静态圆环。宽度小于 560px 时换成一行状态链。线路图下方的设备行回到普通规范：细线分隔、等宽数字、用量条只按百分比分档上色（≥85% 警示、≥95% 危险），告警数量与排序只看服务端。设备按类型展示：Apple 芯片（iPhone 与 Apple 芯片的 Mac）显示为「芯片」，不出现「显卡」；采样少于 3 次不画曲线，改为显示上次采样的读数。
  4. **日程色板**（`/calendar`，[live/calendar/](../../frontend/src/live/calendar/)）：日程卡片是**纯浅色块**——没有左边线、没有描边、没有阴影，只靠中等浓度的分类底色区分。令牌是 `tokens.css` 里的 `--cal-{course,none,c0…c7}-{dot,bg,hover,fg,sub}`：`bg` 是卡片底色，`hover` 是悬停时深一档的底色，`fg` 是标题，`sub` 是时间和地点，`dot` 只用于图例、月格与周条的圆点和分类选择器；`fg`、`sub` 在 `bg`、`hover` 和「已过去」的淡化底色上都 ≥ 4.5:1，深色主题单独一套。课程固定为暖沙色，圆点画成空心环，不和截止的实心墨点混淆；没有分类的「其他」是不带暖调的中性灰，避免和课程混淆。卡片里依次是标题 / 时间 / 地点，矮的卡片先省地点、再把时间并进标题行；已过去的卡片整张淡化；重叠的卡片左右并排、留 2px 缝；正在编辑的那张加 1.5px 墨色细圈。截止是一条细线加圆点和时间胶囊，只有服务端标为 `urgent` 的那一条（今天还没到点、最近的一个）用陶土橙，这是日程页唯一的橙色焦点；当前时刻线和「今天」日期圆都用墨色。24 小时网格里卡片的位置和高度是唯一的运行时样式，经 `cssVars()` 以 CSS 变量传入，颜色与字号全部走类名。
  5. **路由与代理星空地球仪**（`/routes`，[components/routes/](../../frontend/src/components/routes/)）：顶部是一张星空背景的 3D 地球（three.js，懒加载，复用收藏库星图的辉光与降级做法），地表用 NASA Blue Marble 卫星图（公有领域，来源记在 [assets/earth/README.md](../../frontend/src/assets/earth/README.md)），外圈是淡蓝大气辉光；背景星空约两万六千颗星（手机减半，画面里约三四百颗），以冷白为主、少量淡蓝和淡金，部分亮星缓慢闪烁，斜穿一条很淡的银河带，每 20–40 秒在上方划过一颗流星。每条代理链路是一道抬离地表的大圆弧，各条弧顶高度不同，同一走廊的链路自然分层；弧线**按质量分着色**：优秀 `#74D3C0`、良好 `#B5D68A`、一般 `#EBC07A`、风险高 `#E59A8C`、中断或未检测 `#8A97A3`，中断再用虚线区分。动效：载入时链路从深圳依次生长一次、光点沿弧线流动且速度由实测延迟决定、当前在用的链路加粗、地球缓慢自转（拖拽时暂停，停手 6 秒后恢复）；告警外圈的陶土橙是本页唯一的橙色焦点。减弱动态时地球静止在太平洋视角、无光点、星星不闪、不出现流星，仍可拖拽；无 WebGL 时换成二维航线图；卡片滚出视口或页面隐藏时停止渲染。地球下方依次是「当前梯子」质量卡（大分数圆环、四个维度条、扣分原因、立即检测）和链路、服务列表，回到普通规范；分数、等级、扣分原因与推荐全部由服务端给出，页面不提供任何切换节点或开关代理的按钮。详情用靠右停靠的 `Sheet`（`placement="side"`，手机上仍是底部弹层）。
  6. **足迹夜景地图**（`/footprints`，[components/footprints/](../../frontend/src/components/footprints/)）：页面仍是暖纸底，当天路线放在一块深色夜景窗口里（MapLibre 懒加载，底图为自建离线 PMTiles，见 [deploy/tiles/README.md](../../deploy/tiles/README.md)；没有底图或没有 WebGL 时只画路线与细网格）。**路线颜色就是一天中的时间**：深夜靛蓝 → 清晨青绿 → 正午暖金 → 傍晚玫瑰 → 夜里淡紫，地图下方的时间轴与每小时步数柱用同一条色带，看颜色就能对上钟点。走路画实线、乘车画虚线，外晕加亮芯；家和宿舍附近只显示一团偏移过的光晕。拖动时间轴（或在停留列表里点一处）路线随之生长，其余部分留一条淡淡的影线。页面上唯一的自发动效是「现在」位置的慢速脉冲环，减弱动态效果时静止，回放直接跳到终点。右侧（手机上为可上拉的面板）回到普通规范：衬线大号步数、墨色目标进度条、细线分隔的停留列表。滚轮与单指滚动始终滚页面，按住 ⌘/Ctrl 滚动或双指才移动地图。

### 1.2 字体与版宽阶梯
- **衬线体（`--font-serif`）**：用于页面 `H1`（`30px`）/ `H2`（`20px`）、「今天」问候与登录品牌字标（`40px`）、文章阅读器正文（`17px/1.8`）及日记无框编辑器。拉丁字母自托管 `@fontsource/source-serif-4`；macOS / iOS 直接调用系统「宋体-简」（`Songti SC`），非 Apple 平台经 [serif-cjk.ts](../../frontend/src/styles/serif-cjk.ts) 按需异步加载中文衬线分片，避免污染首屏 CSS。
- **无衬线体（`--font-sans`）**：用于导航、按钮、表单控件、列表辅助信息与数据卡片；所有金额、时间、指标数字强制启用 `tabular-nums` 等宽数字对齐。
- **标准居中版宽**：阅读页 `--w-read: 720px` · 常规业务页 `--w-default: 1040px` · 宽表页 `--w-wide: 1200px` · 全幅双栏/三栏页（消息、日程）`width="full"`。

---

## 2. 基础组件库与外壳交互标准

### 2.1 强制复用的基础组件（`frontend/src/components/ui/`）
严禁在业务页面新造方言 CSS 类或随意手写 `style={{}}` 内联样式，一律组合以下基础组件与 [ui.css](../../frontend/src/styles/ui.css)：

| 组件 | 规范用途 |
| --- | --- |
| `Page` · `PageHeader` · `Section` | 页面居中容器、无彩色图标方块的衬线页头、区块分组标题 |
| `ListRow` · `ListGroup` · `Surface` | 列表一律优先用细线分隔的 `ListRow`；仅独立实体对象（设备、作品、收藏卡）或紧急状态卡使用带边框的 `Surface` |
| `Button` · `IconButton` · `Badge` · `Segmented` | 标准按钮（手机端自动满足 `44pt` 触控高度）；`IconButton` **必填** `aria-label` 与 Tooltip；状态标签 ≤ 4 字；分段筛选器 |
| `EmptyState` · `Skeleton` · `StatTile` | 衬线空态引导（一句说明 + 唯一主动作）；带 `role="status"` 读屏文本的骨架屏（禁止裸写「正在读取…」文字）；等宽数字指标卡 |
| `SourceLine` · `Menu` · `Kbd` · `Tooltip` | 来源与时间溯源浮层、侧栏账户菜单、快捷键提示胶囊 |
| `PeriodPicker` · `Sheet` | 月 / 季 / 年统计周期切换（‹ › 翻页 + 点选网格，不让用户手输日期，未来周期置灰）；页内模态浮层（桌面居中、iPhone 底部弹层，`Esc` 经快捷键注册表以 `sheet` 优先级关闭并归还焦点） |
| `DatePicker` · `TimePicker` · `DateTimePicker` · `Popover` | 一切日期 / 时间输入的唯一入口，**禁止再用原生 `type="date" / "time" / "datetime-local"`**。触发器只写人话（「明天 周五 09:00」「11 月 28 日 周六」，跨年才带年份）；弹层顶部放**按场景配置**的一键快捷项，下面是周一起始月历与 15 分钟刻度时间列；时间框可直接键入 `1437` / `14:37`；结束时间用 `after` 只列开始之后并标时长，改开始保持时长。`today` / `now` 由调用方取服务端时钟（`live/clock.ts`），值仍是 `YYYY-MM-DD` / `YYYY-MM-DDTHH:mm`，不改契约、不在前端重算截止。桌面为锚定弹层（传送进所在 Sheet，`Esc` 以 `popover` 优先级先于 Sheet 关闭），iPhone 为可下拉关闭的底部抽屉 |
| `motion` · `Presence` | 浮层动效唯一来源（[motion.tsx](../../frontend/src/components/ui/motion.tsx)）：`Sheet` / `Menu` / `PeriodPicker` 共用一套「利落克制」弹簧（约 200ms 到位、无可见回弹，离场为短淡出），iPhone 底部弹层自下滑入；条件渲染的 `Sheet` 须包在 `<Presence>` 里才有离场动画；动画引擎按需异步加载，遵守系统「减弱动态效果」；禁止各页自写 `@keyframes` 进出场 |

### 2.2 三列应用外壳与全局快捷键协议
- **三列非模态外壳**（[AppShell.tsx](../../frontend/src/components/AppShell.tsx)）：桌面窗口 $\ge 1180\text{px}$ 时采用 `可折叠侧栏 (56px/展开) | 主内容区 | 右侧停靠式 AI 助手面板 (360–560px 可拖拽)`，打开助手并点击引用跳转原记录时**不关闭面板**，支持边看原文边追问；窄窗口与 `/messages` 宽度不足时自动切换为轻遮罩覆盖抽屉，iPhone 端采用 `92dvh` 底部可下滑弹层。
- **唯一全局快捷键注册表**（[shortcuts.ts](../../frontend/src/components/shortcuts.ts)）：
  - `⌘K`（Windows `Ctrl+K`）：仅打开全局搜索（输入查询词后可一键 `⌘Enter` 转问 AI 助手）；
  - `⌘J`（Windows `Ctrl+J`）：开关右侧停靠式 AI 助手面板；
  - `⌘\`（Windows `Ctrl+\`）：折叠/展开左侧导航栏；
  - `Esc`：按栈优先级仅关闭最上层浮层（搜索 > 助手浮层），并将焦点归还触发控件。
  - **铁律**：严禁在业务组件内私自调用 `window.addEventListener('keydown', ...)`；中文输入法组字期间（`event.isComposing`）一律忽略回车提交与全局快捷键。

---

## 3. 三层文案治理规范（`L-主` / `L-源` / `L-设`）

主界面只说用户关心的对象与动作，兼顾界面清爽与「100% 结论可溯源」：

| 层级 | 所在位置 | 允许展示的内容 | 严禁出现的工程/底层词汇 |
| --- | --- | --- | --- |
| **`L-主` · 主界面** | 今天、日程、收件箱、消息、邮箱、待办、作业、收藏、作品集、日记、账本、订阅、设备与事件页 | 用户的对象（课、作业、人、钱、设备）与动作（回复、合并更改、记一笔）；**正常状态保持安静**（不常驻「同步正常」「草稿已同步」；草稿保存成功后显示 2 秒「已保存」自动淡出） | `Calends`、`MCP`、`令牌`、`Agent`、`Alertmanager`、`Uptime Kuma`、`127.0.0.1`、`新加坡`、`广州`、`服务端`、`字段`、`快照`、`缓存`、`只读/仅读`、`L0–L3`、`接口`、逐处重复的`（北京时间）` |
| **`L-源` · 一点就有** | 每条记录或结论旁的 `SourceLine` 组件 | 默认仅显示**来源小图标 + 相对时间**（如「畅课 · 3 分钟前」）；悬停/点击浮层展开完整来源名、精确时间、读写权限、是否缓存及「在原应用中打开」入口 | 配置表单、内部错误堆栈 |
| **`L-设` · 连接与设置** | `/connections`、`/campus`、`/settings`（含 `#ai`）及其「高级 / 了解更多」折叠区 | 全部连接地址、令牌配置、授权范围、同步周期、L0–L3 权限说明表与全站统一北京时间（UTC+8）说明；正常连接操作收纳进右侧 `···` 展开区（异常状态或 `?focus=` 跳转时默认展开） | — |

- **异常上浮规则**：仅当异常直接影响用户当下判断时，在主界面用**一行平实人话 + 一个动作链接**呈现（如「2 门课的作业暂未更新 · 查看」「已离线，显示的是刚才的内容」「草稿还没保存 · 重试」）。

---

## 4. 自动化防回退门禁

每次改动 `frontend/` 后必须运行以下两条零容忍门禁（脚本位于 `frontend/scripts/`）：
1. `npm --prefix frontend run check:styles`：全站 `style={{` 内联样式数量不得超过 [inline-style-budget.json](../../frontend/scripts/inline-style-budget.json) 中锁定的预算上限（目标只降不升）。
2. `npm --prefix frontend run check:copy`：基于 TypeScript AST 扫描 `src/pages/**` 与 `src/live/**` 的主界面禁用词命中数，不得突破 [copy-baseline.json](../../frontend/scripts/copy-baseline.json)，任何新增豁免必须在 [copy-allowlist.json](../../frontend/scripts/copy-allowlist.json) 写明正当工程理由。

---

## 5. 跨端体验演进待办（原附录 B 留存项）

以下体验优化依赖后续 `/v1` 后端契约扩展，在后端未新增对应字段前保持当前诚实降级实现：
- **AI 助手多会话历史与流式响应**：当前 `/v1/ai/assistant/turn` 为单轮完整返回，对话暂存当次标签页 `sessionStorage`（退出即清）。
- **AI 状态横幅细分原因**：待 `GET /v1/ai/assistant/prefs` 补充 `engineReason`（如 `budget_exhausted | key_invalid | provider_unavailable`）以精确引导用户处理。
- **消息列表按渠道服务端过滤**：待 `GET /v1/conversations` 增加渠道查询参数后支持微信 / 飞书 / QQ 独立分段筛选。
