import { useEffect, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Plus } from 'lucide-react';
import { ApiError, read, write, type Get } from '../api';
import { Button, DatePicker, Sheet, TimePicker } from '../../components/ui';
import { COLOR_NAMES, COLOR_ORDER, hhmm, overlapsWith, shiftDate, toMin, toneClass, weekdayOf, type CalendarData, type CalendarItem, type ColorKey } from './model';
import type { Slot } from './TimeGrid';

type EventView = Get<'/v1/calendar/events/{id}'>;
type Freq = EventView['recurrence']['freq'];
export type Scope = 'this' | 'following' | 'all';
export interface Undo { id: string; title: string; undo: { kind: 'all' } | { kind: 'this'; occurrence: string } | { kind: 'following'; until: string | null } }

export type SheetTarget =
  | { kind: 'new'; slot: Slot | null; date: string }
  | { kind: 'edit'; item: CalendarItem };

interface Form {
  title: string; categoryId: string | null; location: string; notes: string; allDay: boolean;
  date: string; endDate: string; start: string; end: string; freq: Freq; weekdays: number[]; until: string | null;
}

const FREQ_OPTIONS: Array<{ value: Freq; label: string }> = [
  { value: 'none', label: '不重复' }, { value: 'daily', label: '每天' }, { value: 'weekdays', label: '工作日' },
  { value: 'weekly', label: '每周' }, { value: 'biweekly', label: '每两周' },
];
const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];

const composing = (e: KeyboardEvent) => e.nativeEvent.isComposing || e.keyCode === 229;

function fromView(v: EventView, occurrence: string | null): Form {
  const date = occurrence ?? v.date;
  const span = v.endDate ? Math.round((Date.parse(v.endDate) - Date.parse(v.date)) / 86_400_000) : 0;
  return {
    title: v.title, categoryId: v.categoryId, location: v.location, notes: v.notes, allDay: v.allDay,
    date, endDate: shiftDate(date, span), start: v.start ?? '09:00', end: v.end ?? '10:00',
    freq: v.recurrence.freq, weekdays: v.recurrence.weekdays, until: v.recurrence.until,
  };
}

function blank(target: Extract<SheetTarget, { kind: 'new' }>, categoryId: string | null): Form {
  const s = target.slot;
  const start = s ? hhmm(s.start) : '09:00';
  const end = s ? hhmm(Math.min(s.end, 24 * 60 - 1)) : '10:00';
  const date = s?.date ?? target.date;
  return { title: '', categoryId, location: '', notes: '', allDay: false, date, endDate: date, start, end, freq: 'none', weekdays: [weekdayOf(date)], until: null };
}

/** Choose which occurrences an edit applies to. Shared by the sheet and by drag-to-move. */
export function ScopeChoice({ verb, onPick, onCancel }: { verb: '修改' | '删除'; onPick: (scope: Scope) => void; onCancel: () => void }) {
  return <div className="cal-scope" role="group" aria-label={`${verb}重复日程`}>
    <p className="cal-scope-hint">这是一个重复日程，要{verb}哪些？</p>
    <Button variant={verb === '删除' ? 'danger' : 'primary'} data-autofocus onClick={() => onPick('this')}>仅这一次</Button>
    <Button onClick={() => onPick('following')}>这一次及以后</Button>
    <Button onClick={() => onPick('all')}>全部日程</Button>
    <Button variant="ghost" onClick={onCancel}>取消</Button>
  </div>;
}

