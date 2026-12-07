import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App } from '../App';
import { clearResourceCache } from './api';

function openWorkbench(phone = false, showSignals = false, urgent = false, archivedCount = 0) {
  let answer = '';
  let dailyReads = 0;
  const question = { taskId: 'tsk_lab', title: '实验准备清单', label: '周报用哪一份材料？', kind: 'question' };
  const alert = { taskId: 'tsk_bill', title: '14:00 的课改到 N205', label: '14:00 的课改到 N205', kind: 'discovery' };
  let look = { color: 'clay', expression: 'smile', accessories: [] };
  const received = new Set<string>();
  const acknowledgements: unknown[] = [];
  const names = { tsk_lab: '实验准备清单', tsk_bill: '本月账单摘要' };
  const assigned = Object.entries(names).map(([taskId, title]) => ({ taskId, title, origin: 'user', kind: 'once', state: 'done', priority: 50 }));
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: phone && query.includes('max-width'), media: query, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    if (path === '/v1/auth/session') return Response.json({ owner: { id: 'owner', displayName: '测试用户' } });
    if (path === '/v1/health') return Response.json({ now: '2026-11-19T13:40:00+08:00' });
    if (path === '/v1/assistant/morning-report?window=24h') return Response.json({summary:'整理 1 次 · 交付 4 份 · 静音 3 条',sleepLabel:'23 小时',costLabel:++dailyReads === 1 ? '8 分' : '7 分'});
    if (path === '/v1/assistant/morning-report') return Response.json({ summary:'整理 1 次 · 交付 2 份 · 静音 3 条',
      sleepLabel:'8 小时 15 分钟（97.06%）',costLabel:'3 分',activity:urgent?'urgent':'idle',unknownMs:0 });
    if (path === '/v1/settings') {
      if (init.method === 'PATCH') look = JSON.parse(String(init.body)).housebot;
      return Response.json({ appearance: 'light', readerFontSize: 17, housebot: look });
    }
    if (path === '/v1/ai/assistant/prefs') return Response.json({ enabled: true });
    if (path === '/v1/assistant/tasks/tsk_lab/clarification') {
      answer = JSON.parse(String(init.body)).answer;
      return Response.json({ ok: true });
    }
    if (path === '/v1/workbench/chrome') return Response.json({ badges: { pendingAssistantDecisions: 0 } });
    if (path === '/v1/assistant/housebot') return Response.json({ tasks: assigned, decisions: showSignals && !answer ? [question] : [], spotlight: showSignals ? alert : null,
      deliveries: assigned.filter(t => !received.has(t.taskId)).map(t => ({ ...t, revisionId: 'rev_' + t.taskId, number: 1 })) });
    const incoming = /^\/v1\/(assistant\/)?tasks\/(tsk_lab|tsk_bill)(\/received)?$/.exec(path);
    if (incoming) {
      const id = incoming[2] as keyof typeof names, title = names[id];
      if (incoming[3]) {
        acknowledgements.push([id, JSON.parse(String(init.body))]); received.add(id);
        return Response.json({ recorded: true });
      }
      if (incoming[1]) return Response.json({ assignment: { id, title, kind: 'once', origin: 'user', state: showSignals && id === 'tsk_lab' && !answer ? 'waiting' : 'done',
        instruction: '整理示例课程材料', reason: '', cadence: null, nextAt: null, periodAt: null, question: showSignals && id === 'tsk_lab' && !answer ? question.label : null, children: [], actions: [],
        receivedRevisionNumber: received.has(id) ? 1 : 0, discoveryOpened: false,
        revisions: [{ id: 'rev_' + id, number: 1, body: '原待办正文 · ' + title, createdAt: 1800000000000, citations: [], runIds: [] }] } });
      return Response.json({ id, title, notes: '', completed: true, due: { at: null, label: null, bucket: 'someday' }, reminderOffsetMinutes: null, source: null, version: 1 });
    }
    if (path.startsWith('/v1/ai/assistant/stream?')) return Response.json({ conversationId: 'ach_primary', today: '2026-11-19', unreadCount: 0, archivedCount, hasMore: false, nextCursor: null, turns: [] });
    if (path === '/v1/ai/assistant/stream/read') return Response.json({ ok: true, unreadCount: 0 });
    return Response.json({ items: [], counts: {}, enabled: true });
  });
  window.history.replaceState(null, '', '/tasks/new');
  render(<App />);
  savedLook = () => look;
  return acknowledgements;
}
let savedLook = () => ({}) as unknown;
it('opens the compact night report and preserves the folder action during an urgent reminder', async () => {
  const timers = vi.spyOn(window, 'setInterval');
  onTestFinished(() => timers.mockRestore());
  openWorkbench(false,false,true);
  const sidebar = await screen.findByRole('complementary',{name:'主导航'});
  fireEvent.click(within(sidebar).getByRole('button',{name:'HouseBot'}));
  const summary = await screen.findByRole('button',{name:/晨间简报.*交付 2 份/},{timeout:5000});
  expect(summary).toHaveAttribute('aria-expanded','false');
  fireEvent.click(summary);
  expect(await screen.findByText('8 小时 15 分钟（97.06%）')).toBeVisible();
  expect(screen.getByText('3 分')).toBeVisible();
  fireEvent.click(screen.getByRole('button',{name:'过去 24 小时'}));
  expect(await screen.findByText('8 分')).toBeVisible();
  // One minute later a charge falls out of the rolling window without a new SSE event.
  act(() => { for (const [callback, ms] of timers.mock.calls) if (ms === 60_000 && typeof callback === 'function') callback(); });
  expect(await screen.findByText('7 分')).toBeVisible();
  expect(screen.getByRole('button',{name:'接过小石手里的成品，2 份成品'})).toBeVisible();
  expect(screen.getByRole('img',{name:/紧急提醒/})).toBeVisible();
});
afterEach(() => { cleanup(); clearResourceCache(); vi.unstubAllGlobals(); sessionStorage.clear(); localStorage.clear(); });

