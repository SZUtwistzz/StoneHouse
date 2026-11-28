import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import sample from '../../../contracts/samples/16-campus-sources.json';
import { LiveAssignmentsPage, LiveCampusAccountPage } from './Campus';
import { LiveConnections } from './Messaging';
import { invalidate, LiveContext } from './api';

const base = '/v1/campus/changke';
const setup = {
  enabled: true, connected: false, status: 'unconfigured', lastSuccessAt: null as string | null,
  intervalMinutes: 180, lastErrorCode: null as string | null, lastNote: null as string | null, retryAvailableAt: null as string | null,
};
const course = { externalCourseId: 'course-1', name: '文学赏析', courseId: null, sourceUrl: 'https://lms.szu.edu.cn/course/1', status: 'ok', lastSuccessAt: '2026-11-20T13:00:00+08:00' };
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });

function openPage(handler: (path: string, init: RequestInit) => Response | Promise<Response>, items: unknown[] = [], sources = sample.response.body) {
  const fetch = vi.fn(async (path: string, init: RequestInit) => {
    if (path === '/v1/campus/sources') return json(sources);
    if (path === base + '/courses') return json({ items });
    return handler(path, init);
  });
  vi.stubGlobal('fetch', fetch);
  invalidate();
  render(<LiveContext value={{ ownerId: 'test-owner', localSimulation: false }}>
    <MemoryRouter initialEntries={['/campus']}><LiveCampusAccountPage /></MemoryRouter>
  </LiveContext>);
  return fetch;
}

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('空作业列表在首次读取前显示排期，收到成功的空列表后才显示没有作业', async () => {
  let synced = false;
  const nextReadAt = '2026-11-25T18:56:54+08:00';
  const fetch = vi.fn(async (path: string, init: RequestInit) => {
    expect(init.method).toBe('GET');
    if (path === '/v1/campus/assignments') return json({items: [], source: {
      ...sample.response.body.lms, demo: false, status: synced ? 'ok' : 'unverified',
      lastSuccessAt: synced ? nextReadAt : null, coverage: {total: 1, ok: synced ? 1 : 0, failed: []},
    }});
    if (path === base) return json({...setup, connected: true, status: 'pending', nextReadAt});
    throw Error('unexpected path');
  });
  vi.stubGlobal('fetch', fetch);
  render(<MemoryRouter><LiveAssignmentsPage /></MemoryRouter>);
  expect(await screen.findByText(/最早.*18:56/)).toBeVisible();
  expect(screen.queryByText('当前筛选下没有作业。')).toBeNull();
  expect(screen.getByRole('link', {name: '查看畅课连接'})).toHaveAttribute('href', '/campus');
  synced = true;
  act(() => invalidate());
  expect(await screen.findByText('当前筛选下没有作业。')).toBeVisible();
});

