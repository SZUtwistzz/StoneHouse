import { fireEvent, screen, within } from '@testing-library/react';
import { fullDateLabel } from '../utils/dateLabel';

/** The open panel that belongs to a picker trigger. */
function panelOf(trigger: HTMLElement) {
  const id = trigger.getAttribute('aria-controls');
  const panel = id ? document.getElementById(id) : null;
  if (!panel) throw new Error('picker panel is not open');
  return panel;
}

/** Opens a DatePicker / DateTimePicker and clicks `date` (YYYY-MM-DD), paging months as needed. */
export function pickDate(trigger: HTMLElement, date: string) {
  if (trigger.getAttribute('aria-expanded') !== 'true') fireEvent.click(trigger);
  const panel = panelOf(trigger);
  for (let i = 0; i < 36; i++) {
    const day = within(panel).queryByRole('button', { name: fullDateLabel(date) });
    if (day) { fireEvent.click(day); return panel; }
    const shown = within(panel).getByRole('group', { name: /\d{4} 年 \d{1,2} 月/ }).getAttribute('aria-label')!;
    const [y, m] = shown.match(/\d+/g)!.map(Number) as [number, number];
    const later = date.slice(0, 7) > `${y}-${String(m).padStart(2, '0')}`;
    fireEvent.click(within(panel).getByRole('button', { name: later ? '下个月' : '上个月' }));
  }
  throw new Error(`could not reach ${date}`);
}

/** Sets a DateTimePicker to `value` (YYYY-MM-DDTHH:mm), then closes its panel with Esc. */
export function pickDateTime(trigger: HTMLElement, value: string) {
  const panel = pickDate(trigger, value.slice(0, 10));
  fireEvent.change(within(panel).getByLabelText('时间'), { target: { value: value.slice(11, 16) } });
  fireEvent.keyDown(document, { key: 'Escape' });
}

export const pickerByLabel = (label: string | RegExp) => screen.getByLabelText(label) as HTMLElement;

/** Opens a Select (combobox) and clicks the option with this label. */
export function chooseOption(trigger: HTMLElement, label: string | RegExp) {
  if (trigger.getAttribute('aria-expanded') !== 'true') fireEvent.click(trigger);
  fireEvent.click(within(panelOf(trigger)).getByRole('option', { name: label }));
}
