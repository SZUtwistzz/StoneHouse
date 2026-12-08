import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Link, MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { AssistantProvider, AssistantTopbarButton, HouseBotChatSlot, useAssistant } from '../components/assistant';
import { peekTimetableFile, releaseTimetableFile } from './importHandoff';
import { clearResourceCache, LiveContext } from './api';
import { LazyAiAssistant } from './WorkbenchChrome';
import { storedTurn, streamServer } from '../test/assistantStreamServer';
import type { TurnResponse } from './assistantChatState';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const frame = (event: object) => new TextEncoder().encode('data: ' + JSON.stringify(event) + '\n\n');
const sse = (start: UnderlyingSource<Uint8Array>['start']) => new Response(new ReadableStream({ start }),
  { headers: { 'content-type': 'text/event-stream' } });
const final = (response: unknown) => sse(controller => {
  controller.enqueue(frame({ type: 'final', response }));
  controller.close();
});
const reply = (text: string, extra: object = {}) => ({
  reply: text, engine: 'scripted', model: null, tierUsed: 'L0', blocked: null,
  proposals: [], executedActions: [], citations: [{ href: '/tasks/task_original/edit', label: '原待办' }],
  usage: { inputTokens: null, outputTokens: null, latencyMs: 500 }, ...extra,
}) as TurnResponse;
const proposal = (id: string, summary: string, status = 'pending') => ({
  id, tier: 'L1', module: 'subscriptions', moduleLabel: '订阅', toolName: 'create_subscription', summary,
  diff: [{ label: '金额', before: null, after: '¥30.00 / 月' }], status, entityHref: '/subscriptions', actionAuditId: null,
  expiresAt: '2026-12-03T23:55:00+08:00', createdAt: '2026-12-03T13:30:00+08:00',
});

function workspace(onOpenTask = vi.fn(), path = '/housebot', extra?: ReactNode, focusRoutine = false) {
  function Shell() {
    const { pathname } = useLocation();
    return <AssistantProvider pathname={pathname} pageLabel={pathname === '/housebot' ? 'HouseBot' : '账本'}>
      <Link to="/housebot">HouseBot 首页</Link><Link to="/ledger">账本页</Link>
      <output aria-label="当前路径">{pathname}</output>
      <AssistantTopbarButton shortcut="⌘J" />
      {pathname === '/housebot' && <HouseBotChatSlot focusTaskId="task_original" focusTitle="实验成品" focusRoutine={focusRoutine} onOpenTask={onOpenTask} />}
      <LazyAiAssistant />
      {extra}
    </AssistantProvider>;
  }
  return render(<LiveContext value={{ ownerId: 'own_housebot_test', localSimulation: true }}>
    <MemoryRouter initialEntries={[path]}><Shell /></MemoryRouter>
  </LiveContext>);
}

/** Prefs, chrome and the one stream answer themselves; everything else goes to the test. */
function serve(handler: (path: string, init: RequestInit) => Response | Promise<Response>, server = streamServer()) {
  vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit = {}) => {
    if (path === '/v1/ai/assistant/prefs') return json({ enabled: true, engine: 'scripted' });
    if (path === '/v1/workbench/chrome') return json({ assistantEnabled: true });
    return server.handle(path, init) ?? handler(path, init);
  }));
  return server;
}

const composer = () => screen.getByRole('textbox', { name: '向助手提问' });
const openPanel = () => fireEvent.click(screen.getByRole('button', { name: '打开 Stone House AI 助手' }));

