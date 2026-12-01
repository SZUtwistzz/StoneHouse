import { AskHouseBot } from '../components/assistant';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { FileUp, Receipt, X } from 'lucide-react';
import { Link, useLocation, useMatch, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useResource, write, type Get } from './api';
import { ActionLink, Heading, Result } from './LifeUI';
import { Button, EmptyState, IconButton, PeriodPicker, Presence, Segmented, Sheet, periodContaining, type PeriodKind, type PeriodValue } from '../components/ui';
import { useBillImport, type LedgerView } from './BillImport';
import { QuickEntrySheet } from './QuickEntry';
import { Amount, BubblePack, ChipFilter, MonthBars, StreamChart, SubIcon, type BarDatum, type PackItem } from '../components/viz/charts';
import { categorySlot, centsLabel, colorSlots, niceTicks, shiftDate, untilLabel } from '../components/viz/geometry';

export { SubscriptionsPage, RenewalPage } from './LifeSubscriptions';

const ledger = '/v1/ledger/transactions';
const subs = '/v1/subscriptions';
type Tx = Get<'/v1/ledger/transactions/{id}'>;
type Summary = Get<'/v1/ledger/summary'>;
type Trend = Get<'/v1/ledger/trend'>;
type Charges = Get<'/v1/subscriptions/charges'>;
type Reclassify = Get<'/v1/ledger/reclassify'>;
const query = (params: URLSearchParams) => params.size ? '?' + params.toString() : '';

const compact = (label: string) => label.replace(/\.00(?=\D*$)/, '');
const dayName = (date: string) => `${Number(date.slice(5, 7))} 月 ${Number(date.slice(8))} 日`;
const shortMonth = (month: string) => (month.slice(5) === '01' ? `${month.slice(2, 4)}年1月` : `${Number(month.slice(5))}月`);
const unsigned = (label: string) => compact(label.replace(/^[+−-]/, ''));

const KIND_KEY = 'stonehouse.ui.ledger.period';
const DISMISS_KEY = 'stonehouse.ui.ledger.reclassifyDismissed';
const PAGE = 400;
const storage = {
  get(key: string) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key: string, value: string) { try { localStorage.setItem(key, value); } catch { /* private mode: only a convenience */ } },
};
const isKind = (v: string | null): v is PeriodKind => v === 'month' || v === 'quarter' || v === 'year';

/** The period in the URL; with none, the owner's last 月/季/年 choice for the current period. */
function usePeriodParams() {
  const [params, setParams] = useSearchParams();
  const period = params.get('period');
  const anchor = params.get('anchor');
  const month = params.get('month');
  const stored = useMemo(() => storage.get(KIND_KEY), []);
  const filters = new URLSearchParams();
  if (isKind(period)) { filters.set('period', period); if (anchor) filters.set('anchor', anchor); }
  else if (month) filters.set('month', month);
  else if (isKind(stored) && stored !== 'month') filters.set('period', stored);
  const setPeriod = (v: PeriodValue | LedgerView, extra?: (next: URLSearchParams) => void) => {
    const next = new URLSearchParams(params);
    next.delete('month');
    const kind = 'kind' in v ? v.kind : v.period;
    next.set('period', kind);
    next.set('anchor', 'key' in v ? v.key : v.anchor);
    extra?.(next);
    storage.set(KIND_KEY, kind);
    setParams(next, { replace: true });
  };
  return { params, setParams, periodQuery: query(filters), filters, setPeriod };
}

/** 「比 10 月同期（1–25 日）少花 ¥812 · 日均 ¥198」: one sentence, compared at the same point of the previous period. */
function ComparisonLine({ s }: { s: Summary }) {
  const c = s.comparison;
  const name = c.previous.shortLabel + (c.toDate ? '同期' : '');
  const span = c.toDate && c.spanLabel ? `（${c.spanLabel}）` : '';
  const d = c.delta.cents;
  const avg = s.average.count > 0 && s.expense.cents > 0 ? <> · {s.average.per}均 {compact(s.average.label)}</> : null;
  if (c.previousSamePoint.cents === 0) return <p className="viz-statement-line">{name}{span}没有支出记录{avg}</p>;
  if (d === 0) return <p className="viz-statement-line">和 {name}{span}花得一样多{avg}</p>;
  return <p className="viz-statement-line">比 {name}{span}
    <span className={'viz-delta ' + (d > 0 ? 'is-up' : 'is-down')}>{d > 0 ? '多花' : '少花'} {unsigned(c.delta.label)}</span>{avg}</p>;
}

