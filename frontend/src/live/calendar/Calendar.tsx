import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { ChevronLeft, ChevronRight, MoreHorizontal, Plus, Repeat } from 'lucide-react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useResource, write } from '../api';
import { CampusPending, beijingTime } from '../CampusShared';
import { Button, IconButton, Menu, Page, Presence, Segmented, Sheet, SourceLine } from '../../components/ui';
import { useShortcut } from '../../components/shortcuts';
import { TimeGrid, type Slot } from './TimeGrid';
import { MonthGrid } from './MonthGrid';
import { EventSheet, ScopeChoice, type Scope, type SheetTarget, type Undo } from './EventSheet';
import { CategorySheet } from './CategorySheet';
import { hhmm, isTypingTarget, itemsOn, shiftDate, toneClass, type CalendarData, type CalendarItem, type ViewKind } from './model';
import './Calendar.css';

const PHONE = '(max-width: 899px)';
const VIEWS: ViewKind[] = ['day', '3day', 'week', 'month'];

function usePhone() {
  const [phone, setPhone] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.(PHONE).matches);
  useEffect(() => {
    const mq = window.matchMedia?.(PHONE);
    if (!mq) return;
    const on = () => setPhone(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return phone;
}

const STEP_LABEL: Record<ViewKind, [string, string]> = {
  day: ['前一天', '后一天'], '3day': ['前三天', '后三天'], week: ['上一周', '下一周'], month: ['上个月', '下个月'],
};

/** 日程: courses, my own plans and deadlines on one 24-hour calendar (day / 3-day / week / month). */
export function LiveCalendarPage() {
  const phone = usePhone();
  const navigate = useNavigate();
  const location = useLocation();
  const { view: param } = useParams();
  const [params, setParams] = useSearchParams();
  const asked = VIEWS.includes(param as ViewKind) ? (param as ViewKind) : phone ? 'day' : 'week';
  const view: ViewKind = phone && asked === 'week' ? '3day' : !phone && asked === '3day' ? 'week' : asked;
  const date = params.get('date');
  const fetchView = view === 'day' ? 'week' : view; // the day view keeps the week around it for the strip
  const result = useResource<CalendarData>(`/v1/calendar?view=${fetchView}${date ? `&date=${date}` : ''}`);
  const last = useRef<CalendarData | null>(null);
  if (result.data) last.current = result.data;
  const raw = result.data ?? (result.loading ? last.current : null);

  const [target, setTarget] = useState<SheetTarget | null>(null);
  const [moveAsk, setMoveAsk] = useState<{ item: CalendarItem; slot: Slot } | null>(null);
  const [optimistic, setOptimistic] = useState<{ key: string; slot: Slot } | null>(null);
  const [categoriesOpen, setCategoriesOpen] = useState(false);
  const [toast, setToast] = useState<{ text: string; undo?: Undo } | null>(null);

  useEffect(() => { setOptimistic(null); }, [result.data]);
  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), toast.undo ? 6000 : 3000);
    return () => window.clearTimeout(t);
  }, [toast]);

  const data = useMemo(() => {
    if (!raw || !optimistic) return raw;
    return { ...raw, items: raw.items.map(i => i.key !== optimistic.key ? i : {
      ...i, date: optimistic.slot.date, endDate: optimistic.slot.date, startMin: optimistic.slot.start, endMin: optimistic.slot.end,
      timeLabel: `${hhmm(optimistic.slot.start)}–${hhmm(optimistic.slot.end)}`,
    }) };
  }, [raw, optimistic]);

  const selected = data ? (date && data.days.some(d => d.date === date) ? date : data.days.find(d => d.isToday)?.date ?? (view === 'month' ? data.anchor : data.days[0]!.date)) : null;
  const selectedDay = data?.days.find(d => d.date === selected);

  // Deep link from「今天」: /calendar/day?date=…&event=… opens that event once it is on screen.
  const eventParam = params.get('event');
  useEffect(() => {
    if (!eventParam || !data) return;
    const item = data.items.find(i => i.kind === 'event' && i.id === eventParam && (!selected || i.date === selected));
    if (item) setTarget({ kind: 'edit', item });
    const next = new URLSearchParams(params);
    next.delete('event');
    setParams(next, { replace: true });
  }, [eventParam, data]); // eslint-disable-line react-hooks/exhaustive-deps

  const go = (v: ViewKind, d?: string | null) => navigate(`/calendar/${v}${d ? `?date=${d}` : ''}`);
  const step = (dir: -1 | 1) => {
    if (!data) return;
    if (view === 'day' && selected) go('day', shiftDate(selected, dir));
    else go(view, dir < 0 ? data.prevDate : data.nextDate);
  };
  const open = (item: CalendarItem) => {
    if (item.kind === 'event') setTarget({ kind: 'edit', item });
    else if (item.href) navigate(item.href, { state: { returnTo: location.pathname + location.search } });
  };
  const create = (slot: Slot | null, day?: string) => setTarget({ kind: 'new', slot, date: slot?.date ?? day ?? selected ?? data?.today ?? '' });

  async function move(item: CalendarItem, slot: Slot, scope?: Scope) {
    setMoveAsk(null);
    setOptimistic({ key: item.key, slot });
    try {
      await write('PATCH', `/v1/calendar/events/${encodeURIComponent(item.id)}`, {
        date: slot.date, start: hhmm(slot.start), end: hhmm(slot.end), ...(item.recurring ? { scope: scope ?? 'all', occurrence: item.occurrence } : {}),
      }, { version: item.version ?? undefined });
    } catch (e) {
      setOptimistic(null);
      setToast({ text: e instanceof Error && !/412|其他设备/.test(e.message) ? e.message : '这个日程刚在其他设备上改过，已刷新' });
    }
  }

  async function undo(u: Undo) {
    setToast(null);
    try {
      await write('POST', `/v1/calendar/events/${encodeURIComponent(u.id)}/restore`, u.undo);
      setToast({ text: `已恢复「${u.title}」` });
    } catch (e) {
      setToast({ text: e instanceof Error ? e.message : '没有恢复成功' });
    }
  }

  const overlay = !!target || !!moveAsk || categoriesOpen;
  const key = (fn: () => void) => (e: KeyboardEvent) => {
    if (overlay || isTypingTarget(e.target) || e.altKey || e.shiftKey) return false;
    fn();
  };
  useShortcut({ key: 'ArrowLeft' }, key(() => step(-1)));
  useShortcut({ key: 'ArrowRight' }, key(() => step(1)));
  useShortcut({ key: 't' }, key(() => go(view)));
  useShortcut({ key: 'd' }, key(() => go('day', selected)));
  useShortcut({ key: 'w' }, key(() => go(phone ? '3day' : 'week', selected)));
  useShortcut({ key: 'm' }, key(() => go('month', selected)));

  if (!data) return <Page width="full" className="cal-page"><CampusPending {...result} /></Page>;

  const dates = view === 'day' ? [selected!] : view === 'month' ? [] : data.days.map(d => d.date);
  const label = view === 'day' ? selectedDay?.dateLabel ?? data.label : data.label;
  const inRange = data.days.some(d => d.isToday && (view !== 'day' || d.date === selected));
  const viewOptions = (phone ? [['day', '日'], ['3day', '3 日'], ['month', '月']] : [['day', '日'], ['week', '周'], ['month', '月']])
    .map(([value, text]) => ({ value: value as ViewKind, label: text }));
  const draft = target?.kind === 'new' ? target.slot : moveAsk?.slot ?? null;

  return <Page width="full" className={`cal-page cal-view-${view}${result.loading ? ' is-loading' : ''}`}>
    <header className="cal-head">
      <div className="cal-head-title">
        <h1 className="ui-page-title"><span className="sr-only">日程 · </span>{label}</h1>
        {data.teachingWeekLabel && <span className="cal-week-label tabular">{data.teachingWeekLabel}</span>}
      </div>
      <div className="cal-head-actions">
        <div className="cal-stepper">
          <IconButton icon={ChevronLeft} label={STEP_LABEL[view][0]} onClick={() => step(-1)} />
          <Button size="sm" onClick={() => go(view)} disabled={inRange && !date} aria-label="回到今天">今天</Button>
          <IconButton icon={ChevronRight} label={STEP_LABEL[view][1]} onClick={() => step(1)} />
        </div>
        <Segmented label="视图" size="sm" options={viewOptions} value={view} onChange={v => go(v, selected)} />
        {phone
          ? <IconButton icon={Plus} label="新建日程" onClick={() => create(null)} />
          : <Button variant="primary" size="sm" icon={Plus} onClick={() => create(null)}>新建</Button>}
        <Menu align="end" triggerLabel="更多" items={[
          { label: '管理分类', onSelect: () => setCategoriesOpen(true) },
          { label: '导入课表', onSelect: () => navigate('/campus/import') },
          { label: '校园来源', onSelect: () => navigate('/campus') },
        ]} trigger={({ open: isOpen, toggle, id }) => <IconButton icon={MoreHorizontal} label="更多" aria-haspopup="menu" aria-expanded={isOpen} aria-controls={id} onClick={toggle} />} />
      </div>
    </header>

    {!phone && <ul className="cal-legend" aria-label="颜色说明">
      <li className="cal-tone-course"><span className="cal-dot" aria-hidden="true" />课程</li>
      {data.categories.map(c => <li key={c.id} className={toneClass(c.color)}><span className="cal-dot" aria-hidden="true" />{c.name}</li>)}
      <li className="cal-tone-deadline"><span className="cal-dot" aria-hidden="true" />截止</li>
      <li><button type="button" className="link-muted" onClick={() => setCategoriesOpen(true)}>管理分类</button></li>
    </ul>}

    {view === 'day' && <WeekStrip data={data} selected={selected!} onPick={d => go('day', d)} onSwipe={dir => go('day', shiftDate(selected!, dir * 7))} />}

    {result.error && <div className="cal-inline-error"><CampusPending {...result} /></div>}

    {view === 'month'
      ? <>
        <MonthGrid data={data} compact={phone} selected={phone ? selected : null}
          onPick={d => (phone ? setParams({ date: d }, { replace: true }) : go('day', d))} />
        {phone && selectedDay && <DayAgenda day={selectedDay.dateLabel} items={itemsOn(data.items, selectedDay.date)} onOpen={open}
          onCreate={() => create(null, selectedDay.date)} onOpenDay={() => go('day', selectedDay.date)} />}
      </>
      : <TimeGrid data={data} dates={dates} draft={draft} activeKey={target?.kind === 'edit' ? target.item.key : undefined} scrollKey={`${view}:${dates[0]}`}
        onCreate={slot => create(slot)} onOpen={open} onPickDay={view === 'day' ? undefined : d => go('day', d)}
        onMove={(item, slot) => (item.recurring ? setMoveAsk({ item, slot }) : void move(item, slot))} />}

    {data.courseSource && <div className="cal-source">
      <SourceLine source={data.courseSource.label} updatedLabel={data.courseSource.lastImport ? beijingTime(data.courseSource.lastImport.confirmedAt) : undefined}
        extra={data.courseSource.lastImport ? <span className="ui-source-pop-row"><span>文件</span><strong>{data.courseSource.lastImport.fileName}</strong></span> : undefined} />
    </div>}

    <Presence>{target && <EventSheet key={target.kind === 'edit' ? target.item.key : 'new'} target={target} data={data} onClose={() => setTarget(null)}
      onDeleted={u => setToast({ text: `已删除「${u.title}」`, undo: u })} onError={text => setToast({ text })} />}</Presence>
    <Presence>{moveAsk && <Sheet title="修改重复日程" onClose={() => setMoveAsk(null)}>
      <ScopeChoice verb="修改" onPick={s => void move(moveAsk.item, moveAsk.slot, s)} onCancel={() => setMoveAsk(null)} />
    </Sheet>}</Presence>
    <Presence>{categoriesOpen && <CategorySheet onClose={() => setCategoriesOpen(false)} />}</Presence>

    {toast && <div className="toast-container cal-toast" role="status" aria-live="polite">
      <div className="toast"><span>{toast.text}</span>
        {toast.undo && <button type="button" className="cal-toast-action" onClick={() => void undo(toast.undo!)}>撤销</button>}</div>
    </div>}
  </Page>;
}

