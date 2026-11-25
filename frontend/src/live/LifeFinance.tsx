import { useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Receipt } from 'lucide-react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { paths } from '../../../contracts/api-types';
import { useResource, write, type Get } from './api';
import { ActionLink, ErrorText, Field, Heading, Result, useCreate, useSubmit } from './LifeUI';
import { EmptyState, Segmented } from '../components/ui';
import { Amount, BubblePack, ChipFilter, CumulativeChart, MonthBars, StreamChart, SubIcon, type PackItem } from '../components/viz/charts';
import { categorySlot, centsLabel, colorSlots, dayDiff, niceTicks, shiftDate, untilLabel } from '../components/viz/geometry';

export { SubscriptionsPage, RenewalPage } from './LifeSubscriptions';

const ledger = '/v1/ledger/transactions';
const subs = '/v1/subscriptions';
type Tx = Get<'/v1/ledger/transactions/{id}'>;
type Categories = Get<'/v1/ledger/categories'>;
type Summary = Get<'/v1/ledger/summary'>;
type Trend = Get<'/v1/ledger/trend'>;
type Charges = Get<'/v1/subscriptions/charges'>;
type Preview = paths['/v1/ledger/imports']['post']['responses'][201]['content']['application/json'];
const MAX_BILL_BYTES = 10 * 1024 * 1024;
const query = (params: URLSearchParams) => params.size ? '?' + params.toString() : '';

function BillImport() {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const submit = useSubmit();
  const create = useCreate();
  const previewFile = async () => {
    if (!file) return;
    if (file.size === 0) throw new Error('账单文件为空，请重新选择');
    if (file.size > MAX_BILL_BYTES) throw new Error('账单文件超过 10 MB，请缩小导出时间范围后重试');
    const lowerName = file.name.toLowerCase();
    if (lowerName.endsWith('.zip')) throw new Error('请先使用支付宝或微信支付提供的解压密码解压 ZIP 压缩包，再选择其中的 CSV 或 XLSX 文件');
    if (lowerName.endsWith('.xls')) throw new Error('暂不支持旧版 .xls 文件，请直接导入微信支付原始导出的 .xlsx 或 .csv 账单');
    const encoded = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const raw = typeof reader.result === 'string' ? reader.result : '';
        const base64 = raw.includes(',') ? raw.slice(raw.indexOf(',') + 1) : '';
        if (!base64) reject(new Error('账单文件为空或无法读取'));
        else resolve(base64);
      };
      reader.onerror = () => reject(new Error('文件读取失败'));
      reader.readAsDataURL(file);
    });
    setPreview(await create<Preview>('/v1/ledger/imports', { fileName: file.name, contentBase64: encoded }));
  };
  const showTotals = preview && (preview.status === 'previewed' || preview.status === 'confirmed');
  const reconciliation = preview?.reconciliation;
  const hasMismatch = reconciliation?.hasOfficialSummary && !reconciliation.matched;
  const totalPrefix = preview?.status === 'confirmed' ? '入账' : '预计';
  return <details className="records-tool"><summary>导入账单（CSV / XLSX）</summary><p className="records-meta">支持支付宝导出的原始 CSV 与微信支付导出的原始 XLSX / CSV（请勿用 Excel 另存，以免长交易单号丢失精度），先核对预览再入账。</p>
    <Field title="账单文件"><input type="file" accept=".csv,.xlsx,text/csv,text/comma-separated-values,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" disabled={submit.busy} onChange={e => { setFile(e.target.files?.[0] ?? null); setPreview(null); }} /></Field>
    <button className="btn" disabled={submit.busy || !file || preview?.status === 'previewed'} onClick={() => submit.run(previewFile)}>预览账单</button>
    {preview && <div><h3>{preview.fileName}</h3>
      <p className="records-meta">来源：{preview.sourceLabel} · 识别 {preview.totalRows} 笔</p>
      <p role="status">{preview.status === 'confirmed' ? '已导入' : preview.status === 'discarded' ? '已放弃' : '预计新增'} {preview.newCount} 笔 · 重复 {preview.duplicateCount} 笔</p>
      {showTotals && <p className="records-meta">{totalPrefix}支出 {preview.expenseLabel}{preview.incomeLabel ? ` · ${totalPrefix}收入 ${preview.incomeLabel}` : ''}</p>}
      {preview.reconciliation?.matched && <p className="records-meta" data-reconcile="matched">✓ {preview.reconciliation.summaryLabel}</p>}
      {hasMismatch && (
        <div className="card-subtle" role="alert" data-reconcile="mismatch">
          <strong>⚠ {reconciliation.summaryLabel}</strong>
          {reconciliation.discrepancies.length > 0 && (
            <ul>{reconciliation.discrepancies.map((d, i) => <li key={i}>{d}</li>)}</ul>
          )}
        </div>
      )}
      {preview.reconciliation && !preview.reconciliation.hasOfficialSummary && (
        <p className="records-meta" data-reconcile="unavailable">{preview.reconciliation.summaryLabel}</p>
      )}
      {preview.skipped.map(s => <p key={s.reason}>{s.reason} · {s.count} 笔</p>)}
      {preview.status === 'previewed' && <><ul>{preview.sample.map((t, i) => <li key={i}>{t.title} · {t.category} · {t.amountLabel}{t.duplicate && ' · 重复'}</li>)}</ul>
        <div className="records-actions">{(['confirm', 'discard'] as const).map(action => <button className="btn" disabled={submit.busy || (action === 'confirm' && hasMismatch)} key={action}
          onClick={() => submit.run(async () => setPreview(await write<Preview>('POST', '/v1/ledger/imports/' + preview.id + '/' + action)))}>{action === 'confirm' ? '确认导入' : '放弃导入'}</button>)}</div>
      </>}</div>}<ErrorText text={submit.error} /></details>;
}

