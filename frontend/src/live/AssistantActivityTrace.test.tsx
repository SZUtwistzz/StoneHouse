import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { applyTurnUpdate, AssistantActivityTrace, liveTurn } from './AssistantActivityTrace';
import { AssistantMarkdown } from './assistantMarkdown';
afterEach(() => { cleanup(); vi.useRealTimers(); });

const record = {
  thinkingMs: 2400,
  thinking: '先看课表，再核对账本。',
  steps: [
    { id: 's1', title: '核对课表', status: 'done' as const, durationMs: 180, summary: '找到 2 节课' },
    { id: 's2', title: '读取近期账本', status: 'done' as const, durationMs: 320, summary: '找到 12 笔' },
  ],
};

it('folds the live stream into steps and settles running steps when the answer starts', () => {
  let turn = liveTurn(1000);
  turn = applyTurnUpdate(turn, { type: 'thinking', phase: 'plan', text: '先看课表。' }, 1100);
  turn = applyTurnUpdate(turn, { type: 'tool_start', stepId: 's1', title: '核对课表', status: 'running' }, 1200);
  expect(turn.steps).toEqual([{ id: 's1', title: '核对课表', status: 'running', startedAt: 1200 }]);
  turn = applyTurnUpdate(turn, { type: 'tool_end', stepId: 's1', title: '核对课表', status: 'done', durationMs: 90, summary: null }, 1300);
  turn = applyTurnUpdate(turn, { type: 'tool_end', stepId: 's1', title: '核对课表', status: 'done', durationMs: 90, summary: '找到 2 节课' }, 1400);
  turn = applyTurnUpdate(turn, { type: 'tool_start', stepId: 's2', title: '读取近期账本', status: 'running' }, 1500);
  turn = applyTurnUpdate(turn, { type: 'thinking', phase: 'compose', text: '整理一下。' }, 1600);
  turn = applyTurnUpdate(turn, { type: 'delta', text: '今天' }, 1700);
  expect(turn.thinking).toBe('先看课表。\n\n整理一下。');
  expect(turn.answerAt).toBe(1700);
  expect(turn.steps).toEqual([
    { id: 's1', title: '核对课表', status: 'done', startedAt: 1200, durationMs: 90, summary: '找到 2 节课' },
    { id: 's2', title: '读取近期账本', status: 'done', startedAt: 1500, durationMs: 200 },
  ]);
});

it('opens a new bubble at a segment break and places event pills between bubbles', () => {
  let turn = liveTurn(1000);
  // A break before any text has nothing to split.
  turn = applyTurnUpdate(turn, { type: 'segment_break', segmentId: 'seg_0' }, 1050);
  expect(turn.segments).toEqual([]);
  turn = applyTurnUpdate(turn, { type: 'delta', text: '先建好' }, 1100);
  turn = applyTurnUpdate(turn, { type: 'delta', text: '了。' }, 1150);
  turn = applyTurnUpdate(turn, { type: 'timeline_event', event: { id: 'evt_1', kind: 'routine_created', title: '已建立例行任务', targetId: 'tsk_1' } }, 1200);
  turn = applyTurnUpdate(turn, { type: 'segment_break', segmentId: 'seg_2' }, 1250);
  turn = applyTurnUpdate(turn, { type: 'segment_break', segmentId: 'seg_2' }, 1260);
  turn = applyTurnUpdate(turn, { type: 'delta', text: '明早 8 点跑。' }, 1300);
  expect(turn.segments.map(segment => segment.type === 'text' ? segment.text : segment.event.title)).toEqual(['先建好了。', '已建立例行任务', '明早 8 点跑。']);
  expect(turn.segments[2]!.id).toBe('seg_2');
  expect(turn.text).toBe('先建好了。明早 8 点跑。');
});

it('stays open with a live timer while thinking, and names the step that is running', () => {
  const turn = applyTurnUpdate(liveTurn(Date.now() - 1800), { type: 'tool_start', stepId: 's1', title: '检索已授权邮件', status: 'running' }, Date.now());
  render(<AssistantActivityTrace live={turn} />);
  const head = screen.getByRole('button', { name: /正在检索已授权邮件/ });
  expect(head).toHaveAttribute('aria-expanded', 'true');
  expect(document.getElementById(head.getAttribute('aria-controls')!)).toBeTruthy();
  expect(head.textContent).toMatch(/1\.\d 秒/);
  expect(screen.getByRole('status').textContent).toBe('小石正在检索已授权邮件');
  expect(screen.getByRole('list', { name: '查阅过程' }).querySelector('.is-running')).toBeTruthy();
});

it('mounts a fresh reply open, folds it to one line, and opens again on request', () => {
  vi.useFakeTimers();
  render(<AssistantActivityTrace record={record} settleAt={Date.now() + 900} />);
  const head = screen.getByRole('button', { name: /已思考 2\.4 秒 · 查阅了 2 项来源/ });
  expect(head).toHaveAttribute('aria-expanded', 'true');
  act(() => { vi.advanceTimersByTime(950); });
  expect(head).toHaveAttribute('aria-expanded', 'false');
  const panel = document.getElementById(head.getAttribute('aria-controls')!)!;
  expect(panel).toHaveAttribute('inert');
  fireEvent.click(head);
  expect(head).toHaveAttribute('aria-expanded', 'true');
  expect(panel).not.toHaveAttribute('inert');
  expect(screen.getByText('先看课表，再核对账本。')).toBeTruthy();
  expect(screen.getByText('找到 12 笔')).toBeTruthy();
  expect(screen.getByText('0.3 秒')).toBeTruthy();
});