afterEach(() => {
  cleanup();
  clearResourceCache();
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

it('calls a routine in focus a routine, not a 待办, and still sends it as the focus', async () => {
  const requests: Array<{ focusTaskId?: string }> = [];
  const server = serve(async (path, init) => {
    if (path !== '/v1/ai/assistant/turn/stream') return json({});
    const body = JSON.parse(String(init.body)); requests.push(body);
    return final(server.record(body, reply('好的')));
  });
  workspace(vi.fn(), '/housebot', undefined, true);
  expect(await screen.findByText('当前例行任务 · 实验成品')).toBeTruthy();
  expect(screen.queryByText(/当前待办/)).toBeNull();
  expect(screen.getByRole('button', { name: '取消引用这项例行任务' })).toBeTruthy();
  fireEvent.change(composer(), { target: { value: '明天多推荐一篇' } });
  fireEvent.keyDown(composer(), { key: 'Enter' });
  await waitFor(() => expect(requests).toHaveLength(1));
  expect(requests[0]).toMatchObject({ focusTaskId: 'task_original' });
});

it('keeps one stream on home and in the panel, carries the pending reply and the next draft, and never offers a second conversation', async () => {
  const requests: Array<{ message: string; conversationId?: string; focusTaskId?: string; route?: string }> = [];
  let finishFirst!: () => void;
  const firstReply = new Promise<void>(resolve => { finishFirst = resolve; });
  const server = serve(async (path, init) => {
    if (path !== '/v1/ai/assistant/turn/stream') return json({});
    const body = JSON.parse(String(init.body)); requests.push(body);
    const receipt = () => server.record(body, reply('关于' + body.message));
    if (requests.length > 1) return final(receipt());
    return sse(async controller => {
      controller.enqueue(frame({ type: 'progress', label: '正在核对课表' }));
      await firstReply;
      controller.enqueue(frame({ type: 'final', response: receipt() }));
      controller.close();
    });
  });
  const openTask = vi.fn();
  workspace(openTask);
  expect(await screen.findByRole('region', { name: 'HouseBot 对话' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /新对话|对话历史/ })).toBeNull();
  expect(screen.getByText('当前待办 · 实验成品')).toBeTruthy();
  openPanel();
  expect(document.activeElement).toBe(composer());
  fireEvent.change(composer(), { target: { value: '调整实验的第二段' } });
  fireEvent.keyDown(composer(), { key: 'Enter', isComposing: true, keyCode: 229 });
  expect(requests).toHaveLength(0);
  fireEvent.keyDown(composer(), { key: 'Enter' });
  await waitFor(() => expect(requests).toHaveLength(1));
  expect(requests[0]).toMatchObject({ route: '/housebot', conversationId: 'primary', focusTaskId: 'task_original', message: '调整实验的第二段' });
  await screen.findByText('正在核对课表');
  fireEvent.change(composer(), { target: { value: '继续检查结尾' } });
  fireEvent.click(screen.getByRole('link', { name: '账本页' }));
  openPanel();
  await screen.findByRole('button', { name: '关闭 AI 助手' });
  expect(screen.queryByRole('button', { name: /新对话|对话历史/ })).toBeNull();
  expect(composer()).toHaveValue('继续检查结尾');
  expect(screen.queryByText('上次的回复还没有收到。')).toBeNull();
  await act(async () => finishFirst());
  await screen.findByText('关于调整实验的第二段');
  expect(composer()).toHaveValue('继续检查结尾');
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  await waitFor(() => expect(requests).toHaveLength(2));
  expect(requests[1]).toMatchObject({ route: '/ledger', conversationId: 'primary', message: '继续检查结尾' });
  expect(requests[1]).not.toHaveProperty('focusTaskId');
  await screen.findByText('关于继续检查结尾');
  fireEvent.click(screen.getByRole('link', { name: 'HouseBot 首页' }));
  await screen.findByRole('region', { name: 'HouseBot 对话' });
  expect(screen.getAllByRole('textbox', { name: '向助手提问' })).toHaveLength(1);
  // Both turns, from either surface, are in the one stream the home shows.
  expect(await screen.findByText('关于调整实验的第二段')).toBeTruthy();
  expect(screen.getByText('关于继续检查结尾')).toBeTruthy();
  fireEvent.click(screen.getAllByRole('link', { name: /原待办/ })[0]);
  expect(openTask).toHaveBeenCalledWith('task_original');
});

it('quotes an earlier message above the composer and sends it as the turn being answered', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const server = serve((path, init) => {
    if (path !== '/v1/ai/assistant/turn/stream') return json({});
    const body = JSON.parse(String(init.body)); bodies.push(body);
    return final(server.record(body, reply('好的，按实验记录来。')));
  }, streamServer([
    storedTurn('att_1', 'user', '周报怎么写', { minute: 10 }),
    storedTurn('att_2', 'assistant', '周报用实验记录还是课堂笔记？', { minute: 11 }),
  ]));
  workspace();
  const question = await screen.findByText('周报用实验记录还是课堂笔记？');
  const turn = question.closest('.ai-msg') as HTMLElement;
  fireEvent.click(within(turn).getByRole('button', { name: '引用回复' }));
  expect(screen.getByRole('button', { name: '回复小石：周报用实验记录还是课堂笔记？，回到原文' })).toBeInTheDocument();
  expect(document.activeElement).toBe(composer());
  fireEvent.change(composer(), { target: { value: '用实验记录' } });
  // A quote can be dropped without losing the draft, and picked again.
  fireEvent.click(screen.getByRole('button', { name: '取消引用' }));
  expect(composer()).toHaveValue('用实验记录');
  fireEvent.click(within(turn).getByRole('button', { name: '引用回复' }));
  fireEvent.keyDown(composer(), { key: 'Enter', isComposing: true, keyCode: 229 });
  expect(bodies).toHaveLength(0);
  fireEvent.keyDown(composer(), { key: 'Enter' });
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]).toMatchObject({ message: '用实验记录', conversationId: 'primary', replyToTurnId: 'att_2' });
  expect(screen.queryByRole('button', { name: '取消引用' })).toBeNull();
  await screen.findByText('好的，按实验记录来。');
  expect(screen.getByRole('button', { name: '引用小石：周报用实验记录还是课堂笔记？，回到原文' })).toBeInTheDocument();
});

