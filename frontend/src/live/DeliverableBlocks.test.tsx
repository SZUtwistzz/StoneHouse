import { afterEach, expect, it } from 'vitest';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { DeliverableBlocks } from './DeliverableBlocks';

type Blocks = Parameters<typeof DeliverableBlocks>[0]['blocks'];
afterEach(cleanup);

it('keeps metric changes neutral and reads their direction only from the sign the data carries', () => {
  render(<DeliverableBlocks blocks={[{ type: 'metrics', title: '本周', items: [
    { label: '已备材料', value: '3 份', delta: '+1 份' },
    { label: '用时', value: '42 分钟', delta: '-18 分钟', note: '比上次快' },
    { label: '剩余', value: '10 分钟', delta: '截止提前' },
  ] }] as Blocks} />);
  const trend = (text: string) => screen.getByText(text).closest('.deliverable-delta')?.getAttribute('data-trend');
  expect(trend('+1 份')).toBe('up');
  expect(trend('-18 分钟')).toBe('down');
  expect(trend('截止提前')).toBeNull();
  expect(screen.getByText('比上次快')).toBeVisible();
});

it('marks only the table edges that still hide columns', () => {
  render(<DeliverableBlocks blocks={[{ type: 'table', title: '材料对比', columns: [{ label: '文件' }, { label: '要求' }],
    rows: [['报告', '附截图']] }] as Blocks} />);
  const region = screen.getByRole('region', { name: '可横向滚动的表格' });
  expect(within(region).getByRole('table', { name: '材料对比' })).toBeVisible();
  expect(region).not.toHaveAttribute('data-more-start');
  expect(region).not.toHaveAttribute('data-more-end');
  Object.defineProperty(region, 'scrollWidth', { configurable: true, value: 600 });
  Object.defineProperty(region, 'clientWidth', { configurable: true, value: 300 });
  act(() => { region.dispatchEvent(new Event('scroll')); });
  expect(region).not.toHaveAttribute('data-more-start');
  expect(region).toHaveAttribute('data-more-end');
  act(() => { region.scrollLeft = 120; region.dispatchEvent(new Event('scroll')); });
  expect(region).toHaveAttribute('data-more-start');
  expect(region).toHaveAttribute('data-more-end');
  act(() => { region.scrollLeft = 300; region.dispatchEvent(new Event('scroll')); });
  expect(region).toHaveAttribute('data-more-start');
  expect(region).not.toHaveAttribute('data-more-end');
});

it('draws charts on round ticks and names every point', () => {
  const { container } = render(<DeliverableBlocks blocks={[{ type: 'chart', chartType: 'bar', title: '用时', unit: '分钟',
    points: [{ label: '周一', value: 12 }, { label: '周二', value: 34 }, { label: '周三', value: 0 }] }] as Blocks} />);
  expect(screen.getByRole('img', { name: '用时' })).toBeVisible();
  const ticks = [...container.querySelectorAll('.deliverable-guide + text, .deliverable-axis + text')].map(node => node.textContent);
  expect(ticks).toEqual(['0', '10', '20', '30', '40']);
  expect(container.querySelectorAll('.deliverable-bar[d=""]')).toHaveLength(1);
  expect([...container.querySelectorAll('.deliverable-point title')].map(node => node.textContent)).toEqual(['周一 · 12 分钟', '周二 · 34 分钟', '周三 · 0 分钟']);
  expect(screen.getByRole('button', { name: '查看数据' })).toBeVisible();
});
