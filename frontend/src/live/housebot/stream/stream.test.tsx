import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import {
  DateDivider, InlineConfirmGroup, JumpToLatestPill, ProactiveCardHeader, ReplyQuoteBar, ReviewNoteDisclosure,
  SegmentedTurn, TimelineEventPill, clockLabel, dayLabel,
  type StreamProposal, type StreamTurnView, type TimelineEventItem,
} from '.';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const inRouter = (ui: ReactElement) => render(<MemoryRouter>{ui}</MemoryRouter>);

// 13:40 and 13:42 in Beijing.
const AT = '2026-12-03T05:40:00Z';
const routine: TimelineEventItem = {
  id: 'e1', kind: 'routine_created', title: '已建立例行任务', detail: '每日巡检畅课作业截止', at: '2026-12-03T05:42:00Z', targetId: 'r1',
};

const segmented: StreamTurnView = {
  id: 't2', origin: 'reply', at: AT, streaming: true,
  segments: [
    { id: 's1', type: 'text', text: '好的，我来盯着**数据库实验三**。' },
    { id: 's2', type: 'event', event: routine },
    { id: 's3', type: 'text', text: '每天 08:00 看一次，改期了第一时间告诉你' },
  ],
};

const proposal = (id: string, summary: string, status: StreamProposal['status'] = 'pending'): StreamProposal => ({ id, summary, status });

describe('SegmentedTurn', () => {
  it('splits one reply into bubbles around a centred pill, with the writing caret only on the last bubble', () => {
    const { container } = inRouter(<SegmentedTurn turn={segmented} />);
    const article = container.querySelector('article')!;
    expect(article).toHaveAttribute('aria-busy', 'true');
    const pieces = [...article.querySelectorAll('.hb-seg')];
    expect(pieces.map(p => p.className)).toEqual(['hb-seg is-text', 'hb-seg is-event', 'hb-seg is-text']);
    expect(pieces[0]).toHaveTextContent('好的，我来盯着数据库实验三。');
    expect(pieces[0]!.querySelector('strong')).toHaveTextContent('数据库实验三');
    expect(pieces[1]).toHaveTextContent('已建立例行任务');
    expect(pieces[1]).toHaveTextContent('每日巡检畅课作业截止');
    expect(pieces[1]).toHaveTextContent('13:42');
    const carets = article.querySelectorAll('.ai-caret');
    expect(carets).toHaveLength(1);
    expect(pieces[2]!.contains(carets[0]!)).toBe(true);
  });

  it('drops the caret once the reply is finished', () => {
    const { container } = inRouter(<SegmentedTurn turn={{ ...segmented, streaming: false }} />);
    expect(container.querySelector('.ai-caret')).toBeNull();
    expect(container.querySelector('article')).not.toHaveAttribute('aria-busy');
  });

  it('marks consecutive bubbles so they read as one voice', () => {
    const turn: StreamTurnView = { id: 't', origin: 'reply', at: AT, segments: [
      { id: 'a', type: 'text', text: '第一段' }, { id: 'b', type: 'text', text: '第二段' },
    ] };
    const { container } = inRouter(<SegmentedTurn turn={turn} />);
    expect([...container.querySelectorAll('.hb-seg')].map(p => p.classList.contains('is-follow'))).toEqual([false, true]);
  });

  it('falls back to a single Markdown bubble without segments, and shows only the caret before the first word', () => {
    const { container, rerender } = inRouter(<SegmentedTurn turn={{ id: 't', origin: 'reply', at: AT, text: '- 一\n- 二' }} />);
    expect(container.querySelectorAll('.hb-bubble')).toHaveLength(1);
    expect(container.querySelectorAll('li')).toHaveLength(2);
    rerender(<MemoryRouter><SegmentedTurn turn={{ id: 't', origin: 'reply', at: AT, text: '', streaming: true }} /></MemoryRouter>);
    expect(container.querySelectorAll('.hb-bubble')).toHaveLength(1);
    expect(container.querySelector('.hb-bubble .ai-caret')).toBeTruthy();
  });

  it('puts the owner on the right with the quoted line above, and the quote jumps back', () => {
    const onJump = vi.fn();
    const anchor = { turnId: 't2', segmentId: 's3', author: 'pebble' as const, excerpt: '每天 08:00 看一次' };
    const { container } = inRouter(<SegmentedTurn onJumpToAnchor={onJump}
      turn={{ id: 't3', origin: 'owner', at: AT, text: '改成 07:30 吧', replyTo: anchor }} />);
    expect(container.querySelector('article')).toHaveClass('is-owner');
    expect(container.querySelector('.hb-bubble.is-owner')).toHaveTextContent('改成 07:30 吧');
    fireEvent.click(screen.getByRole('button', { name: /引用小石：每天 08:00 看一次/ }));
    expect(onJump).toHaveBeenCalledWith(anchor);
  });

  it('reports confirms and skips with the turn they belong to', () => {
    const onConfirm = vi.fn();
    const onSkip = vi.fn();
    inRouter(<SegmentedTurn onConfirm={onConfirm} onSkip={onSkip}
      turn={{ id: 't9', origin: 'reply', at: AT, text: '记下了。', proposals: [proposal('p1', '新增订阅 · 网易云音乐'), proposal('p2', '新增订阅 · 百度网盘')] }} />);
    fireEvent.click(screen.getByRole('button', { name: '跳过：新增订阅 · 百度网盘' }));
    expect(onSkip).toHaveBeenCalledWith('t9', 'p2');
    fireEvent.click(screen.getByRole('button', { name: '全部确定（2 项）' }));
    expect(onConfirm).toHaveBeenCalledWith('t9', ['p1', 'p2']);
  });

  it('labels proactive turns and keeps the review note folded under a delivery', () => {
    const { container } = inRouter(<SegmentedTurn turn={{
      id: 't5', origin: 'delivery', at: AT, headline: '本周作业清单已整理好', text: '一共 4 项，最近的是今晚 23:59。',
      reviewNote: { summary: '已核对 2 处来源', items: ['畅课作业页', '课程群公告'] },
    }} />);
    const header = container.querySelector('.hb-proactive')!;
    expect(header).toHaveClass('is-delivery');
    expect(header).toHaveTextContent('交付');
    expect(header).toHaveTextContent('本周作业清单已整理好');
    expect(header).toHaveTextContent('13:40');
    expect(screen.getByText('一共 4 项，最近的是今晚 23:59。')).toBeInTheDocument();
    expect(screen.queryByText('畅课作业页')).toBeNull();
  });

  it('does not add a proactive mark to an ordinary reply', () => {
    const { container } = inRouter(<SegmentedTurn turn={{ id: 't', origin: 'reply', at: AT, text: '好' }} />);
    expect(container.querySelector('.hb-proactive')).toBeNull();
  });
});