const compact = (label: string) => label.replace(/\.00(?=\D*$)/, '');
const dayName = (date: string) => `${Number(date.slice(5, 7))} 月 ${Number(date.slice(8))} 日`;
const shortMonth = (month: string) => (month.slice(5) === '01' ? `${month.slice(2, 4)}年1月` : `${Number(month.slice(5))}月`);

function MonthSelect({ month }: { month: string }) {
  const [params, setParams] = useSearchParams();
  return <label className="viz-month-inline"><span className="sr-only">账单月份</span><input type="month" className="input" value={month} onChange={e => {
    const next = new URLSearchParams(params);
    if (e.target.value) next.set('month', e.target.value); else next.delete('month');
    setParams(next, { replace: true });
  }} /></label>;
}

/** Month total + comparison with the previous month + running total with last month as a ghost line. */
function MonthStatement({ s, compact: small = false, children }: { s: Summary; compact?: boolean; children?: ReactNode }) {
  const current = s.asOf.slice(0, 7) === s.month;
  const todayIndex = current ? s.daily.findIndex(d => d.date === s.asOf) : undefined;
  const delta = s.previousMonth.delta.cents;
  return <div className="viz-statement">
    <p className="viz-kicker">{s.monthLabel}支出</p>
    <Amount className="viz-big" label={s.expense.label} cents={s.expense.cents} />
    <p className="viz-compare">
      <span className={'viz-delta' + (delta > 0 ? ' is-up' : delta < 0 ? ' is-down' : '')}>{s.previousMonth.delta.label}</span>
      <span>较 {s.previousMonth.monthLabel}（{s.previousMonth.expense.label}）</span>
    </p>
    <CumulativeChart values={s.daily.map(d => d.cumulativeCents)} ghost={s.previousMonth.daily.map(d => d.cumulativeCents)}
      todayIndex={todayIndex !== undefined && todayIndex >= 0 ? todayIndex : undefined} ahead={false} height={small ? 72 : 110}
      startLabel={dayName(s.daily[0]!.date)} endLabel={dayName(s.daily.at(-1)!.date)}
      label={`${s.monthLabel}累计支出 ${s.expense.label}，${s.previousMonth.monthLabel}为 ${s.previousMonth.expense.label}`} />
    <div className="viz-legend" aria-hidden="true"><span><i />{s.monthLabel}</span><span><i className="is-ghost" />{s.previousMonth.monthLabel}</span></div>
    {children}
  </div>;
}

