import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { LiveContext } from './api';
import { AiAssistant, AiAssistantSettings } from './AiAssistant';
import { AssistantProvider, HouseBotChatSlot } from '../components/assistant';
import { OwnerProfile } from './ownerProfile';

function Shell({ path = '/housebot' }: { path?: string }) {
  return <LiveContext value={{ ownerId: 'own_demo', localSimulation: true }}>
    <OwnerProfile value={{ displayName: '斯宇' }}>
      <MemoryRouter initialEntries={[path]}><AssistantProvider>
        <Link to="/housebot">HouseBot 首页</Link>
        <Routes><Route path="/housebot" element={<HouseBotChatSlot />} />
          <Route path="*" element={<main>业务页面</main>} /></Routes>
        <AiAssistant />
      </AssistantProvider></MemoryRouter>
    </OwnerProfile>
  </LiveContext>;
}

function serve(handler: (path: string, init: RequestInit, body: unknown) => Response | Promise<Response>) {
  const fetchMock = vi.fn(async (path: string, init: RequestInit = {}) =>
    handler(path, init, init.body ? JSON.parse(String(init.body)) : undefined),
  );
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
    if (path === '/v1/ai/assistant/turn' && init.method === 'POST') {
      expect((body as any).message).toBe('记一笔午饭 28 元');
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
      undone = true;
      return json({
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
        undoneAt: '2026-11-22T23:50:20+08:00',
        canUndo: false,
        createdAt: '2026-11-22T23:50:10+08:00',
      });
    }
    return json({});
  });

  render(<Shell path="/ledger" />);
  fireEvent.keyDown(window, { key: 'k', metaKey: true });
  expect(screen.queryByRole('region', { name: 'HouseBot 对话' })).toBeNull();
  fireEvent.keyDown(window, { key: 'j', metaKey: true });
  await screen.findByRole('region', { name: 'HouseBot 对话' });
  const textarea = screen.getByRole('textbox', { name: '向 HouseBot 提问' });
  fireEvent.change(textarea, { target: { value: '记一笔午饭 28 元' } });

  // IME composition Enter must NOT submit
  fireEvent.keyDown(textarea, { key: 'Enter', keyCode: 229 });
  expect(fetchMock.mock.calls.some(([p]) => p === '/v1/ai/assistant/turn')).toBe(false);

  // Normal Enter submits
  fireEvent.keyDown(textarea, { key: 'Enter' });
  await waitFor(() => expect(screen.getByText('记一笔支出：午饭 −¥28.00')).toBeTruthy());
  expect(screen.getByText('可撤销')).toBeTruthy();
  expect(screen.getByText('将要修改 · 记账')).toBeTruthy();

  // Confirm proposal
  fireEvent.click(screen.getByRole('button', { name: '确认执行' }));
  await waitFor(() => expect(committed).toBe(true));
  expect(screen.getByText('已记账：午饭 −¥28.00')).toBeTruthy();

  // Undo action
  fireEvent.click(screen.getByRole('button', { name: '撤销' }));
  await waitFor(() => expect(undone).toBe(true));
  expect(screen.getByText('已撤销')).toBeTruthy();
});

it('allows configuring DeepSeek API Key and L1 auto-execute modules in Settings', async () => {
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

  // Heading is just 「AI 助手」; the engine is a badge read from engineLabel. Tiers explained in plain words.
  expect(await screen.findByRole('heading', { name: 'HouseBot' })).toBeTruthy();
  await waitFor(() => expect(screen.getByText('DeepSeek V4.1 Flash (deepseek-flash)')).toBeTruthy());
  expect(screen.getByText('只能你本人做')).toBeTruthy();
  expect(document.getElementById('ai')).not.toBeNull();
  fireEvent.change(screen.getByPlaceholderText('sk-...'), { target: { value: 'sk-deepseek-key-8888' } });
  fireEvent.click(screen.getByRole('button', { name: '保存模型与预算设置' }));
  await waitFor(() => expect(putCalls.length).toBe(1));
  expect(putCalls[0]).toMatchObject({ apiKey: 'sk-deepseek-key-8888', model: 'deepseek-flash' });

  // Toggle L1 tasks auto-execute
  const tasksCheckbox = screen.getByLabelText('待办');
  fireEvent.click(tasksCheckbox);
  await waitFor(() => expect(putCalls.length).toBe(2));
  expect(putCalls[1]).toEqual({ autoExecuteModules: ['tasks'] });
});