it('leaves out step times too short to mean anything', () => {
  render(<AssistantActivityTrace record={{ thinkingMs: 900, thinking: null, steps: [{ id: 'q', title: '召回长期记忆', status: 'done', durationMs: 40, summary: '已召回 1 条经验' }] }} />);
  fireEvent.click(screen.getByRole('button', { name: /已思考/ }));
  expect(screen.getByText('已召回 1 条经验')).toBeTruthy();
  expect(document.querySelector('.ai-trace-step-time')).toBeNull();
});

it('shows nothing for an older reply without a trace, and a reloaded reply starts folded', () => {
  const { container, rerender } = render(<AssistantActivityTrace record={{ thinkingMs: 300, thinking: null, steps: [] }} />);
  expect(container.innerHTML).toBe('');
  rerender(<AssistantActivityTrace record={record} />);
  expect(screen.getByRole('button', { name: /已思考/ })).toHaveAttribute('aria-expanded', 'false');
});

it('renders streaming Markdown without flashing open markers, and closes the same way at the end', () => {
  const view = (text: string, streaming?: boolean) => render(<MemoryRouter><div className="ai-reply"><AssistantMarkdown text={text} streaming={streaming} /></div></MemoryRouter>);
  const live = view('## 今天\n\n记得带上 **实验报', true);
  expect(live.container.textContent).not.toContain('**');
  expect(live.container.querySelector('h3')?.textContent).toBe('今天');
  expect(live.container.querySelector('.ai-caret')).toBeTruthy();
  live.unmount();

  const fenced = view('看这段：\n\n```js\nconst a = 1;', true);
  expect(fenced.container.querySelector('pre code')?.textContent).toBe('const a = 1;');
  expect(screen.getByRole('button', { name: '复制代码' })).toBeTruthy();
  fenced.unmount();

  const done = view('记得带上 **实验报告**。\n\n| 课程 | 教室 |\n| --- | --- |\n| 计算机网络 | N203 |\n\n> 老师改了截止时间');
  expect(done.container.querySelector('strong')?.textContent).toBe('实验报告');
  expect(done.container.querySelector('.ai-caret')).toBeNull();
  expect(screen.getByRole('columnheader', { name: '课程' })).toBeTruthy();
  expect(screen.getByRole('cell', { name: 'N203' })).toBeTruthy();
  expect(done.container.querySelector('blockquote')?.textContent).toBe('老师改了截止时间');
  expect(done.container.innerHTML).not.toContain('<script');
});

it('copies a code block without leaving the reply', async () => {
  const writeText = vi.fn(async () => {});
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
  render(<MemoryRouter><AssistantMarkdown text={'```\nnpm test\n```'} /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: '复制代码' }));
  await waitFor(() => expect(screen.getByRole('button', { name: '已复制' })).toBeTruthy());
  expect(writeText).toHaveBeenCalledWith('npm test');
  vi.unstubAllGlobals();
});

const plan = (...statuses: ('pending' | 'in_progress' | 'done')[]) =>
  ['核对本周课表', '查看待办截止', '整理本周安排'].map((title, i) => ({ id: 'p' + (i + 1), title, status: statuses[i]! }));

it('replaces the plan whole on every update', () => {
  let turn = liveTurn(1000);
  expect(turn.plan).toEqual([]);
  turn = applyTurnUpdate(turn, { type: 'plan', items: plan('in_progress', 'pending', 'pending') }, 1100);
  turn = applyTurnUpdate(turn, { type: 'plan', items: plan('done', 'in_progress', 'pending') }, 1200);
  expect(turn.plan.map(item => item.status)).toEqual(['done', 'in_progress', 'pending']);
});

it('shows the plan as a checklist: done ticks, the step under way turns, the rest wait in dashed rings', () => {
  const turn = applyTurnUpdate(liveTurn(Date.now()), { type: 'plan', items: plan('done', 'in_progress', 'pending') }, Date.now());
  render(<AssistantActivityTrace live={turn} />);
  const list = screen.getByRole('list', { name: '执行计划' });
  const [done, doing, waiting] = [...list.querySelectorAll('li')];
  expect(done).toHaveClass('is-done');
  expect(done!.querySelector('.ai-plan-mark svg.lucide-check')).toBeTruthy();
  expect(done!.textContent).toBe('核对本周课表，已完成');
  expect(doing).toHaveClass('is-in-progress');
  expect(doing!.querySelector('.ui-spinner')).toBeTruthy();
  expect(doing!.textContent).toBe('查看待办截止，进行中');
  expect(waiting).toHaveClass('is-pending');
  expect(waiting!.querySelector('.ai-plan-mark')!.children).toHaveLength(0);
  expect(waiting!.textContent).toBe('整理本周安排，待开始');
});

it('keeps a saved plan with the reply, without a spinner once the reply is in', () => {
  render(<AssistantActivityTrace record={{ ...record, plan: plan('done', 'in_progress', 'pending') }} />);
  const head = screen.getByRole('button', { name: /已思考 2\.4 秒 · 查阅了 2 项来源 · 计划完成 1\/3/ });
  fireEvent.click(head);
  const list = screen.getByRole('list', { name: '执行计划' });
  expect(list.querySelector('.ui-spinner')).toBeNull();
  expect(list.querySelector('.is-in-progress')).toBeTruthy();
});

it('opens for a saved plan even when nothing was looked up', () => {
  render(<AssistantActivityTrace record={{ thinkingMs: 900, thinking: null, steps: [], plan: plan('done', 'done', 'done') }} />);
  expect(screen.getByRole('button', { name: /已思考 0\.9 秒 · 计划完成 3\/3/ })).toBeTruthy();
});
