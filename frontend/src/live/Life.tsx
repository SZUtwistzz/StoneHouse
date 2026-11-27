import { useState, type FormEvent } from 'react';
import { Activity, Footprints } from 'lucide-react';
import { useResource, write, type Get } from './api';
import { ActionLink, ErrorText, Field, Heading, Result, useCreate, useSubmit } from './LifeUI';
import { Badge, DatePicker, EmptyState, StatTile, type PickerPreset } from '../components/ui';
import { addDays } from '../utils/dateLabel';
import { useServerNow } from './clock';

const RECENT_DAYS: PickerPreset[] = [
  { label: '今天', value: ({ today }) => today },
  { label: '昨天', value: ({ today }) => addDays(today, -1) },
];

export { JournalPage, JournalEditPage } from './LifeJournal';
export { LedgerPage, FinancePage, TransactionDetailPage } from './LifeFinance';
export { SubscriptionsPage, RenewalPage } from './LifeSubscriptions';

export function FootprintsPage() {
  const path = '/v1/life/footprints';
  const list = useResource<Get<typeof path>>(path);
  const submit = useSubmit();
  const create = useCreate();
  const [date, setDate] = useState('');
  const today = useServerNow()?.slice(0, 10);
  const [place, setPlace] = useState('');
  const [detail, setDetail] = useState('');
  function add(e: FormEvent) {
    e.preventDefault();
    void submit.run(async () => {
      await create(path, { date: date || undefined, place: place.trim(), detail });
      setPlace(''); setDetail('');
    });
  }
  return <div className="records"><Heading title="足迹" icon={Footprints} detail="按日期记录走过的地方" />
    <div className="two-col"><Result resource={list}>{data => <div className="records-stack">
      {!data.days.length && <EmptyState title="还没有足迹" description="去过的地方会按日期记在这里。" />}{data.days.map(day => <section className="records-day" key={day.date}><div className="records-day-head"><h2>{day.dateLabel} · {day.weekdayLabel}</h2></div>
        {day.items.map(item => <div className="records-flat" key={item.id}><div><strong>{item.place}</strong><div className="records-meta">{item.detail}</div></div><Badge>{item.sourceLabel}</Badge></div>)}
      </section>)}</div>}</Result>
    <form className="records-form" onSubmit={add}><h2>手动记录足迹</h2>
      <Field title="日期（默认今天）"><DatePicker value={date} today={today} max={today} presets={RECENT_DAYS} placeholder="今天" onChange={setDate} /></Field>
      <Field title="地点名称"><input className="input" required maxLength={100} value={place} onChange={e => setPlace(e.target.value)} placeholder="例如图书馆" /></Field>
      <Field title="补充说明"><input className="input" maxLength={200} value={detail} onChange={e => setDetail(e.target.value)} /></Field>
      <ErrorText text={submit.error} /><button className="btn btn-primary" disabled={!place.trim() || submit.busy}>添加记录</button>
    </form></div></div>;
}

type Health = Get<'/v1/life/health'>;

function HealthForm({ day }: { day: Health['days'][number] }) {
  const [steps, setSteps] = useState('');
  const [minutes, setMinutes] = useState('');
  const [hint, setHint] = useState('');
  const submit = useSubmit();
  return <form className="records-form" onSubmit={e => {
    e.preventDefault();
    void submit.run(async () => {
      await write('PUT', '/v1/life/health/' + day.date, { steps: steps ? Number(steps) : undefined, activeMinutes: minutes ? Number(minutes) : undefined });
      setHint('已保存手动记录'); setSteps(''); setMinutes('');
    });
  }}><h2>手动记录今日数据</h2>
    <Field title="步数"><input className="input" type="number" min="0" max="200000" step="1" placeholder={String(day.steps ?? '')} value={steps} onChange={e => { setSteps(e.target.value); setHint(''); }} /></Field>
    <Field title="活动时长（分钟）"><input className="input" type="number" min="0" max="1440" step="1" placeholder={String(day.activeMinutes ?? '')} value={minutes} onChange={e => { setMinutes(e.target.value); setHint(''); }} /></Field>
    <ErrorText text={submit.error} /><button className="btn btn-primary" disabled={submit.busy || (!steps && !minutes)}>保存记录</button><span role="status">{hint}</span>
  </form>;
}

export function HealthPage() {
  const path = '/v1/life/health';
  const result = useResource<Get<typeof path>>(path);
  return <div className="records"><Heading title="健康" icon={Activity} detail={result.data?.range.label}><ActionLink to="/connections">数据来源</ActionLink></Heading>
    <Result resource={result}>{data => {
      const day = data.days.find(d => d.isToday);
      const maxSteps = Math.max(1, ...data.days.map(d => d.steps ?? 0));
      return <div className="records-stack"><div className="records-stats">
        <StatTile label="今日步数" value={data.today.stepsLabel ?? '暂无记录'} detail={day?.source ?? undefined} />
        <StatTile label="活动时长" value={data.today.activeLabel ?? '暂无记录'} />
      </div><div className="two-col records-sections"><section className="records-section"><h2>本周步数</h2><div className="records-week">
        {data.days.map(d => <div key={d.date} className={'records-week-day' + (d.isToday ? ' is-today' : '')} title={d.date + ' · ' + (d.source ?? '暂无记录')}>
          <small className="tabular">{d.steps ?? '—'}</small><div className="records-week-bar" style={{ height: (d.steps ?? 0) / maxSteps * 100 }} /><small>{d.weekdayLabel}</small>
        </div>)}</div></section>{day && <HealthForm key={day.date} day={day} />}</div>
        <section className="records-source"><h2>数据来源</h2>{data.sources.map(s => <p key={s.source}>{s.label} · {s.lastUpdatedLabel}</p>)}<small>{data.disclaimer}</small></section>
      </div>;
    }}</Result></div>;
}