it('splits a streaming reply into bubbles with a pill between them, and the pill opens the routine', async () => {
  let finish!: () => void;
  const finished = new Promise<void>(resolve => { finish = resolve; });
  const event = { id: 'evt_1', kind: 'routine_created', title: '已建立例行任务', detail: '每日巡检畅课作业', at: '2026-12-03T13:40:00+08:00', targetId: 'tsk_routine' };
  const server = serve(async (path, init) => {
    if (path !== '/v1/ai/assistant/turn/stream') return json({});
    const body = JSON.parse(String(init.body));
    return sse(async controller => {
      controller.enqueue(frame({ type: 'delta', text: '先建好了例行任务。' }));
      controller.enqueue(frame({ type: 'timeline_event', event }));
      controller.enqueue(frame({ type: 'segment_break', segmentId: 'seg_2' }));
      controller.enqueue(frame({ type: 'delta', text: '明早 8 点第一次跑。' }));
      await finished;
      controller.enqueue(frame({ type: 'final', response: server.record(body, reply('先建好了例行任务。明早 8 点第一次跑。', {
        segments: [
          { id: 'seg_1', type: 'text', text: '先建好了例行任务。' },
          { id: 'event-evt_1', type: 'event', event },
          { id: 'seg_2', type: 'text', text: '明早 8 点第一次跑。' },
        ],
      })) }));
      controller.close();
    });
  });
  const openTask = vi.fn();
  workspace(openTask);
  await screen.findByRole('region', { name: 'HouseBot 对话' });
  fireEvent.change(composer(), { target: { value: '每天帮我看一眼畅课作业' } });
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  const first = await screen.findByText('先建好了例行任务。');
  const second = await screen.findByText('明早 8 点第一次跑。');
  expect(first.closest('.hb-bubble')).not.toBe(second.closest('.hb-bubble'));
  const pill = screen.getByRole('button', { name: '已建立例行任务 · 每日巡检畅课作业，打开查看' });
  fireEvent.click(pill);
  expect(openTask).toHaveBeenCalledWith('tsk_routine');
  await act(async () => finish());
  await waitFor(() => expect(screen.queryByRole('button', { name: '停止回复' })).toBeNull());
  // The stored reply keeps the same bubbles and pill.
  expect(screen.getAllByText('先建好了例行任务。')).toHaveLength(1);
  expect(screen.getByRole('button', { name: '已建立例行任务 · 每日巡检畅课作业，打开查看' })).toBeInTheDocument();
});

