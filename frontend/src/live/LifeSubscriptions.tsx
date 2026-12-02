import { BusinessPreview } from './BusinessPreview';
import type { ProposalItem } from './assistantChatState';
import { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Link2 } from 'lucide-react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ApiError, useResource, write, type Get } from './api';
import { ActionLink, ErrorText, Field, Heading, Result, useCreate, useSubmit } from './LifeUI';
import { calendsUrl, type CalendsStatus } from './CalendsConnection';
import { Badge, Button, DatePicker, EmptyState, IconButton, InlineAlert, Segmented, Select, SourceLine, type PickerPreset } from '../components/ui';
import { addMonths } from '../utils/dateLabel';
import { useServerNow } from './clock';

const RENEWAL_PRESETS: PickerPreset[] = [
  { label: '下个月今天', value: ({ today }) => addMonths(today, 1) },
  { label: '一年后', value: ({ today }) => addMonths(today, 12) },
];
import {
  Amount, BubblePack, CalendarMonth, ChipFilter, CumulativeChart, MonthBars, RenewalTimeline, SubIcon, type TimelineEntry,
} from '../components/viz/charts';
import { subscriptionBrand } from '../components/viz/brands';
import { centsLabel, colorSlots, dayDiff, monthEnd, niceTicks, shiftDate, shiftMonth, untilLabel } from '../components/viz/geometry';

const subs = '/v1/subscriptions';
type Sub = Get<'/v1/subscriptions/{id}'>;
type SubList = Get<typeof subs>;
type Charges = Get<'/v1/subscriptions/charges'>;
type View = 'cards' | 'list' | 'calendar';

const VIEW_KEY = 'stonehouse.ui.subscriptions.view';
const readView = (): View => {
  try { const v = localStorage.getItem(VIEW_KEY); return v === 'list' || v === 'calendar' ? v : 'cards'; } catch { return 'cards'; }
};
const charges = (from: string, to: string) => `${subs}/charges?from=${from}&to=${to}`;
const compact = (label: string) => label.replace(/\.00(?=\D*$)/, '');
const monthName = (month: string) => `${Number(month.slice(5))} 月`;
const dayName = (date: string) => `${Number(date.slice(5, 7))} 月 ${Number(date.slice(8))} 日`;

interface Visuals { slot: (name: string) => number; brand: (name: string) => string | null }

/** Palette slot and recognised brand per subscription name, shared by every subscription view. */
function useVisuals(list: SubList | null): Visuals {
  return useMemo(() => {
    const slots = colorSlots((list?.items ?? []).map(s => s.name));
    const brands = new Map<string, string | null>();
    return {
      slot: name => slots.get(name) ?? 0,
      brand: name => {
        if (!brands.has(name)) brands.set(name, subscriptionBrand(name));
        return brands.get(name)!;
      },
    };
  }, [list]);
}

