import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { LiveContext } from './api';
import { AiAssistant, AiAssistantSettings } from './AiAssistant';
import { AssistantProvider, AssistantTopbarButton } from '../components/assistant';
import { OwnerProfile } from './ownerProfile';
import { storedTurn, streamServer } from '../test/assistantStreamServer';

/** The assistant as the shell mounts it: provider, topbar entry and panel slot. */
function Shell({ path = '/ledger' }: { path?: string }) {
  return (
    <LiveContext value={{ ownerId: 'own_demo', localSimulation: true }}>
      <OwnerProfile value={{ displayName: '斯宇' }}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="*" element={<AssistantProvider pathname={path} pageLabel="账单明细">
              <main className="main-content"><Link to="/ledger/tx_1">账单详情入口</Link></main>
              <AssistantTopbarButton shortcut="⌘J" />
              <AiAssistant />
            </AssistantProvider>} />
          </Routes>
        </MemoryRouter>
      </OwnerProfile>
    </LiveContext>
  );
}

/** The test answers each request; the one conversation behaves like the server's (replies are stored and reloaded). */
function serve(handler: (path: string, init: RequestInit, body: unknown) => Response | Promise<Response>, server = streamServer()) {
  const fetchMock = vi.fn(async (path: string, init: RequestInit = {}) => {
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    const stored = server.handle(path, init);
    if (stored) return stored;
    const response = await handler(path, init, body);
    if (path !== '/v1/ai/assistant/turn/stream' || !response.ok) return response;
    const receipt = server.record(body, await response.json());
    return new Response('event: final\ndata: ' + JSON.stringify({ type: 'final', response: receipt }) + '\n\n',
      { headers: { 'content-type': 'text/event-stream' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const basePrefs = {
  enabled: true,
  provider: 'deepseek',
  model: 'deepseek-flash',
  baseUrl: 'https://api.deepseek.com',
  engine: 'deepseek',
  engineLabel: 'DeepSeek V4.1 Flash (deepseek-flash)',
  hasApiKey: true,
  apiKeySource: 'owner',
  apiKeyPreview: 'sk-d••••1234' as string | null,
  canStoreApiKey: true,
  autoExecuteModules: [] as string[],
  monthlyBudgetCents: 2000,
  monthSpentCents: 12,
  monthSpentLabel: '¥0.12',
  historyRetentionDays: 30,
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 });
});

it('opens via ⌘J (not ⌘K), protects IME Enter, renders L1 preview diff, commits and undoes', async () => {
  let committed = false;
  let undone = false;
  const fetchMock = serve((path, init, body) => {
    if (path === '/v1/ai/assistant/prefs') return json(basePrefs);
    if (path === '/v1/ai/assistant/turn/stream' && init.method === 'POST') {
      expect(body).toMatchObject({ message: '记一笔午饭 28 元', conversationId: 'primary' });
      expect((body as any).history).toBeUndefined();
      return json({
        reply: '已为你准备好记账预览，请核对后确认执行。',
        engine: 'deepseek',
        model: 'deepseek-flash',
        tierUsed: 'L1',
        citations: [{ label: '记账明细', href: '/ledger' }],
        proposals: [
          {
            id: 'aip_1',
            tier: 'L1',
            module: 'ledger',
            moduleLabel: '记账',
            toolName: 'create_transaction',
            summary: '记一笔支出：午饭 −¥28.00',
            diff: [
              { label: '金额', before: null, after: '−¥28.00（支出）' },
              { label: '分类', before: null, after: '餐饮' },
            ],
            status: 'pending',
            entityHref: '/ledger',
            actionAuditId: null,
            expiresAt: '2026-11-22T23:55:00+08:00',
            createdAt: '2026-11-22T23:50:00+08:00',
          },
        ],
        executedActions: [],
        blocked: null,
        usage: { inputTokens: 800, outputTokens: 120, latencyMs: 320 },
      });
    }
    if (path === '/v1/ai/assistant/proposals/aip_1/commit' && init.method === 'POST') {
      committed = true;
      return json({
        proposal: {
          id: 'aip_1',
          tier: 'L1',
          module: 'ledger',
          moduleLabel: '记账',
          toolName: 'create_transaction',
          summary: '记一笔支出：午饭 −¥28.00',
          diff: [],
          status: 'committed',
          entityHref: '/ledger/tx_1',
          actionAuditId: 'aia_1',
          expiresAt: '2026-11-22T23:55:00+08:00',
          createdAt: '2026-11-22T23:50:00+08:00',
        },
        action: {
          id: 'aia_1',
          proposalId: 'aip_1',
          tier: 'L1',
          module: 'ledger',
          moduleLabel: '记账',
          toolName: 'create_transaction',
          summary: '已记账：午饭 −¥28.00',
          entityType: 'transaction',
          entityId: 'tx_1',
          entityHref: '/ledger/tx_1',
          undoneAt: null,
          canUndo: true,
          createdAt: '2026-11-22T23:50:10+08:00',
        },
      });
    }
    if (path === '/v1/ai/assistant/actions/aia_1/undo' && init.method === 'POST') {
      return json({ id: 'undo_1', tier: 'L1', module: 'ledger', moduleLabel: '记账', toolName: 'undo_action', summary: '撤销午饭支出',
        status: 'pending', diff: [{ label: '支出', before: '¥28.00', after: null }] });
    }
    if (path === '/v1/ai/assistant/proposals/undo_1/commit' && init.method === 'POST') {
      undone = true;
      return json({ proposal: { id: 'undo_1', tier: 'L1', module: 'ledger', moduleLabel: '记账', toolName: 'undo_action',
        summary: '撤销午饭支出', status: 'committed', diff: [] }, action: { id: 'undo_receipt', entityType: 'undo', entityId: 'aia_1',
        summary: '午饭支出已撤销', createdAt: '2026-11-22T23:50:20+08:00', canUndo: false } });
    }
    return json({});
  });

  render(<Shell />);

  await waitFor(() => expect(screen.getByRole('button', { name: '打开 Stone House AI 助手' })).toBeTruthy());

  // ⌘K belongs to search: it must not open the assistant
  fireEvent.keyDown(window, { key: 'k', metaKey: true });
  expect(screen.queryByRole('dialog', { name: 'Stone House AI 助手' })).toBeNull();

  // Open via ⌘J
  fireEvent.keyDown(window, { key: 'j', metaKey: true });
  expect(screen.getByRole('dialog', { name: 'Stone House AI 助手' })).toBeTruthy();
  // Model label comes from prefs.engineLabel (no hard-coded model name); tier jargon is gone.
  expect(screen.getByText('DeepSeek V4.1 Flash (deepseek-flash)')).toBeTruthy();
  expect(await screen.findByText(/^(早上|下午|晚上)好，斯宇$/)).toBeTruthy();
  expect(screen.queryByText(/L[0-3]/)).toBeNull();

  const textarea = screen.getByPlaceholderText(/问点什么/);
  fireEvent.change(textarea, { target: { value: '记一笔午饭 28 元' } });

  // IME composition Enter must NOT submit
  fireEvent.keyDown(textarea, { key: 'Enter', keyCode: 229 });
  expect(fetchMock.mock.calls.some(([p]) => p === '/v1/ai/assistant/turn/stream')).toBe(false);

  // Normal Enter submits
  fireEvent.keyDown(textarea, { key: 'Enter' });
  await waitFor(() => expect(screen.getByText('记一笔支出：午饭 −¥28.00')).toBeTruthy());
  const card = screen.getByRole('region', { name: '待确定的更改' });
  expect(card).not.toHaveTextContent('可撤销');
  expect(card).toHaveTextContent('−¥28.00（支出）');
  expect(card).toHaveTextContent('餐饮');

  // Confirm in place: no dialog, no page change.
  fireEvent.click(screen.getByRole('button', { name: '确定' }));
  await waitFor(() => expect(committed).toBe(true));
  expect(screen.getByText('已记账：午饭 −¥28.00')).toBeTruthy();
  expect(card).toHaveTextContent('已确认');

  // Undo action
  fireEvent.click(screen.getByRole('button', { name: '撤销' }));
  expect(await screen.findByText('撤销午饭支出')).toBeTruthy();
  expect(undone).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: '确定' }));
  await waitFor(() => expect(undone).toBe(true));
  expect(screen.getByText('已撤销')).toBeTruthy();
});