it('opens HouseBot inside the existing shell and receives only the original record actually viewed in the desktop pane', async () => {
  const received = openWorkbench();
  const sidebar = await screen.findByRole('complementary', { name: '主导航' });
  fireEvent.click(within(sidebar).getByRole('button', { name: 'HouseBot' }));
  expect(await screen.findByRole('heading', { name: 'HouseBot' })).toBeVisible();
  expect(window.location.pathname).toBe('/housebot');
  // One stream: the top bar offers routines and the wardrobe, no conversation list and no new-conversation button.
  expect(screen.getByRole('button', { name: '例行任务 / 委托' })).toBeVisible();
  expect(screen.getByRole('button', { name: '装扮' })).toBeVisible();
  expect(screen.queryByRole('button', { name: '旧对话归档' })).toBeNull();
  expect(screen.queryByRole('button', { name: /新对话|对话列表|对话历史/ })).toBeNull();
  const picker = await screen.findByRole('button', { name: '查看 2 份成品' });
  fireEvent.click(picker);
  const sheet = await screen.findByRole('dialog', { name: '2 份成品' });
  expect(received).toEqual([]);
  fireEvent.click(within(sheet).getByRole('button', { name: /本月账单摘要/ }));
  expect(await screen.findByText('原待办正文 · 本月账单摘要')).toBeVisible();
  expect(window.location.pathname).toBe('/housebot');
  await waitFor(() => expect(received).toEqual([['tsk_bill', { revisionId: 'rev_tsk_bill' }]]));
  expect(await screen.findByRole('button', { name: '查看 1 份成品' })).toBeInTheDocument();
});

it('uses the central fifth-tab layout on iPhone and takes a selection to the existing task editor', async () => {
  openWorkbench(true);
  const bar = await screen.findByRole('navigation', { name: '底部导航' });
  expect(within(bar).getAllByRole('button').map(b => b.textContent)).toEqual(['今天','收件箱','HouseBot','消息','更多']);
  fireEvent.click(within(bar).getByRole('button', { name: 'HouseBot' }));
  fireEvent.click(await screen.findByRole('button', { name: '查看 2 份成品' }));
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /实验准备清单/ }));
  expect(await screen.findByText('原待办正文 · 实验准备清单')).toBeVisible();
  expect(window.location.pathname).toBe('/tasks/tsk_lab/edit');
});