function SubForm({ existing, onDone }: { existing?: Sub; onDone: (s: Sub) => void }) {
  const [base] = useState(existing);
  const [name, setName] = useState(base?.name ?? '');
  const [price, setPrice] = useState(base ? (base.amountCents / 100).toFixed(2) : '');
  const [cycle, setCycle] = useState(base?.cycle ?? 'monthly');
  const [date, setDate] = useState(base?.nextRenewalDate ?? '');
  const [category, setCategory] = useState(base?.category ?? '');
  const create = useCreate();
  const submit = useSubmit();
  const today = useServerNow()?.slice(0, 10);
  return <form className="viz-card records-subform" onSubmit={e => { e.preventDefault(); void submit.run(async () => {
    if (!date) throw new Error('选一个下次续费日期');
    const body = { name, amountCents: Math.round(Number(price) * 100), cycle, nextRenewalDate: date, category, note: base?.note ?? '', active: base?.active ?? true };
    onDone(base ? await write<Sub>('PUT', subs + '/' + base.id, body, { version: base.version }) : await create<Sub>(subs, body));
  }); }}><h2 className="viz-card-title">{base ? '编辑订阅记录' : '添加订阅'}</h2>
    <div className="records-grid">
      <Field title="订阅名称"><input className="input" required value={name} maxLength={60} onChange={e => setName(e.target.value)} /></Field>
      <Field title="分类"><input className="input" value={category} maxLength={30} placeholder="例如影音会员" onChange={e => setCategory(e.target.value)} /></Field>
      <Field title="金额（元）"><input className="input" type="number" required min=".01" step=".01" max="100000" value={price} onChange={e => setPrice(e.target.value)} /></Field>
      <Field title="周期"><Select<Sub['cycle']> ariaLabel="周期" value={cycle} onChange={setCycle}
        options={[{ value: 'monthly', label: '每月' }, { value: 'yearly', label: '每年' }]} /></Field>
      <Field title="下次续费日期"><DatePicker value={date} today={today} presets={RENEWAL_PRESETS} onChange={setDate} /></Field>
    </div>
    <ErrorText text={submit.error} /><button className="btn btn-primary" disabled={submit.busy}>保存订阅记录</button></form>;
}

function Statement({ list, month, v }: { list: SubList; month: Charges; v: Visuals }) {
  const navigate = useNavigate();
  const active = list.items.filter(s => s.active);
  const todayIndex = month.days.findIndex(d => d.date === month.today);
  const { delta, total: previousTotal } = month.previousPeriod;
  const up = delta.cents > 0;
  const down = delta.cents < 0;
  const items = active.map(s => ({
    key: s.id, name: s.name, value: s.monthlyEquivalentCents, slot: v.slot(s.name), brand: v.brand(s.name),
    amountLabel: compact(s.monthlyEquivalentLabel), monthlyLabel: s.monthlyEquivalentLabel, share: s.monthlyShare,
    aria: `${s.name}，每月约 ${s.monthlyEquivalentLabel}，${s.priceLabel}`,
  }));
  return <section className="viz-card viz-hero" aria-labelledby="sub-stmt-title">
    <div className="viz-hero-main">
      <p className="viz-kicker" id="sub-stmt-title">{monthName(month.from.slice(0, 7))}订阅支出</p>
      <Amount className="viz-big" label={month.total.label} cents={month.total.cents} />
      <p className="viz-compare">
        <span className={'viz-delta' + (up ? ' is-up' : down ? ' is-down' : '')} role="img" aria-label={up ? '比上月多' : down ? '比上月少' : '与上月持平'}>{up ? '↑' : down ? '↓' : '＝'}</span>
        <span>上月 {previousTotal.label}</span>
      </p>
      <CumulativeChart step values={month.days.map(d => d.cumulativeCents)} todayIndex={todayIndex < 0 ? undefined : todayIndex}
        startLabel={dayName(month.from)} endLabel={dayName(month.to)} label={`本月订阅累计，到月底共 ${month.total.label}`} height={92} />
      <dl className="viz-metrics">
        <div><dt>本月待扣</dt><dd>{month.upcoming.label}</dd></div>
        <div><dt>本月笔数</dt><dd>{month.total.count}</dd></div>
        <div><dt>每月折合</dt><dd>{list.monthlyTotalLabel.replace(' / 月', '')}</dd></div>
        <div><dt>进行中</dt><dd>{active.length}</dd></div>
      </dl>
      <Link className="viz-jump" to="/finance" aria-label="财务概览：和账本放在一起看本月收支">
        <span className="viz-jump-text">和账本放在一起看本月收支</span>
        <span className="viz-jump-cta">财务概览<ChevronRight size={15} aria-hidden="true" /></span>
      </Link>
    </div>
    <BubblePack items={items} label="每个订阅每月花费的占比" idle="圆越大，每月花得越多"
      caption={i => <><b>{i.name}</b> 每月约 {i.monthlyLabel}{i.share !== null && ` · 占 ${Math.round(i.share * 100)}%`}</>}
      onOpen={i => navigate(subs.replace('/v1', '') + '/' + i.key)} />
  </section>;
}