/** Phone/desktop day view: the week around the selected day; swipe sideways to change week. */
function WeekStrip({ data, selected, onPick, onSwipe }: {
  data: CalendarData; selected: string; onPick: (d: string) => void; onSwipe: (dir: -1 | 1) => void;
}) {
  const start = useRef<{ x: number; y: number } | null>(null);
  const down = (e: ReactPointerEvent) => { start.current = { x: e.clientX, y: e.clientY }; };
  const up = (e: ReactPointerEvent) => {
    const s = start.current;
    start.current = null;
    if (!s) return;
    const dx = e.clientX - s.x;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(e.clientY - s.y) * 1.5) onSwipe(dx < 0 ? 1 : -1);
  };
  return <div className="cal-strip" onPointerDown={down} onPointerUp={up} onPointerCancel={() => { start.current = null; }}>
    {data.days.map(d => {
      const plans = data.items.filter(i => i.date <= d.date && i.endDate >= d.date);
      return <button key={d.date} type="button" aria-pressed={d.date === selected} aria-label={d.dateLabel + (d.isToday ? ' · 今天' : '')}
        className={`cal-strip-day${d.isToday ? ' is-today' : ''}${d.date === selected ? ' is-selected' : ''}`} onClick={() => onPick(d.date)}>
        <span className="cal-day-weekday">{d.weekdayLabel.replace('周', '')}</span>
        <span className="cal-day-num tabular">{d.day}</span>
        <span className="cal-strip-dots" aria-hidden="true">{plans.slice(0, 3).map(i => <span key={i.key} className={`cal-dot ${toneClass(i.color)}`} />)}</span>
      </button>;
    })}
  </div>;
}

