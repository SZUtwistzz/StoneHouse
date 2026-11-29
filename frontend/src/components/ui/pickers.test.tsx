import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { DatePicker, DateTimePicker, Presence, Sheet, TimePicker, type PickerPreset } from './index';
import { addMonths, durationLabel, humanDate, monthGrid, nextWeekday, parseTime } from '../../utils/dateLabel';

afterEach(cleanup);

const TODAY = '2026-11-19'; // Thursday, the mock clock's day

describe('date words', () => {
  it('speaks dates the way people say them', () => {
    expect(humanDate('2026-11-19', TODAY)).toBe('今天 周四');
    expect(humanDate('2026-11-20', TODAY)).toBe('明天 周五');
    expect(humanDate('2026-11-18', TODAY)).toBe('昨天 周三');
    expect(humanDate('2026-11-28', TODAY)).toBe('11 月 28 日 周六');
    expect(humanDate('2027-01-03', TODAY)).toBe('2027 年 1 月 3 日 周日');
  });

  it('reads typed times and rejects what is not a time', () => {
    expect(parseTime('1437')).toBe('14:37');
    expect(parseTime('14：37')).toBe('14:37');
    expect(parseTime('9.30')).toBe('09:30');
    expect(parseTime('9')).toBe('09:00');
    expect(parseTime('930')).toBe('09:30');
    expect(parseTime('24:00')).toBeNull();
    expect(parseTime('明天')).toBeNull();
  });

  it('computes months, weekdays, durations and Monday-first grids', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(nextWeekday(TODAY, 5, true)).toBe('2026-11-20');
    expect(nextWeekday(TODAY, 1)).toBe('2026-11-23');
    expect(durationLabel(30)).toBe('30 分钟');
    expect(durationLabel(90)).toBe('1.5 小时');
    const grid = monthGrid('2026-11');
    expect(grid[0]).toBe('2026-10-26');
    expect(grid.length % 7).toBe(0);
  });
});

function DateHost({ presets = [], min, onChange = () => {} }: { presets?: PickerPreset[]; min?: string; onChange?: (v: string) => void }) {
  const [value, setValue] = useState('');
  return <DatePicker ariaLabel="日期" value={value} today={TODAY} presets={presets} min={min} clearable
    onChange={v => { setValue(v); onChange(v); }} />;
}

describe('DatePicker', () => {
  it('a preset picks the day and closes the panel', async () => {
    const changed = vi.fn();
    render(<DateHost presets={[{ label: '明天', value: ({ today }) => today.replace('19', '20') }]} onChange={changed} />);
    const trigger = screen.getByRole('button', { name: '日期' });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: '明天' }));
    expect(changed).toHaveBeenCalledWith('2026-11-20');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(trigger).toHaveTextContent('明天 周五');
    expect(trigger).toHaveAttribute('value', '2026-11-20');
  });

  it('greys out days before min, marks today and moves by keyboard', async () => {
    render(<DateHost min={TODAY} />);
    fireEvent.click(screen.getByRole('button', { name: '日期' }));
    const panel = screen.getByRole('dialog', { name: '日期' });
    expect(within(panel).getByRole('button', { name: '2026 年 11 月 18 日 周三' })).toBeDisabled();
    const today = within(panel).getByRole('button', { name: '2026 年 11 月 19 日 周四' });
    expect(today).toHaveAttribute('aria-current', 'date');
    today.focus();
    fireEvent.keyDown(today, { key: 'ArrowDown' });
    expect(document.activeElement).toHaveAccessibleName('2026 年 11 月 26 日 周四');
    fireEvent.keyDown(document.activeElement!, { key: 'PageDown' });
    expect(document.activeElement).toHaveAccessibleName('2026 年 12 月 26 日 周六');
    expect(within(panel).getByRole('group', { name: '2026 年 12 月' })).toBeInTheDocument();
  });

  // Safari: a clicked button takes no focus, so focus is still on a day when the month changes.
  it('pages months from a focused day inside a sheet and stays open', async () => {
    render(<Presence><Sheet title="补录旅程" onClose={() => {}}><DateHost /></Sheet></Presence>);
    fireEvent.click(screen.getByRole('button', { name: '日期' }));
    const panel = screen.getByRole('dialog', { name: '日期' });
    within(panel).getByRole('button', { name: '2026 年 11 月 19 日 周四' }).focus();
    const prev = within(panel).getByRole('button', { name: '上个月' });
    // Pressing the arrow does not take focus away from the grid.
    expect(fireEvent.mouseDown(prev)).toBe(false);
    fireEvent.pointerDown(prev);
    fireEvent.click(prev);
    expect(within(panel).getByRole('group', { name: '2026 年 10 月' })).toBeInTheDocument();
    // Focus follows to the same day of the new month instead of falling to the page.
    await waitFor(() => expect(document.activeElement).toHaveAccessibleName('2026 年 10 月 19 日 周一'));
    fireEvent.pointerDown(prev);
    fireEvent.click(prev);
    expect(within(panel).getByRole('group', { name: '2026 年 9 月' })).toBeInTheDocument();
    await new Promise(r => requestAnimationFrame(() => r(null)));
    expect(screen.getByRole('dialog', { name: '日期' })).toBeInTheDocument();
  });

  it('stays open when focus just drops to the page, and closes when focus moves elsewhere', async () => {
    render(<><DateHost /><button type="button">别处</button></>);
    fireEvent.click(screen.getByRole('button', { name: '日期' }));
    const panel = screen.getByRole('dialog', { name: '日期' });
    const day = within(panel).getByRole('button', { name: '2026 年 11 月 19 日 周四' });
    day.focus();
    day.blur();
    await new Promise(r => requestAnimationFrame(() => r(null)));
    expect(screen.getByRole('dialog', { name: '日期' })).toBeInTheDocument();
    day.focus();
    screen.getByRole('button', { name: '别处' }).focus();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '日期' })).toBeNull());
  });
});

