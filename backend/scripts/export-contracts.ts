/**
 * Regenerates ../contracts: openapi.json, api-types.ts and samples/*.json.
 * Samples are real responses from the demo scenario, so the frontend can build success,
 * read-only, partial-failure and pending-confirmation states from the same data the API returns.
 *
 *   npm run contracts
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from '../src/app.js';
import { StaticContentFetcher } from '../src/connectors/web/fetcher.js';
import { ScriptedModelClient } from '../src/connectors/ai/model.js';
import { loadConfig } from '../src/config.js';
import { createSession } from '../src/modules/auth/routes.js';
import { SESSION_COOKIE } from '../src/platform/http.js';
import { AUTUMN_ICS, seedDemo1119 } from '../src/scenarios/demo-1119.js';
import { DEMO_IDS } from '../src/scenarios/ids.js';
import { ingestInbound } from '../src/modules/messaging/service.js';
import { ExecutionDecisionSchema } from '../src/modules/personal-agent/protocol.js';
import { PersonalAgentRuntime } from '../src/modules/personal-agent/runtime.js';
import { exportMailSamples } from './export-mail-samples.js';

const root = process.env.CONTRACTS_OUT_DIR ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'contracts');
const samplesDir = join(root, 'samples');

const built = await buildApp(loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' } as NodeJS.ProcessEnv, { databasePath: ':memory:', devAutoLogin: true, devRoutesEnabled: true }), { fetcher: new StaticContentFetcher() });
const { app, ctx } = built;
await seedDemo1119(ctx);
await app.ready();

mkdirSync(samplesDir, { recursive: true });
writeFileSync(join(root, 'openapi.json'), `${JSON.stringify(app.swagger(), null, 2)}\n`);

let n = 0;
const key = () => `sample-${String(++n).padStart(4, '0')}`;
async function call(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
  const r = await app.inject({
    method: method as 'GET',
    url,
    payload: body as object,
    headers: { 'x-request-id': `req_sample_${String(n + 1).padStart(4, '0')}`, ...(method === 'GET' ? {} : { 'idempotency-key': key() }), ...headers },
  });
  return { status: r.statusCode, body: r.json() as any };
}
function save(name: string, req: { method: string; url: string; body?: unknown; headers?: Record<string, string> }, res: { status: number; body: unknown }, note: string) {
  writeFileSync(join(samplesDir, `${name}.json`), `${JSON.stringify({ note, request: req, response: res }, null, 2)}\n`);
}
async function sample(name: string, note: string, method: string, url: string, body?: unknown, headers?: Record<string, string>) {
  const res = await call(method, url, body, headers);
  save(name, { method, url, ...(body !== undefined ? { body } : {}), ...(headers ? { headers } : {}) }, res, note);
  return res;
}

// These smoke responses use the demo workbench with no live credential imports.
await sample('46-feishu-setup', '未开通独立盘和飞书应用时的连接管理状态。', 'GET', '/v1/chat/setup');
await sample('06-chat-activity', '消息页可见时合并对同一账号的调度。未绑定时 queued 为 false。', 'POST', '/v1/chat/activity', {});
// --- 01 / 03 / 11–17 ---
await sample('01-today-default', '默认 13:40：14:00 计算机网络在前，23:59 实验三在后（截止已调整）', 'GET', '/v1/today');
await sample('17-current-term', '课表导入前读取第一周与学期周数，未配置的账号返回 term: null', 'GET', '/v1/campus/term');
await sample('11-timetable-week', '第 12 周课表（导入前 3 门课）', 'GET', '/v1/campus/timetable');
await sample('50-calendar-week', '日程周视图：课程、我的日程（健身/自习…）、作业与待办截止；只有今天最近的一个截止 urgent', 'GET', '/v1/calendar?view=week&date=2026-11-19');
await sample('50-calendar-month', '日程月视图：周一开始的 6 周格子，inMonth 标出本月', 'GET', '/v1/calendar?view=month&date=2026-11-19');
const calendarWeek = await call('GET', '/v1/calendar?view=week&date=2026-11-19');
const gym = calendarWeek.body.items.find((i: { title: string }) => i.title === '健身');
await sample('50-calendar-event-this', '只改这一次：该次从重复中拆出成为独立日程', 'PATCH', `/v1/calendar/events/${gym.id}`, { scope: 'this', occurrence: gym.occurrence, start: '18:00', end: '19:00' }, { 'if-match': `"${gym.version}"` });
await sample('13-course-detail', '课程详情', 'GET', `/v1/campus/courses/${DEMO_IDS.course.cn}`);
await sample('14-assignments-partial-sync', '5/6 门课已同步；机器学习保留缓存（freshness=cached），畅课授权待更新', 'GET', '/v1/campus/assignments');
const lab3 = (await call('GET', '/v1/campus/assignments')).body.items.find((a: any) => a.title === '数据库实验三');
await sample('15-assignment-detail', '作业详情：源截止、改期历史、个人提醒（ETag = personal.version）', 'GET', `/v1/campus/assignments/${lab3.id}`);
await sample('15-assignment-personal-update', '改个人提醒并勾选已处理：platformStatus 仍为 pending，源截止不变', 'PUT', `/v1/campus/assignments/${lab3.id}/personal`, { handled: true, reminderOffsetMinutes: 30 }, { 'if-match': '"1"' });
await sample('15-assignment-personal-conflict', '另一台设备用旧版本修改 → 412，details.current 为最新值', 'PUT', `/v1/campus/assignments/${lab3.id}/personal`, { reminderOffsetMinutes: 10 }, { 'if-match': '"1"' });
await sample('16-campus-sources', '课表文件快照与畅课持续同步分开展示', 'GET', '/v1/campus/sources');
const realPreview = await call('POST', '/v1/campus/timetable-imports', { fileName: '秋季学期.ics', content: AUTUMN_ICS });
save('17-import-preview', { method: 'POST', url: '/v1/campus/timetable-imports', body: { fileName: '秋季学期.ics', content: '<raw .ics text — GET /v1/dev/fixtures/autumn-2026.ics>' } }, realPreview, '导入预览：新增 4 门课 · 合并 1 项重复（不写入课表）');
await sample('17-import-confirm', '确认导入：写入课表，返回实际差量；重复确认返回同一结果', 'POST', `/v1/campus/timetable-imports/${realPreview.body.id}/confirm`);
const again = await call('POST', '/v1/campus/timetable-imports', { fileName: '秋季学期.ics', content: AUTUMN_ICS });
save('17-import-preview-noop', { method: 'POST', url: '/v1/campus/timetable-imports', body: { fileName: '秋季学期.ics', content: '<same file again>' } }, again, '再次导入同一文件：新增为 0（isNoop=true）');
await sample('17-import-error', '不是 .ics 文件 → 422 ICS_UNREADABLE', 'POST', '/v1/campus/timetable-imports', { fileName: 'x.txt', content: 'hello' });
await sample('03-search', '搜索「数据库」按类型分组，作业的截止是实时值', 'GET', `/v1/search?q=${encodeURIComponent('数据库')}`);
await sample('49-search-empty', '无结果：回显原查询和类型筛选', 'GET', `/v1/search?q=${encodeURIComponent('不存在')}&types=assignment`);
await sample('dev-teacher-moves-deadline', '模拟老师把实验三截止改到 13:50（走正常同步）', 'PATCH', '/v1/dev/mock/changke/assignments/lms-a-db-lab3', { deadlineAt: '2026-11-19T13:50:00+08:00' });
await sample('01-today-after-1350', '改期后：13:50 作业排在 14:00 课程前；手机副文案「畅课作业 · 13:50 截止」', 'GET', '/v1/today');

// --- 02 / 04–08 / 46 ---
await sample('06-conversations', '消息列表：counts 与列表同源；channels 状态条与 46 同源', 'GET', '/v1/conversations');
await sample('07-thread', '会话详情：消息、草稿（version）、本人发送权限', 'GET', '/v1/conversations/conv_design');
const sending = await sample('07-send-accepted', '发送受理：201，status=sending。同一 clientMessageId 再次提交返回 200 与同一条消息', 'POST', '/v1/conversations/conv_mom/messages', { clientMessageId: 'cmid-sample-0001', text: '周末回来吃饭', draftVersion: 0 });
await ctx.jobs.drain();
await sample('07-message-sent', '平台回执后 status=sent', 'GET', `/v1/messages/${sending.body.id}`);
await call('PUT', `/v1/dev/mock/chat/${DEMO_IDS.conn.feishu}/faults`, { faults: ['timeout'] });
const pending = await call('POST', '/v1/conversations/conv_design/messages', { clientMessageId: 'cmid-sample-0002', text: '我会在下午五点前给你反馈。', draftVersion: 1 });
await ctx.jobs.drain();
await sample('08-message-pending', '超时：pending_confirmation，canReconcile=true，canRetry=false，草稿保留', 'GET', `/v1/messages/${pending.body.id}`);
await sample('08-resend-blocked', '待确认时再次发送同一草稿 → 409 PREVIOUS_SEND_UNCONFIRMED（nextAction=reconcile）', 'POST', '/v1/conversations/conv_design/messages', { clientMessageId: 'cmid-sample-0003', text: '我会在下午五点前给你反馈。', draftVersion: 1 });
await sample('08-retry-not-allowed', '结果未知时不允许重试', 'POST', `/v1/messages/${pending.body.id}/retry`);
await sample('08-reconcile-failed', '核对原会话：确认未送达 → failed，canRetry=true', 'POST', `/v1/messages/${pending.body.id}/reconcile`);
await sample('08-retry', '重试：同一条消息、同一 clientMessageId，回到 sending', 'POST', `/v1/messages/${pending.body.id}/retry`);
await ctx.jobs.drain();
await call('PUT', `/v1/connections/${DEMO_IDS.conn.feishu}/permissions`, { canSendAsSelf: false });
await sample('46-feishu-read-only-thread', '飞书只读：permission.canSendAsSelf=false，带原因与 46 入口', 'GET', '/v1/conversations/conv_design');
await sample('07-send-read-only', '只读来源发送 → 403 CHANNEL_READ_ONLY，草稿保留', 'POST', '/v1/conversations/conv_design/messages', { clientMessageId: 'cmid-sample-0004', text: '好的', draftVersion: 3 });
await call('PUT', `/v1/connections/${DEMO_IDS.conn.feishu}/permissions`, { canSendAsSelf: true });
await sample('46-connections', '连接管理：读取 / 本人回复 / 同步时间 / 覆盖范围', 'GET', '/v1/connections');
await sample('02-inbox', '收件箱：待分拣 3', 'GET', '/v1/inbox');
const inbox = (await call('GET', '/v1/inbox')).body.items;
await sample('02-inbox-to-task-existing', '收件箱转待办：该消息已在会话里转过 → 200 返回同一条待办', 'POST', '/v1/tasks/from-source', { source: { type: 'inbox', id: inbox.find((i: any) => i.title.startsWith('设计评审')).id } });
const weekly = (await call('GET', '/v1/conversations/conv_weekly')).body.messages;
await sample('07-message-to-task-created', '会话中单条消息转待办 → 201，source.href 定位该气泡', 'POST', '/v1/tasks/from-source', { source: { type: 'message', id: weekly[1].id } });
await sample('04-tasks', '待办：今天 / 即将到期 / 已完成', 'GET', '/v1/tasks');
await sample('09-mail', '多账号邮箱', 'GET', '/v1/mail');
await exportMailSamples(samplesDir);
{
  const request = { method: 'GET' as const, url: '/v1/collections/saved-accounts', headers: { host: '127.0.0.1:5174' } };
  const session = createSession(ctx, DEMO_IDS.owner, 'cookie', '本机示例');
  const signedIn = await app.inject({ ...request, headers: { ...request.headers, cookie: SESSION_COOKIE + '=' + session.token } });
  const signedOut = await app.inject({ ...request, headers: { ...request.headers, 'x-request-id': 'req_sample_saved_signed_out' } });
  if (signedIn.statusCode !== 200 || signedOut.statusCode !== 401) throw Error('Unexpected saved-account session status');
  save('46-saved-accounts', request, { status: signedIn.statusCode, body: signedIn.json() }, '本人已登录私有工作台，尚未配置收藏来源。样例省略会话 Cookie。');
  save('46-saved-accounts-unauthenticated', request, { status: signedOut.statusCode, body: signedOut.json() }, '未登录私有工作台时，读取收藏来源返回登录入口。');
}
// --- 18–35 收藏 / 作品 / 生活 / 账本 ---
await sample('18-collections-tech-ai', '收藏库：「技术」+「AI」取交集', 'GET', `/v1/collections?categories=${encodeURIComponent('技术,AI')}`);
await sample('18-overview', '收藏库概览：主题共现、阅读状态、接着读、近 52 周节奏、来源与形式', 'GET', '/v1/collections/overview');
await sample('21-reader', '原生文章阅读器：正文块 + 段落锚点阅读位置', 'GET', '/v1/collections/col_bpe');
await sample('22-video', '视频详情：原链接、时长、本人描述', 'GET', '/v1/collections/col_tokenizer_video');
await sample('23-link-only', '受限文章：仅保存链接，blocks 为空，可重新读取', 'GET', '/v1/collections/col_db_index');
await sample('19-preview-existing', '保存前预览：同一规范链接已收藏', 'POST', '/v1/collections/preview', { url: 'https://example.org/bpe?utm_source=wechat' });
await sample('19-save-created', '保存新收藏：201，正文读取中（pending）', 'POST', '/v1/collections', { url: 'https://example.org/new-post', categories: ['技术'], personalNote: '' });
await sample('21-reading-position', '记录阅读位置', 'PUT', '/v1/collections/col_bpe/reading-position', { blockIndex: 4, blockOffset: 0.5, progress: 0.6, deviceName: 'iPhone' });
await sample('20-categories', '分类管理', 'GET', '/v1/collections/categories');
await sample('24-portfolio-empty', '作品集首次为空', 'GET', '/v1/portfolio');
await sample('25-portfolio-add', '添加作品集：名称必填、链接选填', 'POST', '/v1/portfolio', { name: '课程设计：校园助手', link: '' });
await sample('24-github-connect', '填写 GitHub 用户名 → 202，后台同步', 'POST', '/v1/portfolio/github/connect', { username: 'demo-student' });
await ctx.jobs.drain();
await sample('24-github-candidates', 'GitHub 主页与公开仓库候选', 'GET', '/v1/portfolio/github');
await sample('26-journal', '日记列表', 'GET', '/v1/life/journal');
await sample('27-journal-autosave', '自动保存草稿（If-Match）', 'PATCH', '/v1/life/journal/jrn_1119', { body: '下午把实验过程重新梳理了一遍。' }, { 'if-match': '"1"' });
await sample('28-footprints', '足迹', 'GET', '/v1/life/footprints');
await sample('29-health', '健康：本周步数（未来日期为 null）', 'GET', '/v1/life/health');
await sample('28-footprints-day', '足迹 · 今天：13:40 为止的路线、24 小时步数、停留点（宿舍附近为光晕）', 'GET', '/v1/life/footprints/day');
await sample('28-footprints-day-class', '足迹 · 某天：停在致理楼时对上课表「机器学习 · N203」', 'GET', '/v1/life/footprints/day?date=2026-11-17');
const atlas = await sample('28-footprints-atlas', '足迹 · 一生：点亮城市/省份/国家、旅程与航线、365 天步数、里程碑、待播放的首次点亮（香港）', 'GET', '/v1/life/footprints/atlas');
const tokyo = atlas.body.trips.find((x: { cityId: string }) => x.cityId === 'tokyo');
await sample('28-footprints-trip', '旅程详情：按天路线（已简化）、订票信息与步数', 'GET', `/v1/life/footprints/trips/${tokyo.id}`);
await sample('28-footprints-recap', '年度回顾分享卡：只含城市级位置', 'GET', '/v1/life/footprints/recap?year=2026');
await sample('28-footprints-places', '我的地点', 'GET', '/v1/life/footprints/places');
await sample('28-footprints-celebrations-ack', '首次点亮动画播完后标记', 'POST', '/v1/life/footprints/celebrations/ack', { keys: ['city:hongkong', 'province:HK'] });
await sample('30-ledger', '账单明细：11 月按日分组', 'GET', '/v1/ledger/transactions?month=2026-11');
await sample('31-finance', '财务概览：¥142.00 = 96 + 24 + 22（10 月账单不计入）', 'GET', '/v1/ledger/summary?month=2026-11');
await sample('31-trend', '月度趋势：截至 11 月的 6 个月支出与分类', 'GET', '/v1/ledger/trend?months=6');
const wx = ['交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号,商户单号,备注', '2026-11-18 12:05:00,商户消费,南区食堂,午餐,支出,¥15.50,零钱,支付成功,4200001,M1,/'].join('\n');
await sample('30-import-preview', '微信支付 CSV 导入预览（contentBase64）', 'POST', '/v1/ledger/imports', { fileName: '微信支付账单.csv', contentBase64: Buffer.from(wx).toString('base64') });
const billMismatch = await sample('30-import-mismatch-preview', '官方汇总比明细多 1 分，保留差额与明细供核对。', 'POST', '/v1/ledger/imports', {
  fileName: '微信支付差额样例.csv', contentBase64: Buffer.from('支出：1笔 15.51元\n' + wx).toString('base64'),
});
await sample('30-import-mismatch-confirm', '确认同一份差额预览返回 422，可放弃或重新导出账单。', 'POST', `/v1/ledger/imports/${billMismatch.body.id}/confirm`);
await sample('34-subscriptions', '订阅：按下次续费排序', 'GET', '/v1/subscriptions');
await sample('34-charges', '续费日程：11 月的续费日（过去的按周期推算），含逐日累计与月合计', 'GET', '/v1/subscriptions/charges?from=2026-11-01&to=2026-11-30');
const sub = (await call('GET', '/v1/subscriptions')).body.items[0];
await sample('35-reminder-update', '修改续费提醒：只更新提醒记录（订阅 version 不变）', 'PUT', `/v1/subscriptions/${sub.id}/reminder`, { offsetDays: 7 }, { 'if-match': `"${sub.reminder.version}"` });
await sample('45-settings', '偏好设置', 'GET', '/v1/settings');

// --- 36–43 Homelab ---
await sample('36-devices', '设备概览', 'GET', '/v1/homelab/devices');
await sample('37-device', '设备详情：近一小时处理器曲线', 'GET', '/v1/homelab/devices/dev_win');
await sample('38-apps', '应用', 'GET', '/v1/homelab/apps');
await sample('39-network', '路由与代理（只读，无 IP）', 'GET', '/v1/homelab/network');
await sample('40-tailnet', 'Tailscale 与 DERP', 'GET', '/v1/homelab/tailnet');
await sample('39-proxy', '路由与代理：机场、VPS、住宅 IP 与链路（无 IP；推荐链路只是建议）', 'GET', '/v1/homelab/proxy');
await sample('39-proxy-route', '链路抽屉：逐跳延迟、24 小时曲线、出口与解锁', 'GET', '/v1/homelab/proxy/routes/vps-res2?range=24h');
await sample('39-proxy-check-request', '立即检测：请 Mac 做一次完整检测（只是测量）；已有未完成的请求时返回它', 'POST', '/v1/homelab/proxy/check-requests');
await sample('41-events', '事件与告警：待处理 2', 'GET', '/v1/homelab/events');
await sample('42-event-recovered', '已恢复事件：时间线 + 自身趋势 + 14:20 恢复', 'GET', '/v1/homelab/events/evt_api_gateway');
await sample('42-event-pending', '待处理事件：没有恢复节点，也没有伪造的曲线', 'GET', '/v1/homelab/events/evt_storage_low');
const tokenAction = { 'idempotency-key': 'fixture-agent-installation' };
const tokenInput = { name: 'Homelab Agent', scopes: ['homelab'] };
const itk = await call('POST', '/v1/ingest-tokens', tokenInput, tokenAction);
save('ingest-token-created', { method: 'POST', url: '/v1/ingest-tokens', body: tokenInput, headers: tokenAction }, { status: itk.status, body: { ...itk.body, token: 'shi_<shown once>' } }, '创建上报令牌（token 只返回一次）');
await sample('ingest-token-replay', '同键重试取得原令牌 ID，可到令牌列表撤销', 'POST', '/v1/ingest-tokens', tokenInput, tokenAction);
const hb = await app.inject({ method: 'POST', url: '/v1/ingest/homelab/heartbeat', headers: { authorization: `Bearer ${itk.body.token}` }, payload: { device: { key: 'pi', name: '树莓派', kind: 'server' }, cpuPercent: 30, memUsedGb: 1.2, memTotalGb: 4, apps: [{ key: 'pihole', name: 'DNS 过滤', status: 'up', latencyMs: 8 }] } });
save('ingest-heartbeat', { method: 'POST', url: '/v1/ingest/homelab/heartbeat', headers: { authorization: 'Bearer shi_…' }, body: { device: { key: 'pi', name: '树莓派', kind: 'server' }, cpuPercent: 30, memUsedGb: 1.2, memTotalGb: 4, apps: [{ key: 'pihole', name: 'DNS 过滤', status: 'up', latencyMs: 8 }] } }, { status: hb.statusCode, body: hb.json() }, 'Agent 心跳（Bearer 上报令牌）');

const locTok = await call('POST', '/v1/ingest-tokens', { name: 'iPhone 后台定位', scopes: ['locations'] }, { 'idempotency-key': 'fixture-locations-token' });
const locBody = { locations: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [113.9361, 22.5378] }, properties: { timestamp: '2026-11-19T13:30:07+08:00', horizontal_accuracy: 12, speed: 1.2 } }] };
const loc = await app.inject({ method: 'POST', url: '/v1/ingest/locations', headers: { authorization: `Bearer ${locTok.body.token}` }, payload: locBody });
save('ingest-locations', { method: 'POST', url: '/v1/ingest/locations', headers: { authorization: 'Bearer shi_…' }, body: locBody }, { status: loc.statusCode, body: loc.json() }, 'iPhone 后台定位（Overland 批量）：只保存时间、经纬度、精度与速度；重发的点不重复计入');

// --- P6 AI ---
await sample('ai-status-off', 'AI 默认关闭：前端隐藏建议入口', 'GET', '/v1/ai/status');
await sample('ai-unavailable', 'AI 不可用时返回 200 + status=unavailable + 原因（不是错误）', 'POST', '/v1/ai/reply-suggestions', { conversationId: 'conv_design' });
{
  const model = new ScriptedModelClient()
    .on('reply', () => ({ reply: '收到，我今天下午看完给你反馈。', basedOn: ['m1'], missingInfo: null }))
    .on('triage', () => ({ items: [{ ref: 'i2', summary: '在畅课提交实验三', action: 'to_task', taskTitle: '提交数据库实验三' }] }))
    .on('task', () => ({ title: '看新版首页稿', dueText: '今天下午五点前', dueAt: '2026-11-19T17:00:00+08:00' }))
    .on('summary', () => ({ points: ['BPE 从字符开始统计相邻符号对', '反复合并最常见的符号对'] }));
  const ai = await buildApp(loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' } as NodeJS.ProcessEnv, { databasePath: ':memory:', devAutoLogin: true, devRoutesEnabled: true }), { fetcher: new StaticContentFetcher(), model });
  await seedDemo1119(ai.ctx);
  const aiCall = async (name: string, note: string, url: string, body: unknown) => {
    const r = await ai.app.inject({ method: 'POST', url, payload: body as object, headers: { 'idempotency-key': key() } });
    save(name, { method: 'POST', url, body }, { status: r.statusCode, body: r.json() }, `${note}（示例由模拟模型生成）`);
    return r.json();
  };
  const rep = await aiCall('ai-reply-suggestion', '回复草稿建议：basedOnMessageIds 指向原气泡', '/v1/ai/reply-suggestions', { conversationId: 'conv_design' });
  await aiCall('ai-reply-apply', '采纳建议 → 写入草稿（同样的 baseVersion 校验，不会发送）', `/v1/ai/reply-suggestions/${rep.id}/apply`, { baseVersion: 1 });
  await aiCall('ai-inbox-triage', '收件箱分拣：dueAt 取自畅课当前数据', '/v1/ai/inbox-triage', undefined);
  const lina = ai.ctx.db.get<{ id: string }>(`SELECT id FROM messages WHERE conversation_id = 'conv_design' ORDER BY sent_at LIMIT 1`)!;
  await aiCall('ai-task-suggestion', '预填待办：dueSource=model 需本人确认', '/v1/ai/task-suggestions', { source: { type: 'message', id: lina.id } });
  await aiCall('ai-article-summary-restricted', '受限文章：不调用模型，直接 unavailable', '/v1/ai/article-summaries', { itemId: 'col_db_index' });
  await ai.close();
}

await sample('error-not-found', '统一错误信封', 'GET', '/v1/campus/assignments/asg_missing');
await sample('error-idempotency-key-missing', '写操作缺少 Idempotency-Key', 'POST', '/v1/tasks', { title: 'x' }, { 'idempotency-key': '' });

// Isolated synthetic QQ conversation exercises receipt scope and both page directions.
const qqSampleId = 'conv_qq_sample';
const qqTime = ctx.clock.now();
ctx.db.run(`INSERT INTO conversations(id,owner_id,connection_id,external_id,title,chat_type,avatar_char,avatar_color,created_at,updated_at)
  VALUES(?,?,?,'sample-group','示例群','group','群','#aaa',?,?)`, [qqSampleId, DEMO_IDS.owner, DEMO_IDS.conn.qq, qqTime, qqTime]);
function sampleIncoming(index: number) {
  ctx.db.tx(() => ingestInbound(ctx, DEMO_IDS.owner, DEMO_IDS.conn.qq, {
    conversationExternalId: 'sample-group', externalId: 'sample-' + index, authorName: '示例成员',
    text: '第 ' + index + ' 条示例消息', sentAt: qqTime + index,
  }));
}
sampleIncoming(1);
sampleIncoming(2);
const qqUrl = '/v1/conversations/' + qqSampleId;
const opening = await sample('07-qq-open-latest', '缩短页长展示首屏最新一条与进入前的未读边界', 'GET', qqUrl+'?limit=1');
const { firstMessageId, throughMessageId } = opening.body.unreadBoundary;
sampleIncoming(3);
await sample('07-qq-read-through', '确认第二条为止，之后到达的第三条仍未读', 'POST', qqUrl+'/read', {throughMessageId});
await sample('07-qq-from-unread', '回到打开时第一条未读，继续向下阅读时传 afterMessageId=newerCursor', 'GET',
  qqUrl+'?limit=1&fromMessageId='+firstMessageId+'&unreadThroughMessageId='+throughMessageId);

const importUrl = '/v1/ledger/imports';
const monthly = await sample('30-import-monthly-preview', '单文件预览。官方合计与明细相符，等待本人确认。', 'POST', importUrl, {
  source: 'auto', fileName: '示例月账单.csv', contentBase64: Buffer.from('共1笔记录\n支出：1笔 15.50元\n' + wx).toString('base64'),
});
await sample('30-import-monthly-confirm', '本人确认该文件后的实际入账回执。', 'POST', `${importUrl}/${monthly.body.id}/confirm`);
const oversized = await call('POST', importUrl, { fileName: '示例.csv', contentBase64: Buffer.alloc(10 * 1024 * 1024 + 1).toString('base64') });
save('30-import-too-large', { method: 'POST', url: importUrl }, oversized, '以 10,485,761 字节合成文件实调。为控制样例体积省略请求正文。');
await sample('30-import-unreadable', '文件内容编码无效，未创建预览。', 'POST', importUrl, { source: 'auto', fileName: '示例.csv', contentBase64: '?' });
await sample('00-workbench-chrome', '工作台外壳轻量聚合：侧栏待处理计数、外观偏好与 AI 助手开关', 'GET', '/v1/workbench/chrome');

await sample('assistant-status', '模拟工作台的助手状态与下次回顾，无外部模型调用。', 'GET', '/v1/assistant/status');
const delegation = await sample('assistant-delegate', '创建一条立即可见的普通待办并委托助手。', 'POST', '/v1/assistant/tasks', {
  title: '汇总本周阅读', instruction: '从公开收藏中整理本周阅读清单并附来源。',
});
await sample('assistant-task', '委托、状态、关联期次与成品版本都归于原待办。', 'GET', '/v1/assistant/tasks/' + delegation.body.taskId);

// Show both a pure delivery and an explicitly requested review with no model configured.
const runtime = new PersonalAgentRuntime(ctx, {
  review: async (_, input) => ({nextReviewAt:input.now+86400000,actions:[]}),
  execute: async () => ({kind:'deliver',body:'本期阅读清单已整理。',citations:[{label:'收藏',href:'/collections'}],runIds:[]}),
});
await runtime.tick();
const board = await sample('assistant-housebot', '原待办已完成，首页文件夹递出这份成品。', 'GET', '/v1/assistant/housebot');
if (!board.body.deliveries.some((item: {taskId: string}) => item.taskId === delegation.body.taskId)) throw Error('模拟成品未交付');
const checked = await call('POST', '/v1/assistant/tasks', {title:'核对阅读清单',instruction:'请独立复核阅读清单。'});
await runtime.tick();
const preview = await sample('assistant-candidate-preview','独立复核未完成，预览草稿、待核对项及原待办的状态变化。','GET','/v1/assistant/tasks/'+checked.body.taskId);
const candidate = preview.body.assignment.candidate;
if (candidate?.status!=='unreviewed' || !candidate.issues.length) throw Error('未生成带核对项的模拟草稿');
await sample('assistant-candidate-confirm','本人查看待核对项后，确认按此稿保存。','POST','/v1/assistant/tasks/'+checked.body.taskId+'/candidates/'+candidate.id,
  {version:candidate.version,action:'confirm'});
await sample('assistant-public-sources','为本人的公开查证指定可访问的网页。','PUT','/v1/ai/assistant/prefs',
  {publicSources:['https://example.org/updates']});

await sample('assistant-day-settings','北京时间的整理时刻、免打扰时段与本人设置版本。','GET','/v1/assistant/day-settings');
await sample('assistant-watch-delegate','让原待办监听本人的作业改期，超时后起草跟进。','POST','/v1/assistant/tasks',
  {title:'等实验要求更新',instruction:'请核对实验改期，48 小时后草拟跟进。',watchEvent:{kind:'assignment.updated',assignmentId:lab3.id},
   timeoutAt:built.ctx.clock.now()+48*3_600_000,timeoutAction:'draft_followup'});
await sample('assistant-morning-report','最近一次夜间的后台活动与整数分费用。','GET','/v1/assistant/morning-report');

// Use the ordinary worker and HTTP paths, with a scripted critic and only demo records.
{
  const model = new ScriptedModelClient().on('housebot_critic', () => ({ issues: [] }));
  const demo = await buildApp(loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' } as NodeJS.ProcessEnv,
    { databasePath: ':memory:', devAutoLogin: true, devRoutesEnabled: true }), { model });
  try {
    await seedDemo1119(demo.ctx);
    const title = '数据库实验安排';
    const citation = { label: '作业安排', href: '/assignments' };
    const decision = ExecutionDecisionSchema.parse({
      kind: 'deliver', body: '实验三截止提前，先提交材料，再检查回执。', citations: [citation], runIds: [],
      blocks: [
        { type: 'metrics', title: '准备进度', items: [{ label: '已备材料', value: '2 份', note: '报告与附件' }] },
        { type: 'table', title: '准备材料', columns: [{ label: '材料' }, { label: '状态' }], rows: [['实验报告', '已备'], ['附件', '已备']] },
        { type: 'chart', chartType: 'bar', title: '核对用时', unit: '分钟', points: [{ label: '报告', value: 3 }, { label: '附件', value: 2 }] },
        { type: 'diff', title: '提交时间', before: '23:59', after: '13:50', citation },
        { type: 'checklist', title: '提交前核对', items: [
          { itemId: 'receipt', text: '检查提交回执', citation },
          { itemId: 'attachment', text: '确认附件可打开' },
        ] },
        { type: 'callout', tone: 'assumption', text: '实验教室待核对。' },
      ],
    });
    const delegated = await demo.app.inject({
      method: 'POST', url: '/v1/assistant/tasks', payload: { title, instruction: '整理实验安排与提交材料' },
      headers: { 'idempotency-key': 'sample-deliverable-delegate' },
    });
    const id = delegated.json().taskId;
    const base = '/v1/assistant/tasks/' + id;
    await new PersonalAgentRuntime(demo.ctx, {
      review: async (_, input) => ({ nextReviewAt: input.now + 86400000, actions: [] }),
      execute: async () => decision,
    }).tick();
    const get = { method: 'GET' as const, url: base };
    const detail = (await demo.app.inject(get)).json();
    const revision = detail.assignment.revisions[0];
    if (revision?.blocks?.length !== 6) throw Error('模拟交付必须包含六种块');
    const put = { method: 'PUT' as const, url: base + '/checklist/receipt', body: { revisionId: revision.id, checked: true } };
    const update = await demo.app.inject({
      method: put.method, url: put.url, payload: put.body, headers: { 'idempotency-key': 'sample-deliverable-checklist' },
    });
    if (update.statusCode !== 200) throw Error('模拟核对事项未写入');
    const sampleBase = '/v1/assistant/tasks/tsk_demo_rich';
    const revisionId = 'rev_demo_rich_v1';
    const loggedPut = { ...put, url: sampleBase + '/checklist/receipt', body: { ...put.body, revisionId } };
    save('assistant-checklist-item', loggedPut, { status: update.statusCode, body: update.json() }, '保存已交付核对事项的个人勾选。');
    const response = await demo.app.inject(get);
    const body = response.json();
    body.assignment.id = 'tsk_demo_rich';
    body.assignment.revisions[0].id = revisionId;
    save('assistant-rich-deliverable', { ...get, url: sampleBase }, { status: response.statusCode, body }, '原待办内的六种交付块及单独保存的主人勾选。');
  } finally {
    await demo.close();
  }
}

await built.close();

execFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'node_modules', '.bin', 'openapi-typescript'), [join(root, 'openapi.json'), '-o', join(root, 'api-types.ts')], { stdio: 'inherit' });
console.log(`contracts written to ${root}`);
