import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { LiveContext } from './api';
import { TasksPage } from '../pages/WorkbenchPages';
import { AppProvider, useAppStore } from '../store/AppStore';
import type { Task } from './WorkbenchShared';

const task: Task = {
  id: 'task-A', title: '审核设计稿', notes: '', version: 1, href: '/tasks/task-A/edit', source: null,
  due: { at: null, label: null, fullLabel: null, bucket: 'someday' }, completed: false,
  reminderOffsetMinutes: null, reminderLabel: '不提醒', remindedAt: null, completedAt: null,
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** Stands in for the shell's toast stack: text plus its action button. */
function Toasts() {
  const { toasts, dismissToast } = useAppStore();
  return <ul aria-label="轻提示">{toasts.map(t => <li key={t.id}>{t.text}
    {t.action && <button type="button" onClick={() => { dismissToast(t.id); t.action?.run(); }}>{t.action.label}</button>}</li>)}</ul>;
}

function renderTasks() {
  return render(<MemoryRouter initialEntries={['/tasks?filter=someday']}><AppProvider>
    <LiveContext value={{ ownerId: 'test', localSimulation: true }}>
      <Routes><Route path="/tasks" element={<TasksPage />} /></Routes>
      <Toasts />
    </LiveContext>
  </AppProvider></MemoryRouter>);
}

/** A tiny task server: GET /v1/tasks groups the one task; PATCH waits until the test lets it answer. */
function serveTask(answer: (body: { completed: boolean }, version: string) => Promise<Response>) {
  let current = task;
  const patches: Array<{ body: { completed: boolean }; ifMatch: string }> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    if (url === '/v1/tasks' && (!init.method || init.method === 'GET')) {
      return json({ today: [], upcoming: [], someday: current.completed ? [] : [current], completed: current.completed ? [current] : [] });
    }
    if (url === '/v1/tasks/task-A' && init.method === 'PATCH') {
      const body = JSON.parse(String(init.body));
      const ifMatch = (init.headers as Record<string, string>)['If-Match'];
      patches.push({ body, ifMatch });
      const response = await answer(body, ifMatch);
      if (response.ok) current = await response.clone().json();
      return response;
    }
    throw Error('Unexpected ' + init.method + ' ' + url);
  }));
  return patches;
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('ticks a to-do at once, saves in the background and offers 撤销 with the saved version', async () => {
  let release: (() => void) | undefined;
  const patches = serveTask((body, ifMatch) => {
    const saved = { ...task, completed: body.completed, version: Number(ifMatch.replaceAll('"', '')) + 1 };
    return body.completed ? new Promise(resolve => { release = () => resolve(json(saved)); }) : Promise.resolve(json(saved));
  });
  renderTasks();
  const box = await screen.findByRole('checkbox', { name: '切换完成状态：审核设计稿' });
  fireEvent.click(box);

  // Drawn as done before the server has answered, and the box stays usable.
  expect(box).toBeChecked();
  expect(box).not.toBeDisabled();
  expect(patches).toEqual([{ body: { completed: true }, ifMatch: '"1"' }]);

  release?.();
  expect(await screen.findByText('已完成「审核设计稿」')).toBeInTheDocument();
  // The row lingers struck through, then leaves the 未设截止 group.
  await waitFor(() => expect(screen.queryByRole('checkbox', { name: '切换完成状态：审核设计稿' })).toBeNull(), { timeout: 2000 });

  fireEvent.click(screen.getByRole('button', { name: '撤销' }));
  await waitFor(() => expect(patches).toHaveLength(2));
  expect(patches[1]).toEqual({ body: { completed: false }, ifMatch: '"2"' });
  expect(await screen.findByRole('checkbox', { name: '切换完成状态：审核设计稿' })).not.toBeChecked();
  expect(screen.queryByText('已完成「审核设计稿」')).toBeNull();
});

it('puts the row back and says so when the save fails', async () => {
  serveTask(() => Promise.resolve(json({ error: { message: '服务暂时不可用' } }, 503)));
  renderTasks();
  const box = await screen.findByRole('checkbox', { name: '切换完成状态：审核设计稿' });
  fireEvent.click(box);
  expect(await screen.findByText('「审核设计稿」没有保存，已恢复原样')).toBeInTheDocument();
  expect(screen.getByRole('checkbox', { name: '切换完成状态：审核设计稿' })).not.toBeChecked();
  expect(screen.queryByRole('button', { name: '撤销' })).toBeNull();
});