export function EventSheet({ target, data, onClose, onDeleted, onError }: {
  target: SheetTarget; data: CalendarData; onClose: () => void; onDeleted: (u: Undo) => void; onError: (message: string) => void;
}) {
  const editing = target.kind === 'edit' ? target.item : null;
  const [view, setView] = useState<EventView | null>(null);
  const [form, setForm] = useState<Form | null>(() => target.kind === 'new' ? blank(target, data.categories[0]?.id ?? null) : null);
  const [step, setStep] = useState<'form' | 'save' | 'delete'>('form');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [newCat, setNewCat] = useState<{ name: string; color: ColorKey } | null>(null);
  const [categories, setCategories] = useState(data.categories);

  useEffect(() => {
    if (!editing) return;
    let live = true;
    read<EventView>(`/v1/calendar/events/${encodeURIComponent(editing.id)}`).then(v => {
      if (!live) return;
      setView(v);
      setForm(fromView(v, editing.occurrence));
    }, (e: Error) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [editing]);

  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm(f => f && { ...f, [key]: value });
  /** Moving the start carries the end along, so the length stays what it was. */
  const setStart = (start: string) => setForm(f => {
    if (!f) return f;
    const length = toMin(f.end) - toMin(f.start);
    return { ...f, start, end: length > 0 ? hhmm(Math.min(toMin(start) + length, 24 * 60 - 1)) : f.end };
  });
  const setDate = (date: string) => setForm(f => f && { ...f, date, endDate: f.endDate < date ? date : f.endDate,
    weekdays: f.freq === 'none' ? [weekdayOf(date)] : f.weekdays });
  const recurring = !!view && view.recurrence.freq !== 'none';

  function body(f: Form) {
    return {
      title: f.title.trim(), categoryId: f.categoryId, location: f.location.trim(), notes: f.notes, allDay: f.allDay, date: f.date,
      ...(f.allDay ? { endDate: f.endDate < f.date ? f.date : f.endDate } : { start: f.start, end: f.end }),
      recurrence: { freq: f.freq, ...(f.freq === 'weekly' || f.freq === 'biweekly' ? { weekdays: f.weekdays } : {}), until: f.freq === 'none' ? null : f.until },
    };
  }

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      const message = e instanceof ApiError && e.status === 412 ? '这个日程刚在其他设备上改过，已为你载入最新内容。' : e instanceof Error ? e.message : '没有保存成功，请重试';
      setError(message);
      if (e instanceof ApiError && e.status === 412 && editing) {
        const fresh = await read<EventView>(`/v1/calendar/events/${encodeURIComponent(editing.id)}`).catch(() => null);
        if (fresh) { setView(fresh); setForm(fromView(fresh, editing.occurrence)); }
      }
      setStep('form');
    } finally {
      setBusy(false);
    }
  }

  function save(scope?: Scope) {
    if (!form) return;
    void run(async () => {
      if (!view) await write('POST', '/v1/calendar/events', body(form));
      else {
        // Recurring: fields are as seen on this occurrence; the server applies them to the chosen scope.
        const patch = { ...body(form), ...(recurring ? { scope: scope ?? 'all', occurrence: editing!.occurrence ?? undefined } : {}) };
        await write('PATCH', `/v1/calendar/events/${encodeURIComponent(view.id)}`, patch, { version: view.version });
      }
      onClose();
    });
  }

  function remove(scope: Scope) {
    if (!view) return;
    void run(async () => {
      const q = new URLSearchParams({ scope, ...(editing?.occurrence ? { occurrence: editing.occurrence } : {}) });
      const r = await write<{ undo: Undo['undo'] }>('DELETE', `/v1/calendar/events/${encodeURIComponent(view.id)}?${q}`, undefined, { version: view.version });
      onDeleted({ id: view.id, title: view.title, undo: r.undo });
      onClose();
    });
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!form || busy) return;
    if (!form.title.trim()) return setError('先给这个安排起个名字');
    if (!form.allDay && toMin(form.end) <= toMin(form.start)) return setError('结束时间要晚于开始时间');
    if (recurring) setStep('save');
    else save();
  }

  function addCategory() {
    if (!newCat?.name.trim()) return;
    void (async () => {
      try {
        const c = await write<CalendarData['categories'][number]>('POST', '/v1/calendar/categories', { name: newCat.name.trim(), color: newCat.color });
        setCategories(list => [...list, c]);
        set('categoryId', c.id);
        setNewCat(null);
      } catch (e) {
        onError(e instanceof Error ? e.message : '没有添加成功');
      }
    })();
  }

  const title = step === 'save' ? '修改重复日程' : step === 'delete' ? '删除重复日程' : editing ? '编辑日程' : '新建日程';
  const overlaps = form && !form.allDay && toMin(form.end) > toMin(form.start)
    ? overlapsWith(data.items, form.date, toMin(form.start), toMin(form.end), editing?.key) : [];

  if (step !== 'form') {
    return <Sheet title={title} onClose={onClose}>
      <ScopeChoice verb={step === 'save' ? '修改' : '删除'} onPick={s => (step === 'save' ? save(s) : remove(s))} onCancel={() => setStep('form')} />
      {error && <p className="cal-form-error" role="alert">{error}</p>}
    </Sheet>;
  }

  return <Sheet title={title} onClose={onClose} footer={form && <>
    {view && <Button variant="ghost" className="cal-delete" disabled={busy} onClick={() => (recurring ? setStep('delete') : remove('all'))}>删除</Button>}
    <span className="cal-foot-spacer" />
    <Button onClick={onClose}>取消</Button>
    <Button variant="primary" type="submit" form="cal-event-form" busy={busy}>保存</Button>
  </>}>
    {!form ? <p className="cal-muted" role="status">{error || '正在读取…'}</p> : <form id="cal-event-form" className="cal-form" onSubmit={submit}>
      <input className="cal-title-input" aria-label="标题" placeholder="安排什么？" value={form.title} maxLength={120} data-autofocus
        onChange={e => set('title', e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && composing(e)) e.preventDefault(); }} />

      <div className="cal-row" role="group" aria-labelledby="cal-row-cat">
        <span className="cal-row-label" id="cal-row-cat">分类</span>
        <div className="cal-row-body">
          <div className="cal-chips">
            {categories.map(c => <button key={c.id} type="button" aria-pressed={form.categoryId === c.id}
              className={`cal-chip ${toneClass(c.color)}`} onClick={() => set('categoryId', c.id)}>
              <span className="cal-dot" aria-hidden="true" />{c.name}</button>)}
            <button type="button" aria-pressed={form.categoryId === null} className="cal-chip cal-tone-none" onClick={() => set('categoryId', null)}>
              <span className="cal-dot" aria-hidden="true" />其他</button>
            {!newCat && <button type="button" className="cal-chip cal-chip-add" onClick={() => setNewCat({ name: '', color: COLOR_ORDER[categories.length % 8]! })}>
              <Plus size={13} aria-hidden="true" />新分类</button>}
          </div>
          {newCat && <div className="cal-newcat">
            <input className="input" aria-label="分类名称" placeholder="例如 实习" maxLength={12} value={newCat.name} autoFocus
              onChange={e => setNewCat({ ...newCat, name: e.target.value })}
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); if (!composing(e)) addCategory(); } }} />
            <ColorPicker value={newCat.color} onChange={color => setNewCat({ ...newCat, color })} />
            <Button size="sm" onClick={addCategory} disabled={!newCat.name.trim()}>添加</Button>
            <Button size="sm" variant="ghost" onClick={() => setNewCat(null)}>取消</Button>
          </div>}
        </div>
      </div>

      <div className="cal-row" role="group" aria-labelledby="cal-row-when">
        <span className="cal-row-label" id="cal-row-when">时间</span>
        <div className="cal-row-body">
          <div className="cal-when">
            <DatePicker ariaLabel="日期" className="cal-date" value={form.date} today={data.today} onChange={d => { if (d) setDate(d); }} />
            {form.allDay
              ? <><span className="cal-sep">至</span><DatePicker ariaLabel="结束日期" className="cal-date" min={form.date} value={form.endDate} today={data.today}
                onChange={d => { if (d) set('endDate', d); }} /></>
              : <span className="cal-when-times">
                <TimePicker ariaLabel="开始时间" value={form.start} onChange={setStart} />
                <span className="cal-sep" aria-hidden="true">–</span>
                <TimePicker ariaLabel="结束时间" value={form.end} after={form.start} onChange={v => set('end', v)} />
              </span>}
          </div>
          <label className="cal-switch"><input type="checkbox" checked={form.allDay} onChange={e => set('allDay', e.target.checked)} /><span>全天</span></label>
          {overlaps.length > 0 && <p className="cal-hint">与{overlaps[0]!.title} {overlaps[0]!.timeLabel} 重叠{overlaps.length > 1 ? `等 ${overlaps.length} 项` : ''}</p>}
        </div>
      </div>

      <div className="cal-row">
        <label className="cal-row-label" htmlFor="cal-freq">重复</label>
        <div className="cal-row-body">
          <select id="cal-freq" className="select cal-freq" value={form.freq} onChange={e => set('freq', e.target.value as Freq)}>
            {FREQ_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          {(form.freq === 'weekly' || form.freq === 'biweekly') && <div className="cal-chips" role="group" aria-label="重复的星期">
            {WEEKDAYS.map((d, i) => {
              const on = form.weekdays.includes(i + 1);
              return <button key={d} type="button" className="cal-weekday" aria-pressed={on} aria-label={`周${d}`}
                onClick={() => set('weekdays', on && form.weekdays.length > 1 ? form.weekdays.filter(x => x !== i + 1) : [...new Set([...form.weekdays, i + 1])].sort())}>{d}</button>;
            })}
          </div>}
          {form.freq !== 'none' && <div className="cal-until">
            <label className="cal-switch"><input type="checkbox" checked={!!form.until} onChange={e => set('until', e.target.checked ? form.date : null)} /><span>设定结束日期</span></label>
            {form.until && <DatePicker ariaLabel="重复到" className="cal-date" min={form.date} value={form.until} today={data.today}
              onChange={d => { if (d) set('until', d); }} />}
          </div>}
        </div>
      </div>

      <div className="cal-row">
        <label className="cal-row-label" htmlFor="cal-location">地点</label>
        <div className="cal-row-body"><input id="cal-location" className="input" value={form.location} maxLength={120} placeholder="可不填"
          onChange={e => set('location', e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && composing(e)) e.preventDefault(); }} /></div>
      </div>
      <div className="cal-row">
        <label className="cal-row-label" htmlFor="cal-notes">备注</label>
        <div className="cal-row-body"><textarea id="cal-notes" className="textarea" rows={3} value={form.notes} maxLength={5000} onChange={e => set('notes', e.target.value)} /></div>
      </div>
      {error && <p className="cal-form-error" role="alert">{error}</p>}
    </form>}
  </Sheet>;
}

export function ColorPicker({ value, onChange }: { value: ColorKey; onChange: (c: ColorKey) => void }) {
  return <div className="cal-swatches" role="radiogroup" aria-label="颜色">
    {COLOR_ORDER.map(c => <button key={c} type="button" role="radio" aria-checked={value === c} aria-label={COLOR_NAMES[c]}
      className={`cal-swatch ${toneClass(c)}`} onClick={() => onChange(c)} />)}
  </div>;
}