it('saves the API key on its own and lists the owner confirmation policy in Settings', async () => {
  let currentPrefs: typeof basePrefs & { apiKeyPreview: string | null } = {
    ...basePrefs,
    hasApiKey: false,
    engine: 'local',
    apiKeySource: 'none',
    apiKeyPreview: null,
  };
  const putCalls: unknown[] = [];
  serve((path, init, body) => {
    if (path === '/v1/ai/assistant/prefs' && init.method === 'GET') return json(currentPrefs);
    if (path === '/v1/ai/assistant/prefs' && init.method === 'PUT') {
      putCalls.push(body);
      const b = body as any;
      currentPrefs = {
        ...currentPrefs,
        ...(b.apiKey ? { hasApiKey: true, engine: 'deepseek', apiKeySource: 'owner', apiKeyPreview: 'sk-d••••8888' } : {}),
        ...(b.autoExecuteModules ? { autoExecuteModules: b.autoExecuteModules } : {}),
      };
      return json(currentPrefs);
    }
    if (path.startsWith('/v1/ai/assistant/audit')) return json({ items: [] });
    return json({});
  });

  render(
    <LiveContext value={{ ownerId: 'own_demo', localSimulation: true }}>
      <MemoryRouter initialEntries={['/settings']}>
        <AiAssistantSettings />
      </MemoryRouter>
    </LiveContext>,
  );

  // Engine label shows under 模型 while the local engine answers; tiers explained in plain words.
  await waitFor(() => expect(screen.getByText('DeepSeek V4.1 Flash (deepseek-flash)')).toBeTruthy());
  expect(screen.getByText('只能你本人')).toBeTruthy();
  expect(screen.getByText('直接生效')).toBeTruthy();
  // The key is saved on its own, without resending the model or the budget.
  fireEvent.click(screen.getByRole('button', { name: '填写' }));
  fireEvent.change(screen.getByPlaceholderText('sk-...'), { target: { value: 'sk-deepseek-key-8888' } });
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  await waitFor(() => expect(putCalls.length).toBe(1));
  expect(putCalls[0]).toEqual({ apiKey: 'sk-deepseek-key-8888' });
  await waitFor(() => expect(screen.getByRole('button', { name: '更换' })).toBeTruthy());

  expect(screen.queryByRole('checkbox', { name: '待办' })).toBeNull();

});