/** Spending per day (month), per week (quarter) or per month (year), with the period average as a dashed line. */
function PeriodBars({ s, height, onBar }: { s: Summary; height: number; onBar?: (bucket: Summary['buckets'][number]) => void }) {
  const unit = s.bucketUnit;
  const data: BarDatum[] = s.buckets.map(b => ({ key: b.key, label: b.label, short: b.short, value: b.expenseCents, valueLabel: b.expenseLabel, future: b.future }));
  const max = Math.max(1, ...data.map(d => d.value), s.average.cents);
  const last = data.length - 1;
  const xLabel = (d: BarDatum, i: number) => unit === 'day' ? (i === 0 || i === last || (i + 1) % 5 === 0 ? d.short : '')
    : unit === 'week' ? (i % 2 === 0 ? d.short : '') : d.short;
  const per = s.average.per;
  return <>
    <MonthBars height={height} label={`${s.period.label}每${per}支出，${per}均 ${s.average.label}`} data={data}
      currentKey={s.buckets.find(b => b.current)?.key} average={s.average.cents || undefined} xLabel={xLabel}
      onSelect={onBar ? key => onBar(s.buckets.find(b => b.key === key)!) : undefined}
      ticks={niceTicks(max, 2).map(v => ({ value: v, label: compact(centsLabel(v)) }))} />
    <div className="viz-legend" aria-hidden="true"><span><i className="is-bar" />每{per}支出</span>{s.average.cents > 0 && <span><i className="is-avg" />{per}均</span>}</div>
  </>;
}

function PeriodStatement({ s, compact: small = false, onBar, children }: { s: Summary; compact?: boolean; onBar?: (bucket: Summary['buckets'][number]) => void; children?: ReactNode }) {
  return <div className="viz-statement">
    <p className="viz-kicker">{s.period.label}支出</p>
    <Amount className="viz-big" label={s.expense.label} cents={s.expense.cents} />
    <ComparisonLine s={s} />
    <PeriodBars s={s} height={small ? 120 : 160} onBar={onBar} />
    {children}
  </div>;
}

/** One quiet line when the current rules would file some past rows better; the owner reviews before anything changes. */
function ReclassifyHint() {
  const plan = useResource<Reclassify>('/v1/ledger/reclassify');
  const [open, setOpen] = useState(false);
  const [dismissed, setDismissed] = useState(() => storage.get(DISMISS_KEY));
  const [skip, setSkip] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const p = plan.data;
  if (!p || !p.count || dismissed === p.token) return null;
  const chosen = p.groups.filter(g => !skip.has(g.key)).reduce((n, g) => n + g.count, 0);
  async function apply() {
    setBusy(true); setError('');
    try {
      await write('POST', '/v1/ledger/reclassify', { token: p!.token, exclude: [...skip] });
      setOpen(false);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : '没有改成功，请重试');
      plan.reload();
    } finally { setBusy(false); }
  }
  return <>
    <div className="viz-hint" role="status">
      <span>有 {p.count} 笔账单可以归得更细</span>
      <button type="button" className="viz-link" onClick={() => setOpen(true)}>查看</button>
      <IconButton size="sm" icon={X} label="不再提示这批" tooltip={false} onClick={() => { storage.set(DISMISS_KEY, p.token); setDismissed(p.token); }} />
    </div>
    <Presence>{open && <Sheet title="重新归类" size="lg" onClose={() => setOpen(false)} footer={<>
      <Button variant="ghost" onClick={() => setOpen(false)}>先不改</Button>
      <Button variant="primary" busy={busy} disabled={!chosen} onClick={() => void apply()}>改 {chosen} 笔</Button>
    </>}>
      <p className="viz-card-sub">按新的分类，这些自动归类的账单会换到更合适的类别。你手动改过的不会动，金额也不会变。</p>
      <ul className="viz-reclass">{p.groups.map(g => <li key={g.key}>
        <label>
          <input type="checkbox" checked={!skip.has(g.key)} onChange={e => setSkip(prev => { const n = new Set(prev); if (e.target.checked) n.delete(g.key); else n.add(g.key); return n; })} />
          <span className="viz-reclass-name">{g.label}<span className="viz-meta">{g.count} 笔 · {compact(g.amountLabel)}</span></span>
          <span className="viz-reclass-move"><span>{g.from}</span><span aria-label="改为">→</span>
            <SubIcon name={g.to} slot={categorySlot(g.to)} size="sm" /><strong>{g.to}</strong></span>
        </label></li>)}</ul>
      {error && <p role="alert" className="records-error">{error}</p>}
    </Sheet>}</Presence>
  </>;
}

