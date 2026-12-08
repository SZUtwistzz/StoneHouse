import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it } from 'vitest';
import { SourceChips } from './SourceChips';

const sources = ['畅课作业页', '课程群公告', '收藏 · 文章', '本月账单', '日程', '邮件'].map((label, i) => ({ label, href: '/s/' + i }));
const chips = () => within(screen.getByText('来源').parentElement!).getAllByRole('link').map(link => link.textContent);

it('shows three sources and opens the rest in place, keeping each number tied to its source', () => {
  render(<MemoryRouter><SourceChips numbered citations={sources} /></MemoryRouter>);
  expect(chips()).toEqual(['①畅课作业页', '②课程群公告', '③收藏 · 文章']);
  const more = screen.getByRole('button', { name: '再看 3 个来源' });
  expect(more).toHaveTextContent('+3');
  expect(more).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(more);
  expect(chips()).toEqual(['①畅课作业页', '②课程群公告', '③收藏 · 文章', '④本月账单', '⑤日程', '⑥邮件']);
  fireEvent.click(screen.getByRole('button', { name: '收起来源' }));
  expect(chips()).toHaveLength(3);
});

it('shows every source with no fold when there are three or fewer, and opens outside links in a new tab', () => {
  render(<MemoryRouter><SourceChips citations={[...sources.slice(0, 2), { label: '原文', href: 'https://example.com/a' }]} /></MemoryRouter>);
  expect(chips()).toEqual(['畅课作业页', '课程群公告', '原文']);
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.getByRole('link', { name: '原文' })).toHaveAttribute('target', '_blank');
});