const citedReply = {
  reply: '本月一共支出 **¥142.00**，主要是餐饮。',
  engine: 'deepseek', model: 'deepseek-flash', tierUsed: 'L0',
  citations: [{ label: '账单明细', href: '/ledger/tx_1', meta: '11 月 19 日 12:10' }],
  proposals: [], executedActions: [], blocked: null,
  usage: { inputTokens: 10, outputTokens: 10, latencyMs: 1240 },
};

it('docks beside the page on wide screens and keeps the panel open when a source is followed', async () => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
  serve((path) => path === '/v1/ai/assistant/prefs' ? json(basePrefs) : path === '/v1/ai/assistant/turn/stream' ? json(citedReply) : json({}));
  render(<Shell />);
  const trigger = await screen.findByRole('button', { name: '打开 Stone House AI 助手' });
  fireEvent.click(trigger);
  const panel = screen.getByRole('complementary', { name: 'Stone House AI 助手' });
  expect(trigger).toHaveAttribute('aria-expanded', 'true');
  expect(screen.queryByRole('dialog')).toBeNull();

  fireEvent.change(screen.getByPlaceholderText(/问点什么/), { target: { value: '本月花了多少钱？' } });
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  expect(await screen.findByText('¥142.00')).toBeTruthy();

  fireEvent.click(screen.getByRole('link', { name: /账单明细/ }));
  expect(screen.getByRole('complementary', { name: 'Stone House AI 助手' })).toBe(panel);

  // Esc inside the docked panel closes it and returns focus to the entry button.
  fireEvent.keyDown(screen.getByPlaceholderText(/问点什么/), { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('complementary', { name: 'Stone House AI 助手' })).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(trigger));
});

it('keeps only the draft in this tab, reloads the conversation from the server and clears the draft when the session ends', async () => {
  const server = streamServer([storedTurn('att_1', 'user', '本月花了多少钱？'), storedTurn('att_2', 'assistant', '本月一共支出 **¥142.00**。')]);
  serve(path => path === '/v1/ai/assistant/prefs' ? json(basePrefs) : json({}), server);
  const first = render(<Shell />);
  fireEvent.click((await screen.findAllByRole('button', { name: '打开 Stone House AI 助手' }))[0]);
  expect(await screen.findByText('¥142.00')).toBeTruthy();
  fireEvent.change(screen.getByPlaceholderText(/问点什么/), { target: { value: '再看看餐饮' } });
  await waitFor(() => expect(Object.keys(sessionStorage).some(key => key.startsWith('stonehouse.ui.assistant.chat.'))).toBe(true));
  expect(Object.keys(localStorage).every(key => !key.includes('chat') && !key.includes('assistant.current'))).toBe(true);

  // A refresh in the same tab restores the draft; the conversation comes back from the server.
  first.unmount();
  render(<Shell />);
  expect(await screen.findByText('¥142.00')).toBeTruthy();
  expect(screen.getByPlaceholderText(/问点什么/)).toHaveValue('再看看餐饮');

  // Signing out (or an expired session) clears it.
  act(() => window.dispatchEvent(new Event('stonehouse-session-expired')));
  expect(Object.keys(sessionStorage).some(key => key.startsWith('stonehouse.ui.assistant.chat.'))).toBe(false);
});