export function LedgerPage() {
  const { params, setParams, periodQuery, filters, setPeriod } = usePeriodParams();
  const navigate = useNavigate();
  const location = useLocation();
  const creating = useMatch('/ledger/new');
  const editing = useMatch('/ledger/:txId/edit');
  const category = params.get('category') ?? '';
  const listFilters = new URLSearchParams(filters);
  if (category) listFilters.set('category', category);
  const suffix = query(listFilters);
  const [pages, setPages] = useState(1);
  useEffect(() => setPages(1), [suffix]);
  const pageFilters = new URLSearchParams(listFilters);
  if (pages > 1) pageFilters.set('limit', String(PAGE * pages));
  const list = useResource<Get<typeof ledger>>(ledger + query(pageFilters));
  const summary = useResource<Summary>('/v1/ledger/summary' + periodQuery);
  const highlight = (location.state as { highlight?: string } | null)?.highlight;
  const setCategory = (value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set('category', value); else next.delete('category');
    setParams(next, { replace: true });
  };
  const bills = useBillImport({ card: true, onViewLedger: view => {
    bills.reset();
    if (view) setPeriod(view, next => next.delete('category')); else setParams(new URLSearchParams(), { replace: true });
    window.scrollTo?.({ top: 0 });
  } });
  const s = summary.data;
  const chipCats = (s?.categories ?? []).map(c => ({ value: c.category, label: c.category, detail: compact(c.label.slice(c.category.length + 1)), slot: categorySlot(c.category) }));
  if (category && !chipCats.some(c => c.value === category)) chipCats.push({ value: category, label: category, detail: '', slot: categorySlot(category) });

  const onBar = (b: Summary['buckets'][number]) => {
    if (s?.bucketUnit === 'month') { setPeriod({ kind: 'month', key: b.key }); return; }
    // Day or week: jump to the latest day of that span that has entries.
    const days = Array.from(document.querySelectorAll<HTMLElement>('section.viz-day[id^="day-"]')).filter(el => { const d = el.id.slice(4); return d >= b.from && d <= b.to; });
    days[0]?.scrollIntoView?.({ behavior: matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  };
  const closeSheet = () => navigate(editing ? `/ledger/${editing.params.txId}${suffix}` : '/ledger' + suffix);
  const afterSave = (tx: Tx, again: boolean) => {
    if (again) return;
    // Follow the row: the period that holds it (it may have moved), keeping the 月/季/年 choice.
    const target = periodContaining(s?.period.kind ?? 'month', tx.date);
    const next = new URLSearchParams();
    next.set('period', target.kind); next.set('anchor', target.key);
    if (editing) navigate(tx.href + '?' + next.toString());
    else navigate('/ledger?' + next.toString(), { state: { highlight: tx.id } });
  };

  const today = s?.asOf ?? '';
  return <div className="records records-viz"><Heading title="账本" detail="账单明细">
    {s && <PeriodPicker value={{ kind: s.period.kind, key: s.period.key }} today={today} onChange={v => setPeriod(v)} />}
    <ActionLink to={'/finance' + (s ? `?month=${s.month}` : '')}>财务概览</ActionLink>
    <Button icon={FileUp} onClick={bills.pick}>导入账单</Button>
    <ActionLink primary to={'/ledger/new' + suffix}>记一笔</ActionLink></Heading>
    <div className="viz-stack">
      {bills.view}
      <Result resource={summary}>{s => <section className="viz-card viz-ledger-top" aria-label={s.period.label + '概况'}>
        <PeriodStatement s={s} compact onBar={onBar}>
          <dl className="viz-metrics viz-metrics--row"><div><dt>收入</dt><dd>{s.income.label}</dd></div><div><dt>笔数</dt><dd>{s.transactionCount}</dd></div></dl>
        </PeriodStatement>
        <div className="viz-ledger-filters">
          {chipCats.length > 0 && <ChipFilter label="按分类筛选" value={category} onChange={setCategory} options={[{ value: '', label: '全部分类' }, ...chipCats]} />}
        </div>
      </section>}</Result>
      <ReclassifyHint />
      <Result resource={list}>{v => {
        const peak = Math.max(1, ...v.days.map(d => d.expenseCents));
        return <section aria-label="账单明细">{!v.days.length && <EmptyState title="这里是空的" description={v.period.label + '暂无符合条件的账单。'} />}
          {v.days.map(d => <section className="viz-day" id={'day-' + d.date} key={d.date}>
            <div className="viz-day-head"><h2>{d.dateLabel}</h2>
              <svg className="viz-daybar" viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true"><rect className="viz-daybar-track" width="100" height="6" rx="3" /><rect className="viz-daybar-fill" width={(d.expenseCents / peak) * 100} height="6" rx="3" /></svg>
              <small>支出 {d.expenseLabel}</small></div>
            {d.items.map(t => <Link className={'viz-tx' + (t.id === highlight ? ' is-new' : '')} key={t.id} to={t.href + suffix} aria-label={`${t.category} · ${t.title} ${t.amountYuanLabel} ${t.timeLabel}`}>
              <SubIcon name={t.category} slot={categorySlot(t.category)} />
              <span><strong>{t.title}</strong><span className="viz-meta">{t.category} · {t.timeLabel.slice(t.timeLabel.lastIndexOf(' ') + 1)} · {t.sourceLabel}{t.account ? ` · ${t.account}` : ''}</span></span>
              <b className={t.type === 'income' ? 'is-income' : ''}>{t.amountLabel}</b></Link>)}
          </section>)}
          {v.nextCursor && <div className="viz-more"><Button onClick={() => setPages(n => n + 1)}>再显示 {Math.min(PAGE, v.totalCount - PAGE * pages)} 笔</Button>
            <span className="viz-meta">共 {v.totalCount} 笔</span></div>}
        </section>;
      }}</Result></div>
    <Presence>{(creating || editing) && <QuickEntrySheet txId={editing?.params.txId} onClose={closeSheet} onSaved={afterSave} />}</Presence>
  </div>;
}

function MonthlySpending({ trend, month }: { trend: Trend; month: string }) {
  const navigate = useNavigate();
  const [mode, setMode] = useState<'bars' | 'stream'>('bars');
  const [cat, setCat] = useState('');
  const [picked, setPicked] = useState(month);
  const [hot, setHot] = useState<string | undefined>();
  const selected = trend.months.find(m => m.month === picked) ?? trend.months.at(-1)!;
  const valueOf = (m: Trend['months'][number]) => (cat ? m.categories.find(c => c.category === cat) ?? { cents: 0, label: '¥0.00' } : { cents: m.expense.cents, label: m.expense.label });
  const max = Math.max(1, ...trend.months.map(m => valueOf(m).cents));
  const layers = trend.categories.map(c => ({ key: c.category, slot: categorySlot(c.category), label: `${c.category} ${c.label}` }));
  return <section className="viz-card" aria-labelledby="fin-trend-title">
    <div className="viz-card-head">
      <div><h2 className="viz-card-title" id="fin-trend-title">月度支出</h2>
        <p className="viz-card-sub">近 {trend.months.length} 个月共 {trend.expense.label} · 月均 {trend.averageExpense.label}</p></div>
      <Segmented<'bars' | 'stream'> label="图表样式" size="sm" value={mode} onChange={setMode} options={[{ value: 'bars', label: '柱状' }, { value: 'stream', label: '河流' }]} />
    </div>
    {mode === 'bars'
      ? <MonthBars label="每月支出" selected={selected.month} onSelect={setPicked}
        data={trend.months.map(m => ({ key: m.month, label: m.monthLabel, short: shortMonth(m.month), value: valueOf(m).cents, valueLabel: valueOf(m).label }))}
        ticks={niceTicks(max, 3).map(v => ({ value: v, label: compact(centsLabel(v)) }))} />
      : <StreamChart label="每月各分类支出" layers={layers} hot={hot ?? (cat || undefined)} onHot={setHot}
        labels={trend.months.map(m => shortMonth(m.month))}
        columns={trend.months.map(m => layers.map(l => m.categories.find(c => c.category === l.key)?.cents ?? 0))} />}
    <ChipFilter label="按分类查看" value={cat} onChange={setCat}
      options={[{ value: '', label: '全部', detail: compact(trend.expense.label) }, ...trend.categories.map(c => ({ value: c.category, label: c.category, detail: compact(c.label), slot: categorySlot(c.category) }))]} />
    <div className="viz-breakdown">
      <div><p className="viz-kicker">{selected.monthLabel}</p><Amount className="viz-big" label={selected.expense.label} cents={selected.expense.cents} />
        <p className="viz-card-sub">{selected.transactionCount} 笔 · 收入 {selected.income.label}</p>
        <button type="button" className="viz-link" onClick={() => navigate('/ledger?month=' + selected.month)}>查看这个月的明细</button></div>
      <ul className="viz-breakdown-list" aria-label={selected.monthLabel + '分类支出'}>{selected.categories.map(c => <li key={c.category}>
        <SubIcon name={c.category} slot={categorySlot(c.category)} size="sm" /><span>{c.category}</span><b>{c.label}</b></li>)}
        {!selected.categories.length && <li><span>这个月没有支出</span></li>}</ul>
    </div>
  </section>;
}

function HeatCalendar({ s }: { s: Summary }) {
  const peak = Math.max(1, ...s.daily.map(d => d.expenseCents));
  const first = s.daily[0]!.date;
  const lead = (new Date(first + 'T00:00:00Z').getUTCDay() + 6) % 7;
  const cells: Array<Summary['daily'][number] | null> = [...Array<null>(lead).fill(null), ...s.daily];
  while (cells.length % 7) cells.push(null);
  return <section className="viz-card viz-heat" aria-labelledby="fin-heat-title">
    <div className="viz-card-head"><h2 className="viz-card-title" id="fin-heat-title">每日支出</h2>
      <span className="viz-heat-scale" aria-hidden="true">少{[0, 1, 2, 3, 4].map(l => <i key={l} data-level={l} />)}多</span></div>
    <div className="viz-cal" role="grid" aria-label={s.monthLabel + '每日支出'}>
      <div className="viz-cal-row viz-cal-head" role="row">{['一', '二', '三', '四', '五', '六', '日'].map(w => <span key={w} role="columnheader">{w}</span>)}</div>
      {Array.from({ length: cells.length / 7 }, (_, r) => <div className="viz-cal-row" role="row" key={r}>{cells.slice(r * 7, r * 7 + 7).map((day, i) => {
        if (!day) return <div key={'x' + i} role="gridcell" className="viz-cal-cell is-blank" />;
        const { date: d, expenseCents: cents, expenseLabel } = day;
        const level = cents ? Math.max(1, Math.ceil((cents / peak) * 4)) : 0;
        const cls = 'viz-cal-cell' + (d === s.asOf ? ' is-today' : '') + (d > s.asOf ? ' is-past' : '');
        return <div key={d} role="gridcell" className={cls} data-level={level}>
          <span className="viz-cal-num">{Number(d.slice(8))}</span>
          {cents > 0 && <><span className="viz-cal-amt">{compact(expenseLabel)}</span>
            <Link className="viz-cal-link" to={`/ledger?month=${s.month}#day-${d}`} aria-label={`${dayName(d)} 支出 ${expenseLabel}`} /></>}
        </div>;
      })}</div>)}
    </div>
  </section>;
}

function UpcomingRenewals({ today }: { today: string }) {
  const upcoming = useResource<Charges>(`${subs}/charges?from=${today}&to=${shiftDate(today, 30)}`);
  const list = useResource<Get<typeof subs>>(subs);
  const slots = useMemo(() => colorSlots((list.data?.items ?? []).map(s => s.name)), [list.data]);
  return <section className="viz-card" aria-labelledby="fin-renew-title">
    <div className="viz-card-head"><h2 className="viz-card-title" id="fin-renew-title">即将续费</h2>
      {upcoming.data && <span className="viz-card-meta">30 天内 {upcoming.data.total.label}</span>}</div>
    <Result resource={upcoming}>{u => <div className="viz-sublist">
      {u.items.map(c => <Link key={`${c.subscriptionId}-${c.date}`} className="viz-subrow" to={c.href}>
        <SubIcon name={c.name} slot={slots.get(c.name) ?? 0} />
        <span><strong>{c.name}</strong><span className="viz-meta">{c.dateLabel}</span></span>
        <span className={'viz-until' + (c.daysUntil <= 3 ? ' is-soon' : '')}>{untilLabel(c.daysUntil)}</span>
        <b>{c.amountLabel}</b></Link>)}
      {!u.items.length && <p className="viz-card-sub">30 天内没有续费。</p>}
    </div>}</Result>
    <ActionLink to="/subscriptions">全部订阅</ActionLink>
  </section>;
}

export function FinancePage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const month = params.get('month');
  const summary = useResource<Summary>('/v1/ledger/summary' + (month ? '?month=' + encodeURIComponent(month) : ''));
  const trend = useResource<Trend>('/v1/ledger/trend?months=12' + (month ? '&to=' + encodeURIComponent(month) : ''));
  const suffix = query(params);
  return <div className="records records-viz"><Heading title="财务概览">{summary.data && <PeriodPicker kinds={['month']} label="月份" value={{ kind: 'month', key: summary.data.month }} today={summary.data.asOf}
      onChange={v => { const next = new URLSearchParams(params); next.set('month', v.key); setParams(next, { replace: true }); }} />}<ActionLink to={'/ledger' + suffix}>查看明细</ActionLink><ActionLink primary to={'/ledger/new' + suffix}>记一笔</ActionLink></Heading>
    <div className="viz-stack">
      <Result resource={summary}>{s => {
        const items: PackItem[] = s.categories.map(c => ({ key: c.category, name: c.category, value: c.cents, slot: categorySlot(c.category), amountLabel: compact(c.label.slice(c.category.length + 1)), aria: c.label }));
        return <section className="viz-card viz-hero" aria-label={s.period.label + '概况'}>
          <PeriodStatement s={s} onBar={b => navigate(`/ledger?month=${s.month}#day-${b.key}`)}>
            <dl className="viz-metrics">
              <div><dt>收入</dt><dd>{s.income.label}</dd></div>
              <div><dt>笔数</dt><dd>{s.transactionCount}</dd></div>
              <div><dt>花得最多</dt><dd>{s.categories[0]?.category ?? '—'}</dd></div>
              <div><dt>{s.previousMonth.monthLabel}支出</dt><dd>{s.previousMonth.expense.label}</dd></div>
            </dl>
          </PeriodStatement>
          {items.length
            ? <BubblePack items={items} label={s.monthLabel + '各分类支出'} idle="圆越大，这一类花得越多"
              caption={i => <><b>{i.name}</b> {s.categories.find(c => c.category === i.key)?.label.slice(i.name.length + 1)} · 占 {Math.round((s.categories.find(c => c.category === i.key)?.ratio ?? 0) * 100)}%</>}
              onOpen={i => navigate(`/ledger?month=${s.month}&category=${encodeURIComponent(i.key)}`)} />
            : <EmptyState title="这个月还没有支出" description="记下的每一笔都会按分类出现在这里。" />}
        </section>;
      }}</Result>
      <Result resource={trend}>{t => <MonthlySpending key={t.to} trend={t} month={month ?? t.to} />}</Result>
      {summary.data && <div className="viz-grid-2"><HeatCalendar s={summary.data} /><UpcomingRenewals today={summary.data.asOf} /></div>}
      <p className="records-meta">{summary.data?.note}</p>
    </div></div>;
}

export function TransactionDetailPage() {
  const { txId } = useParams();
  const { search } = useLocation();
  const tx = useResource<Tx>(ledger + '/' + encodeURIComponent(txId ?? ''));
  return <div className="records narrow"><Result resource={tx}>{v => <><Heading title={v.title} icon={Receipt} detail={v.typeLabel}>
    <AskHouseBot record={{ type: 'transaction', id: v.id }} /><ActionLink to={'/ledger' + search}>返回账本</ActionLink><ActionLink primary to={v.href + '/edit' + search}>编辑</ActionLink></Heading>
    <section className="records-detail"><strong className="records-value">{v.amountYuanLabel}</strong>
      <dl className="records-facts"><div><dt>分类</dt><dd>{v.category}</dd></div><div><dt>时间</dt><dd className="tabular">{v.timeLabel}</dd></div>
        <div><dt>账户</dt><dd>{v.account || '未填写'}</dd></div><div><dt>来源</dt><dd>{v.sourceLabel}</dd></div>
        {v.counterparty && <div><dt>交易对方</dt><dd>{v.counterparty}</dd></div>}{v.note && <div><dt>备注</dt><dd>{v.note}</dd></div>}</dl></section></>}</Result></div>;
}