it('marks where unread messages begin, reads them on entry and loads earlier days on request', async () => {
  const server = serve(() => json({}), streamServer([
    storedTurn('att_1', 'user', '前天的问题', { minute: 1, day: '2026-12-01' }),
    storedTurn('att_2', 'assistant', '前天的回答', { minute: 2, day: '2026-12-01' }),
    storedTurn('att_3', 'user', '昨天的问题', { minute: 3, day: '2026-12-02' }),
    storedTurn('att_4', 'assistant', '昨天的回答', { minute: 4, day: '2026-12-02' }),
    { ...storedTurn('att_5', 'assistant', '实验报告的初稿写好了。', { minute: 5 }), origin: 'delivery', headline: '实验报告初稿' },
  ], { unreadCount: 1, pageSize: 3 }));
  workspace();
  expect(await screen.findByText('实验报告的初稿写好了。')).toBeInTheDocument();
  expect(await screen.findByRole('separator', { name: '新消息' })).toBeInTheDocument();
  await waitFor(() => expect(server.state.reads).toEqual([{ throughTurnId: 'att_5' }]));
  expect(screen.getByRole('separator', { name: '今天' })).toBeInTheDocument();
  expect(screen.getByRole('separator', { name: '昨天' })).toBeInTheDocument();
  expect(screen.queryByText('前天的回答')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '查看更早的消息' }));
  expect(await screen.findByText('前天的回答')).toBeInTheDocument();
  expect(server.state.pages).toContain('/v1/ai/assistant/stream?limit=40&before=att_3');
  expect(screen.queryByRole('button', { name: '查看更早的消息' })).toBeNull();
  // The marker stays where unread began while the owner is still reading.
  expect(screen.getByRole('separator', { name: '新消息' })).toBeInTheDocument();
  expect(server.state.reads).toHaveLength(1);
});

it('opens conversations from before the single stream as a read-only archive from the panel', async () => {
  serve(path => {
    if (path === '/v1/ai/assistant/conversations?kind=archived') return json({ items: [{ id: 'ach_old', title: '期中复习计划', updatedAt: '2026-11-20T21:00:00+08:00' }] });
    if (path === '/v1/ai/assistant/conversations/ach_old') return json({ id: 'ach_old', title: '期中复习计划', updatedAt: '2026-11-20T21:00:00+08:00',
      turns: [{ id: 'o1', role: 'user', text: '帮我排期中复习' }, { id: 'o2', role: 'assistant', text: '先排数据库，再排网络。' }] });
    return json({});
  }, streamServer([], { archivedCount: 1 }));
  workspace(vi.fn(), '/ledger');
  openPanel();
  fireEvent.click(await screen.findByRole('button', { name: '旧对话归档' }));
  const sheet = await screen.findByRole('dialog', { name: '旧对话归档' });
  expect(within(sheet).getByText('改成一条对话之前的记录，只能查看。')).toBeInTheDocument();
  fireEvent.click(await within(sheet).findByRole('button', { name: /期中复习计划/ }));
  expect(await screen.findByText('先排数据库，再排网络。')).toBeInTheDocument();
  const transcript = screen.getByRole('dialog', { name: '期中复习计划' });
  expect(within(transcript).queryByRole('textbox')).toBeNull();
  expect(within(transcript).queryByRole('button', { name: /删除|发送|确定/ })).toBeNull();
  fireEvent.click(within(transcript).getByRole('button', { name: '返回归档列表' }));
  expect(await screen.findByRole('dialog', { name: '旧对话归档' })).toBeInTheDocument();
});