function Timeline({ today, v }: { today: string; v: Visuals }) {
  const navigate = useNavigate();
  const from = shiftDate(today, -60);
  const to = shiftDate(today, 300);
  const range = useResource<Charges>(charges(from, to));
  const past = useResource<Charges>(charges(shiftDate(today, -29), today));
  const [active, setActive] = useState<TimelineEntry | null>(null);
  const entries: TimelineEntry[] = (range.data?.items ?? []).map(c => ({
    key: `${c.subscriptionId}-${c.date}`, date: c.date, dateLabel: c.dateLabel, name: c.name, slot: v.slot(c.name), brand: v.brand(c.name),
    amountLabel: c.amountLabel, past: c.status === 'past', href: c.href,
  }));
  return <section className="viz-card" aria-labelledby="sub-tl-title">
    <div className="viz-card-head">
      <h2 className="viz-card-title" id="sub-tl-title">续费时间线</h2>
      <span className="viz-card-meta" aria-live="polite">{active ? `${active.dateLabel} · ${active.name} · ${active.amountLabel}${active.past ? '（按周期推算）' : ''}` : past.data ? `过去 30 天 ${past.data.total.label}` : ''}</span>
    </div>
    <Result resource={range}>{() => <RenewalTimeline entries={entries} from={from} to={to} today={today} label="续费时间线，可左右滚动"
      onActive={setActive} onOpen={e => navigate(e.href)} />}</Result>
  </section>;
}

function SubCard({ item, v }: { item: SubList['items'][number]; v: Visuals }) {
  const soon = item.active && item.daysUntilRenewal <= 3;
  const slot = v.slot(item.name), brand = v.brand(item.name);
  return <Link className={'viz-subcard' + (item.active ? '' : ' viz-inactive')} data-c={slot} data-brand={brand ?? undefined} to={item.href}>
    <div className="viz-subcard-head"><SubIcon name={item.name} slot={slot} brand={brand} size="lg" />
      <div className="viz-subcard-name"><strong>{item.name}</strong>{item.category && <span className="viz-tag" data-c={slot} data-brand={brand ?? undefined}>{item.category}</span>}</div>
      {item.sourceLabel && item.source !== 'manual' && <span className="records-source-icon" role="img" aria-label={'来源：' + item.sourceLabel} title={item.sourceLabel}><Link2 size={13} aria-hidden="true" /></span>}
    </div>
    <div><Amount className="viz-subcard-price" label={item.priceLabel} />
      {item.cycle === 'yearly' && <small className="viz-card-sub"> 每月约 {item.monthlyEquivalentLabel}</small>}</div>
    <div className="viz-subcard-foot"><span>{item.active ? `下次续费 ${item.nextRenewalLabel}` : '已停用'}</span>
      {item.active && <span className={'viz-until' + (soon ? ' is-soon' : '')}>{untilLabel(item.daysUntilRenewal)}</span>}</div>
  </Link>;
}

function SubRow({ item, v }: { item: SubList['items'][number]; v: Visuals }) {
  return <Link className={'viz-subrow' + (item.active ? '' : ' viz-inactive')} to={item.href}>
    <SubIcon name={item.name} slot={v.slot(item.name)} brand={v.brand(item.name)} />
    <span><strong>{item.name}</strong><span className="viz-meta">下次续费 {item.nextRenewalLabel} · {item.reminder.label}{item.category ? ` · ${item.category}` : ''}{item.originalPriceLabel ? ` · ${item.originalPriceLabel}` : ''}</span></span>
    <span className={'viz-until' + (item.active && item.daysUntilRenewal <= 3 ? ' is-soon' : '')}>{item.active ? untilLabel(item.daysUntilRenewal) : '已停用'}</span>
    <b>{item.priceLabel}</b>
  </Link>;
}

