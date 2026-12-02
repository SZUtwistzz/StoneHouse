import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Link, MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { AssistantProvider, AssistantTopbarButton, HouseBotChatSlot, HouseBotHistorySlot } from '../components/assistant';
import { peekTimetableFile, releaseTimetableFile } from './importHandoff';
import { clearResourceCache, invalidate, LiveContext } from './api';
import { LazyAiAssistant } from './WorkbenchChrome';

const base = '/v1/ai/assistant/conversations';
const currentKey = 'stonehouse.ui.assistant.current.own_housebot_test';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const frame = (event: object) => new TextEncoder().encode('data: ' + JSON.stringify(event) + '\n\n');
const stream = (start: UnderlyingSource<Uint8Array>['start']) => new Response(new ReadableStream({ start }),
  { headers: { 'content-type': 'text/event-stream' } });
const final = (response: unknown) => stream(controller => {
  controller.enqueue(frame({ type: 'final', response }));
  controller.close();
});
const response = (id: string, reply: string) => ({
  conversationId: id, reply, engine: 'scripted', model: null, tierUsed: 'L0', blocked: null,
  proposals: [], executedActions: [], citations: [{ href: '/tasks/task_original/edit', label: '原待办' }],
  usage: { inputTokens: null, outputTokens: null, latencyMs: 500 },
});
const detail = (id: string, title: string) => ({
  id, title, updatedAt: '2026-11-30T12:00:00+08:00',
  turns: [
    { id: id + '-u', role: 'user', text: title },
    { id: id + '-a', role: 'assistant', text: '关于' + title, response: response(id, '关于' + title) },
  ],
});

function workspace(onOpenTask = vi.fn(), rail = false) {
  function Shell() {
    const { pathname } = useLocation();
    return <AssistantProvider pathname={pathname} pageLabel={pathname === '/housebot' ? 'HouseBot' : '账本'}>
      <Link to="/housebot">HouseBot 首页</Link><Link to="/ledger">账本页</Link>
      <output aria-label="当前路径">{pathname}</output>
      <AssistantTopbarButton shortcut="⌘J" />
      {pathname === '/housebot' && rail && <HouseBotHistorySlot />}
      {pathname === '/housebot' && <HouseBotChatSlot historyElsewhere={rail} focusTaskId="task_original" focusTitle="实验成品" onOpenTask={onOpenTask} />}
      <LazyAiAssistant />
    </AssistantProvider>;
  }
  return render(<LiveContext value={{ ownerId: 'own_housebot_test', localSimulation: true }}>
    <MemoryRouter initialEntries={['/housebot']}><Shell /></MemoryRouter>
  </LiveContext>);
}

function serve(handler: (path: string, init: RequestInit) => Response | Promise<Response>) {
  vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit) => {
    if (path === '/v1/ai/assistant/prefs') return json({ enabled: true, engine: 'scripted' });
    if (path === '/v1/workbench/chrome') return json({ assistantEnabled: true });
    return handler(path, init);
  }));
}

const composer = () => screen.getByRole('textbox', { name: '向助手提问' });
const openHistory = () => fireEvent.click(screen.getByRole('button', { name: '对话历史' }));
const dialog = () => screen.getByRole('dialog', { name: '对话历史' });