const citedReply = {
  reply: '本月一共支出 **¥142.00**，主要是餐饮。',
  engine: 'deepseek', model: 'deepseek-flash', tierUsed: 'L0',
  citations: [{ label: '账单明细', href: '/ledger/tx_1', meta: '11 月 19 日 12:10' }],
  proposals: [], executedActions: [], blocked: null,
  usage: { inputTokens: 10, outputTokens: 10, latencyMs: 1240 },
};

it('follows a citation to its original page and restores the chat when HouseBot is reopened', async () => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
  serve((path) => path === '/v1/ai/assistant/prefs' ? json(basePrefs) : path === '/v1/ai/assistant/turn' ? json(citedReply) : json({}));
  render(<Shell />);
  await screen.findByRole('region', { name: 'HouseBot 对话' });
  fireEvent.change(screen.getByRole('textbox', { name: '向 HouseBot 提问' }), { target: { value: '本月花了多少钱？' } });
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  expect(await screen.findByText('¥142.00')).toBeTruthy();
  expect(screen.getByText('用时 1.2 秒')).toBeTruthy();

  fireEvent.click(screen.getByRole('link', { name: /账单明细/ }));
  expect(await screen.findByRole('main')).toHaveTextContent('业务页面');
  expect(screen.queryByRole('region', { name: 'HouseBot 对话' })).toBeNull();
  fireEvent.keyDown(window, { key: 'j', ctrlKey: true });
  expect(await screen.findByText('¥142.00')).toBeVisible();

});

it('keeps the conversation for this tab only and clears it when the session ends', async () => {
  serve((path) => path === '/v1/ai/assistant/prefs' ? json(basePrefs) : path === '/v1/ai/assistant/turn' ? json(citedReply) : json({}));
  const first = render(<Shell />);
  await screen.findByRole('region', { name: 'HouseBot 对话' });
  fireEvent.change(screen.getByRole('textbox', { name: '向 HouseBot 提问' }), { target: { value: '本月花了多少钱？' } });
  fireEvent.keyDown(screen.getByRole('textbox', { name: '向 HouseBot 提问' }), { key: 'Enter' });
  await screen.findByText('¥142.00');
  expect(Object.keys(sessionStorage).some((key) => key.startsWith('stonehouse.ui.assistant.chat.'))).toBe(true);
  expect(Object.keys(localStorage).every((key) => !key.includes('chat'))).toBe(true);

  // A refresh in the same tab restores the conversation.
  first.unmount();
  render(<Shell />);
  expect(await screen.findByText('¥142.00')).toBeTruthy();

  // Signing out (or an expired session) clears it.
  act(() => window.dispatchEvent(new Event('stonehouse-session-expired')));
  expect(Object.keys(sessionStorage).some((key) => key.startsWith('stonehouse.ui.assistant.chat.'))).toBe(false);
});

it('shows a plain-language block when a step must be done by the owner', async () => {
  serve((path) => path === '/v1/ai/assistant/prefs' ? json({ ...basePrefs, engine: 'local', hasApiKey: false, engineLabel: '本地快捷模式' })
    : path === '/v1/ai/assistant/turn' ? json({ ...citedReply, citations: [], reply: '我不能替你发送消息。', tierUsed: 'L3',
      blocked: { code: 'SEND_MESSAGE', reason: '对外发送消息', guidance: '请在消息页由你本人发送。' } }) : json({}));
  render(<Shell />);
  fireEvent.keyDown(window, { key: 'j', ctrlKey: true });
  await screen.findByRole('region', { name: 'HouseBot 对话' });
  fireEvent.click(screen.getByRole('button', { name: /花了多少钱/ }));
  expect(await screen.findByText('这一步需要你本人来做')).toBeTruthy();
  expect(screen.getByText('请在消息页由你本人发送。')).toBeTruthy();
  expect(screen.queryByText(/安全拦截|L3/)).toBeNull();
});