/** Phone month view: the selected day's plans as a list. */
function DayAgenda({ day, items, onOpen, onCreate, onOpenDay }: {
  day: string; items: CalendarItem[]; onOpen: (i: CalendarItem) => void; onCreate: () => void; onOpenDay: () => void;
}) {
  return <section className="cal-agenda" aria-label={day}>
    <div className="cal-agenda-head">
      <h2 className="ui-section-title">{day}</h2>
      <button type="button" className="link-muted" onClick={onOpenDay}>看这一天<ChevronRight size={14} aria-hidden="true" /></button>
    </div>
    {items.length === 0
      ? <button type="button" className="cal-agenda-empty" onClick={onCreate}>这一天还没有安排 · 新建</button>
      : <ul className="cal-agenda-list">{items.map(i => <li key={i.key}>
        <button type="button" className={`cal-agenda-row ${toneClass(i.color)}${i.muted ? ' is-muted' : ''}${i.urgent ? ' is-urgent' : ''}`} onClick={() => onOpen(i)}>
          <span className="cal-agenda-time tabular">{i.allDay ? '全天' : i.startMin != null ? hhmm(i.startMin) : ''}</span>
          <span className="cal-agenda-text">
            <span className="cal-agenda-title"><span className="cal-dot" aria-hidden="true" />{i.title}{i.recurring && <Repeat size={12} aria-hidden="true" className="cal-block-icon" />}</span>
            <span className="cal-agenda-sub">{[i.timeLabel, i.subtitle].filter(Boolean).join(' · ')}</span>
          </span>
          <ChevronRight size={16} aria-hidden="true" className="cal-agenda-chevron" />
        </button>
      </li>)}</ul>}
  </section>;
}