it.each([false, true])('lists the routine once and opens the results of each period (phone: %s)', async phone => {
  openWorkbench(phone);
  const routineId = 'tsk_reading';
  const title = '每日文章推荐';
  const delivered = { id: 'tsk_reading_07', title: title + ' · 2026-12-07', state: 'done', periodAt: Date.parse('2026-12-07T10:30:00+08:00') };
  const children = [
    delivered,
    { id: 'tsk_reading_06', title: title + ' · 2026-12-06', state: 'waiting', periodAt: Date.parse('2026-12-06T10:30:00+08:00') },
  ];
  const result = '今日推荐文章及阅读要点';
  const revisions = [{ id: 'rev_reading', number: 1, body: result, createdAt: delivered.periodAt, citations: [], runIds: [] }];
  const fetchWorkbench = globalThis.fetch;
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (path === '/v1/assistant/housebot') {
      const board = await (await fetchWorkbench(path, init)).json();
      return Response.json({ ...board, tasks: [
        { taskId: routineId, title, kind: 'standing', state: 'waiting', origin: 'user', priority: 50 },
        ...children.map(child => ({ taskId: child.id, title: child.title, kind: 'period', state: child.state, origin: 'period', priority: 50 })),
        ...board.tasks,
      ] });
    }
    if (path === '/v1/tasks/' + routineId || path === '/v1/tasks/' + delivered.id) {
      const period = path.endsWith(delivered.id);
      return Response.json({ id: period ? delivered.id : routineId, title: period ? delivered.title : title,
        notes: '', completed: period, due: { at: null, label: null, bucket: 'someday' }, reminderOffsetMinutes: null, source: null, version: 1 });
    }
    if (path === '/v1/assistant/tasks/' + routineId || path === '/v1/assistant/tasks/' + delivered.id) {
      const period = path.endsWith(delivered.id);
      return Response.json({ assignment: {
        id: period ? delivered.id : routineId, title: period ? delivered.title : title, kind: period ? 'period' : 'standing',
        state: period ? 'done' : 'waiting', origin: period ? 'period' : 'user', parentId: period ? routineId : null,
        instruction: '每天推荐文章', reason: '', question: null, nextAt: null, periodAt: period ? delivered.periodAt : null,
        cadence: period ? null : { unit: 'day', every: 1 }, children: period ? [] : children,
        revisions: period ? revisions : [], actions: [], candidate: null, checkedItemIds: [],
        needsAttention: false, receivedRevisionNumber: period ? 1 : 0, discoveryOpened: false,
      } });
    }
    return fetchWorkbench(path, init);
  });
  const nav = phone ? await screen.findByRole('navigation', { name: '底部导航' })
    : await screen.findByRole('complementary', { name: '主导航' });
  fireEvent.click(within(nav).getByRole('button', { name: 'HouseBot' }));
  fireEvent.click(await screen.findByRole('button', { name: '例行任务 / 委托' }));
  const sheet = within(await screen.findByRole('dialog', { name: '例行任务 / 委托' }));
  const routine = await sheet.findByRole('button', { name: /^每日文章推荐 等待下次处理$/ });
  expect(sheet.getAllByRole('button', { name: /每日文章推荐/ })).toHaveLength(1);
  expect(sheet.getByRole('button', { name: /实验准备清单/ })).toBeInTheDocument();
  fireEvent.click(routine);
  const records = within(await screen.findByRole('group', { name: '各期记录' }));
  expect(records.getByRole('link', { name: /2026-12-06.*等待下次处理/ })).toBeVisible();
  fireEvent.click(records.getByRole('link', { name: /2026-12-07.*已交付/ }));
  expect(await screen.findByText(result)).toBeVisible();
});