it('说明新加坡保存和学校手机验证，仅在本人确认后发出凭据，并立即清空输入', async () => {
  let state = { ...setup };
  let finish!: () => void;
  const fetch = openPage(async path => {
    if (path === base) return json(state);
    if (path === base + '/connect') {
      await new Promise<void>(resolve => { finish = resolve; });
      state = { ...setup, connected: true, status: 'pending' };
      return json(state);
    }
    throw Error('unexpected path');
  });
  fireEvent.click(await screen.findByRole('button', { name: '连接深大畅课' }));
  expect(screen.getByText(/Stone House.*新加坡.*加密保存/)).toBeVisible();
  expect(screen.getByText(/学校要求.*手机/)).toBeVisible();
  const account = screen.getByLabelText('深大统一身份认证账号');
  const password = screen.getByLabelText('深大统一身份认证密码');
  expect(password).toHaveAttribute('type', 'password');
  fireEvent.change(account, { target: { value: 'fixture-account' } });
  fireEvent.change(password, { target: { value: 'fixture-password' } });
  const submit = screen.getByRole('button', { name: '保存并开始同步' });
  expect(submit).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(submit);
  expect(account).toHaveValue('');
  expect(password).toHaveValue('');
  expect(fetch.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(1);
  expect(fetch).toHaveBeenCalledWith(base + '/connect', expect.objectContaining({ method: 'POST', body: JSON.stringify({ account: 'fixture-account', password: 'fixture-password' }) }));
  expect(window.localStorage.length).toBe(0);
  expect(window.sessionStorage.length).toBe(0);
  await act(async () => finish());
  expect(await screen.findByText('已排入同步计划')).toBeVisible();
  expect(screen.getByRole('link', { name: '导入课表' })).toBeVisible();
});

it('保留所有课程的原文和缓存状态，返回工作台时重新核对学校验证', async () => {
  const state = { ...setup, connected: true, status: 'needs_verification', lastSuccessAt: course.lastSuccessAt };
  const fetch = openPage(() => json(state), [course, { ...course, name: '近代史', externalCourseId: 'course-2', status: 'failed', courseId: 'local-2', sourceUrl: null }]);
  expect(await screen.findByText('需要学校验证')).toBeVisible();
  fireEvent.click(await screen.findByText(/本学期课程.*2 门/));
  expect(screen.getByRole('link', { name: '文学赏析' })).toHaveAttribute('href', course.sourceUrl);
  expect(screen.getByRole('link', { name: '近代史' })).toHaveAttribute('href', '/courses/local-2');
  expect(screen.getByText(/本次未更新.*缓存/)).toBeVisible();
  state.status = 'ok';
  fireEvent.focus(window);
  expect(await screen.findByText('已连接畅课')).toBeVisible();
  expect(screen.queryByRole('button', { name: '打开学校验证' })).toBeNull();
  expect(fetch.mock.calls.filter(([path]) => path === base).length).toBeGreaterThan(1);
});

it('待验证时只打开专用本机验证窗口，拒绝更改目标或转发连接的地址', async () => {
  const viewer = { opener: {}, location: { replace: vi.fn() }, close: vi.fn() };
  vi.spyOn(window, 'open').mockReturnValue(viewer as unknown as Window);
  const urls = [
    'https://elsewhere.example/vnc.html',
    'http://localhost:5177/vnc.html?host=elsewhere.example',
    'http://127.0.0.1:5177/vnc.html?autoconnect=true&resize=scale#password=test-session',
  ];
  openPage(path => path === base ? json({ ...setup, connected: true, status: 'needs_verification' }) : json({ url: urls.shift() }));
  const button = await screen.findByRole('button', { name: '打开学校验证' });
  for (let i = 0; i < 2; i++) {
    fireEvent.click(button);
    await waitFor(() => expect(viewer.close).toHaveBeenCalledTimes(i + 1));
    expect(viewer.location.replace).not.toHaveBeenCalled();
  }
  const expected = urls[0];
  fireEvent.click(button);
  await waitFor(() => expect(viewer.location.replace).toHaveBeenCalledWith(expected));
  expect(viewer.opener).toBeNull();
  expect(document.body.innerHTML).not.toContain('test-session');
  expect(window.sessionStorage.length).toBe(0);
  expect(window.localStorage.length).toBe(0);
});

it('拒绝的凭据可以更正，断开前可以取消，断开后恢复连接入口', async () => {
  let state = { ...setup, connected: true, status: 'credentials_rejected' };
  const fetch = openPage(path => {
    if (path === base + '/disconnect') state = { ...setup };
    return json(state);
  });
  fireEvent.click(await screen.findByRole('button', { name: '更新登录信息' }));
  expect(screen.getByLabelText('深大统一身份认证密码')).toHaveValue('');
  fireEvent.click(screen.getByRole('button', { name: '取消' }));
  const disconnect = screen.getByRole('button', { name: '断开连接' });
  fireEvent.click(disconnect);
  fireEvent.click(screen.getByRole('button', { name: '取消' }));
  expect(fetch.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(0);
  await waitFor(() => expect(screen.getByRole('button', { name: '断开连接' })).toHaveFocus());
  fireEvent.click(screen.getByRole('button', { name: '断开连接' }));
  fireEvent.click(screen.getByRole('button', { name: '确认断开' }));
  expect(await screen.findByRole('button', { name: '连接深大畅课' })).toBeVisible();
});

it.each([json({ ...setup, enabled: false }), json({}, 404)])('未开放真实接入时可继续使用校园来源和课表快照', async response => {
  openPage(() => response.clone());
  expect(await screen.findByRole('button', { name: '重新授权' })).toBeVisible();
  expect(screen.getByRole('link', { name: '导入课表' })).toBeVisible();
  expect(screen.queryByRole('button', { name: '连接深大畅课' })).toBeNull();
});

it('读取间隔内的手动同步说明仍按计划进行，刷新状态只读取工作台', async () => {
  const sources = { ...sample.response.body, lms: { ...sample.response.body.lms, demo: false } };
  const fetch = openPage(path => path === base ? json({ ...setup, connected: true, status: 'ok' }) : json({ queued: false, jobId: null }, 202), [], sources);
  fireEvent.click(await screen.findByRole('button', { name: '立即同步' }));
  expect(await screen.findByText(/沿用现有同步计划/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '刷新状态' }));
  expect(fetch.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(1);
});

it('长期连接页展示逐课同步覆盖数，刷新后读取新的覆盖结果', async () => {
  const sources = structuredClone(sample.response.body);
  sources.lms.demo = false;
  const state = { ...setup, connected: true, status: 'unavailable', lastSuccessAt: course.lastSuccessAt };
  const fetch = openPage(() => json(state), [], sources);
  expect(await screen.findByText('5/6 门课已同步')).toBeVisible();

  sources.lms.coverage = { total: 6, ok: 6, label: '6/6 门课已同步', failed: [] };
  state.status = 'ok';
  fireEvent.click(screen.getByRole('button', { name: '刷新状态' }));
  expect(await screen.findByText('6/6 门课已同步')).toBeVisible();
  expect(fetch.mock.calls.every(([, init]) => init.method === 'GET')).toBe(true);
});

it('凭据已撤销但清理失败时可再次断开，保留课程缓存', async () => {
  let state: typeof setup = { ...setup, status: 'unavailable', lastSuccessAt: course.lastSuccessAt };
  openPage(path => {
    if (path === base + '/disconnect') state = { ...setup };
    return json(state);
  }, [course]);
  fireEvent.click(await screen.findByRole('button', { name: '重试清理连接' }));
  fireEvent.click(screen.getByRole('button', { name: '确认断开' }));
  expect(await screen.findByRole('button', { name: '连接深大畅课' })).toBeVisible();
  fireEvent.click(screen.getByText(/本学期课程/));
  expect(screen.getByRole('link', { name: '文学赏析' })).toBeVisible();
});

it('等待中的状态会在页面打开期间自动刷新', async () => {
  vi.useFakeTimers({ toFake: ['setInterval','clearInterval'] });
  const state = { ...setup, connected: true, status: 'pending' };
  openPage(() => json(state));
  expect(await screen.findByText('已排入同步计划')).toBeVisible();
  state.status = 'needs_verification';
  await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
  expect(screen.getByRole('button', { name: '打开学校验证' })).toBeVisible();
});

it('工作台拒绝直接更换已绑定账号时给出断开路径并清除新输入', async () => {
  openPage(path => path === base ? json({ ...setup, connected: true, status: 'credentials_rejected' }) : json({ error: { code: 'SZU_ACCOUNT_BOUND', message: 'fixture-private-error' } }, 409));
  fireEvent.click(await screen.findByRole('button', { name: '更新登录信息' }));
  const account = screen.getByLabelText('深大统一身份认证账号');
  const password = screen.getByLabelText('深大统一身份认证密码');
  fireEvent.change(account, { target: { value: 'another-fixture-account' } });
  fireEvent.change(password, { target: { value: 'fixture' } });
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: '保存并开始同步' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(/更换账号.*断开/);
  expect(screen.queryByText('fixture-private-error')).toBeNull();
  expect(account).toHaveValue('');
  expect(password).toHaveValue('');
});

it('已撤销凭据但学校会话清理失败，回到连接页继续清理', async () => {
  let state: typeof setup = { ...setup, connected: true, status: 'ok' };
  openPage(path => {
    if (path === base + '/disconnect') {
      state = { ...setup, connected: false, status: 'unavailable' };
      return json({ error: { code: 'SZU_RESET_UNAVAILABLE' } }, 503);
    }
    return json(state);
  });
  fireEvent.click(await screen.findByRole('button', { name: '断开连接' }));
  fireEvent.click(screen.getByRole('button', { name: '确认断开' }));
  expect(await screen.findByRole('button', { name: '重试清理连接' })).toBeVisible();
  expect(screen.getByText(/凭据已撤销.*清理学校会话/)).toBeVisible();
});

it('弹窗被阻止时提供短时本机入口，过期后需重新打开', async () => {
  vi.spyOn(window, 'open').mockReturnValue(null);
  const url = 'http://localhost:5177/vnc.html?autoconnect=true&resize=scale#password=test-viewer-key';
  const fetch = openPage(path => path === base ? json({ ...setup, connected: true, status: 'needs_verification' }) : json({ url }));
  const button = await screen.findByRole('button', { name: '打开学校验证' });
  vi.useFakeTimers({ toFake: ['setTimeout','clearTimeout'] });
  await act(async () => fireEvent.click(button));
  const link = screen.getByRole('link', { name: '在新标签页继续验证' });
  expect(link).toHaveAttribute('href', url);
  expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  expect(fetch).toHaveBeenCalledWith(base + '/verify', expect.objectContaining({ method: 'POST', cache: 'no-store' }));
  await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
  expect(screen.queryByRole('link', { name: '在新标签页继续验证' })).toBeNull();
  expect(window.sessionStorage.length).toBe(0);
  expect(window.localStorage.length).toBe(0);
});

it('等待的连接显示北京时间最早读取时刻，兼容没有该时刻的旧响应', async () => {
  const state = { ...setup, connected: true, status: 'pending', nextReadAt: null as string | null };
  openPage(() => json(state));
  expect(await screen.findByText('已排入同步计划')).toBeVisible();
  expect(screen.queryByText(/最早下次读取/)).toBeNull();
  state.nextReadAt = '2026-11-20T06:15:00Z';
  fireEvent.click(screen.getByRole('button', { name: '刷新状态' }));
  expect(await screen.findByText(/最早下次读取/)).toHaveTextContent(/最早下次读取.*14:15.*北京时间/);
});

it('同步失败时展示非敏感诊断与手动重试入口，并在冷却期提示等待', async () => {
  let state: typeof setup = {
    ...setup, connected: true, status: 'unavailable',
    lastErrorCode: 'SZU_FILTER_FAILED', lastNote: '未能完成本学期课程筛选，请稍后重试',
    retryAvailableAt: '2026-11-25T19:06:55+08:00',
  };
  let cooldown = true;
  const fetch = openPage(path => {
    if (path === base + '/retry') {
      if (cooldown) {
        cooldown = false;
        return json({ error: { code: 'SZU_RETRY_COOLDOWN', message: '距离上次尝试未满 10 分钟，请稍后再试' } }, 409);
      }
      state = { ...setup, connected: true, status: 'pending', lastNote: '已安排手动重试同步' };
      return json(state);
    }
    return json(state);
  });
  expect(await screen.findByText(/未能完成本学期课程筛选/)).toBeVisible();
  expect(screen.getByText(/诊断代码 · SZU_FILTER_FAILED/)).toBeVisible();
  expect(screen.getByText(/最早手动重试/)).toHaveTextContent(/19:06/);
  fireEvent.click(screen.getByRole('button', { name: '重试同步' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(/未满 10 分钟/);
  fireEvent.click(screen.getByRole('button', { name: '重试同步' }));
  expect(await screen.findByText('已排入同步计划')).toBeVisible();
  expect(fetch).toHaveBeenCalledWith(base + '/retry', expect.objectContaining({ method: 'POST' }));
});

it('空作业列表在同步失败时引导到校园来源查看原因并重试', async () => {
  const fetch = vi.fn(async (path: string) => {
    if (path === '/v1/campus/assignments') return json({
      items: [],
      source: { ...sample.response.body.lms, demo: false, status: 'error', lastSuccessAt: null, coverage: { total: 0, ok: 0, failed: [] } },
    });
    if (path === base) return json({ ...setup, connected: true, status: 'unavailable', lastErrorCode: 'SZU_UNAVAILABLE' });
    throw Error('unexpected path');
  });
  vi.stubGlobal('fetch', fetch);
  render(<MemoryRouter><LiveAssignmentsPage /></MemoryRouter>);
  expect(await screen.findByText('畅课同步暂未完成')).toBeVisible();
  expect(screen.getByText(/查看原因并手动重试/)).toBeVisible();
});

it('连接管理页在畅课临时异常时保留读取范围、合并重复诊断码并提供重试与校园来源入口', async () => {
  const fetch = vi.fn(async (path: string) => {
    if (path === '/v1/connections') return json({
      items: [{
        ...sample.response.body.lms,
        id: 'conn-szu-1',
        provider: 'changke',
        category: 'campus',
        displayName: '深圳大学畅课',
        status: 'error',
        statusLabel: '异常',
        canRead: true,
        canSendAsSelf: false,
        readScope: '读取课程与作业（0/2 门课已同步）',
        replyScope: '',
        note: '暂时无法完整同步，可查看上次缓存',
        lastErrorCode: 'SZU_PAGE_TIMEOUT',
        demo: false,
        coverage: {
          total: 2,
          ok: 0,
          label: '0/2 门课已同步',
          failed: [
            { scopeKey: 'c1', label: '数据库系统', lastSuccessAt: '2026-11-26T09:45:02+08:00', lastErrorCode: 'SZU_PAGE_TIMEOUT' },
            { scopeKey: 'c2', label: '科技写作', lastSuccessAt: '2026-11-26T09:45:02+08:00', lastErrorCode: 'SZU_PAGE_TIMEOUT' },
          ],
        },
      }],
    });
    if (path === '/v1/campus/changke/retry') return json({ ...setup, connected: true, status: 'pending' });
    if (path === '/v1/ledger/calends') return json({ connected: false, status: 'unconfigured', items: [] });
    if (path === '/v1/collections/saved-accounts') return json({ items: [] });
    throw Error('unexpected path: ' + path);
  });
  vi.stubGlobal('fetch', fetch);
  invalidate();
  render(
    <LiveContext value={{ ownerId: 'test-owner', localSimulation: false }}>
      <MemoryRouter initialEntries={['/connections']}><LiveConnections /></MemoryRouter>
    </LiveContext>,
  );
  expect(await screen.findByText('读取课程与作业（0/2 门课已同步）')).toBeVisible();
  expect(screen.queryByText('未授权读取')).toBeNull();
  expect(screen.getByText('0/2 门课已同步 · 诊断代码 SZU_PAGE_TIMEOUT')).toBeVisible();
  expect(screen.getByRole('link', { name: '前往校园来源' })).toHaveAttribute('href', '/campus');
  fireEvent.click(screen.getByRole('button', { name: '重试同步' }));
  expect(await screen.findByText(/已安排重试同步/)).toBeVisible();
  expect(fetch).toHaveBeenCalledWith('/v1/campus/changke/retry', expect.objectContaining({ method: 'POST' }));
});
