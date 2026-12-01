import { deflateRawSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { makeApp } from '../../../backend/test/helpers';
import { LiveContext } from '../live/api';
import { JournalPage, JournalEditPage, LedgerPage, TransactionDetailPage, SubscriptionsPage, RenewalPage, FootprintsPage, HealthPage } from '../live/Life';
import { pickDate, pickDateTime } from './pickers';
import { AlertsPage, AppsPage, DeviceDetailPage, DevicesPage, EventDetailPage, RoutesPage, TailscalePage } from '../live/Homelab';

let server;
let writes;
let reads;
// Picking a bill previews it at once; a bill without an official summary is opted in only after its details are opened.
const pickBill = (file) => fireEvent.change(screen.getByLabelText('账单文件'), { target: { files: [file] } });
function optIn() {
  fireEvent.click(screen.getByText(/查看明细/));
  fireEvent.click(screen.getByRole('checkbox', { name: '选入本次导入' }));
}
function open(path) {
  return render(<LiveContext value={{ownerId: 'owner-local', localSimulation: true}}><MemoryRouter initialEntries={[path]}><Routes>
    <Route path="/journal" element={<JournalPage />} /><Route path="/journal/:entryId/edit" element={<JournalEditPage />} />
    <Route path="/health" element={<HealthPage />} /><Route path="/footprints" element={<FootprintsPage />} /><Route path="/ledger" element={<LedgerPage />} /><Route path="/ledger/:txId/edit" element={<LedgerPage />} /><Route path="/ledger/new" element={<LedgerPage />} /><Route path="/ledger/:txId" element={<TransactionDetailPage />} />
    <Route path="/subscriptions" element={<SubscriptionsPage />} /><Route path="/subscriptions/:subId" element={<RenewalPage />} />
    <Route path="/tailscale" element={<TailscalePage />} /><Route path="/routes" element={<RoutesPage />} />
    <Route path="/devices" element={<DevicesPage />} /><Route path="/devices/:deviceId" element={<DeviceDetailPage />} /><Route path="/apps" element={<AppsPage />} />
    <Route path="/messages/alerts" element={<AlertsPage />} /><Route path="/events/:eventId" element={<EventDetailPage />} />
  </Routes></MemoryRouter></LiveContext>);
}

describe('生活、资产与告警的本地接口联调', () => {
  beforeEach(async () => {
    sessionStorage.clear();
    server = await makeApp();
    writes = [];
    reads = [];
    vi.stubGlobal('fetch', async (url, init = {}) => {
      if (init.method === 'GET' || !init.method) reads.push(url);
      if (init.method !== 'GET') writes.push({ path: url, method: init.method, headers: init.headers, body: init.body });
      const reply = await server.app.inject({ method: init.method, url, headers: init.headers, payload: init.body });
      return new Response(reply.payload, { status: reply.statusCode, headers: reply.headers });
    });
  });
  afterEach(async () => { cleanup(); vi.unstubAllGlobals(); await server?.close(); });

  it('从助手引用打开指定来源的小时步数和命名地点',async()=>{
    const view=open('/health?record=2026-11-19%2Fmanual%2F8');
    expect(await screen.findByText('2026-11-19 08:00')).toBeVisible();
    expect(await screen.findByText('1,100 步')).toBeVisible();
    expect(reads).toContain('/v1/life/health/record?date=2026-11-19&source=manual&hour=8');
    view.unmount();
    open('/footprints?place=plc_dorm');
    expect(await screen.findByRole('heading',{name:'我的地点'})).toBeVisible();
    expect(await screen.findByText('位置已模糊')).toBeVisible();
    expect(writes.filter(w=>['PUT','POST','DELETE','PATCH'].includes(w.method))).toHaveLength(0);
  });

  it('保留本机日记与另一端版本，刷新后仍可明确选用草稿再完成', async () => {
    const view = open('/journal');
    fireEvent.click(await screen.findByRole('link', { name: '写今天的日记' }));
    const body = await screen.findByLabelText('正文');
    await server.send('PATCH', '/v1/life/journal/jrn_1119', { body: '另一端的新正文' });
    fireEvent.change(body, { target: { value: '本机保留的正文' } });
    expect(await screen.findByText('另一端的新正文')).toBeVisible();
    expect(body).toHaveValue('本机保留的正文');
    expect(writes[0].headers['If-Match']).toBe('"1"');
    view.unmount();
    open('/journal/jrn_1119/edit');
    expect(await screen.findByLabelText('正文')).toHaveValue('本机保留的正文');
    fireEvent.click(await screen.findByRole('button', { name: '保存我的版本' }));
    fireEvent.click(screen.getByRole('button', { name: '完成' }));
    expect(await screen.findByRole('heading', { name: '日记', exact: true })).toBeVisible();
    const saved = (await server.get('/v1/life/journal/jrn_1119')).body;
    expect(saved).toMatchObject({ status: 'final', body: '本机保留的正文' });
    expect(sessionStorage.getItem('stone.journal.owner-local.jrn_1119')).toBeNull();
  });

  it('草稿 A 在途时输入 B，完成需等到 A 的回执后保存 B', async () => {
    const deliver = globalThis.fetch;
    let acknowledge;
    let writesSeen = 0;
    vi.stubGlobal('fetch', async (url, init) => {
      const reply = await deliver(url, init);
      if (init.method === 'PATCH' && ++writesSeen === 1) {
        await new Promise(resolve => { acknowledge = resolve; });
      }
      return reply;
    });
    open('/journal/jrn_1119/edit');
    const field = await screen.findByLabelText('正文');
    fireEvent.change(field, { target: { value: '第一段' } });
    await waitFor(() => expect(acknowledge).toBeTypeOf('function'));
    fireEvent.change(field, { target: { value: '第一段和第二段' } });
    fireEvent.click(screen.getByRole('button', { name: '完成' }));
    expect((await server.get('/v1/life/journal/jrn_1119')).body.body).toBe('第一段');
    acknowledge();
    expect(await screen.findByRole('heading', { name: '日记', exact: true })).toBeVisible();
    expect(writes.map(w => w.headers['If-Match'])).toEqual(['"1"', '"2"']);
    expect((await server.get('/v1/life/journal/jrn_1119')).body).toMatchObject({ body: '第一段和第二段', status: 'final' });
  });

  it('个人提醒只写入提醒记录，版本使用提醒自己的版本号', async () => {
    const { body: { items } } = await server.get('/v1/subscriptions');
    const sub = items[0];
    await server.send('PUT', '/v1/subscriptions/' + sub.id + '/reminder', { offsetDays: 2 });
    const before = (await server.get('/v1/ledger/summary')).body;
    open('/subscriptions');
    fireEvent.click(await screen.findByRole('link', { name: new RegExp(sub.name + '.*' + '下次续费') }));
    fireEvent.change(await screen.findByLabelText(/提前提醒的天数/), { target: { value: '7' } });
    fireEvent.click(screen.getByRole('button', { name: '保存提醒' }));
    expect(await screen.findByText('已保存 · 提前 7 天提醒')).toBeVisible();
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ path: '/v1/subscriptions/' + sub.id + '/reminder', method: 'PUT', headers: { 'If-Match': '"2"' }, body: '{"offsetDays":7}' });
    expect((await server.get('/v1/subscriptions/' + sub.id)).body).toMatchObject({ version: sub.version, nextRenewalDate: sub.nextRenewalDate, reminder: { version: 3, offsetDays: 7 } });
    expect((await server.get('/v1/ledger/summary')).body).toEqual(before);
  });

  it('从线上告警切换事件、核对独立趋势、返回筛选并只处理选中事件', async () => {
    open('/messages/alerts');
    fireEvent.click(await screen.findByRole('button', { name: /api-gateway 延迟/ }));
    expect(await screen.findByRole('img', { name: /p99 延迟/ })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /存储空间不足/ }));
    expect(await screen.findByText('此事件暂无趋势采样')).toBeVisible();
    expect(screen.queryByRole('img', { name: /p99 延迟/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^待处理 2$/ }));
    fireEvent.click(await screen.findByRole('button', { name: /存储空间不足/ }));
    fireEvent.click(await screen.findByRole('link', { name: '打开事件详情' }));
    expect(await screen.findByRole('heading', { name: '存储空间不足' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '标记已处理' }));
    expect(await screen.findByText(/手动标记已处理/)).toBeVisible();
    expect(writes.map(w => w.path)).toEqual(['/v1/homelab/events/evt_storage_low/resolve']);
    expect((await server.get('/v1/homelab/events/evt_sync_lag')).body.status).toBe('pending');
    fireEvent.click(screen.getByRole('link', { name: '返回线上告警' }));
    expect(await screen.findByRole('button', { name: '待处理 1' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(screen.getByRole('region', { name: '事件列表' })).queryByText('存储空间不足')).toBeNull();
  });

  it('设备概览：有告警的设备排在最前，线路图节点可读，手机按网络链路展示', async () => {
    const view = open('/devices');
    const list = await screen.findByRole('list', { name: '设备' });
    const names = within(list).getAllByRole('listitem').map(li => li.querySelector('.hl-name').textContent);
    expect(names[0]).toBe('存储服务器');
    expect(screen.getByText('4 台在线')).toBeVisible();
    expect(screen.getByText(/存储服务器有 2 条待处理告警/)).toBeVisible();
    expect(screen.getByRole('link', { name: '查看告警' })).toHaveAttribute('href', '/events?device=dev_nas&status=pending');
    const map = screen.getByRole('group', { name: '私有网络线路图' });
    expect(within(map).getByRole('link', { name: /^iPhone，在线，中继/ })).toHaveAttribute('href', '/devices/dev_iphone');
    expect(within(map).getByRole('link', { name: /^存储服务器，.*2 条待处理告警$/ })).toBeTruthy();
    expect(screen.queryByText('显卡')).toBeNull();
    view.unmount();
  });

  it('只采样过一次的手机显示芯片与上次采样，从未接入的设备折叠成一行', async () => {
    const tok = await server.send('POST', '/v1/ingest-tokens', { name: 'homelab test', scopes: ['homelab'] });
    const push = (url, payload) => server.app.inject({ method: 'POST', url, headers: { authorization: `Bearer ${tok.body.token}` }, payload });
    await push('/v1/ingest/homelab/inventory', { devices: [{ key: 'k70', name: '红米 K70', kind: 'phone' }] });
    const at = new Date(server.ctx.clock.now()).toISOString();
    expect((await push('/v1/ingest/homelab/heartbeat', { device: { key: 'i18', name: 'iPhone 18 Pro', kind: 'phone' }, at, cpuPercent: 18, memUsedGb: 5.2, memTotalGb: 12, diskUsedGb: 168, diskTotalGb: 256, cpuModel: '6 核 CPU', gpuModel: 'Apple A19 Pro GPU' })).statusCode).toBe(200);

    const view = open('/devices');
    const list = await screen.findByRole('list', { name: '设备' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows.at(-1).textContent).toContain('红米 K70');
    expect(within(rows.at(-1)).getByRole('link', { name: '查看接入方法' })).toBeTruthy();
    const phone = rows.find(r => r.textContent.includes('iPhone 18 Pro'));
    expect(within(phone).getByText('手机 · A19 Pro 芯片')).toBeVisible();
    expect(within(phone).getByText(/上次采样/)).toBeVisible();
    expect(screen.getByText(/1 台还没接入/)).toBeVisible();
    fireEvent.click(within(phone).getByRole('link', { name: 'iPhone 18 Pro' }));
    expect(await screen.findByText(/下面是上次采样/)).toBeVisible();
    expect(screen.queryByRole('img', { name: /^处理器，/ })).toBeNull();
    expect(screen.queryByText('显卡')).toBeNull();
    expect(screen.queryByText('图形')).toBeNull();
    expect(screen.getByText('A19 Pro')).toBeVisible();
    view.unmount();
  });

  it('多盘设备在概览显示总剩余与紧缺分区，过滤虚拟显卡，并在详情展开全部卷', async () => {
    const tok = await server.send('POST', '/v1/ingest-tokens', { name: 'homelab multidisk', scopes: ['homelab'] });
    const push = (url, payload) => server.app.inject({ method: 'POST', url, headers: { authorization: `Bearer ${tok.body.token}` }, payload });
    const at = new Date(server.ctx.clock.now()).toISOString();
    expect((await push('/v1/ingest/homelab/heartbeat', {
      device: { key: 'win-rig', name: 'Windows 多盘主机', kind: 'desktop' },
      at,
      cpuPercent: 19,
      cpuModel: 'AMD Ryzen 7 7800X3D 8-Core Processor',
      gpuModel: 'GameViewer Virtual Display Adapter / NVIDIA GeForce RTX 4060 Ti',
      memUsedGb: 17.1,
      memTotalGb: 31.2,
      disks: [
        { id: 'c', name: 'C: 系统', usedGb: 230.3, totalGb: 238 },
        { id: 'd', name: 'D: 数据', usedGb: 512, totalGb: 1024 },
        { id: 'e', name: 'E: 素材', usedGb: 200, totalGb: 1024 },
      ],
    })).statusCode).toBe(200);

    const view = open('/devices');
    const list = await screen.findByRole('list', { name: '设备' });
    const row = within(list).getAllByRole('listitem').find(r => r.textContent.includes('Windows 多盘主机'));
    expect(within(row).getByText('台式机 · NVIDIA GeForce RTX 4060 Ti')).toBeVisible();
    expect(within(row).getByText('总剩余 1.3 TB')).toBeVisible();
    expect(within(row).getByText('C: 系统 · 剩余 7.7 GB')).toBeVisible();
    fireEvent.click(within(row).getByRole('link', { name: 'Windows 多盘主机' }));
    expect(await screen.findByText('共 3 个卷 · 942.3 GB / 2.2 TB')).toBeVisible();
    expect(screen.getByText('C: 系统')).toBeVisible();
    expect(screen.getByText('D: 数据')).toBeVisible();
    expect(screen.getByText('E: 素材')).toBeVisible();
    expect(screen.getByText('2.2 TB（3 个卷）')).toBeVisible();
    view.unmount();
  });

  it('设备详情切换时间范围会按范围读取，曲线和读数保持在屏', async () => {
    open('/devices/dev_win');
    expect(await screen.findByRole('img', { name: /^处理器，/ })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '24 小时' }));
    expect(screen.getByRole('img', { name: /^处理器，/ })).toBeVisible();
    await waitFor(() => expect(reads.some(u => String(u).includes('/v1/homelab/devices/dev_win?range=24h'))).toBe(true));
    await waitFor(() => expect(screen.getByRole('button', { name: '24 小时' })).toHaveAttribute('aria-pressed', 'true'));
    expect(await screen.findByRole('img', { name: /^处理器，/ })).toBeVisible();
  });

  it('从中继节点到设备详情，应用抽屉显示所选宿主，网络只读通路展示各自的采样', async () => {
    const view = open('/tailscale');
    const phone = (await screen.findByRole('heading', { name: 'iPhone' })).closest('section');
    expect(within(phone).getByText('中继')).toBeVisible();
    fireEvent.click(within(phone).getByRole('link', { name: '查看设备' }));
    expect(await screen.findByText('3.1 / 8 GB')).toBeVisible();
    expect(await screen.findByRole('img', { name: /^处理器，/ })).toBeVisible();
    expect(screen.queryByText('显卡')).toBeNull();
    view.unmount();
    const apps = open('/apps?device=dev_nas');
    expect(await screen.findByRole('button', { name: /文件服务/ })).toBeVisible();
    expect(screen.queryByRole('button', { name: /笔记服务/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /文件服务/ }));
    const drawer = await screen.findByRole('dialog');
    expect(await within(drawer).findByRole('link', { name: /查看宿主设备 · 存储服务器/ })).toHaveAttribute('href', '/devices/dev_nas');
    expect(within(drawer).getByRole('link', { name: /存储空间不足/ })).toHaveAttribute('href', '/events/evt_storage_low');
    apps.unmount();
    open('/routes');
    expect(await screen.findByRole('img', { name: /代理服务延迟/ })).toBeVisible();
    expect(screen.getByRole('img', { name: /主路由延迟/ })).toBeVisible();
    expect(writes).toHaveLength(0);
  });

  it('路由与代理：无 WebGL 时降级为二维图；推荐与异常编码、链路抽屉、节点方格与到期关联', async () => {
    open('/routes');
    expect(await screen.findByText('当前在用 VPS → 住宅 IP-2 · 89 分，也是此刻最稳的')).toBeVisible();
    const chart = screen.getByRole('group', { name: '代理链路航线图' }); // jsdom has no WebGL → 2D chart
    expect(within(chart).getAllByRole('link')).toHaveLength(5);
    expect(within(chart).getByRole('link', { name: '机场乙·日本，中断，暂无采样，丢包 100%' })).toBeVisible();
    expect(document.querySelectorAll('.rt-packet')).toHaveLength(0); // no motion preference in jsdom: packets stay off
    expect(document.querySelectorAll('.rt-cut')).toHaveLength(1);
    expect(screen.queryByText('尚无通路记录。')).toBeNull();

    fireEvent.click(within(screen.getByRole('group', { name: '链路' })).getByRole('link', { name: /VPS → 住宅 IP-2/ }));
    const drawer = await screen.findByRole('dialog');
    await waitFor(() => expect(within(drawer).getByRole('heading', { name: 'VPS → 住宅 IP-2' })).toBeVisible()); // the sheet fades in
    expect(await within(drawer).findByRole('img', { name: '89 分，优秀' })).toBeVisible();
    expect(within(drawer).getByText('IP 纯净度', { selector: 'h3' })).toBeVisible();
    expect(await within(drawer).findByText('洛杉矶 · Spectrum · 住宅 · 风险低')).toBeVisible();
    expect(within(drawer).getByText('约 3 ms')).toBeVisible();
    fireEvent.click(within(drawer).getByRole('button', { name: '24 小时' }));
    await waitFor(() => expect(reads.some(u => String(u).includes('/v1/homelab/proxy/routes/vps-res2?range=24h'))).toBe(true));
    fireEvent.click(within(drawer).getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.click(screen.getByRole('link', { name: '东京 01，正常，64 ms' }));
    const node = await screen.findByRole('dialog');
    const nodeTitle = await within(node).findByRole('heading', { name: '机场甲 · 东京 01' });
    await waitFor(() => expect(nodeTitle).toBeVisible());
    fireEvent.click(within(node).getByRole('button', { name: '关闭' }));
    expect(writes).toHaveLength(0);

    fireEvent.click(within(screen.getByRole('group', { name: '链路' })).getByRole('link', { name: /VPS 直出/ }));
    const sheet = await screen.findByRole('dialog');
    const pick = await within(sheet).findByLabelText('VPS · 洛杉矶 的到期日来自');
    await waitFor(() => expect(within(pick).getAllByRole('option').length).toBeGreaterThan(1));
    const cloud = within(pick).getByRole('option', { name: /云存储/ });
    fireEvent.change(pick, { target: { value: cloud.value } });
    await waitFor(() => expect(writes.map(w => `${w.method} ${w.path} ${w.headers['If-Match']}`)).toEqual(['PUT /v1/homelab/proxy/services/vps-lax/subscription "0"']));
    expect(await within(sheet).findByRole('link', { name: '11 月 25 日到期' })).toHaveAttribute('href', expect.stringContaining('/subscriptions/'));
  });

  it('路由与代理：当前梯子质量卡、链路行分数与标签、立即检测只写一条请求', async () => {
    open('/routes');
    const card = await screen.findByRole('region', { name: '当前梯子' });
    expect(within(card).getByRole('img', { name: '89 分，优秀' })).toBeVisible();
    expect(within(card).getByRole('button', { name: 'VPS → 住宅 IP-2' })).toBeVisible();
    expect(within(card).getByRole('list', { name: '扣分最多' }).textContent).toContain('系统时区与出口相差 16 小时');
    expect(within(card).getByText('环境一致', { selector: 'dt' })).toBeVisible();
    fireEvent.click(within(card).getByText(/展开全部检测/));
    expect(within(card).getByText(/^综合风险 \d+ \/ 100$/)).toBeVisible();

    const rows = within(screen.getByRole('group', { name: '链路' }));
    expect(rows.getByText('当前')).toBeVisible();
    expect(rows.getAllByText('Claude 213 ms · 美国')[0]).toBeVisible();
    expect(rows.getByText('Claude 跳转地区不可用')).toBeVisible();
    expect(rows.getByRole('img', { name: '30 分，风险高' })).toBeVisible();
    expect(rows.getByText('Claude 跳转到地区不可用页面')).toBeVisible();
    expect(screen.queryByRole('img', { name: /近一小时延迟/ })).toBeNull(); // the old sparkline is gone

    fireEvent.click(within(card).getByRole('button', { name: '立即检测' }));
    await waitFor(() => expect(writes.map(w => `${w.method} ${w.path}`)).toEqual(['POST /v1/homelab/proxy/check-requests']));
    expect(writes[0].headers['Idempotency-Key']).toBeTruthy();
    expect(await within(card).findByText('已请求，等 Mac 接手')).toBeVisible();
    expect(within(card).getByRole('button', { name: '检测中' })).toBeDisabled();
  });

  it('路由与代理：住宅 IP 变成机房后顶部换成异常一句话，节点带提醒外圈', async () => {
    const tok = await server.send('POST', '/v1/ingest-tokens', { name: 'proxy probe', scopes: ['homelab'] });
    const report = await server.app.inject({ method: 'POST', url: '/v1/ingest/homelab/proxy', headers: { authorization: `Bearer ${tok.body.token}` }, payload: {
      services: [{ key: 'vps', kind: 'vps', name: 'VPS · 洛杉矶', regionLabel: '洛杉矶' }, { key: 'res', kind: 'residential', name: '住宅 IP-2', regionLabel: '洛杉矶' }],
      nodes: [{ key: 'vps-1', serviceKey: 'vps', name: 'VPS', regionCode: 'US-LAX', pinned: true, status: 'ok', latencyMs: 160 },
        { key: 'res-1', serviceKey: 'res', name: '住宅 IP-2', regionCode: 'US-LAX', pinned: true, status: 'ok' }],
      routes: [{ key: 'vps-res', name: 'VPS → 住宅 IP-2', hops: ['vps-1', 'res-1'], target: 'claude', status: 'ok', latencyMs: 170,
        egress: { countryCode: 'US', city: '洛杉矶', org: 'Cloud Co', kind: 'datacenter', riskScore: 80 } }],
    } });
    expect(report.statusCode).toBe(200);
    open('/routes');
    await waitFor(() => expect(document.querySelector('.rt-attention')).toHaveTextContent('住宅 IP-2 被识别为机房 IP查看'));
    expect(within(document.querySelector('.rt-attention')).getByRole('link', { name: '查看' })).toHaveAttribute('href', expect.stringMatching(/^\/events\//));
    expect(document.querySelectorAll('.rt-ring')).toHaveLength(1);
    expect(within(screen.getByRole('group', { name: '服务' })).getByRole('link', { name: '住宅 IP-2 被识别为机房 IP' })).toBeVisible();
  });

  it('应用页按异常优先排序，支持筛选异常与详情时间范围切换，并诚实降级过期服务', async () => {
    const view = open('/apps');
    const list = await screen.findByRole('list', { name: '应用' });
    const names = within(list).getAllByRole('listitem').map(li => li.querySelector('.hl-name').textContent);
    expect(names[0]).toBe('文件服务');
    expect(screen.getByText(/文件服务当前延迟偏高/)).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: /^仅看异常/ }));
    expect(within(screen.getByRole('list', { name: '应用' })).getAllByRole('listitem')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '文件服务' }));
    const sheet = await screen.findByRole('dialog');
    const chart = await within(sheet).findByRole('img', { name: /^响应延迟，/ });
    await waitFor(() => expect(chart).toBeVisible()); // the sheet fades in
    fireEvent.click(within(sheet).getByRole('button', { name: '24 小时' }));
    await waitFor(() => expect(reads.some(u => String(u).includes('/v1/homelab/apps/app_files?range=24h'))).toBe(true));
    expect(within(sheet).getByRole('img', { name: /^响应延迟，/ })).toBeVisible();
    view.unmount();

    // Empty state hides the filter bar and shows a direct link to devices.
    server.ctx.db.run('DELETE FROM hl_apps');
    const empty = open('/apps');
    expect(await screen.findByText('还没有服务')).toBeVisible();
    expect(screen.queryByRole('button', { name: '所有设备' })).toBeNull();
    expect(screen.getByRole('link', { name: '查看设备概览' })).toHaveAttribute('href', '/devices');
    empty.unmount();
  });

  it('足迹已提交但未收到响应时，重试相同内容复用幂等键', async () => {
    const deliver = globalThis.fetch;
    let dropped = false;
    vi.stubGlobal('fetch', async (url, init) => {
      const reply = await deliver(url, init);
      if (!dropped && init.method === 'POST' && url === '/v1/life/footprints') {
        dropped = true;
        throw new Error('模拟返回中断');
      }
      return reply;
    });
    open('/footprints');
    fireEvent.click(await screen.findByRole('button', { name: '记一个地点' }));
    fireEvent.change(await screen.findByLabelText('地点名称'), { target: { value: '虚构阅览室' } });
    fireEvent.click(screen.getByRole('button', { name: '添加记录' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('网络中断');
    fireEvent.click(screen.getByRole('button', { name: '添加记录' }));
    expect(await screen.findByText('虚构阅览室')).toBeVisible();
    const visits = writes.filter(w => w.path === '/v1/life/footprints');
    expect(visits).toHaveLength(2);
    expect(visits[1].headers['Idempotency-Key']).toEqual(visits[0].headers['Idempotency-Key']);
    const list = (await server.get('/v1/life/footprints')).body.days.flatMap(d => d.items);
    expect(list.filter(item => item.place === '虚构阅览室')).toHaveLength(1);
  });

  it('足迹当天没有位置记录时，仍打开深圳地图', async () => {
    server.ctx.db.run('DELETE FROM footprint_points WHERE ts >= ?', [Date.parse('2026-11-19T00:00:00+08:00')]);
    open('/footprints');
    expect(await screen.findByText('这一天没有位置记录')).toBeVisible();
    expect(screen.getByTitle('深圳地图')).toHaveAttribute('src', '/footprint-map.html');
  });

  it('足迹今天：三个数字与竖向时间线，点地点或行程会选中，宿舍附近不画路线', async () => {
    open('/footprints');
    expect(await screen.findByText('6,240')).toBeVisible();
    const mapFrame = screen.getByTitle(/的路线/);
    expect(mapFrame).toHaveAttribute('sandbox', 'allow-scripts');
    expect(mapFrame).toHaveAttribute('src', '/footprint-map.html');
    expect(screen.getByText('距目标还差 1,760')).toBeVisible();
    expect(screen.getByText('个地点')).toBeVisible();
    const timeline = screen.getByRole('region', { name: '时间线' });
    const library = within(timeline).getByRole('button', { name: '图书馆，08:08–11:40，3 小时 33 分' });
    expect(within(timeline).getAllByText('学校').length).toBeGreaterThan(0);
    fireEvent.click(library);
    expect(library).toHaveAttribute('aria-pressed', 'true');
    const walks = within(timeline).getAllByRole('button', { name: /^步行 / });
    expect(walks.length).toBeGreaterThan(2);
    fireEvent.click(walks[0]);
    expect(walks[0]).toHaveAttribute('aria-pressed', 'true');
    expect(library).toHaveAttribute('aria-pressed', 'false');
    // Newest first by default; the toggle flips the order.
    const firstName = () => within(timeline).getAllByRole('button', { name: /，\d{2}:\d{2}–/ })[0].getAttribute('aria-label');
    expect(firstName()).toMatch(/^宿舍，12:38/);
    fireEvent.click(within(timeline).getByRole('button', { name: /最新在前/ }));
    expect(firstName()).toMatch(/^宿舍，00:00/);
    expect(screen.getByRole('region', { name: '这一天走过的路' })).toBeVisible();
    expect(screen.getByLabelText(/宿舍和家附近已模糊/)).toBeInTheDocument();
    expect(reads).toContain('/v1/life/footprints/day');
  });

  it('足迹可翻到前一天，并在课表教室里认出当时的课', async () => {
    open('/footprints?date=2026-11-17');
    expect(await screen.findByText('机器学习 · N203')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '后一天' }));
    expect(await screen.findByText('11 月 18 日 星期三')).toBeVisible();
  });

  it('把停留点记为我的地点后，下次直接用这个名字', async () => {
    open('/footprints');
    fireEvent.click(await screen.findByRole('button', { name: '图书馆的操作' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: '记为我的地点' }));
    fireEvent.change(await screen.findByLabelText('名称'), { target: { value: '老位置' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByRole('button', { name: /^老位置，08:08/ })).toBeVisible();
    expect(writes.find(w => w.path === '/v1/life/footprints/places')?.method).toBe('POST');
  });

  it('一生：列出旅程与点亮的省份，首次到达香港只播一次并回执', async () => {
    open('/footprints');
    expect(await screen.findByRole('heading', { name: '去过的地方' })).toBeVisible();
    expect(await screen.findByText('从深圳出发，6 座城市、5 个省份、2 个国家和地区')).toBeVisible();
    expect(screen.getByRole('button', { name: '东京，2026 年 3 月 12 日–17 日' })).toBeVisible();
    expect(within(screen.getByRole('group', { name: '旅程' })).getByText('即将出发')).toBeVisible();
    const lit = within(screen.getByRole('list', { name: '省份' })).getAllByText('已点亮');
    expect(lit).toHaveLength(5);
    expect(await screen.findByText('第 6 座城市 · 香港')).toBeVisible();
    await waitFor(() => expect(writes.filter(w => w.path === '/v1/life/footprints/celebrations/ack')).toHaveLength(1));
    expect(JSON.parse(writes.find(w => w.path === '/v1/life/footprints/celebrations/ack').body).keys).toEqual(['city:hongkong', 'province:HK']);
    expect((await server.get('/v1/life/footprints/atlas')).body.celebrations).toEqual([]);
    expect(screen.getByText('≈ 深圳走到上海')).toBeVisible();
    expect(screen.getByRole('img', { name: /过去一年每天的步数/ })).toBeInTheDocument();
  });

  it('一生：打开旅程看每一天，改名带版本号', async () => {
    open('/footprints');
    fireEvent.click(await screen.findByRole('button', { name: '东京，2026 年 3 月 12 日–17 日' }));
    const sheet = await screen.findByRole('dialog', { name: '东京' });
    const leg = await within(sheet).findByText('ZH 9071 深圳宝安 → 东京成田');
    await waitFor(() => expect(leg).toBeVisible()); // the sheet fades in
    expect(within(sheet).getByText('新宿御苑、涩谷十字路口')).toBeVisible();
    fireEvent.click(within(sheet).getByRole('button', { name: '改名' }));
    fireEvent.change(within(sheet).getByLabelText('旅程名称'), { target: { value: '东京 · 看樱花' } });
    fireEvent.click(within(sheet).getByRole('button', { name: '保存' }));
    await waitFor(() => expect(writes.some(w => w.method === 'PATCH' && w.path.startsWith('/v1/life/footprints/trips/'))).toBe(true));
    const patch = writes.find(w => w.method === 'PATCH' && w.path.startsWith('/v1/life/footprints/trips/'));
    expect(patch.headers['If-Match']).toMatch(/^"\d+"$/);
    expect(await screen.findByRole('button', { name: /^东京 · 看樱花，/ })).toBeVisible();
  });

  it('一生：补录一段旅程后点亮对应省份', async () => {
    open('/footprints');
    fireEvent.click(await screen.findByRole('button', { name: '补录旅程' }));
    const sheet = await screen.findByRole('dialog', { name: '补录旅程' });
    fireEvent.change(within(sheet).getByLabelText('城市'), { target: { value: '西' } });
    fireEvent.click(await within(sheet).findByRole('button', { name: /西安/ }));
    pickDate(within(sheet).getByLabelText('出发'), '2026-05-01');
    fireEvent.click(within(sheet).getByRole('button', { name: '添加旅程' }));
    expect(await screen.findByRole('button', { name: '西安，2026 年 5 月 1 日' })).toBeVisible();
    expect(within(screen.getByRole('list', { name: '省份' })).getAllByText('已点亮')).toHaveLength(6);
  });

  it('同一账单文件重新预览时显示零新增，确认前不计入总额', async () => {
    const rows = [
      '交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号,商户单号,备注',
      '2026-11-18 12:05:00,商户消费,虚构食堂,午餐,支出,¥15.50,零钱,支付成功,4200001,M1,/'
    ];
    const file = new File([rows.join('\n')], '模拟微信账单.csv', { type: 'text/csv' });
    const view = open('/ledger');
    await screen.findByLabelText('账单文件');
    pickBill(file);
    expect(await screen.findByText('预计新增 1 笔 · 重复 0 笔')).toBeVisible();
    expect((await server.get('/v1/ledger/summary')).body.expense.cents).toBe(14200);
    expect(screen.getByRole('button', { name: '确认导入' })).toBeDisabled();
    optIn();
    fireEvent.click(screen.getByRole('button', { name: '确认导入' }));
    expect(await screen.findByText('已导入 1 笔 · 重复 0 笔')).toBeVisible();
    view.unmount();
    open('/ledger');
    await screen.findByLabelText('账单文件');
    pickBill(file);
    expect(await screen.findByText('预计新增 0 笔 · 重复 1 笔')).toBeVisible();
    expect((await server.get('/v1/ledger/summary')).body.expense.cents).toBe(15750);
  });

  it('有官方汇总且差一分时，保留明细、禁用确认并可放弃', async () => {
    const csv = [
      '支出：1笔 10.01元',
      '交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号',
      '2026-11-18 10:00:00,商户消费,食堂,午餐,支出,10.00,零钱,支付成功,T100',
    ].join('\n');
    open('/ledger');
    await screen.findByLabelText('账单文件');
    pickBill(new File([csv], '微信支付.csv'));
    expect(await screen.findByRole('alert')).toHaveTextContent('¥0.01');
    expect(screen.getByRole('checkbox', { name: '选入本次导入' })).toBeDisabled();
    expect(screen.getByText(/午餐 · 餐饮/)).toBeVisible();
    expect(screen.getByRole('button', { name: '确认导入' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '放弃导入' }));
    expect(await screen.findByText('已放弃 1 笔 · 重复 0 笔')).toBeVisible();
    expect((await server.get('/v1/ledger/summary?month=2026-11')).body.expense.cents).toBe(14200);
  });

  it('支付宝账单支持预览收支合计、放弃不入账、确认入账与 ZIP 提示', async () => {
    const rows = [
      '支付宝（中国）网络技术有限公司  电子客户回单',
      '交易时间,交易分类,交易对方,对方账号,商品说明,收/支,金额,收/付款方式,交易状态,交易订单号,商家订单号,备注',
      '2026-11-18 19:20:05,餐饮美食,某某小馆,m***,晚餐,支出,36.45,余额宝,交易成功,2026111822001488776655443322\t,M1\t,',
      '2026-11-14 16:40:00,退款,某书店,b***,退款-教材差价,收入,25.00,余额,退款成功,2026111422001488776655443318_R1\t,M2\t,',
      '2026-11-13 20:00:00,信用借还,花呗,/,花呗主动还款,不计收支,200.00,储蓄卡,还款成功,2026111322001488776655443317\t,/,/',
    ];
    const csvFile = new File([rows.join('\r\n')], '支付宝交易明细.csv', { type: 'text/csv' });
    open('/ledger');
    await screen.findByLabelText('账单文件');

    // An unreadable .zip explains itself (official ZIPs are unpacked in the browser)
    const zipFile = new File(['PK\x03\x04'], 'alipay.zip', { type: 'application/zip' });
    pickBill(zipFile);
    expect(await screen.findByRole('alert')).toHaveTextContent('ZIP');

    // Preview Alipay CSV, inspect expense & income totals, then discard without touching ledger
    pickBill(csvFile);
    expect(await screen.findByText('来源：支付宝 · 识别 2 笔')).toBeVisible();
    expect(screen.getByText('预计新增 2 笔 · 重复 0 笔')).toBeVisible();
    expect(screen.getByText('预计支出 ¥36.45 · 预计收入 ¥25.00')).toBeVisible();
    expect(screen.getByText('不计收支（转账、提现等） · 1 笔')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: '放弃导入' }));
    expect(await screen.findByText('已放弃 2 笔 · 重复 0 笔')).toBeVisible();
    expect((await server.get('/v1/ledger/summary?month=2026-11')).body.expense.cents).toBe(14200);

    // Re-preview after discard, confirm, and verify ledger summary updates
    pickBill(csvFile);
    expect(await screen.findByText('预计新增 2 笔 · 重复 0 笔')).toBeVisible();
    optIn();
    fireEvent.click(screen.getByRole('button', { name: '确认导入' }));
    expect(await screen.findByText('已导入 2 笔 · 重复 0 笔')).toBeVisible();
    expect(screen.getByText('入账支出 ¥36.45 · 入账收入 ¥25.00')).toBeVisible();
    const after = (await server.get('/v1/ledger/summary?month=2026-11')).body;
    expect(after.expense.cents).toBe(14200 + 3645);
    expect(after.income.cents).toBe(2500);

    // Re-previewing the same file immediately shows 0 new and 2 duplicates
    pickBill(csvFile);
    expect(await screen.findByText('预计新增 0 笔 · 重复 2 笔')).toBeVisible();
  });

  it('微信支付 XLSX 账单支持直传预览、放弃、确认、重复零新增及旧版 .xls 提示', async () => {
    function makeSimpleXlsx(rows) {
      const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const col = (i) => String.fromCharCode(65 + i);
      const sheetRows = rows
        .map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => `<c r="${col(ci)}${ri + 1}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`).join('')}</row>`)
        .join('');
      const files = [
        ['xl/workbook.xml', '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>'],
        ['xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'],
        ['xl/worksheets/sheet1.xml', `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows}</sheetData></worksheet>`],
      ];
      const locals = [];
      const centrals = [];
      let offset = 0;
      for (const [name, content] of files) {
        const nameBuf = Buffer.from(name, 'utf8');
        const raw = Buffer.from(content, 'utf8');
        const comp = deflateRawSync(raw);
        const lh = Buffer.alloc(30);
        lh.writeUInt32LE(0x04034b50, 0);
        lh.writeUInt16LE(20, 4);
        lh.writeUInt16LE(8, 8);
        lh.writeUInt32LE(comp.length, 18);
        lh.writeUInt32LE(raw.length, 22);
        lh.writeUInt16LE(nameBuf.length, 26);
        const lb = Buffer.concat([lh, nameBuf, comp]);
        locals.push(lb);
        const cd = Buffer.alloc(46);
        cd.writeUInt32LE(0x02014b50, 0);
        cd.writeUInt16LE(20, 4);
        cd.writeUInt16LE(20, 6);
        cd.writeUInt16LE(8, 10);
        cd.writeUInt32LE(comp.length, 20);
        cd.writeUInt32LE(raw.length, 24);
        cd.writeUInt16LE(nameBuf.length, 28);
        cd.writeUInt32LE(offset, 42);
        centrals.push(Buffer.concat([cd, nameBuf]));
        offset += lb.length;
      }
      const cdBuf = Buffer.concat(centrals);
      const eocd = Buffer.alloc(22);
      eocd.writeUInt32LE(0x06054b50, 0);
      eocd.writeUInt16LE(files.length, 8);
      eocd.writeUInt16LE(files.length, 10);
      eocd.writeUInt32LE(cdBuf.length, 12);
      eocd.writeUInt32LE(offset, 16);
      return Buffer.concat([...locals, cdBuf, eocd]);
    }

    const xlsxBytes = makeSimpleXlsx([
      ['微信支付账单明细'],
      ['交易时间', '交易类型', '交易对方', '商品', '收/支', '金额(元)', '支付方式', '当前状态', '交易单号', '商户单号', '备注'],
      ['2026-11-18 12:05:00', '商户消费', '南区食堂', '午饭', '支出', '¥16.50', '零钱', '支付成功', '4200002345202611181234567890', 'M1', '/'],
      ['2026-11-18 12:05:00', '商户消费', '南区食堂', '午饭', '支出', '¥16.50', '零钱', '支付成功', '4200002345202611181234567891', 'M2', '/'],
      ['2026-11-17 18:00:00', '微信红包', '/', '/', '收入', '¥12.00', '/', '已存入零钱', '1000039901202611171234567892', '/', '/'],
      ['2026-11-16 09:00:00', '转入零钱通', '零钱通', '/', '/', '¥200.00', '零钱', '支付成功', '4200002345202611161234567893', '/', '/'],
    ]);
    const xlsxFile = new File([xlsxBytes], '微信支付账单流水文件.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });

    open('/ledger');
    const input = await screen.findByLabelText('账单文件');
    expect(input).toHaveAttribute('accept', expect.stringContaining('.xlsx'));

    // Reject legacy .xls with clear guidance
    const xlsFile = new File([new Uint8Array([0xd0, 0xcf, 0x11, 0xe0])], 'legacy.xls', { type: 'application/vnd.ms-excel' });
    pickBill(xlsFile);
    expect(await screen.findByRole('alert')).toHaveTextContent('.xls');

    // Preview WeChat Pay XLSX
    pickBill(xlsxFile);
    expect(await screen.findByText('来源：微信支付 · 识别 3 笔')).toBeVisible();
    expect(screen.getByText('预计新增 3 笔 · 重复 0 笔')).toBeVisible();
    expect(screen.getByText('预计支出 ¥33.00 · 预计收入 ¥12.00')).toBeVisible();
    expect(screen.getByText('不计收支（零钱通、理财等） · 1 笔')).toBeVisible();

    // Discard does not write
    fireEvent.click(screen.getByRole('button', { name: '放弃导入' }));
    expect(await screen.findByText('已放弃 3 笔 · 重复 0 笔')).toBeVisible();
    expect((await server.get('/v1/ledger/summary?month=2026-11')).body.expense.cents).toBe(14200);

    // Re-preview & confirm
    pickBill(xlsxFile);
    expect(await screen.findByText('预计新增 3 笔 · 重复 0 笔')).toBeVisible();
    optIn();
    fireEvent.click(screen.getByRole('button', { name: '确认导入' }));
    expect(await screen.findByText('已导入 3 笔 · 重复 0 笔')).toBeVisible();
    expect(screen.getByText('入账支出 ¥33.00 · 入账收入 ¥12.00')).toBeVisible();
    const after = (await server.get('/v1/ledger/summary?month=2026-11')).body;
    expect(after.expense.cents).toBe(14200 + 3300);
    expect(after.income.cents).toBe(1200);

    // Re-previewing same XLSX shows 0 new, 3 duplicates
    pickBill(xlsxFile);
    expect(await screen.findByText('预计新增 0 笔 · 重复 3 笔')).toBeVisible();
  });

  it('账单预览展示官方汇总 0 分核对一致与 1 分差异预警', async () => {
    const matchedRows = [
      '支付宝（中国）网络技术有限公司  电子客户回单',
      '共2笔记录',
      '已收入：1笔 25.00元',
      '已支出：1笔 36.45元',
      '交易时间,交易分类,交易对方,对方账号,商品说明,收/支,金额,收/付款方式,交易状态,交易订单号,商家订单号,备注',
      '2026-11-18 19:20:05,餐饮美食,某某小馆,m***,晚餐,支出,36.45,余额宝,交易成功,2026111822001488776655449901\t,M1\t,',
      '2026-11-14 16:40:00,退款,某书店,b***,退款-教材差价,收入,25.00,余额,退款成功,2026111422001488776655449902_R1\t,M2\t,',
    ];
    const mismatchRows = matchedRows.map((line) => line.replace('已支出：1笔 36.45元', '已支出：1笔 36.46元'));

    open('/ledger');
    await screen.findByLabelText('账单文件');

    pickBill(new File([matchedRows.join('\r\n')], 'alipay-matched.csv', { type: 'text/csv' }));
    expect(await screen.findByText(/与官方账单头核对一致（差 ¥0\.00）/)).toBeVisible();
    expect(screen.getByRole('checkbox', { name: '选入本次导入' })).toBeChecked();
    expect(screen.getByRole('button', { name: '确认导入' })).toBeEnabled();

    pickBill(new File([mismatchRows.join('\r\n')], 'alipay-mismatch.csv', { type: 'text/csv' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('与官方账单头存在差异');
    expect(alert).toHaveTextContent('¥0.01');
    expect(screen.getByRole('button', { name: '确认导入' })).toBeDisabled();
  });

  it('从明细编辑月份和时间，原有分类、账户和月度汇总正确回读', async () => {
    open('/ledger');
    fireEvent.click(await screen.findByRole('link', { name: /餐饮 · 午餐/ }));
    fireEvent.click(await screen.findByRole('link', { name: '编辑' }));
    const sheet = await screen.findByRole('dialog', { name: '编辑账单' });
    pickDateTime(await within(sheet).findByRole('button', { name: /更改时间/ }), '2026-12-01T00:30');
    fireEvent.click(within(sheet).getByRole('button', { name: '保存' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '编辑账单' })).toBeNull());
    expect(await screen.findByText(/12 月 1 日 00:30/)).toBeVisible();
    fireEvent.click(screen.getByRole('link', { name: '返回账本' }));
    expect(await screen.findByRole('button', { name: '2026 年 12 月' })).toBeInTheDocument();
    expect(await screen.findByText('¥18.00')).toBeVisible();
    const november = (await server.get('/v1/ledger/summary?month=2026-11')).body;
    expect(november.expense.cents).toBe(12400);
  });
});