function SubscriptionCalendar({ today, v }: { today: string; v: Visuals }) {
  const [month, setMonth] = useState(today.slice(0, 7));
  const one = useResource<Charges>(charges(`${month}-01`, monthEnd(month)));
  const six = useResource<Charges>(charges(`${shiftMonth(month, -4)}-01`, monthEnd(shiftMonth(month, 1))));
  const byDay = useMemo(() => {
    const map = new Map<string, Charges['items']>();
    for (const c of one.data?.items ?? []) map.set(c.date, [...(map.get(c.date) ?? []), c]);
    return map;
  }, [one.data]);
  const dayLabels = new Map((one.data?.days ?? []).map(d => [d.date, d.label]));
  const bars = six.data?.months ?? [];
  const max = Math.max(1, ...bars.map(b => b.cents));
  return <div className="viz-grid-2 viz-calendar-view">
    <section className="viz-card" aria-labelledby="sub-cal-title">
      <div className="viz-card-head"><h2 className="viz-card-title" id="sub-cal-title">{month.slice(0, 4)} 年 {monthName(month)}</h2>
        <div className="viz-toolbar">
          <IconButton icon={ChevronLeft} label="上个月" onClick={() => setMonth(shiftMonth(month, -1))} />
          <button type="button" className="btn btn-sm" onClick={() => setMonth(today.slice(0, 7))}>本月</button>
          <IconButton icon={ChevronRight} label="下个月" onClick={() => setMonth(shiftMonth(month, 1))} />
        </div></div>
      <Result resource={one}>{() => <CalendarMonth month={month} today={today} label={`${monthName(month)}续费月历`} day={d => {
        const list = byDay.get(d) ?? [];
        return list.length ? <>
          <span className="viz-cal-amt">{compact(dayLabels.get(d) ?? '')}</span>
          <span className="viz-cal-icons">{list.slice(0, 3).map(c => <Link key={c.subscriptionId} to={c.href} aria-label={`${c.dateLabel} ${c.name} ${c.amountLabel}`}><SubIcon name={c.name} slot={v.slot(c.name)} brand={v.brand(c.name)} size="sm" /></Link>)}
            {list.length > 3 && <span className="viz-cal-more">+{list.length - 3}</span>}</span>
        </> : null;
      }} />}</Result>
    </section>
    <section className="viz-card" aria-labelledby="sub-cal-side">
      <p className="viz-kicker" id="sub-cal-side">{monthName(month)}订阅支出</p>
      {one.data && <><Amount className="viz-big" label={one.data.total.label} cents={one.data.total.cents} />
        <p className="viz-compare"><span>待扣 {one.data.upcoming.label}</span><span>· {one.data.total.count} 笔</span></p></>}
      {bars.length > 0 && <MonthBars height={140} label="近几个月订阅支出" selected={month}
        data={bars.map(b => ({ key: b.month, label: b.monthLabel, short: b.monthLabel.replace(' ', ''), value: b.cents, valueLabel: b.label, future: b.cents > 0 && b.upcomingCents === b.cents }))}
        ticks={niceTicks(max, 2).map(v => ({ value: v, label: compact(centsLabel(v)) }))} onSelect={setMonth} />}
      <h3 className="viz-card-title viz-cal-list-title">本月全部续费</h3>
      <div className="viz-sublist">{(one.data?.items ?? []).map(c => <Link key={`${c.subscriptionId}-${c.date}`} className="viz-subrow" to={c.href}>
        <SubIcon name={c.name} slot={v.slot(c.name)} brand={v.brand(c.name)} size="sm" />
        <span><strong>{c.name}</strong><span className="viz-meta">{c.dateLabel}{c.status === 'past' ? ' · 按周期推算' : ''}</span></span>
        <span />
        <b>{c.amountLabel}</b>
      </Link>)}{one.data && !one.data.items.length && <p className="viz-card-sub">这个月没有续费。</p>}</div>
    </section>
  </div>;
}