afterEach(() => {
  cleanup();
  clearResourceCache();
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

it('mounts the real chat directly on home and carries its pending reply, next draft and context between home and the panel', async () => {
  const requests: Array<{ message: string; conversationId?: string; focusTaskId?: string }> = [];
  let finishFirst!: () => void;
  const firstReply = new Promise<void>(resolve => { finishFirst = resolve; });
  serve(async (path, init) => {
    if (path === '/v1/ai/assistant/turn/stream') {
      const body = JSON.parse(String(init.body)); requests.push(body);
      const result = response('conversation_1', '关于' + body.message);
      if (requests.length > 1) return final(result);
      return stream(async controller => {
        controller.enqueue(frame({ type: 'progress', label: '正在核对课表' }));
        await firstReply;
        controller.enqueue(frame({ type: 'final', response: result }));
        controller.close();
      });
    }
    if (path === base + '/conversation_1') return json(detail('conversation_1', requests[0].message));
    return json({});
  });
  const openTask = vi.fn();
  workspace(openTask);
  expect(await screen.findByRole('region', { name: 'HouseBot 对话' })).toBeTruthy();
  expect(screen.queryByRole('list', { name: '可以这样问' })).toBeNull();
  expect(screen.queryByRole('button', { name: '关闭 AI 助手' })).toBeNull();
  expect(screen.getByText('当前待办 · 实验成品')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '打开 Stone House AI 助手' }));
  expect(document.activeElement).toBe(composer());
  fireEvent.change(composer(), { target: { value: '调整实验的第二段' } });
  fireEvent.keyDown(composer(), { key: 'Enter', isComposing: true, keyCode: 229 });
  expect(requests).toHaveLength(0);
  fireEvent.keyDown(composer(), { key: 'Enter' });
  await waitFor(() => expect(requests).toHaveLength(1));
  expect(requests[0]).toMatchObject({ route: '/housebot', focusTaskId: 'task_original', message: '调整实验的第二段' });
  await screen.findByText('正在核对课表');
  fireEvent.change(composer(), { target: { value: '继续检查结尾' } });
  fireEvent.click(screen.getByRole('link', { name: '账本页' }));
  fireEvent.click(screen.getByRole('button', { name: '打开 Stone House AI 助手' }));
  await screen.findByRole('button', { name: '关闭 AI 助手' });
  expect(composer()).toHaveValue('继续检查结尾');
  expect(screen.queryByText('上次的回复还没有收到。')).toBeNull();
  await act(async () => finishFirst());
  await screen.findByText('关于调整实验的第二段');
  expect(composer()).toHaveValue('继续检查结尾');
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  await waitFor(() => expect(requests).toHaveLength(2));
  expect(requests[1]).toMatchObject({ route: '/ledger', conversationId: 'conversation_1', message: '继续检查结尾' });
  expect(requests[1]).not.toHaveProperty('focusTaskId');
  fireEvent.click(screen.getByRole('link', { name: 'HouseBot 首页' }));
  await screen.findByRole('region', { name: 'HouseBot 对话' });
  expect(screen.getAllByRole('textbox', { name: '向助手提问' })).toHaveLength(1);
  fireEvent.click(screen.getAllByRole('link', { name: /原待办/ })[0]);
  expect(openTask).toHaveBeenCalledWith('task_original');
  expect(screen.getByRole('region', { name: 'HouseBot 对话' })).toBeTruthy();
});

it('reopens retained conversations across devices, restores each draft in this tab and deletes the chosen history', async () => {
  const threads = new Map([['mine', detail('mine', '这台设备的话题')], ['other', detail('other', '另一台设备的话题')]]);
  const reads: string[] = [];
  serve((path, init) => {
    if (path === base) return json({ items: [...threads.values()].map(({ id, title, updatedAt }) => ({ id, title, updatedAt })) });
    const id = path.slice(base.length + 1);
    if (init.method === 'DELETE') {
      threads.delete(id);
      return json({ ok: true });
    }
    reads.push(id);
    return threads.has(id) ? json(threads.get(id)) : json({ error: { message: '这段对话已删除' } }, 404);
  });
  localStorage.setItem(currentKey, 'mine');
  const first = workspace();
  await screen.findByText('关于这台设备的话题');
  fireEvent.change(composer(), { target: { value: '半句草稿' } });
  openHistory();
  fireEvent.click(await within(dialog()).findByRole('button', { name: '另一台设备的话题' }));
  await screen.findByText('关于另一台设备的话题');
  expect(reads).toContain('other');
  expect(screen.getByRole('link', { name: /原待办/ })).toHaveAttribute('href', '/tasks/task_original/edit');
  expect(composer()).toHaveValue('');
  expect(localStorage.getItem(currentKey)).toBe('other');
  expect(JSON.stringify(localStorage)).not.toMatch(/半句草稿|话题/);
  openHistory();
  fireEvent.click(await within(dialog()).findByRole('button', { name: '这台设备的话题' }));
  await screen.findByText('关于这台设备的话题');
  expect(composer()).toHaveValue('半句草稿');
  // A fresh tab on the same device has only the opaque preference and reloads the server transcript.
  first.unmount(); sessionStorage.clear();
  workspace();
  await screen.findByText('关于这台设备的话题');
  expect(composer()).toHaveValue('');
  openHistory();
  fireEvent.click(await within(dialog()).findByRole('button', { name: '删除「这台设备的话题」' }));
  fireEvent.click(within(dialog()).getByRole('button', { name: '删除对话' }));
  await waitFor(() => expect(threads.has('mine')).toBe(false));
  await waitFor(() => expect(localStorage.getItem(currentKey)).toBeNull());
  expect(threads.has('other')).toBe(true);
  expect(screen.queryByText('关于这台设备的话题')).toBeNull();
});