export function LedgerPage() {
  const [params, setParams] = useSearchParams();
  const month = params.get('month') ?? '';
  const category = params.get('category') ?? '';
  const filters = new URLSearchParams();
  if (month) filters.set('month', month);
  if (category) filters.set('category', category);
  const list = useResource<Get<typeof ledger>>(ledger + query(filters));
  const summary = useResource<Summary>('/v1/ledger/summary' + (month ? '?month=' + encodeURIComponent(month) : ''));
  const suffix = query(filters);
  const setCategory = (value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set('category', value); else next.delete('category');
    setParams(next, { replace: true });
  };
  const chipCats = [...(summary.data?.categories ?? []).map(c => ({ value: c.category, label: c.category, detail: compact(c.label.slice(c.category.length + 1)), slot: categorySlot(c.category) }))];
  if (category && !chipCats.some(c => c.value === category)) chipCats.push({ value: category, label: category, detail: '', slot: categorySlot(category) });
  return <div className="records records-viz"><Heading title="账本" detail="账单明细"><MonthSelect month={month || list.data?.month || ''} /><ActionLink to={'/finance' + suffix}>财务概览</ActionLink><ActionLink primary to={'/ledger/new' + suffix}>记一笔</ActionLink></Heading>
    <div className="viz-stack">
      <Result resource={summary}>{s => <section className="viz-card viz-ledger-top" aria-label={s.monthLabel + '概况'}>
        <MonthStatement s={s} compact>
          <dl className="viz-metrics viz-metrics--row"><div><dt>收入</dt><dd>{s.income.label}</dd></div><div><dt>笔数</dt><dd>{s.transactionCount}</dd></div></dl>
        </MonthStatement>
        <div className="viz-ledger-filters">
          {chipCats.length > 0 && <ChipFilter label="按分类筛选" value={category} onChange={setCategory} options={[{ value: '', label: '全部分类' }, ...chipCats]} />}
        </div>
      </section>}</Result>
      <Result resource={list}>{v => {
        const peak = Math.max(1, ...v.days.map(d => d.expenseCents));
        return <section aria-label="账单明细">{!v.days.length && <EmptyState title="这里是空的" description={v.monthLabel + '暂无符合条件的账单。'} />}
          {v.days.map(d => <section className="viz-day" id={'day-' + d.date} key={d.date}>
            <div className="viz-day-head"><h2>{d.dateLabel}</h2>
              <svg className="viz-daybar" viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true"><rect className="viz-daybar-track" width="100" height="6" rx="3" /><rect className="viz-daybar-fill" width={(d.expenseCents / peak) * 100} height="6" rx="3" /></svg>
              <small>支出 {d.expenseLabel}</small></div>
            {d.items.map(t => <Link className="viz-tx" key={t.id} to={t.href + suffix} aria-label={`${t.category} · ${t.title} ${t.amountYuanLabel} ${t.timeLabel}`}>
              <SubIcon name={t.category} slot={categorySlot(t.category)} />
              <span><strong>{t.title}</strong><span className="viz-meta">{t.category} · {t.timeLabel.slice(t.timeLabel.lastIndexOf(' ') + 1)} · {t.sourceLabel}{t.account ? ` · ${t.account}` : ''}</span></span>
              <b className={t.type === 'income' ? 'is-income' : ''}>{t.amountLabel}</b></Link>)}
          </section>)}</section>;
      }}</Result>
      <BillImport /></div></div>;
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
  const byDate = new Map(s.daily.map(d => [d.date, d.expenseCents]));
  const first = s.daily[0]!.date;
  const lead = (new Date(first + 'T00:00:00Z').getUTCDay() + 6) % 7;
  const cells: Array<string | null> = [...Array<null>(lead).fill(null), ...s.daily.map(d => d.date)];
  while (cells.length % 7) cells.push(null);
  return <section className="viz-card viz-heat" aria-labelledby="fin-heat-title">
    <div className="viz-card-head"><h2 className="viz-card-title" id="fin-heat-title">每日支出</h2>
      <span className="viz-heat-scale" aria-hidden="true">少{[0, 1, 2, 3, 4].map(l => <i key={l} data-level={l} />)}多</span></div>
    <div className="viz-cal" role="grid" aria-label={s.monthLabel + '每日支出'}>
      <div className="viz-cal-row viz-cal-head" role="row">{['一', '二', '三', '四', '五', '六', '日'].map(w => <span key={w} role="columnheader">{w}</span>)}</div>
      {Array.from({ length: cells.length / 7 }, (_, r) => <div className="viz-cal-row" role="row" key={r}>{cells.slice(r * 7, r * 7 + 7).map((d, i) => {
        if (!d) return <div key={'x' + i} role="gridcell" className="viz-cal-cell is-blank" />;
        const cents = byDate.get(d) ?? 0;
        const level = cents ? Math.max(1, Math.ceil((cents / peak) * 4)) : 0;
        const cls = 'viz-cal-cell' + (d === s.asOf ? ' is-today' : '') + (d > s.asOf ? ' is-past' : '');
        return <div key={d} role="gridcell" className={cls} data-level={level}>
          <span className="viz-cal-num">{Number(d.slice(8))}</span>
          {cents > 0 && <><span className="viz-cal-amt">{compact(centsLabel(cents))}</span>
            <Link className="viz-cal-link" to={`/ledger?month=${s.month}#day-${d}`} aria-label={`${dayName(d)} 支出 ${centsLabel(cents)}`} /></>}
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
        <span className={'viz-until' + (dayDiff(today, c.date) <= 3 ? ' is-soon' : '')}>{untilLabel(dayDiff(today, c.date))}</span>
        <b>{c.amountLabel}</b></Link>)}
      {!u.items.length && <p className="viz-card-sub">30 天内没有续费。</p>}
    </div>}</Result>
    <ActionLink to="/subscriptions">全部订阅</ActionLink>
  </section>;
}

export function FinancePage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const month = params.get('month');
  const summary = useResource<Summary>('/v1/ledger/summary' + (month ? '?month=' + encodeURIComponent(month) : ''));
  const trend = useResource<Trend>('/v1/ledger/trend?months=12' + (month ? '&to=' + encodeURIComponent(month) : ''));
  const suffix = query(params);
  return <div className="records records-viz"><Heading title="财务概览"><MonthSelect month={month || summary.data?.month || ''} /><ActionLink to={'/ledger' + suffix}>查看明细</ActionLink><ActionLink primary to={'/ledger/new' + suffix}>记一笔</ActionLink></Heading>
    <div className="viz-stack">
      <Result resource={summary}>{s => {
        const items: PackItem[] = s.categories.map(c => ({ key: c.category, name: c.category, value: c.cents, slot: categorySlot(c.category), amountLabel: compact(c.label.slice(c.category.length + 1)), aria: c.label }));
        return <section className="viz-card viz-hero" aria-label={s.monthLabel + '概况'}>
          <MonthStatement s={s}>
            <dl className="viz-metrics">
              <div><dt>收入</dt><dd>{s.income.label}</dd></div>
              <div><dt>笔数</dt><dd>{s.transactionCount}</dd></div>
              <div><dt>花得最多</dt><dd>{s.categories[0]?.category ?? '—'}</dd></div>
              <div><dt>{s.previousMonth.monthLabel}支出</dt><dd>{s.previousMonth.expense.label}</dd></div>
            </dl>
          </MonthStatement>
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
    <ActionLink to={'/ledger' + search}>返回账本</ActionLink><ActionLink primary to={v.href + '/edit' + search}>编辑</ActionLink></Heading>
    <section className="records-detail"><strong className="records-value">{v.amountYuanLabel}</strong>
      <dl className="records-facts"><div><dt>分类</dt><dd>{v.category}</dd></div><div><dt>时间</dt><dd className="tabular">{v.timeLabel}</dd></div>
        <div><dt>账户</dt><dd>{v.account || '未填写'}</dd></div><div><dt>来源</dt><dd>{v.sourceLabel}</dd></div>{v.note && <div><dt>备注</dt><dd>{v.note}</dd></div>}</dl></section></>}</Result></div>;
}

function TxForm({ tx, cats, now }: { tx?: Tx; cats: Categories; now: string }) {
  const navigate = useNavigate();
  const [filters] = useSearchParams();
  const [base] = useState(tx);
  const [type, setType] = useState<Tx['type']>(tx?.type ?? 'expense');
  const [category, setCategory] = useState(tx?.category ?? cats.expense[0]);
  const [title, setTitle] = useState(tx?.title ?? '');
  const [amount, setAmount] = useState(tx ? (tx.amountCents / 100).toFixed(2) : '');
  const [time, setTime] = useState((tx?.occurredAt ?? now).slice(0,16));
  const [account, setAccount] = useState(tx?.account ?? '');
  const [note, setNote] = useState(tx?.note ?? '');
  const submit = useSubmit();
  const create = useCreate();
  function save(e: FormEvent) {
    e.preventDefault();
    void submit.run(async () => {
      const data = { type, amountCents: Math.round(Number(amount) * 100), category, title, account, note,
        occurredAt: base && time === base.occurredAt.slice(0,16) ? base.occurredAt : time + ':00+08:00' };
      const v = base ? await write<Tx>('PUT', ledger + '/' + base.id, data, { version: base.version }) : await create<Tx>(ledger, data);
      const next = new URLSearchParams(filters); next.set('month', v.date.slice(0,7)); navigate(v.href + query(next));
    });
  }
  return <div className="records narrow"><Heading title={tx ? '编辑账单' : '记一笔'} icon={Receipt}><ActionLink to={base ? base.href + query(filters) : '/ledger' + query(filters)}>返回</ActionLink></Heading>
    <form className="card" onSubmit={save}><Field title="收支类型"><select className="select" value={type} onChange={e => { const value = e.target.value as Tx['type']; setType(value); setCategory(cats[value][0]); }}>
      <option value="expense">支出</option><option value="income">收入</option></select></Field>
      <div className="records-grid"><Field title="金额（元）"><input className="input" type="number" inputMode="decimal" min=".01" max="1000000" step=".01" required value={amount} onChange={e => setAmount(e.target.value)} /></Field>
      <Field title="分类"><select className="select" value={category} onChange={e => setCategory(e.target.value)}>{cats[type].map(c => <option key={c}>{c}</option>)}</select></Field></div>
      <Field title="标题"><input className="input" required maxLength={60} value={title} onChange={e => setTitle(e.target.value)} /></Field>
      <Field title="日期与时间"><input className="input" type="datetime-local" required value={time} onChange={e => setTime(e.target.value)} /></Field>
      <Field title="账户"><input className="input" value={account} maxLength={40} onChange={e => setAccount(e.target.value)} /></Field>
      <Field title="备注"><textarea className="textarea" value={note} maxLength={500} onChange={e => setNote(e.target.value)} /></Field>
      <ErrorText text={submit.error} />{submit.error && base && <ActionLink to={base.href + query(filters)}>核对当前账单</ActionLink>}
      <button className="btn btn-primary" disabled={submit.busy}>保存</button>
    </form></div>;
}

export function TransactionEditPage() {
  const { txId } = useParams();
  const cats = useResource<Categories>('/v1/ledger/categories');
  const tx = useResource<Tx>(txId ? ledger + '/' + encodeURIComponent(txId) : null);
  const clock = useResource<Get<'/v1/health'>>(txId ? null : '/v1/health');
  return <Result resource={cats}>{categories => txId
    ? <Result resource={tx}>{t => <TxForm key={t.id} cats={categories} tx={t} now={t.occurredAt} />}</Result>
    : <Result resource={clock}>{c => <TxForm key="new" cats={categories} now={c.now} />}</Result>}</Result>;
}