export function SubscriptionsPage() {
  const list = useResource<SubList>(subs);
  const month = useResource<Charges>(subs + '/charges');
  // Same status read the page made before the Calends card moved to /connections; only exceptions surface here.
  const calends = useResource<CalendsStatus>(calendsUrl);
  const v = useVisuals(list.data);
  const [adding, setAdding] = useState(false);
  const [view, setViewState] = useState<View>(readView);
  const [cat, setCat] = useState('');
  const setView = (v: View) => { setViewState(v); try { localStorage.setItem(VIEW_KEY, v); } catch { /* private mode */ } };
  const calendsIssue = calends.data?.connected && calends.data.status !== 'ok'
    ? (calends.data.status === 'needs_reauth' ? '订阅日历需要重新连接' : '订阅日历暂未更新') : '';
  const today = month.data?.today;
  const items = list.data?.items ?? [];
  const cats = [...new Set(items.map(s => s.category).filter(Boolean))];
  const shown = items.filter(s => !cat || s.category === cat);
  const addButton = <button className="btn btn-primary" aria-expanded={adding} onClick={() => setAdding(!adding)}>{adding ? '取消添加' : '添加订阅'}</button>;
  return <div className="records records-viz"><Heading title="订阅" />
    {calendsIssue && <p className="records-issue"><span className="records-issue-dot" aria-hidden="true" />{calendsIssue} <Link className="link-muted" to="/connections?focus=calends">去处理</Link></p>}
    <div className="viz-stack">
      <Result resource={list}>{l => l.items.length === 0
        ? <EmptyState title="还没有订阅" description="记下按月或按年付费的服务，续费前会提醒你。" action={addButton} />
        : month.data ? <Statement list={l} month={month.data} v={v} /> : null}</Result>
      {today && items.length > 0 && <Timeline today={today} v={v} />}
      {/* View switch and add sit right above the list they change, so the effect shows without scrolling. */}
      {items.length > 0 && <div className="viz-section-bar">
        <h2 className="viz-card-title">全部订阅</h2>
        <div className="viz-toolbar">
          <Segmented<View> label="订阅视图" size="sm" value={view} onChange={setView}
            options={[{ value: 'cards', label: '卡片' }, { value: 'list', label: '列表' }, { value: 'calendar', label: '月历' }]} />
          {addButton}
        </div>
      </div>}
      {adding && <SubForm onDone={() => setAdding(false)} />}
      {items.length > 0 && view !== 'calendar' && <section className="viz-card" aria-label="全部订阅">
        {cats.length > 1 && <div className="viz-card-head"><ChipFilter label="按分类筛选" value={cat} onChange={setCat}
          options={[{ value: '', label: '全部', detail: String(items.length) }, ...cats.map(c => ({ value: c, label: c, detail: String(items.filter(s => s.category === c).length) }))]} /></div>}
        {view === 'cards'
          ? <div className="viz-subgrid">{shown.map(s => <SubCard key={'reminder-' + s.id} item={s} v={v} />)}</div>
          : <div className="viz-sublist">{shown.map(s => <SubRow key={'reminder-' + s.id} item={s} v={v} />)}</div>}
      </section>}
      {today && items.length > 0 && view === 'calendar' && <SubscriptionCalendar today={today} v={v} />}
    </div></div>;
}