describe('TimelineEventPill', () => {
  it('opens what it points at', () => {
    const onSelect = vi.fn();
    render(<TimelineEventPill event={routine} onSelect={onSelect} />);
    fireEvent.click(screen.getByRole('button', { name: '已建立例行任务 · 每日巡检畅课作业截止，打开查看' }));
    expect(onSelect).toHaveBeenCalledWith(routine);
  });

  it('stays plain text when there is nothing to open', () => {
    render(<TimelineEventPill event={{ id: 'e2', kind: 'records_added', title: '已新增 3 项订阅' }} onSelect={vi.fn()} />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('已新增 3 项订阅')).toBeInTheDocument();
  });
});

describe('InlineConfirmGroup', () => {
  it('asks 确定 / 取消 for one change and settles in place once confirmed', () => {
    const onConfirm = vi.fn();
    const onSkip = vi.fn();
    const one = proposal('p1', '新增待办 · 交数据库实验三');
    const { container, rerender } = render(<InlineConfirmGroup proposals={[one]} onConfirm={onConfirm} onSkip={onSkip} />);
    expect(screen.queryByText(/全部确定/)).toBeNull();
    expect(screen.queryByRole('button', { name: /跳过/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '确定' }));
    expect(onConfirm).toHaveBeenCalledWith(['p1']);
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(onSkip).toHaveBeenCalledWith('p1');

    rerender(<InlineConfirmGroup proposals={[{ ...one, status: 'confirming' }]} onConfirm={onConfirm} onSkip={onSkip} />);
    expect(screen.getByRole('status')).toHaveTextContent('正在确定');
    expect(screen.queryByRole('button', { name: '确定' })).toBeNull();

    rerender(<InlineConfirmGroup proposals={[{ ...one, status: 'confirmed' }]} onConfirm={onConfirm} onSkip={onSkip} />);
    expect(screen.getByText('已确认')).toBeInTheDocument();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(container.querySelector('.hb-confirm')).toHaveClass('is-settled');
  });

  it('confirms a batch together, lets one be skipped, and approves only what is still waiting', () => {
    const onConfirm = vi.fn();
    const onSkip = vi.fn();
    const three = [proposal('a', '新增订阅 · 网易云音乐'), proposal('b', '新增订阅 · 百度网盘'), proposal('c', '新增订阅 · 哔哩哔哩大会员')];
    const view = (list: StreamProposal[]) => <InlineConfirmGroup proposals={list} onConfirm={onConfirm} onSkip={onSkip} />;
    const { container, rerender } = render(view(three));
    expect(screen.getByRole('region', { name: '待确定的 3 项更改' })).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(3);

    fireEvent.click(screen.getByRole('button', { name: '跳过：新增订阅 · 百度网盘' }));
    expect(onSkip).toHaveBeenCalledWith('b');
    rerender(view([three[0]!, { ...three[1]!, status: 'skipped' }, three[2]!]));
    expect(screen.getByText('已跳过')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '全部确定（2 项）' }));
    expect(onConfirm).toHaveBeenCalledWith(['a', 'c']);

    rerender(view([{ ...three[0]!, status: 'confirming' }, { ...three[1]!, status: 'skipped' }, { ...three[2]!, status: 'confirming' }]));
    expect(screen.queryByRole('button', { name: /全部确定/ })).toBeNull();

    rerender(view([{ ...three[0]!, status: 'confirmed' }, { ...three[1]!, status: 'skipped' }, { ...three[2]!, status: 'confirmed' }]));
    expect(screen.getAllByText('已确认')).toHaveLength(2);
    expect(screen.getByText('已跳过')).toBeInTheDocument();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(container.querySelector('.hb-confirm')).toHaveClass('is-settled');
  });

  it('holds 全部确定 busy while part of the batch is still being confirmed', () => {
    render(<InlineConfirmGroup onConfirm={vi.fn()} onSkip={vi.fn()}
      proposals={[proposal('a', '甲', 'confirming'), proposal('b', '乙')]} />);
    expect(screen.getByRole('button', { name: /全部确定（1 项）/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: '跳过：乙' })).toBeDisabled();
  });

  it('says why one item failed and retries only that item', () => {
    const onConfirm = vi.fn();
    render(<InlineConfirmGroup onConfirm={onConfirm} onSkip={vi.fn()}
      proposals={[proposal('a', '甲', 'confirmed'), { ...proposal('b', '乙', 'failed'), error: '这项订阅已经存在。' }]} />);
    expect(screen.getByRole('alert')).toHaveTextContent('这项订阅已经存在。');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(onConfirm).toHaveBeenCalledWith(['b']);
  });

  it('renders nothing without proposals', () => {
    const { container } = render(<InlineConfirmGroup proposals={[]} onConfirm={vi.fn()} onSkip={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('ProactiveCardHeader and ReviewNoteDisclosure', () => {
  it('tells urgent, watch and briefing turns apart', () => {
    const { container, rerender } = render(<ProactiveCardHeader origin="urgent" headline="数据库实验三改到 13:50 截止" at={AT} />);
    expect(container.querySelector('.hb-proactive')).toHaveClass('is-urgent');
    expect(container).toHaveTextContent('紧急');
    expect(container.querySelector('time')).toHaveAttribute('dateTime', AT);
    rerender(<ProactiveCardHeader origin="watch" />);
    expect(container).toHaveTextContent('守候命中');
    expect(container.querySelector('time')).toBeNull();
    rerender(<ProactiveCardHeader origin="briefing" />);
    expect(container).toHaveTextContent('晨间简报');
  });

  it('opens the review note on demand without moving the reply', async () => {
    render(<ReviewNoteDisclosure note={{ summary: '已核对 2 处来源', items: ['畅课作业页', '课程群公告'] }} />);
    const trigger = screen.getByRole('button', { name: '已核对 2 处来源' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('畅课作业页')).toBeNull();
    fireEvent.click(trigger);
    expect(await screen.findByText('畅课作业页')).toBeInTheDocument();
    expect(screen.getByText('课程群公告')).toBeInTheDocument();
  });

  it('shows no note when there is nothing to list', () => {
    const { container } = render(<ReviewNoteDisclosure note={{ summary: '已核对', items: [] }} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('stream chrome', () => {
  it('names the day across midnight', () => {
    expect(dayLabel('2026-12-03', '2026-12-03')).toBe('今天');
    expect(dayLabel('2026-12-02', '2026-12-03')).toBe('昨天');
    expect(dayLabel('2026-11-30', '2026-12-03')).toBe('11 月 30 日 周一');
    expect(dayLabel('2025-12-31', '2026-01-02')).toBe('2025 年 12 月 31 日 周三');
    expect(dayLabel('2026-12-31', '2027-01-01')).toBe('昨天');
    render(<DateDivider date="2026-12-02" today="2026-12-03" />);
    expect(screen.getByRole('separator', { name: '昨天' })).toBeInTheDocument();
  });

  it('formats times in Beijing and ignores bad input', () => {
    expect(clockLabel('2026-12-03T15:59:00Z')).toBe('23:59');
    expect(clockLabel('not a time')).toBe('');
    expect(clockLabel(undefined)).toBe('');
  });

  it('quotes above the composer, jumps back to the original, and can be dropped', () => {
    const onClear = vi.fn();
    const onJump = vi.fn();
    const anchor = { turnId: 't2', author: 'pebble' as const, excerpt: '每天 08:00 看一次，改期了第一时间告诉你' };
    render(<ReplyQuoteBar anchor={anchor} onClear={onClear} onJump={onJump} />);
    fireEvent.click(screen.getByRole('button', { name: /回复小石：每天 08:00 看一次/ }));
    expect(onJump).toHaveBeenCalledWith(anchor);
    fireEvent.click(screen.getByRole('button', { name: '取消引用' }));
    expect(onClear).toHaveBeenCalled();
  });

  it('offers the way back to the latest line only after scrolling away', () => {
    const onJump = vi.fn();
    const { rerender } = render(<JumpToLatestPill visible={false} onJump={onJump} />);
    expect(screen.queryByRole('button')).toBeNull();
    rerender(<JumpToLatestPill visible onJump={onJump} />);
    expect(screen.getByRole('button', { name: '回到最新' })).toBeInTheDocument();
    rerender(<JumpToLatestPill visible fresh onJump={onJump} />);
    fireEvent.click(screen.getByRole('button', { name: '小石发来新消息' }));
    expect(onJump).toHaveBeenCalledTimes(1);
  });
});

describe('desktop and iPhone touch layout', () => {
  const PHONE = '(max-width: 899px)';
  const mockViewport = (phone: boolean) => vi.spyOn(window, 'matchMedia').mockImplementation(query => ({
    matches: phone && (query === PHONE || query === '(hover: none)'), media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  }) as MediaQueryList);

  const fullStream = () => <MemoryRouter>
    <DateDivider date="2026-12-03" today="2026-12-03" />
    <SegmentedTurn turn={{ id: 'o', origin: 'owner', at: AT, text: '帮我加三个订阅',
      replyTo: { turnId: 'x', author: 'pebble', excerpt: '要我记下来吗' } }} onJumpToAnchor={vi.fn()} />
    <SegmentedTurn turn={{ ...segmented, streaming: false,
      proposals: [proposal('a', '新增订阅 · 甲'), proposal('b', '新增订阅 · 乙'), proposal('c', '新增订阅 · 丙')] }}
      onSelectEvent={vi.fn()} onConfirm={vi.fn()} onSkip={vi.fn()} />
    <JumpToLatestPill visible fresh onJump={vi.fn()} />
    <ReplyQuoteBar anchor={{ turnId: 't2', author: 'pebble', excerpt: '每天 08:00' }} onClear={vi.fn()} onJump={vi.fn()} />
  </MemoryRouter>;

  it.each([['desktop 1440×900', false], ['iPhone 400×844', true]])('%s: every control is a named button, none hidden behind hover', (_, phone) => {
    mockViewport(phone);
    const { container } = render(fullStream());
    const buttons = screen.getAllByRole('button');
    // quote, pill, three 跳过, 全部确定, jump, reply-bar quote, 取消引用
    expect(buttons).toHaveLength(9);
    for (const button of buttons) expect(button).toHaveAccessibleName();
    expect(within(container).getByRole('button', { name: '全部确定（3 项）' })).toBeVisible();
    expect(container.querySelectorAll('[style]')).toHaveLength(0);
  });
});
