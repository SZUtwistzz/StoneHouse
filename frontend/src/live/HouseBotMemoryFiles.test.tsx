import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { clearResourceCache, LiveContext } from './api';
import { HouseBotMemoryFiles } from './HouseBotMemoryFiles';

afterEach(() => {
  cleanup();
  clearResourceCache();
  vi.unstubAllGlobals();
});

const file = (path: string, title: string, tier: 1 | 2, content = '- ' + title) => ({
  path,
  title,
  tier,
  content,
  confidence: 0.8,
  recallHits: 3,
  sources: [{ label: '课程', href: '/campus' }],
  lastUsedAt: null,
  updatedAt: 1_764_000_000_000,
});

function mount(items: ReturnType<typeof file>[]) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    calls.push((init.method ?? 'GET') + ' ' + path);
    if (path.startsWith('/v1/assistant/memory-files?path=') && init.method === 'DELETE') {
      const target = decodeURIComponent(path.split('?path=')[1]);
      items = items.filter((item) => item.path !== target);
      return Response.json({ ok: true });
    }
    if (path === '/v1/assistant/memory-files') return Response.json({ items });
    return Response.json({});
  });
  render(
    <LiveContext value={{ ownerId: 'own_test', localSimulation: true }}>
      <MemoryRouter>
        <HouseBotMemoryFiles />
      </MemoryRouter>
    </LiveContext>,
  );
  return calls;
}

it('lists the overview first, then topic files grouped by folder, as plain text', async () => {
  const calls = mount([
    file('/memories/entities/n203.md', '教室 N203', 2),
    file('/memories/lessons/lab.md', '实验课先核对地点', 2, '- 先核对地点\n<b>不渲染</b>'),
    file('/memories/global.md', '总体情况', 1),
    file('/memories/playbooks/morning.md', '上午处理课程', 2),
  ]);
  expect(calls).toEqual([]);
  fireEvent.click(await screen.findByRole('button', { name: '记忆目录' }));
  const overview = await screen.findByRole('group', { name: '总体情况' });
  const headings = screen.getAllByRole('heading', { level: 4 }).map((node) => node.textContent);
  expect(headings).toEqual(['工作习惯', '修订经验', '人和事物']);
  const files = screen.getAllByRole('group').filter((node) => !node.classList.contains('ui-list'));
  expect(files.map((node) => node.getAttribute('aria-label'))).toEqual([
    '总体情况',
    '上午处理课程',
    '实验课先核对地点',
    '教室 N203',
  ]);
  expect(within(overview).getByText(/\/memories\/global\.md · 置信度 80% · 用到 3 次 · 尚未使用/)).toBeVisible();
  expect(within(overview).getByRole('link', { name: '课程' })).toHaveAttribute('href', '/campus');
  const lesson = screen.getByRole('group', { name: '实验课先核对地点' });
  fireEvent.click(within(lesson).getByRole('button', { name: '查看内容' }));
  expect(within(lesson).getByText(/<b>不渲染<\/b>/)).toBeInTheDocument();
  expect(lesson.querySelector('b')).toBeNull();
});

it('shows an empty note when nothing has been filed yet', async () => {
  mount([]);
  fireEvent.click(await screen.findByRole('button', { name: '记忆目录' }));
  expect(await screen.findByText('还没有整理出记忆文件。')).toBeVisible();
  expect(screen.queryByRole('heading', { level: 4 })).toBeNull();
});

it('forgets a file only after an inline confirmation', async () => {
  const calls = mount([
    file('/memories/global.md', '总体情况', 1),
    file('/memories/projects/毕业设计.md', '毕业设计', 2),
  ]);
  fireEvent.click(await screen.findByRole('button', { name: '记忆目录' }));
  fireEvent.click(await screen.findByRole('button', { name: '忘记「毕业设计」' }));
  expect(screen.getByRole('status')).toHaveTextContent('忘记「毕业设计」后无法恢复');
  fireEvent.click(screen.getByRole('button', { name: '取消' }));
  expect(screen.queryByRole('button', { name: '确认忘记' })).toBeNull();
  expect(calls.some((call) => call.startsWith('DELETE'))).toBe(false);

  fireEvent.click(screen.getByRole('button', { name: '忘记「毕业设计」' }));
  fireEvent.click(screen.getByRole('button', { name: '确认忘记' }));
  await waitFor(() => expect(screen.queryByRole('group', { name: '毕业设计' })).toBeNull());
  expect(calls).toContain(
    'DELETE /v1/assistant/memory-files?path=' + encodeURIComponent('/memories/projects/毕业设计.md'),
  );
  expect(screen.getByRole('group', { name: '总体情况' })).toBeVisible();
});