function TimeHost({ after, start = '' }: { after?: string; start?: string }) {
  const [value, setValue] = useState(start);
  return <><TimePicker ariaLabel="开始时间" value={value} after={after} onChange={setValue} /><output>{value}</output></>;
}

describe('TimePicker', () => {
  it('takes a full time as soon as it is typed', () => {
    render(<TimeHost />);
    fireEvent.change(screen.getByRole('combobox', { name: '开始时间' }), { target: { value: '18:30' } });
    expect(screen.getByRole('status')).toHaveTextContent('18:30');
  });

  it('waits for Enter on a short form, and ignores Enter while an IME is composing', () => {
    render(<TimeHost />);
    const box = screen.getByRole('combobox', { name: '开始时间' });
    fireEvent.change(box, { target: { value: '1437' } });
    fireEvent.keyDown(box, { key: 'Enter', isComposing: true });
    expect(screen.getByRole('status')).toHaveTextContent('');
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(screen.getByRole('status')).toHaveTextContent('14:37');
    expect(box).toHaveValue('14:37');
  });

  it('lists only later times with their length when it is an end time, and picks with the keyboard', () => {
    render(<TimeHost after="14:00" start="15:00" />);
    const box = screen.getByRole('combobox', { name: '开始时间' });
    fireEvent.click(box);
    const list = screen.getByRole('listbox');
    const options = within(list).getAllByRole('option');
    expect(options[0]).toHaveTextContent('14:1515 分钟');
    expect(within(list).getByRole('option', { selected: true })).toHaveTextContent('15:001 小时');
    expect(options[options.length - 1]).toHaveTextContent('23:59');
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(screen.getByRole('status')).toHaveTextContent('15:15');
  });

  it('Esc closes the list first and leaves the sheet open', async () => {
    const closeSheet = vi.fn();
    render(<Presence><Sheet title="新建日程" onClose={closeSheet}><TimeHost /></Sheet></Presence>);
    fireEvent.click(screen.getByRole('combobox', { name: '开始时间' }));
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    expect(closeSheet).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(closeSheet).toHaveBeenCalledTimes(1);
  });
});

describe('DateTimePicker', () => {
  function Host({ onChange }: { onChange: (v: string) => void }) {
    const [value, setValue] = useState('');
    return <DateTimePicker ariaLabel="截止时间" value={value} now={`${TODAY}T13:40`} defaultTime="23:59" clearable
      presets={[{ label: '今晚 23:59', value: ({ today }) => `${today}T23:59` }]}
      onChange={v => { setValue(v); onChange(v); }} />;
  }

  it('a day keeps the panel open for the time; a time closes it', async () => {
    const changed = vi.fn();
    render(<Host onChange={changed} />);
    const trigger = screen.getByRole('button', { name: '截止时间' });
    fireEvent.click(trigger);
    const panel = screen.getByRole('dialog', { name: '截止时间' });
    fireEvent.click(within(panel).getByRole('button', { name: '2026 年 11 月 20 日 周五' }));
    expect(changed).toHaveBeenLastCalledWith('2026-11-20T23:59');
    expect(screen.getByRole('dialog', { name: '截止时间' })).toBeInTheDocument();
    fireEvent.click(within(panel).getByRole('option', { name: '09:00' }));
    expect(changed).toHaveBeenLastCalledWith('2026-11-20T09:00');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(trigger).toHaveTextContent('明天 周五 09:00');
  });

  it('presets and clear', async () => {
    const changed = vi.fn();
    render(<Host onChange={changed} />);
    const trigger = screen.getByRole('button', { name: '截止时间' });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: '今晚 23:59' }));
    expect(changed).toHaveBeenLastCalledWith('2026-11-19T23:59');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(trigger);
    expect(screen.getByRole('button', { name: '今晚 23:59' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: '清除' }));
    expect(changed).toHaveBeenLastCalledWith('');
  });
});