it('reconciles an interrupted turn with the same key and clears a conversation deleted on another device', async () => {
  const keys: string[] = [];
  let removed = false;
  serve((path, init) => {
    if (path === '/v1/ai/assistant/turn/stream') {
      keys.push(new Headers(init.headers).get('Idempotency-Key')!);
      if (keys.length === 1) return stream(controller => {
        controller.enqueue(frame({ type: 'delta', text: '一段未完成的内容' }));
        controller.close();
      });
      return final(response('mine', '关于本周安排'));
    }
    if (path === base + '/mine') return removed ? json({ error: { message: '这段对话已删除' } }, 404) : json(detail('mine', '本周安排'));
    return json({});
  });
  const first = workspace();
  await screen.findByRole('region', { name: 'HouseBot 对话' });
  fireEvent.change(composer(), { target: { value: '本周安排' } });
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  await screen.findByRole('button', { name: '重试' });
  expect(screen.queryByText('一段未完成的内容')).toBeNull();
  expect(JSON.stringify(sessionStorage)).not.toContain('一段未完成的内容');
  first.unmount();
  workspace();
  fireEvent.click(await screen.findByRole('button', { name: '重试' }));
  await screen.findByText('关于本周安排');
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
  removed = true;
  act(() => invalidate(['ai']));
  await waitFor(() => expect(screen.queryByText('关于本周安排')).toBeNull());
  expect(localStorage.getItem(currentKey)).toBeNull();
});

it('renders a text delta before the receipt and discards it on stop while preserving the next draft', async () => {
  let terminated = false;
  serve((path, init) => {
    if (path !== '/v1/ai/assistant/turn/stream') return json({});
    return stream(controller => {
      controller.enqueue(frame({ type: 'delta', text: '先核对了课表。' }));
      init.signal?.addEventListener('abort', () => {
        terminated = true;
        controller.error(init.signal!.reason);
      }, { once: true });
    });
  });
  workspace();
  await screen.findByRole('region', { name: 'HouseBot 对话' });
  fireEvent.change(composer(), { target: { value: '今天有什么课' } });
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  await screen.findByText('先核对了课表。');
  expect(localStorage.getItem(currentKey)).toBeNull();
  fireEvent.change(composer(), { target: { value: '下一句草稿' } });
  fireEvent.click(screen.getByRole('button', { name: '停止回复' }));
  await screen.findByText('已停止回复。');
  expect(terminated).toBe(true);
  expect(screen.queryByText('先核对了课表。')).toBeNull();
  expect(composer()).toHaveValue('下一句草稿');
  expect(JSON.stringify(sessionStorage)).not.toContain('先核对了课表。');
});

it('continues a bill preview on the other chat surface and releases it on panel close', async () => {
  const writes: string[] = [];
  serve((path, init) => {
    if (init.method === 'POST') writes.push(path);
    return json({ id: 'preview_test', status: 'previewed', sourceLabel: '支付宝', totalRows: 1, newCount: 1, duplicateCount: 0,
      skipped: [], sample: [], expenseLabel: '¥12.00', reconciliation: null });
  });
  workspace();
  await screen.findByRole('region', { name: 'HouseBot 对话' });
  const file = new File(['测试账单'], '预览样例.csv', { type: 'text/csv' });
  fireEvent.change(screen.getByLabelText('账单文件'), { target: { files: [file] } });
  await screen.findByText('来源：支付宝 · 识别 1 笔');
  fireEvent.click(screen.getByRole('link', { name: '账本页' }));
  fireEvent.click(screen.getByRole('button', { name: '打开 Stone House AI 助手' }));
  await screen.findByText('来源：支付宝 · 识别 1 笔');
  fireEvent.click(screen.getByRole('button', { name: '关闭 AI 助手' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: '关闭 AI 助手' })).toBeNull());
  fireEvent.click(screen.getByRole('link', { name: 'HouseBot 首页' }));
  await screen.findByRole('region', { name: 'HouseBot 对话' });
  expect(screen.queryByRole('region', { name: '导入账单' })).toBeNull();
  expect(writes).toEqual(['/v1/ledger/imports']);
  expect(JSON.stringify([sessionStorage, localStorage])).not.toContain(file.name);
});

