import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { LiveContext } from './api';
import { InboxPage, TaskEditPage, TasksPage } from '../pages/WorkbenchPages';
import { MailThreadPage } from '../pages/EmailPages';
import { pickDateTime } from '../test/pickers';
import type { Task } from './WorkbenchShared';

const original = {
  type: 'email', connectionId: 'gmail-demo', connectionName: 'Gmail', conversationId: null,
  messageId: null, mailId: 'mail-A', assignmentId: null, label: '设计草稿 · Gmail', href: '/email/mail-A',
} as const;
const task: Task = {
  id: 'task-A', title: '审核设计稿', notes: '', version: 1, href: '/tasks/task-A/edit', source: original,
  due: { at: null, label: null, fullLabel: null, bucket: 'someday' }, completed: false,
  reminderOffsetMinutes: 30, reminderLabel: '提前 30 分钟', remindedAt: null, completedAt: null,
};
const mail = {
  id: 'mail-A', subject: '设计草稿', account: { name: 'Gmail', connectionId: 'gmail-demo', provider: 'gmail' },
  fromName: '课程助教', fromEmail: 'teacher@example.test', unread: true, body: '请核对第 12 页',
  taskId: null, attachments: [], href: '/email/mail-A', provenance: { sourceName: 'Gmail', demo: true, freshness: 'cached' },
};

function renderAt(path: string) {
  return render(<LiveContext value={{ ownerId: 'test', localSimulation: true }}>
    <MemoryRouter initialEntries={[path]}><Routes>
      <Route path="/inbox" element={<InboxPage />} />
      <Route path="/email/:mailId" element={<MailThreadPage />} />
      <Route path="/tasks/new" element={<TaskEditPage />} />
      <Route path="/tasks/:taskId/edit" element={<TaskEditPage />} />
      <Route path="/tasks" element={<TasksPage />} />
    </Routes></MemoryRouter>
  </LiveContext>);
}

function serve(handler: (path: string, init: RequestInit, body: unknown) => Response | Promise<Response>) {
  const fetch = vi.fn(async (path: string, init: RequestInit) => handler(path, init, init.body ? JSON.parse(String(init.body)) : undefined));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it.each(['/email/no-such-mail', '/tasks/no-such-task/edit'])('shows a missing record without issuing a write at %s', async path => {
  const fetch = serve(() => json({ error: { message: '找不到这条记录' } }, 404));
  renderAt(path);
  expect(await screen.findByRole('alert')).toHaveTextContent('找不到这条记录');
  expect(screen.queryByRole('button', { name: '保存' })).toBeNull();
  expect(screen.queryByRole('button', { name: '转待办' })).toBeNull();
  expect(fetch.mock.calls.every(([, init]) => init.method === 'GET')).toBe(true);
});

it.each([['/inbox', 'inbox', 'notice-A'], ['/email/mail-A', 'email', 'mail-A']])('converts the selected original and follows its returned href from %s', async (path, type, id) => {
  let unread = true;
  let converted = false;
  const fetch = serve((url, init) => {
    if (url === '/v1/inbox?status=pending') {
      const item = { id: 'notice-A', title: '审阅请求', subtitle: '邮箱', bodyPreview: '请核对第 12 页', status: 'pending', source: original, taskId: null };
      return json({ items: converted ? [] : [item], counts: { pending: converted ? 0 : 1, snoozed: 0, done: 0 } });
    }
    if (url === '/v1/mail/mail-A') return json({ ...mail, unread, taskId: converted ? task.id : null });
    if (url === '/v1/mail/mail-A/read') { unread = false; return json({ unread }); }
    if (url === '/v1/tasks/from-source') { converted = true; return json({ task, created: false }); }
    if (url === '/v1/tasks/task-A') return json(task);
    throw Error('Unexpected ' + init.method + ' ' + url);
  });
  renderAt(path);
  fireEvent.click(await screen.findByRole('button', { name: '转待办' }));
  expect(await screen.findByLabelText('待办标题')).toHaveValue(task.title);
  expect(fetch.mock.calls.filter(([url]) => url === '/v1/tasks/from-source').map(([, init]) => JSON.parse(String(init.body)))).toEqual([{ source: { type, id } }]);
  fireEvent.click(screen.getByRole('button', { name: original.label }));
  expect(await screen.findByRole('heading', { name: mail.subject })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '打开已关联待办' })).toBeInTheDocument();
});

it('retries an interrupted create with the original idempotency key and Beijing time', async () => {
  const saved = { ...task, source: null, due: { ...task.due, bucket: 'upcoming' } };
  let attempts = 0;
  const fetch = serve((url, init) => {
    if (url === '/v1/tasks' && init.method === 'POST') {
      if (++attempts === 1) throw Error('connection lost after commit');
      return json(saved, 201);
    }
    return json({ today: [], upcoming: [saved], completed: [], someday: [] });
  });
  renderAt('/tasks/new');
  fireEvent.change(screen.getByLabelText('待办标题'), { target: { value: '审核设计稿' } });
  pickDateTime(screen.getByLabelText('截止时间'), '2026-11-20T09:30');
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('网络中断');
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  expect(await screen.findByRole('heading', { name: '待办' })).toBeInTheDocument();
  const posts = fetch.mock.calls.filter(([, init]) => init.method === 'POST');
  expect(posts).toHaveLength(2);
  expect(new Headers(posts[0][1].headers).get('Idempotency-Key')).toBeTruthy();
  expect(posts[0][1]).toEqual(posts[1][1]);
  expect(JSON.parse(String(posts[0][1].body)).dueAt).toBe('2026-11-20T09:30:00+08:00');
});

it('requires an explicit merge after a concurrent edit and patches against the reviewed version', async () => {
  const newer = { ...task, notes: '另一台设备补充的备注', version: 2 };
  const fetch = serve((url, init) => {
    if (init.method === 'PATCH') {
      if (new Headers(init.headers).get('If-Match') === '"1"') return json({ error: { code: 'VERSION_CONFLICT', message: '内容已更新', details: { current: newer } } }, 412);
      return json({ ...newer, version: 3 });
    }
    if (url === '/v1/tasks/task-A') return json(task);
    return json({ today: [], upcoming: [], completed: [], someday: [newer] });
  });
  renderAt('/tasks/task-A/edit');
  fireEvent.change(await screen.findByLabelText('待办标题'), { target: { value: '新的标题' } });
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  expect(await screen.findByText(newer.notes)).toBeInTheDocument();
  expect(screen.getByLabelText('待办标题')).toHaveValue('新的标题');
  expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '合并并保留我的修改' }));
  expect(screen.getByLabelText('备注')).toHaveValue(newer.notes);
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  await waitFor(() => expect(fetch.mock.calls.filter(([, init]) => init.method === 'PATCH')).toHaveLength(2));
  const last = fetch.mock.calls.filter(([, init]) => init.method === 'PATCH')[1][1];
  expect(new Headers(last.headers).get('If-Match')).toBe('"2"');
  expect(JSON.parse(String(last.body))).toMatchObject({ title: '新的标题', notes: newer.notes });
});
