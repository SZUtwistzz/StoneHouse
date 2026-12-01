import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { AssistantProvider, HouseBotChatSlot } from '../components/assistant';
import { LiveCourseDetailPage } from '../live/Campus';
import { LiveSearchModal, LiveSearchPage } from '../live/CampusSearch';
import { LiveInbox } from '../live/WorkbenchInbox';
import { LazyAiAssistant } from '../live/WorkbenchChrome';
import { clearResourceCache, LiveContext } from '../live/api';
import { refForRoute } from '../live/housebotContext';

function RouteInfo() { return <output aria-label="路径">{useLocation().pathname}</output>; }
const course = {
  id: 'course_fixture', name: '上屏的课程名', term: { name: '本学期' }, originLabel: '手动', teacher: '教师资料仅用于模拟',
  meetings: [], assignments: [], personal: { reminderMinutes: null, reminderLabel: '关闭', version: 1 }, updatedAt: '2026-11-19T13:40:00+08:00',
};

afterEach(() => { cleanup(); clearResourceCache(); localStorage.clear(); sessionStorage.clear(); vi.unstubAllGlobals(); });

it.each([false, true])('hands a business record or a search question to the same HouseBot composer (phone=%s)', async phone => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: phone && query.includes('max-width'), media: query, addEventListener() {}, removeEventListener() {} }));
  const requests: unknown[] = [];
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    if (path === '/v1/ai/assistant/turn') {
      requests.push(JSON.parse(String(init.body)));
      return Response.json({ reply: '已读取。', tierUsed: 'L0', citations: [], proposals: [], executedActions: [], usage: {} });
    }
    if (path === '/v1/ai/assistant/prefs') return Response.json({ enabled: true });
    if (path.includes('/campus/courses/')) return Response.json(course);
    if (path.startsWith('/v1/search?')) return Response.json({ query: '这个月有哪些作业？', groups: [], total: 0 });
    return Response.json({});
  });
  render(<LiveContext value={{ ownerId: 'synthetic', localSimulation: true }}><MemoryRouter initialEntries={['/courses/' + course.id]}>
    <AssistantProvider><RouteInfo /><Link to="/search">全局搜索入口</Link>
      <Routes><Route path="/courses/:courseId" element={<LiveCourseDetailPage />} />
        <Route path="/search" element={<LiveSearchPage />} /><Route path="/housebot" element={<HouseBotChatSlot />} /></Routes>
      <LazyAiAssistant /></AssistantProvider></MemoryRouter></LiveContext>);
  fireEvent.click(await screen.findByRole('button', { name: '问 HouseBot' }));
  const composer = await screen.findByRole('textbox', { name: '向 HouseBot 提问' });
  expect(screen.getByLabelText('路径')).toHaveTextContent('/housebot');
  expect(screen.getByText('引用课程')).toBeVisible();
  fireEvent.change(composer, { target: { value: '这门课什么时候上？' } });
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  await waitFor(() => expect(requests).toEqual([{ message: '这门课什么时候上？', contextRef: { type: 'course', id: course.id } }]));
  await screen.findByText('已读取。');
  fireEvent.click(screen.getByRole('link', { name: '全局搜索入口' }));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '这个月有哪些作业？' } });
  fireEvent.click(screen.getByRole('button', { name: /问 HouseBot：“这个月有哪些作业/ }));
  await waitFor(() => expect(requests[1]).toEqual({ message: '这个月有哪些作业？' }));
  expect(screen.getByLabelText('路径')).toHaveTextContent('/housebot');
});

it('hands the selected original to the keyboard shortcut from the inbox list', async () => {
  const requests: unknown[] = [];
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    if (path.startsWith('/v1/inbox?')) return Response.json({ counts: {}, items: [{
      id: 'inbox_fixture', title: '通知标题', subtitle: '', bodyPreview: '只在收件箱显示的预览', status: 'pending',
      source: { type: 'assignment', href: '/assignments/assignment_fixture' },
    }] });
    if (path === '/v1/ai/assistant/turn') {
      requests.push(JSON.parse(String(init.body)));
      return Response.json({ reply: '已读取。', tierUsed: 'L0', citations: [], proposals: [], executedActions: [] });
    }
    return Response.json({ enabled: true });
  });
  render(<LiveContext value={{ ownerId: 'synthetic', localSimulation: true }}>
    <MemoryRouter initialEntries={['/inbox?selected=inbox_fixture']}><AssistantProvider><Routes>
      <Route path="/inbox" element={<LiveInbox />} /><Route path="/housebot" element={<HouseBotChatSlot />} />
    </Routes><LazyAiAssistant /></AssistantProvider></MemoryRouter></LiveContext>);
  await screen.findByRole('button', { name: '问 HouseBot' });
  fireEvent.keyDown(window, { key: 'j', ctrlKey: true });
  fireEvent.change(await screen.findByRole('textbox', { name: '向 HouseBot 提问' }), { target: { value: '什么时候截止？' } });
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  await waitFor(() => expect(requests).toEqual([{ message: '什么时候截止？', contextRef: { type: 'assignment', id: 'assignment_fixture' } }]));
});

it('keeps a search question separate from a previously focused task on the HouseBot page', async () => {
  const requests: unknown[] = [];
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    if (path.startsWith('/v1/search?')) return Response.json({ query: '今天的课表', groups: [], total: 0 });
    if (path === '/v1/ai/assistant/turn') {
      requests.push(JSON.parse(String(init.body)));
      return Response.json({ reply: '已读取。', tierUsed: 'L0', citations: [], proposals: [], executedActions: [] });
    }
    return Response.json({ enabled: true });
  });
  render(<LiveContext value={{ ownerId: 'synthetic', localSimulation: true }}><MemoryRouter initialEntries={['/housebot']}>
    <AssistantProvider><HouseBotChatSlot focusTaskId="previous_task" focusTitle="原委托" />
      <LiveSearchModal onClose={() => {}} /><LazyAiAssistant /></AssistantProvider>
  </MemoryRouter></LiveContext>);
  await screen.findByRole('button', { name: '取消引用记录' });
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '今天的课表' } });
  fireEvent.click(await screen.findByRole('button', { name: /问 HouseBot：“今天的课表/ }));
  await waitFor(() => expect(requests).toEqual([{ message: '今天的课表' }]));
});

it('uses canonical record IDs from existing detail and selected list routes only', () => {
  for (const [path, type] of [
    ['/tasks/record/edit','task'], ['/assignments/record','assignment'], ['/collection/video/record','collection'],
    ['/portfolio/record','portfolio'], ['/courses/record','course'], ['/ledger/record','transaction'], ['/devices/record','device'],
    ['/events/record','event'], ['/subscriptions/record','subscription'], ['/journal/record/edit','journal'], ['/email/record','email'],
    ['/messages/record?highlightMessage=irrelevant','message'], ['/tasks?selected=record','task'],
  ]) expect(refForRoute(path)).toEqual({ type, id: 'record' });
  for (const path of ['/tasks/new','/portfolio/new','/messages/alerts','/search?q=正文','/tasks?selected=https://wrong.example','//wrong.example/item']) {
    expect(refForRoute(path)).toBeUndefined();
  }
});