function CorrectionForm({ sub }: { sub: Sub }) {
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState('');
  const [preview, setPreview] = useState<ProposalItem | null>(null);
  const [patch, setPatch] = useState<Record<string, string | number | null>>({});
  const submit = useSubmit();
  const generate = (value: typeof patch) => write<ProposalItem>('POST', subs + '/' + sub.id + '/correction-preview', value, { refresh: false });
  function request(value: typeof patch) {
    void submit.run(async () => { setPatch(value); setPreview(await generate(value)); });
  }
  return <section className="viz-card"><h2 className="viz-card-title">更正续费信息</h2>
    {preview ? <BusinessPreview key={preview.id} item={preview} refresh={() => generate(patch)} onDone={() => setPreview(null)} /> :
      <form onSubmit={e => { e.preventDefault(); request({ ...(amount ? { amountCents: Math.round(Number(amount) * 100) } : {}),
        ...(date ? { nextRenewalDate: date } : {}) }); }}>
        <Field title="更正金额（元）"><input className="input" type="number" min=".01" max="100000" step=".01" value={amount}
          placeholder={(sub.amountCents / 100).toFixed(2)} onChange={e => setAmount(e.target.value)} /></Field>
        <Field title="更正下次续费日期"><DatePicker value={date} today={sub.today} onChange={setDate} /></Field>
        <Button disabled={submit.busy || (!amount && !date)} type="submit">预览更正</Button>
        {sub.corrections?.amountOverridden && <Button disabled={submit.busy} type="button" onClick={() => request({ amountCents: null })}>金额恢复跟随来源</Button>}
        {sub.corrections?.dateOverridden && <Button disabled={submit.busy} type="button" onClick={() => request({ nextRenewalDate: null })}>日期恢复跟随来源</Button>}
      </form>}
    <ErrorText text={submit.error} /></section>;
}

function ReminderForm({ item }: { item: Sub }) {
  const [base, setBase] = useState(item.reminder);
  const [offset, setOffset] = useState(String(item.reminder.offsetDays ?? ''));
  const [conflict, setConflict] = useState<Sub['reminder'] | null>(null);
  const [hint, setHint] = useState('');
  const submit = useSubmit();
  return <form className="viz-card" onSubmit={e => { e.preventDefault(); void submit.run(async () => {
    try {
      const v = await write<Sub>('PUT', subs + '/' + item.id + '/reminder', { offsetDays: offset === '' ? null : Number(offset) }, { version: base.version });
      setBase(v.reminder); setHint('已保存 · ' + v.reminder.label);
    } catch (e) {
      if (e instanceof ApiError && e.status === 412 && e.details && typeof e.details === 'object' && 'current' in e.details) {
        setConflict((e.details.current as Sub).reminder);
      } else throw e;
    }
  }); }}><h2 className="viz-card-title">续费提醒</h2><Field title="提前提醒的天数（0 为当天，留空关闭）"><input className="input" type="number" min="0" max="60" step="1" value={offset} onChange={e => { setOffset(e.target.value); setHint(''); }} /></Field>
    {conflict && <InlineAlert tone="warn" action={<button type="button" className="btn btn-sm" onClick={() => { setBase(conflict); setConflict(null); }}>保留输入，继续编辑</button>}>另一端已改为「{conflict.label}」。</InlineAlert>}
    <ErrorText text={submit.error} /><button className="btn btn-primary" disabled={submit.busy || !!conflict}>保存提醒</button> <span role="status">{hint}</span></form>;
}

/** Past and future renewals of one subscription on a half-year-each-way axis. */
function Schedule({ sub, today }: { sub: Sub; today: string }) {
  const from = shiftDate(today, -182), to = shiftDate(today, 182);
  const range = useResource<Charges>(charges(from, to));
  const mine = (range.data?.items ?? []).filter(c => c.subscriptionId === sub.id);
  const span = dayDiff(from, to);
  const x = (d: string) => (dayDiff(from, d) / span) * 1000;
  const past = mine.filter(c => c.status === 'past').length;
  return <div className="viz-share">
    <div className="viz-card-head"><h3 className="viz-card-title">前后半年的续费</h3><span className="viz-card-meta">过去 {past} 次 · 之后 {mine.length - past} 次</span></div>
    <svg className="viz-sched" viewBox="0 0 1000 64" preserveAspectRatio="none" role="img" aria-label={mine.map(c => c.dateLabel).join('、') || '前后半年没有续费'}>
      <line className="viz-sched-axis" x1="0" x2="1000" y1="40" y2="40" />
      <line className="viz-sched-today" x1={x(today)} x2={x(today)} y1="12" y2="52" />
      {mine.map(c => <rect key={c.date} className={'viz-sched-dot' + (c.status === 'past' ? ' is-past' : '')} x={x(c.date) - 4} y="26" width="8" height="28" rx="3"><title>{`${c.dateLabel} ${c.amountLabel}`}</title></rect>)}
    </svg>
    <div className="viz-sched-labels"><span>{dayName(from)}</span><span>今天</span><span>{dayName(to)}</span></div>
  </div>;
}

