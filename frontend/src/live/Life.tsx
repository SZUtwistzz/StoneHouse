import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Activity } from 'lucide-react';
import { useResource, write, type Get } from './api';
import { ActionLink, ErrorText, Field, Heading, Result, useSubmit } from './LifeUI';
import { ListGroup, ListRow, StatTile } from '../components/ui';

export { JournalPage, JournalEditPage } from './LifeJournal';
export { LedgerPage, FinancePage, TransactionDetailPage } from './LifeFinance';
export { SubscriptionsPage, RenewalPage } from './LifeSubscriptions';
export { FootprintsPage } from './Footprints';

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

function HealthRecord({ record }: { record:string }) {
  const [date,source,hour] = record.split('/');
  const params = new URLSearchParams({date:date??'',source:source??''});
  if (hour!==undefined) params.set('hour',hour);
  const path='/v1/life/health/record';
  const result=useResource<Get<typeof path>>(path+'?'+params);
  return <div className="records">
    <Heading title="健康记录" icon={Activity}><ActionLink to="/health">返回健康</ActionLink></Heading>
    <Result resource={result}>{r=><ListGroup label="健康记录">
      <ListRow title={r.date+(r.hour===null?'':' '+String(r.hour).padStart(2,'0')+':00')} subtitle={r.sourceLabel} />
      <ListRow title="步数" meta={r.steps===null?'暂无记录':r.steps.toLocaleString()+' 步'} />
      {r.activeMinutes!==null && <ListRow title="活动时长" meta={r.activeMinutes+' 分钟'} />}
      {r.distanceM!==null && <ListRow title="距离" meta={r.distanceM.toLocaleString()+' 米'} />}
      {r.floors!==null && <ListRow title="爬楼层数" meta={r.floors+' 层'} />}
    </ListGroup>}</Result>
  </div>;
}

export function HealthPage() {
  const [params]=useSearchParams();
  const record=params.get('record');
  return record?<HealthRecord record={record}/>:<HealthOverview/>;
}

function HealthOverview() {
  const path = '/v1/life/health';
  const result = useResource<Get<typeof path>>(path);
  return <div className="records"><Heading title="健康" icon={Activity} detail={result.data?.range.label}><ActionLink to="/footprints">足迹</ActionLink><ActionLink to="/connections">数据来源</ActionLink></Heading>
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