it('keeps pending decisions out of the top bar and inside conversation bubbles while preserving empty-stage discoveries', async () => {
  const received = openWorkbench(false, true);
  const sidebar = await screen.findByRole('complementary', { name: '主导航' });
  fireEvent.click(within(sidebar).getByRole('button', { name: 'HouseBot' }));
  const draft = await screen.findByRole('textbox', { name: '向助手提问' });
  fireEvent.change(draft, { target: { value: '等下还要继续写这句话' } });
  expect(await screen.findByRole('button', { name: '14:00 的课改到 N205' })).toBeVisible();
  expect(screen.queryByText('等你拍板')).toBeNull();
  expect(screen.queryByRole('button', { name: /件等你拍板/ })).toBeNull();
  expect(screen.getByRole('textbox', { name: '向助手提问' })).toHaveValue('等下还要继续写这句话');
  expect(received).toEqual([]);
});

it('saves mixed built-in accessories with the selected roof and resting expression', async () => {
  openWorkbench();
  const sidebar = await screen.findByRole('complementary', { name: '主导航' });
  fireEvent.click(within(sidebar).getByRole('button', { name: 'HouseBot' }));
  fireEvent.click(await screen.findByRole('button', { name: '装扮' }));
  const dialog = within(await screen.findByRole('dialog'));
  for (const name of ['青苔','眯眼','小芽发夹','星星徽章']) fireEvent.click(dialog.getByRole('button', { name }));
  fireEvent.click(dialog.getByRole('button', { name: '保存装扮' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(savedLook()).toEqual({ color: 'moss', expression: 'sleepy', accessories: ['sprout', 'pin'] });
  // Holding the finished work keeps the holding pose until the owner opens it.
  const figure = await screen.findByRole('img', { name: '捧着 2 份成品的小石' });
  expect(figure.querySelector('img')).toHaveAttribute('src', '/housebot/pebble-hold.webp');
});

it('renders pending watch decisions inline inside stream bubbles with no top decision banner when perched', async () => {
  openWorkbench(false, true);
  // Override fetch to include a proactive watch turn inside the primary stream so HouseBot enters perched mode
  const prevFetch = globalThis.fetch;
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (path.startsWith('/v1/ai/assistant/stream?')) {
      return Response.json({
        conversationId: 'ach_primary',
        today: '2026-11-19',
        unreadCount: 1,
        archivedCount: 0,
        hasMore: false,
        nextCursor: null,
        turns: [{
          id: 'att_watch_1',
          role: 'assistant',
          origin: 'watch',
          headline: '需要你确认 · 实验准备清单',
          at: '2026-11-19T08:00:00+08:00',
          text: '周报用哪一份材料？',
          taskId: 'tsk_lab',
          proposals: [],
          citations: [],
          executedActions: [],
        }],
      });
    }
    if (path === '/v1/assistant/housebot') {
      return Response.json({
        tasks: [{ taskId: 'tsk_lab', title: '实验准备清单', origin: 'user', kind: 'once', state: 'waiting', priority: 50 }],
        decisions: [{ taskId: 'tsk_lab', title: '实验准备清单', label: '周报用哪一份材料？', kind: 'question' }],
        spotlight: { taskId: 'tsk_lab', title: '实验准备清单', label: '周报用哪一份材料？', kind: 'decision' },
        deliveries: [],
      });
    }
    return prevFetch(path, init);
  });
  const sidebar = await screen.findByRole('complementary', { name: '主导航' });
  fireEvent.click(within(sidebar).getByRole('button', { name: 'HouseBot' }));
  expect(await screen.findByText('周报用哪一份材料？')).toBeVisible();
  // No top pinned "等你拍板" banner above the stream
  expect(screen.queryByRole('group', { name: '等你拍板' })).toBeNull();
  expect(screen.queryByText('等你拍板')).toBeNull();
  // Inline actions live directly inside the conversation bubble
  expect(screen.getByRole('button', { name: '回复此项' })).toBeVisible();
  expect(screen.getByRole('button', { name: '查看委托' })).toBeVisible();
});

it('offers the finished work from 小石 and opens the wardrobe from its nameplate', async () => {
  openWorkbench();
  const sidebar = await screen.findByRole('complementary', { name: '主导航' });
  fireEvent.click(within(sidebar).getByRole('button', { name: 'HouseBot' }));
  expect(await screen.findByRole('button', { name: '接过小石手里的成品，2 份成品' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '给小石换装扮' }));
  expect(await screen.findByRole('dialog', { name: '给小石换装扮' })).toBeInTheDocument();
});