it('lists retained conversations in the HouseBot column by Beijing day, switches, starts afresh and deletes inline', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-30T00:10:00+08:00'));
  const threads = new Map([
    ['late', { ...detail('late', '昨晚的话题'), updatedAt: '2026-11-29T23:50:00+08:00' }],
    ['now', { ...detail('now', '刚聊的话题'), updatedAt: '2026-11-30T00:05:00+08:00' }],
  ]);
  serve((path, init) => {
    if (path === base) return json({ items: [...threads.values()].map(({ id, title, updatedAt }) => ({ id, title, updatedAt })) });
    const id = path.slice(base.length + 1);
    if (init.method === 'DELETE') { threads.delete(id); return json({ ok: true }); }
    return threads.has(id) ? json(threads.get(id)) : json({ error: { message: '这段对话已删除' } }, 404);
  });
  try {
    localStorage.setItem(currentKey, 'now');
    workspace(vi.fn(), true);
    const list = await screen.findByRole('navigation', { name: '对话历史' });
    expect(await within(list).findByRole('region', { name: '今天' })).toHaveTextContent('刚聊的话题');
    expect(within(list).getByRole('region', { name: '昨天' })).toHaveTextContent('昨晚的话题');
    expect(screen.queryByRole('button', { name: '对话历史' })).toBeNull();
    fireEvent.click(within(list).getByRole('button', { name: '昨晚的话题' }));
    await screen.findByText('关于昨晚的话题');
    expect(within(list).getByRole('button', { name: '昨晚的话题' })).toHaveAttribute('aria-current', 'true');
    fireEvent.click(screen.getByRole('button', { name: '新对话' }));
    await waitFor(() => expect(screen.queryByText('关于昨晚的话题')).toBeNull());
    expect(screen.getByRole('list', { name: '试试问小石' })).toBeInTheDocument();
    fireEvent.click(within(list).getByRole('button', { name: '删除「刚聊的话题」' }));
    fireEvent.click(within(list).getByRole('button', { name: '删除对话' }));
    await waitFor(() => expect(threads.has('now')).toBe(false));
    await waitFor(() => expect(within(list).queryByText('刚聊的话题')).toBeNull());
  } finally {
    vi.useRealTimers();
  }
});

it('routes files handed to 小石: bills to the review, timetables to the campus import page, anything else is declined', async () => {
  const writes: string[] = [];
  serve((path, init) => {
    if (init.method === 'POST') writes.push(path);
    if (path === '/v1/ledger/imports') return json({ id: 'preview_test', status: 'previewed', sourceLabel: '支付宝', totalRows: 1, newCount: 1, duplicateCount: 0,
      skipped: [], sample: [], expenseLabel: '¥12.00', reconciliation: null });
    return json({ items: [] });
  });
  workspace(vi.fn(), true);
  await screen.findByRole('region', { name: 'HouseBot 对话' });
  expect(screen.getByRole('list', { name: '试试问小石' })).toBeInTheDocument();
  const input = screen.getByLabelText('要导入的文件');
  fireEvent.change(input, { target: { files: [new File(['%PDF'], '合同.pdf', { type: 'application/pdf' })] } });
  expect(await screen.findByText('小石还看不懂这类文件，没有保存')).toBeInTheDocument();
  expect(writes).toEqual([]);
  fireEvent.change(input, { target: { files: [new File(['BEGIN:VCALENDAR'], '秋季课表.ics', { type: 'text/calendar' })] } });
  fireEvent.click(await screen.findByRole('button', { name: '去核对课表' }));
  expect(screen.getByRole('status', { name: '当前路径' })).toHaveTextContent('/campus/import');
  expect(peekTimetableFile()?.name).toBe('秋季课表.ics');
  releaseTimetableFile();
  expect(writes).toEqual([]);
  fireEvent.click(screen.getByRole('link', { name: 'HouseBot 首页' }));
  fireEvent.change(await screen.findByLabelText('要导入的文件'), { target: { files: [new File(['账单'], '支付宝.csv', { type: 'text/csv' })] } });
  await screen.findByText('来源：支付宝 · 识别 1 笔');
  expect(writes).toEqual(['/v1/ledger/imports']);
  expect(screen.queryByRole('list', { name: '试试问小石' })).toBeNull();
});