it('shows a plain-language block when a step must be done by the owner', async () => {
  serve((path) => path === '/v1/ai/assistant/prefs' ? json({ ...basePrefs, engine: 'local', hasApiKey: false, engineLabel: '本地快捷模式' })
    : path === '/v1/ai/assistant/turn/stream' ? json({ ...citedReply, citations: [], reply: '我不能替你发送消息。', tierUsed: 'L3',
      blocked: { code: 'SEND_MESSAGE', reason: '对外发送消息', guidance: '请在消息页由你本人发送。' } }) : json({}));
  render(<Shell />);
  fireEvent.keyDown(window, { key: 'j', ctrlKey: true });
  expect(await screen.findByText('还没有配置模型密钥，现在只能处理常用指令。')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /花了多少钱/ }));
  expect(await screen.findByText('这一步需要你本人来做')).toBeTruthy();
  expect(screen.getByText('请在消息页由你本人发送。')).toBeTruthy();
  expect(screen.queryByText(/安全拦截|L3/)).toBeNull();
});

it('shows thinking and steps while a reply streams, folds them when it lands, and only pulls to the latest line on request', async () => {
  const encoder = new TextEncoder();
  let push!: (event: object) => void;
  let end!: () => void;
  const reply = {
    reply: '今天有 **2 节课**。', engine: 'deepseek', model: 'deepseek-flash', tierUsed: 'L0', citations: [], proposals: [],
    executedActions: [], blocked: null, usage: { inputTokens: 10, outputTokens: 10, latencyMs: 2600 },
    activity: { thinkingMs: 2400, thinking: '先看课表。', steps: [{ id: 's1', title: '核对课表', status: 'done', durationMs: 120, summary: '找到 2 节课' }] },
  };
  const server = streamServer();
  let sentBody: { message: string } | undefined;
  vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit = {}) => {
    if (path === '/v1/ai/assistant/prefs') return json(basePrefs);
    const stored = server.handle(path, init);
    if (stored) return stored;
    if (path !== '/v1/ai/assistant/turn/stream') return json({});
    sentBody = JSON.parse(String(init.body));
    return new Response(new ReadableStream<Uint8Array>({ start(controller) {
      push = event => controller.enqueue(encoder.encode('data: ' + JSON.stringify(event) + '\n\n'));
      end = () => controller.close();
    } }), { headers: { 'content-type': 'text/event-stream' } });
  }));
  render(<Shell />);
  fireEvent.click(await screen.findByRole('button', { name: '打开 Stone House AI 助手' }));
  const input = await screen.findByRole('textbox', { name: '向助手提问' });
  fireEvent.change(input, { target: { value: '今天有什么课？' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(push).toBeTypeOf('function'));

  await act(async () => {
    push({ type: 'thinking', phase: 'plan', text: '先看课表。' });
    push({ type: 'progress', label: '正在核对课表' });
    push({ type: 'tool_start', stepId: 's1', title: '核对课表', status: 'running' });
  });
  const live = await screen.findByRole('button', { name: /正在核对课表/ });
  expect(live).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByText('先看课表。')).toBeTruthy();

  await act(async () => {
    push({ type: 'tool_end', stepId: 's1', title: '核对课表', status: 'done', durationMs: 120, summary: '找到 2 节课' });
    push({ type: 'delta', text: '今天有 **2 节' });
  });
  // Streaming text is already Markdown: no raw markers and no pre-wrap block that would reflow at the end.
  const log = screen.getByRole('log', { name: '对话记录' });
  await waitFor(() => expect(log.querySelector('.ai-caret')).toBeTruthy());
  expect(log.textContent).toContain('今天有 2 节');
  expect(log.textContent).not.toContain('**');

  // Reading back stops the pull and offers a way down.
  Object.defineProperties(log, { scrollHeight: { configurable: true, value: 2000 }, clientHeight: { configurable: true, value: 400 } });
  log.scrollTop = 600;
  fireEvent.scroll(log);
  const jump = await screen.findByRole('button', { name: '回到最新' });
  await act(async () => { push({ type: 'delta', text: '课**。' }); });
  expect(log.scrollTop).toBe(600);

  await act(async () => { push({ type: 'final', response: server.record(sentBody!, reply as never) }); end(); });
  await screen.findByText('2 节课', { selector: 'strong' });
  const settled = screen.getByRole('button', { name: /已思考 2\.4 秒 · 查阅了 1 项来源/ });
  await waitFor(() => expect(settled).toHaveAttribute('aria-expanded', 'false'), { timeout: 2000 });
  fireEvent.click(settled);
  expect(settled).toHaveAttribute('aria-expanded', 'true');
  expect(await screen.findByRole('button', { name: '复制全文' })).toBeTruthy();

  fireEvent.click(jump);
  expect(log.scrollTop).toBe(2000);
  expect(screen.queryByRole('button', { name: '回到最新' })).toBeNull();
});