it('confirms several previews in place: one skipped, the rest together, each through the server', async () => {
  const calls: string[] = [];
  serve((path, init) => {
    if (init.method === 'POST' && path.startsWith('/v1/ai/assistant/proposals/')) {
      calls.push(path);
      const id = path.split('/')[5]!;
      const summary = id === 'aip_a' ? '新增订阅：网盘' : id === 'aip_b' ? '新增订阅：音乐' : '新增订阅：视频';
      if (path.endsWith('/cancel')) return json(proposal(id, summary, 'cancelled'));
      return json({ proposal: proposal(id, summary, 'committed'), action: { id: 'act_' + id, proposalId: id, tier: 'L1', module: 'subscriptions', moduleLabel: '订阅',
        toolName: 'create_subscription', summary: '已新增：' + summary.slice(5), entityType: 'subscription', entityId: 'sub_' + id, entityHref: '/subscriptions',
        undoneAt: null, canUndo: true, createdAt: '2026-12-03T13:41:00+08:00' } });
    }
    return json({});
  }, streamServer([
    storedTurn('att_1', 'assistant', '读到三项订阅，核对后确定。', { proposals: [proposal('aip_a', '新增订阅：网盘'), proposal('aip_b', '新增订阅：音乐'), proposal('aip_c', '新增订阅：视频')] } as never),
  ]));
  workspace();
  const card = await screen.findByRole('region', { name: '待确定的 3 项更改' });
  fireEvent.click(within(card).getByRole('button', { name: '跳过：新增订阅：音乐' }));
  await within(card).findByText('已跳过');
  fireEvent.click(within(card).getByRole('button', { name: '全部确定（2 项）' }));
  await waitFor(() => expect(within(card).getAllByText('已确认')).toHaveLength(2));
  expect(calls).toEqual([
    '/v1/ai/assistant/proposals/aip_b/cancel',
    '/v1/ai/assistant/proposals/aip_a/commit',
    '/v1/ai/assistant/proposals/aip_c/commit',
  ]);
  expect(screen.getByText('已新增：网盘')).toBeInTheDocument();
  expect(screen.getAllByRole('button', { name: '撤销' })).toHaveLength(2);
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('retries an interrupted turn with the same key into the one stream', async () => {
  const keys: string[] = [];
  const server = serve((path, init) => {
    if (path !== '/v1/ai/assistant/turn/stream') return json({});
    keys.push(new Headers(init.headers).get('Idempotency-Key')!);
    if (keys.length === 1) return sse(controller => {
      controller.enqueue(frame({ type: 'delta', text: '一段未完成的内容' }));
      controller.close();
    });
    return final(server.record(JSON.parse(String(init.body)), reply('关于本周安排')));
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
  expect(screen.getAllByText('本周安排')).toHaveLength(1);
});

it('renders a text delta before the receipt and discards it on stop while preserving the next draft', async () => {
  let terminated = false;
  serve((path, init) => {
    if (path !== '/v1/ai/assistant/turn/stream') return json({});
    return sse(controller => {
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
  fireEvent.change(composer(), { target: { value: '下一句草稿' } });
  fireEvent.click(screen.getByRole('button', { name: '停止回复' }));
  await screen.findByText('已停止回复。');
  expect(terminated).toBe(true);
  expect(screen.queryByText('先核对了课表。')).toBeNull();
  expect(composer()).toHaveValue('下一句草稿');
  expect(JSON.stringify(sessionStorage)).not.toContain('先核对了课表。');
});

/** Reads the shell's live 小石 signals and the perch the HouseBot page would put 小石 on. */
function pebbleProbe() {
  const seen: { assistant: ReturnType<typeof useAssistant> } = { assistant: null };
  function Probe() { seen.assistant = useAssistant(); return null; }
  return { probe: <Probe />, signals: () => seen.assistant!.homeSignals.current, replyPerch: () => seen.assistant!.homeChat?.replyPerchNode ?? null };
}

it('takes 小石 to the reply: a prop while looking things up, the handover beside the answer, then back to the composer', async () => {
  let release: (() => void) | null = null;
  const server = serve((path, init) => {
    if (path !== '/v1/ai/assistant/turn/stream') return json({});
    const body = JSON.parse(String(init.body));
    return sse(controller => {
      controller.enqueue(frame({ type: 'tool_start', stepId: 's1', title: '读取近期账本', status: 'running' }));
      release = () => { controller.enqueue(frame({ type: 'final', response: server.record(body, reply('本周支出 ¥142.00')) })); controller.close(); };
    });
  });
  const { probe, signals, replyPerch } = pebbleProbe();
  const { container } = workspace(vi.fn(), '/housebot', probe);
  await screen.findByRole('region', { name: 'HouseBot 对话' });
  expect(replyPerch()).toBeNull();
  fireEvent.change(composer(), { target: { value: '这周花了多少' } });
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  await waitFor(() => expect(signals().prop).toBe('calc'));
  expect(signals().phase).toBe('tool');
  expect(replyPerch()?.closest('.ai-msg')).toHaveClass('is-streaming');

  act(() => release!());
  await screen.findByText('本周支出 ¥142.00');
  await waitFor(() => expect(signals().settle?.kind).toBe('offer'));
  const beside = replyPerch()?.closest('.ai-msg');
  expect(beside).toHaveClass('ai-msg--assistant');
  expect(beside).not.toHaveClass('is-streaming');
  expect(beside).toHaveTextContent('本周支出 ¥142.00');
  // The handover is a moment: 小石 returns to the composer by itself.
  await waitFor(() => expect(replyPerch()).toBeNull(), { timeout: 3000 });
  expect(signals().settle).toBeNull();
  expect(container.querySelectorAll('.ai-perch.is-reply')).toHaveLength(0);
});

it('has 小石 apologise beside a stopped reply', async () => {
  serve((path, init) => {
    if (path !== '/v1/ai/assistant/turn/stream') return json({});
    return sse(controller => {
      controller.enqueue(frame({ type: 'delta', text: '先核对了课表。' }));
      init.signal?.addEventListener('abort', () => controller.error(init.signal!.reason), { once: true });
    });
  });
  const { probe, signals, replyPerch } = pebbleProbe();
  workspace(vi.fn(), '/housebot', probe);
  await screen.findByRole('region', { name: 'HouseBot 对话' });
  fireEvent.change(composer(), { target: { value: '今天有什么课' } });
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  await screen.findByText('先核对了课表。');
  fireEvent.click(screen.getByRole('button', { name: '停止回复' }));
  await screen.findByText('已停止回复。');
  await waitFor(() => expect(signals().settle?.kind).toBe('sorry'));
  expect(replyPerch()?.closest('.ai-receipt')).toHaveTextContent('已停止回复。');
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
  openPanel();
  await screen.findByText('来源：支付宝 · 识别 1 笔');
  fireEvent.click(screen.getByRole('button', { name: '关闭 AI 助手' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: '关闭 AI 助手' })).toBeNull());
  fireEvent.click(screen.getByRole('link', { name: 'HouseBot 首页' }));
  await screen.findByRole('region', { name: 'HouseBot 对话' });
  expect(screen.queryByRole('region', { name: '导入账单' })).toBeNull();
  expect(writes).toEqual(['/v1/ledger/imports']);
  expect(JSON.stringify([sessionStorage, localStorage])).not.toContain(file.name);
});

it('routes files handed to 小石: bills to the review, timetables to the campus import page, anything else is declined', async () => {
  const writes: string[] = [];
  serve((path, init) => {
    if (init.method === 'POST') writes.push(path);
    if (path === '/v1/ledger/imports') return json({ id: 'preview_test', status: 'previewed', sourceLabel: '支付宝', totalRows: 1, newCount: 1, duplicateCount: 0,
      skipped: [], sample: [], expenseLabel: '¥12.00', reconciliation: null });
    return json({ items: [] });
  });
  workspace();
  await screen.findByRole('region', { name: 'HouseBot 对话' });
  expect(await screen.findByRole('list', { name: '试试问小石' })).toBeInTheDocument();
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

// ---------- The outer loop: messages written during a reply wait in a queue ----------

/**
 * A turn server that keeps each reply open until the test finishes it, and counts how many replies ran at once.
 * Anything that is not a turn goes to `other`.
 */
function heldTurns(server: ReturnType<typeof streamServer>, other: (path: string, init: RequestInit) => Response = () => json({})) {
  const sent: Array<{ message: string; key: string }> = [];
  const open: Array<(outcome?: TurnResponse | 'error') => void> = [];
  let running = 0;
  let most = 0;
  const handler = (path: string, init: RequestInit) => {
    if (path !== '/v1/ai/assistant/turn/stream') return other(path, init);
    const body = JSON.parse(String(init.body));
    sent.push({ message: body.message, key: new Headers(init.headers).get('Idempotency-Key')! });
    most = Math.max(most, ++running);
    return sse(controller => {
      controller.enqueue(frame({ type: 'delta', text: '正在回复：' + body.message }));
      const settle = (outcome?: TurnResponse | 'error') => {
        running--;
        if (outcome === 'error') controller.enqueue(frame({ type: 'error', code: 'INTERNAL', message: '这次回复未完成，请重试。', status: 500, retryable: true }));
        else controller.enqueue(frame({ type: 'final', response: server.record(body, outcome ?? reply('答：' + body.message)) }));
        controller.close();
      };
      open.push(settle);
      init.signal?.addEventListener('abort', () => {
        running--;
        open.splice(open.indexOf(settle), 1);
        controller.error(init.signal!.reason);
      }, { once: true });
    });
  };
  return {
    sent, handler,
    finish: (outcome?: TurnResponse | 'error') => act(async () => open.shift()!(outcome)),
    get most() { return most; },
  };
}

const queueTray = () => screen.queryByRole('region', { name: /排队的消息/ });

async function startReply(text: string) {
  await screen.findByRole('region', { name: 'HouseBot 对话' });
  fireEvent.change(composer(), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  await screen.findByText('正在回复：' + text);
}

it('queues messages written during a reply and sends them in order, one reply at a time, each under its own key', async () => {
  const server = streamServer();
  const turns = heldTurns(server);
  serve(turns.handler, server);
  workspace();
  await startReply('总结今天');
  // Three messages in quick succession while 小石 is still replying.
  for (const text of ['这周花了多少钱？', '把咖啡记到餐饮', '再看下订阅']) {
    fireEvent.change(composer(), { target: { value: text } });
    fireEvent.keyDown(composer(), { key: 'Enter' });
  }
  const tray = screen.getByRole('region', { name: '排队的消息，共 3 条，回复完依次发送' });
  expect(within(tray).getAllByRole('listitem').map(row => row.textContent)).toEqual(['这周花了多少钱？', '把咖啡记到餐饮', '再看下订阅']);
  expect(composer()).toHaveValue('');
  expect(turns.sent).toHaveLength(1);
  // A normal queue says nothing beyond the messages themselves.
  expect(within(tray).queryByRole('status')).toBeNull();

  for (let i = 1; i <= 3; i++) {
    await turns.finish();
    await waitFor(() => expect(turns.sent).toHaveLength(i + 1));
  }
  await turns.finish();
  await screen.findByText('答：再看下订阅');
  expect(turns.sent.map(turn => turn.message)).toEqual(['总结今天', '这周花了多少钱？', '把咖啡记到餐饮', '再看下订阅']);
  expect(new Set(turns.sent.map(turn => turn.key)).size).toBe(4);
  expect(turns.most).toBe(1);
  await waitFor(() => expect(queueTray()).toBeNull());
  expect(server.state.turns.filter(turn => turn.role === 'user').map(turn => turn.text)).toEqual(['总结今天', '这周花了多少钱？', '把咖啡记到餐饮', '再看下订阅']);
});

it('stops only the current reply: the queue holds until 继续发送', async () => {
  const server = streamServer();
  const turns = heldTurns(server);
  serve(turns.handler, server);
  workspace();
  await startReply('今天有什么课');
  fireEvent.change(composer(), { target: { value: '下午的课在哪' } });
  fireEvent.click(screen.getByRole('button', { name: '回复完再发' }));
  expect(queueTray()).not.toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '停止回复' }));
  await screen.findByText('已停止回复。');
  expect(within(queueTray()!).getByRole('status')).toHaveTextContent('已暂停');
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(turns.sent).toHaveLength(1);

  fireEvent.click(within(queueTray()!).getByRole('button', { name: '继续发送' }));
  await waitFor(() => expect(turns.sent.map(turn => turn.message)).toEqual(['今天有什么课', '下午的课在哪']));
  await turns.finish();
  await screen.findByText('答：下午的课在哪');
});

it('holds the queue when a reply fails, and lets it go on once the retry goes through under the same key', async () => {
  const server = streamServer();
  const turns = heldTurns(server);
  serve(turns.handler, server);
  workspace();
  await startReply('本月花了多少');
  fireEvent.change(composer(), { target: { value: '和上月比呢' } });
  fireEvent.keyDown(composer(), { key: 'Enter' });
  await turns.finish('error');
  await screen.findByText('这次回复未完成，请重试。');
  expect(within(queueTray()!).getByRole('status')).toHaveTextContent('上一条没发出去，已暂停');
  expect(turns.sent).toHaveLength(1);

  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  await waitFor(() => expect(turns.sent).toHaveLength(2));
  expect(turns.sent[1]!.key).toBe(turns.sent[0]!.key);
  await turns.finish();
  await waitFor(() => expect(turns.sent.map(turn => turn.message)).toEqual(['本月花了多少', '本月花了多少', '和上月比呢']));
});

it('waits for the owner when a reply ends on a preview, and goes on once it is settled', async () => {
  const server = streamServer();
  const turns = heldTurns(server, (path, init) => init.method === 'POST' && path.endsWith('/cancel')
    ? json(proposal('aip_q', '新增订阅：网盘', 'cancelled')) : json({}));
  serve(turns.handler, server);
  workspace();
  await startReply('加一个网盘订阅');
  fireEvent.change(composer(), { target: { value: '然后看下本月订阅总额' } });
  fireEvent.keyDown(composer(), { key: 'Enter' });
  await turns.finish(reply('先看一下预览。', { proposals: [proposal('aip_q', '新增订阅：网盘')] }));
  const card = await screen.findByRole('region', { name: '待确定的更改' });
  expect(within(queueTray()!).getByRole('status')).toHaveTextContent('确认上面的预览后继续');
  expect(within(queueTray()!).queryByRole('button', { name: '继续发送' })).toBeNull();
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(turns.sent).toHaveLength(1);

  fireEvent.click(within(card).getByRole('button', { name: '取消' }));
  await waitFor(() => expect(turns.sent.map(turn => turn.message)).toEqual(['加一个网盘订阅', '然后看下本月订阅总额']));
});

it('keeps the queue across a reload, held, and sends it under the key it was written with', async () => {
  sessionStorage.setItem('stonehouse.ui.assistant.chat.own_housebot_test', JSON.stringify({ draft: '', outgoing: null,
    queue: [{ key: 'key_written_before_reload', body: { message: '刷新前排着的', route: '/housebot', conversationId: 'primary' }, quote: null }] }));
  const server = streamServer();
  const turns = heldTurns(server);
  serve(turns.handler, server);
  workspace();
  const tray = await screen.findByRole('region', { name: /排队的消息，共 1 条/ });
  expect(within(tray).getByRole('status')).toHaveTextContent('已暂停');
  expect(turns.sent).toHaveLength(0);
  fireEvent.click(within(tray).getByRole('button', { name: '继续发送' }));
  await waitFor(() => expect(turns.sent).toEqual([{ message: '刷新前排着的', key: 'key_written_before_reload' }]));
});

it('guards the IME, brings a queued message back with ↑ or 改这条, and forgets the queue when the session expires', async () => {
  const server = streamServer();
  const turns = heldTurns(server);
  serve(turns.handler, server);
  workspace();
  await startReply('列出未完成待办');
  fireEvent.change(composer(), { target: { value: '提交实验报告' } });
  fireEvent.keyDown(composer(), { key: 'Enter', isComposing: true, keyCode: 229 });
  expect(queueTray()).toBeNull();
  fireEvent.keyDown(composer(), { key: 'Enter' });
  fireEvent.change(composer(), { target: { value: '再记一笔咖啡' } });
  fireEvent.keyDown(composer(), { key: 'Enter' });
  expect(within(queueTray()!).getAllByRole('listitem')).toHaveLength(2);

  fireEvent.keyDown(composer(), { key: 'ArrowUp' });
  expect(composer()).toHaveValue('再记一笔咖啡');
  await waitFor(() => expect(within(queueTray()!).getAllByRole('listitem')).toHaveLength(1));
  fireEvent.click(within(queueTray()!).getByRole('button', { name: '改这条' }));
  expect(composer()).toHaveValue('提交实验报告\n再记一笔咖啡');
  await waitFor(() => expect(queueTray()).toBeNull());

  fireEvent.keyDown(composer(), { key: 'Enter' });
  expect(queueTray()).not.toBeNull();
  expect(sessionStorage.getItem('stonehouse.ui.assistant.chat.own_housebot_test')).toContain('再记一笔咖啡');
  act(() => { window.dispatchEvent(new Event('stonehouse-session-expired')); });
  await waitFor(() => expect(queueTray()).toBeNull());
  expect(JSON.stringify(sessionStorage)).not.toContain('再记一笔咖啡');
  expect(turns.sent).toHaveLength(1);
});
