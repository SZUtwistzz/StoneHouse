import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Settings } from 'lucide-react';
import { Button, IconButton, ListRow, Menu, Segmented, Skeleton, SourceLine, relativeTime } from './index';

afterEach(cleanup);

it('relativeTime formats in Beijing time without touching the source value', () => {
  const now = Date.parse('2026-11-19T13:40:00+08:00');
  expect(relativeTime('2026-11-19T13:37:00+08:00', now)).toBe('3 分钟前');
  expect(relativeTime('2026-11-19T10:10:00+08:00', now)).toBe('3 小时前');
  expect(relativeTime('2026-11-18T21:10:00+08:00', now)).toBe('昨天 21:10');
  expect(relativeTime('2026-11-02T09:00:00+08:00', now)).toBe('11 月 2 日');
  expect(relativeTime(null, now)).toBe('');
});

it('Skeleton keeps a readable status; IconButton always has a name; busy Button is disabled', () => {
  render(<><Skeleton /><IconButton label="设置" icon={Settings} /><Button busy variant="primary">登录</Button></>);
  expect(screen.getByRole('status')).toHaveTextContent('正在读取…');
  expect(screen.getByRole('button', { name: '设置' })).toHaveAttribute('data-tooltip', '设置');
  expect(screen.getByRole('button', { name: '登录' })).toBeDisabled();
});

it('Menu opens, moves with arrows, closes on Esc and returns focus to its trigger', async () => {
  const chosen = vi.fn();
  render(<Menu triggerLabel="账户" items={[{ label: '设置', onSelect: () => {} }, { label: '退出登录', onSelect: chosen }]}
    trigger={({ open, toggle, id }) => <button type="button" aria-haspopup="menu" aria-expanded={open} aria-controls={id} onClick={toggle}>账户</button>} />);
  const trigger = screen.getByRole('button', { name: '账户' });
  fireEvent.click(trigger);
  const menu = screen.getByRole('menu', { name: '账户' });
  screen.getAllByRole('menuitem')[0].focus();
  fireEvent.keyDown(menu, { key: 'ArrowDown' });
  expect(document.activeElement).toHaveTextContent('退出登录');
  fireEvent.keyDown(menu, { key: 'Escape' });
  expect(screen.queryByRole('menu')).toBeNull();
  await new Promise(r => requestAnimationFrame(() => r(null)));
  expect(document.activeElement).toBe(trigger);
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole('menuitem', { name: '退出登录' }));
  expect(chosen).toHaveBeenCalledOnce();
});

it('SourceLine shows the source quietly, details on demand, and issues inline', () => {
  render(<SourceLine source="畅课" updatedAt="2026-11-19T13:37:00+08:00" updatedLabel="11 月 19 日 13:37" permission="可读" cached issue="2 门课的作业暂未更新" />);
  expect(screen.getByText('2 门课的作业暂未更新')).toBeInTheDocument();
  expect(screen.queryByRole('dialog', { name: '来源详情' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /来源详情：畅课/ }));
  expect(screen.getByRole('dialog', { name: '来源详情' })).toHaveTextContent('11 月 19 日 13:37');
});

it('Segmented exposes the selection; ListRow keeps actions outside its link', () => {
  const change = vi.fn();
  render(<MemoryRouter>
    <Segmented label="渠道" value="all" onChange={change} options={[{ value: 'all', label: '全部' }, { value: 'wechat', label: '微信', alert: true, alertLabel: '微信同步异常' }]} />
    <ListRow to="/tasks/1" title="数据库实验三" actions={<button type="button">完成</button>} />
  </MemoryRouter>);
  expect(screen.getByRole('button', { name: '全部' })).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(screen.getByRole('button', { name: /微信/ }));
  expect(change).toHaveBeenCalledWith('wechat');
  expect(screen.getByRole('link', { name: '数据库实验三' })).not.toContainElement(screen.getByRole('button', { name: '完成' }));
});