export function RenewalPage() {
  const { subId } = useParams();
  const result = useResource<Sub>(subs + '/' + encodeURIComponent(subId ?? ''));
  const list = useResource<SubList>(subs);
  const v = useVisuals(list.data);
  const [editing, setEditing] = useState(false);
  return <Result resource={result}>{s => {
    const slot = v.slot(s.name), brand = v.brand(s.name);
    const share = s.monthlyShare;
    return <div className="records records-viz narrow"><Heading title={s.name}><ActionLink to="/subscriptions">返回订阅</ActionLink></Heading>
      <div className="viz-stack">
        <section className="viz-card viz-subdetail" data-c={slot} data-brand={brand ?? undefined}>
          <div className="viz-subcard-head"><SubIcon name={s.name} slot={slot} brand={brand} size="xl" />
            <div><Amount className="viz-big" label={s.priceLabel} cents={s.amountCents} />
              <div className="viz-toolbar"><Badge>{s.cycleLabel}</Badge>{s.category && <span className="viz-tag" data-c={slot} data-brand={brand ?? undefined}>{s.category}</span>}{!s.active && <Badge>已停用</Badge>}</div></div></div>
          {s.originalPriceLabel && <p className="viz-card-sub">{s.originalPriceLabel}</p>}
          <dl className="viz-metrics">
            <div><dt>下次续费</dt><dd>{s.nextRenewalLabel}</dd></div>
            <div><dt>距离续费</dt><dd>{untilLabel(s.daysUntilRenewal)}</dd></div>
            <div><dt>每月约</dt><dd>{s.monthlyEquivalentLabel}</dd></div>
            <div><dt>提醒</dt><dd>{s.reminder.label}</dd></div>
          </dl>
          {share !== null && list.data && <div className="viz-share">
            <div className="viz-card-head"><h3 className="viz-card-title">占每月订阅</h3><span className="viz-card-meta">{Math.round(share * 100)}% · 共 {list.data.monthlyTotalLabel}</span></div>
            <svg className="viz-share-bar" viewBox="0 0 100 10" preserveAspectRatio="none" role="img" aria-label={`占每月订阅 ${Math.round(share * 100)}%`}>
              <rect className="viz-share-rest" x="0" y="0" width="100" height="10" rx="5" />
              <rect className="viz-share-this" x="0" y="0" width={Math.max(2, share * 100)} height="10" rx="5" />
            </svg></div>}
          <Schedule sub={s} today={s.today} />
          {s.note && <p>{s.note}</p>}
          {s.syncedAt && <SourceLine source={s.sourceLabel} updatedAt={s.syncedAt} updatedLabel={s.syncedAt.replace('T', ' ').slice(0, 16)} openHref={s.externalUrl} openLabel="在原应用中编辑" />}
          {s.editable
            ? <div><button className="btn" onClick={() => setEditing(!editing)}>{editing ? '取消编辑' : '编辑订阅记录'}</button></div>
            : s.externalUrl && <div><a className="btn" href={s.externalUrl} target="_blank" rel="noreferrer">在原应用中编辑</a></div>}
        </section>
        {editing && s.editable && <SubForm key={s.id} existing={s} onDone={() => setEditing(false)} />}
        <CorrectionForm key={'correction-' + s.id} sub={s} />
        <ReminderForm key={'reminder-' + s.id} item={s} />
      </div></div>;
  }}</Result>;
}
