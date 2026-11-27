import { render, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { makeApp } from '../../../backend/test/helpers';
import { AppProvider } from '../store/AppStore';
import { LiveContext } from '../live/api';
import { LiveTodayPage } from '../pages/TodayPage';
import { LiveCalendarPage } from '../live/calendar/Calendar';

let backend;
beforeEach(async () => {
  backend = await makeApp();
  window.localStorage.clear();
  vi.stubGlobal('fetch', async (path, init) => {
    const response = await backend.app.inject({ method: init.method, url: path, headers: init.headers, payload: init.body });
    return new Response(response.payload, { status: response.statusCode });
  });
});
afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  await backend.close();
});

function open(path) {
  return render(<MemoryRouter initialEntries={[path]}><AppProvider><LiveContext value={{ ownerId: 'owner_demo', localSimulation: true }}>
    <Routes>
      <Route path="/today" element={<LiveTodayPage />} />
      <Route path="/calendar" element={<LiveCalendarPage />} />
      <Route path="/calendar/:view" element={<LiveCalendarPage />} />
    </Routes>
  </LiveContext></AppProvider></MemoryRouter>);
}

describe('日程与 Fastify、SQLite 联调', () => {
  it('周视图同时画出课程、我的日程和截止，只有一个最紧急截止', async () => {
    open('/calendar/week?date=2026-11-19');
    expect(await screen.findByRole('heading', { name: /11 月 16 日—22 日/ })).toBeInTheDocument();
    expect(screen.getByText('第 12 周')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '计算机网络 · 14:00–15:35 · N203 · 课程' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^健身 · 07:00–08:00 · 南区健身房 · 健身$/ })).toHaveLength(3);
    expect(document.querySelectorAll('.cal-deadline.is-urgent')).toHaveLength(1);
    expect(document.querySelector('.cal-deadline.is-urgent')).toHaveTextContent('看新版首页稿');
  });

  it('新建一条安排后出现在日程和「今天」里，删除可撤销', async () => {
    open('/calendar/day?date=2026-11-19');
    await screen.findByRole('button', { name: /计算机网络 · 14:00–15:35/ });
    fireEvent.click(screen.getByRole('button', { name: '新建' }));
    const sheet = await screen.findByRole('dialog', { name: '新建日程' });
    fireEvent.change(within(sheet).getByLabelText('标题'), { target: { value: '取快递' } });
    fireEvent.click(within(sheet).getByRole('button', { name: '生活' }));
    fireEvent.change(within(sheet).getByLabelText('开始时间'), { target: { value: '18:30' } });
    expect(within(sheet).getByLabelText('结束时间')).toHaveValue('19:30'); // moving the start keeps the 1-hour length
    fireEvent.change(within(sheet).getByLabelText('结束时间'), { target: { value: '19:00' } });
    fireEvent.click(within(sheet).getByRole('button', { name: '保存' }));
    const block = await screen.findByRole('button', { name: '取快递 · 18:30–19:00 · 生活' });
    expect((await backend.get('/v1/today')).body.timeline.map(i => i.title)).toContain('取快递');

    fireEvent.click(block);
    const edit = await screen.findByRole('dialog', { name: '编辑日程' });
    await waitFor(() => expect(within(edit).getByLabelText('标题')).toHaveValue('取快递'));
    fireEvent.click(within(edit).getByRole('button', { name: '删除' }));
    expect(await screen.findByText('已删除「取快递」')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('button', { name: /^取快递 ·/ })).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: '撤销' }));
    expect(await screen.findByRole('button', { name: '取快递 · 18:30–19:00 · 生活' })).toBeInTheDocument();
  });

  it('新建时提示与课程重叠，但不拦着保存', async () => {
    open('/calendar/day?date=2026-11-19');
    await screen.findByRole('button', { name: /计算机网络/ });
    fireEvent.click(screen.getByRole('button', { name: '新建' }));
    const sheet = await screen.findByRole('dialog', { name: '新建日程' });
    fireEvent.change(within(sheet).getByLabelText('开始时间'), { target: { value: '14:30' } });
    fireEvent.change(within(sheet).getByLabelText('结束时间'), { target: { value: '15:00' } });
    expect(within(sheet).getByText('与计算机网络 14:00–15:35 重叠')).toBeInTheDocument();
    fireEvent.change(within(sheet).getByLabelText('标题'), { target: { value: '去办事' } });
    fireEvent.click(within(sheet).getByRole('button', { name: '保存' }));
    expect(await screen.findByRole('button', { name: '去办事 · 14:30–15:00 · 学习' })).toBeInTheDocument();
  });

  it('重复日程改时间会先问范围', async () => {
    open('/calendar/week?date=2026-11-19');
    const gym = (await screen.findAllByRole('button', { name: /^健身 · 07:00/ }))[1];
    fireEvent.click(gym);
    const edit = await screen.findByRole('dialog', { name: '编辑日程' });
    await waitFor(() => expect(within(edit).getByLabelText('开始时间')).toHaveValue('07:00'));
    fireEvent.change(within(edit).getByLabelText('开始时间'), { target: { value: '18:00' } });
    fireEvent.change(within(edit).getByLabelText('结束时间'), { target: { value: '19:00' } });
    fireEvent.click(within(edit).getByRole('button', { name: '保存' }));
    const scope = await screen.findByRole('dialog', { name: '修改重复日程' });
    fireEvent.click(within(scope).getByRole('button', { name: '仅这一次' }));
    expect(await screen.findByRole('button', { name: '健身 · 18:00–19:00 · 南区健身房 · 健身' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^健身 · 07:00–08:00/ })).toHaveLength(2);
  });
});
