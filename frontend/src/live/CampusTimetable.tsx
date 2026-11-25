import { useCallback, useRef, useState, type FormEvent } from 'react';
import { Calendar, FileSpreadsheet, Upload } from 'lucide-react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { actionKey, type Get, useLocalSimulation, useResource, write } from './api';
import { CampusBack, CampusHeader, CampusPending, beijingTime, useCampusAction } from './CampusShared';
import { EmptyState, Page, SourceLine } from '../components/ui';
import { SzuImageImport } from './SzuImageImport';

type Week = Get<'/v1/campus/timetable'>;
type Entry = Week['days'][number]['entries'][number];
type ImportRecord = Get<'/v1/campus/timetable-imports/{id}'>;
type TermResponse = Get<'/v1/campus/term'>;

function WeekGrid({ week }: { week: Week }) {
  const location = useLocation();
  const hours = week.days.flatMap(day => day.entries.map(entry => Number(entry.startTime.slice(0,2))));
  const first = Math.min(8, ...hours);
  const last = Math.max(18, ...hours);
  return <div className="campus-week"><table aria-label={week.weekLabel + '课表'}><thead><tr><th><span className="sr-only">时间</span></th>
    {week.days.map(day => <th key={day.date} scope="col" className={day.isToday ? 'is-today' : undefined}>{day.weekdayLabel}<br /><span className="tabular">{day.date.slice(5)}</span>{day.isToday && <span className="sr-only"> · 今天</span>}</th>)}
  </tr></thead><tbody>
    {Array.from({length: last - first + 1}, (_,i) => first+i).map(hour => <tr key={hour}><th scope="row">{String(hour).padStart(2,'0')}:00</th>
      {week.days.map(day => <td key={day.date} className={day.isToday ? 'is-today' : undefined}>{day.entries.filter(e => Number(e.startTime.slice(0,2)) === hour).map(e =>
        <Link className="campus-meeting" key={e.meetingId} state={{ returnTo: location.pathname + location.search }} to={e.href}><strong>{e.name}</strong>
          <small>{e.startTime}–{e.endTime}</small><small>{e.room}</small></Link>)}</td>)}
    </tr>)}
  </tbody></table></div>;
}

function DailyEntry({ entry }: { entry: Entry }) {
  const location = useLocation();
  return <Link className="campus-row campus-line" to={entry.href} state={{ returnTo: location.pathname + location.search }}>
    <span><small>{entry.sectionLabel}</small><strong>{entry.name}</strong><small>{entry.room}</small></span>
    <strong className="tabular">{entry.startTime}–{entry.endTime}</strong>
  </Link>;
}

function Timetable({ daily }: { daily: boolean }) {
  const [params, setParams] = useSearchParams();
  const week = params.get('week') || '';
  const result = useResource<Week>('/v1/campus/timetable' + (week ? '?week=' + encodeURIComponent(week) : ''));
  const table = result.data;
  const day = table?.days.find(d => d.date === params.get('date')) || table?.days.find(d => d.isToday) || table?.days[0];
  const query = params.toString() ? '?' + params.toString() : '';
  return <Page width={daily ? 'default' : 'wide'} className="campus-view">
    <CampusHeader title={daily ? '当日课表' : '本周课表'} icon={Calendar}
      subtitle={table && [table.term.name, table.weekLabel, daily ? day?.dateLabel : table.range.label].join(' · ')}>
      <Link className="btn btn-sm" to={'/timetable/' + (daily ? 'week' : 'day') + query}>{daily ? '周视图' : '日视图'}</Link>
      <Link className="btn btn-sm" to="/campus">校园来源</Link><Link className="btn btn-sm" to="/campus/import">导入课表</Link>
    </CampusHeader>
    {(!table || result.error) && <CampusPending {...result} />}
    {table && <div className="campus-stack">
      <div className="campus-actions"><button className="btn" disabled={table.week <= 1} onClick={() => setParams({ week: String(Math.min(30,table.week - 1)) })}>上一周</button>
        <button className="btn" onClick={() => setParams({})}>本周</button>
        <button className="btn" disabled={table.week >= 30} onClick={() => setParams({ week: String(Math.max(1,table.week + 1)) })}>下一周</button></div>
      {daily && day ? <><div className="campus-choices">{table.days.map(d => <button key={d.date} className={'filter-chip ' + (day.date === d.date ? 'active-soft' : '')}
        aria-pressed={day.date === d.date} onClick={() => setParams({ week: String(table.week), date: d.date }, { replace: true })}>{d.weekdayLabel} {d.date.slice(-2)}</button>)}</div>
        <div className="campus-lines">{day.entries.map(e => <DailyEntry entry={e} key={e.meetingId} />)}</div>{!day.entries.length && <EmptyState title="当天没有课" />}</> : <WeekGrid week={table} />}
      <SourceLine source={table.source.label} updatedLabel={table.source.lastImport ? beijingTime(table.source.lastImport.confirmedAt) : undefined}
        extra={table.source.lastImport ? <span className="ui-source-pop-row"><span>文件</span><strong>{table.source.lastImport.fileName}</strong></span> : undefined} />
    </div>}
  </Page>;
}

export function LiveTimetableWeekPage() { return <Timetable daily={false} />; }
export function LiveTimetableDayPage() { return <Timetable daily />; }

function TermSetup({ reload }: { reload: () => void }) {
  const [name, setName] = useState('');
  const [monday, setMonday] = useState('');
  const [count, setCount] = useState(16);
  const [weekStartsOn, setWeekStartsOn] = useState<'monday' | 'sunday'>('monday');
  const action = useCampusAction(reload);
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void action.run(async () => {
      if (new Date(monday + 'T12:00:00Z').getUTCDay() !== 1) throw new Error('请选择第一教学周的周一。');
      try {
        await write('PUT', '/v1/campus/term', { name: name.trim(), week1Monday: monday, weeksCount: count, weekStartsOn });
      } finally {
        reload();
      }
    });
  }
  return <form className="card campus-panel" onSubmit={save}>
    <h2>设置学期</h2><p className="campus-muted">课表中的单双周和日期，以第一教学周的周一为基准。</p>
    <label>学期名称<input className="input" required value={name} maxLength={80} onChange={e => setName(e.target.value)} placeholder="例如 2026 秋季" /></label>
    <label>第一教学周周一<input className="input" required type="date" value={monday} onChange={e => setMonday(e.target.value)} /></label>
    <label>校历每周从哪天开始<select className="input" value={weekStartsOn} onChange={e => setWeekStartsOn(e.target.value === 'sunday' ? 'sunday' : 'monday')}>
      <option value="monday">星期一</option><option value="sunday">星期日（深圳大学）</option></select></label>
    <label>教学周数<input className="input" required type="number" min={1} max={30} value={count || ''} onChange={e => setCount(Number(e.target.value))} /></label>
    <button disabled={action.pending || !name.trim() || !monday} className="btn btn-primary">保存学期</button>
    {action.notice && <p role="status">{action.notice}</p>}
  </form>;
}

function ImportDiff({ record }: { record: ImportRecord }) {
  const { diff } = record;
  const teachers = new Map(record.courses.map(course => [course.name, course.teacher]));
  const groups = [
    { label: '新增课程', items: diff.newCourses.flatMap(course => course.meetings) },
    { label: '新增时段', items: diff.newMeetings },
    { label: '调整时段', items: diff.changedMeetings },
    { label: '合并重复', items: diff.duplicates },
  ];
  return <section className="card campus-panel"><h2>{record.status === 'confirmed' ? '实际导入结果' : '课表变更预览'}</h2>
    <strong>{diff.summary.headline}</strong>
    <span className="campus-muted">{record.fileName} · {record.calendarName || record.term.name}{record.confirmedAt && ' · 导入于 ' + beijingTime(record.confirmedAt)}</span>
    {!!diff.changedTeachers?.length && <div><h3>教师变动</h3>{diff.changedTeachers.map(change =>
      <p key={change.courseName}>{change.courseName} · {change.before || '未提供'} → {change.after || '未提供'}</p>)}</div>}
    {groups.filter(group => group.items.length > 0).map(group => <div key={group.label}><h3>{group.label}</h3>
      {group.items.map((m,i) => <p key={i}>{[m.courseName, teachers.get(m.courseName) || '教师未提供', m.weekdayLabel+' '+m.timeLabel, m.sectionLabel, m.room || '教室未提供', m.weeksLabel].filter(Boolean).join(' · ')}</p>)}</div>)}
    {record.warnings.map((warning,i) => <p key={i} className="campus-notice">{warning}</p>)}
    <p className="campus-muted">{record.snapshotNote}</p>
  </section>;
}

function TimetableImport({ term }: { term: NonNullable<TermResponse['term']> }) {
  const [params, setParams] = useSearchParams();
  const importId = params.get('import');
  const result = useResource<ImportRecord>(importId ? '/v1/campus/timetable-imports/' + encodeURIComponent(importId) : null);
  const record = result.data?.id === importId ? result.data : null;
  const [file, setFile] = useState<File | null>(null);
  const [selection, setSelection] = useState(0);
  const [calendar, setCalendar] = useState('');
  const previewKey = useRef('');
  const action = useCampusAction(result.reload);
  const local = useLocalSimulation();
  const png = !!file && /\.png$/i.test(file.name);
  const onCalendar = useCallback((content: string) => {
    setCalendar(content);
    previewKey.current = actionKey();
  }, []);
  function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || (png && (!calendar || local))) return;
    void action.run(async () => {
      const content = png ? calendar : await file.text();
      const record = await write<ImportRecord>('POST', '/v1/campus/timetable-imports', { fileName: file.name, content }, { key: previewKey.current });
      setParams({ import: record.id });
      setFile(null);
    });
  }
  return <div className="campus-stack">
    {!importId && <form onSubmit={preview} className="card campus-panel">
      <h2>选择课表文件</h2><p className="campus-muted">{term.name} · 第 1 周周一为 {term.week1Monday}</p>
      <label htmlFor="ics-file">{local ? 'iCalendar 文件（.ics）' : '课表文件（.ics 或深大教务 .png）'}</label>
      {local && <p className="campus-muted">当前为演示工作台。个人教务课表请在本人账户中导入。</p>}
      <input id="ics-file" type="file" accept={local ? '.ics,text/calendar' : '.ics,text/calendar,.png,image/png'} disabled={action.pending} onChange={e => {
        setFile(e.target.files?.[0] || null);
        setCalendar('');
        setSelection(n => n+1);
        previewKey.current = actionKey();
      }} />
      {file && png && !local && <SzuImageImport key={selection} file={file} term={term} disabled={action.pending} onCalendar={onCalendar} />}
      <div className="campus-actions"><button className="btn btn-primary" disabled={!file || (png && (!calendar || local)) || action.pending}><Upload size={16} />预览导入</button>
        {local && <a href="/v1/dev/fixtures/autumn-2026.ics" download="秋季学期.ics" className="btn">下载演示课表</a>}</div>
    </form>}
    {importId && (!record || result.error) && <CampusPending {...result} />}
    {record && record.status !== 'discarded' && <ImportDiff record={record} />}
    {record?.status === 'previewed' && <div className="campus-actions">
      <button className="btn btn-primary" disabled={action.pending} onClick={() => action.run(async () => {
        await write('POST', `/v1/campus/timetable-imports/${encodeURIComponent(record.id)}/confirm`);
      })}>确认导入</button>
      <button className="btn" disabled={action.pending} onClick={() => action.run(async () => {
        await write('POST', `/v1/campus/timetable-imports/${encodeURIComponent(record.id)}/discard`);
        setParams({}, { replace: true });
      })}>放弃预览</button></div>}
    {record?.status === 'discarded' && <p>已放弃此次导入。</p>}
    {importId && record?.status !== 'previewed' && <div className="campus-actions"><Link className="btn btn-primary" to="/timetable/week">查看课表</Link>
      <button className="btn" onClick={() => setParams({}, { replace: true })}>选择其他文件</button></div>}
    {action.notice && <p role="status" className="campus-notice">{action.notice}</p>}
  </div>;
}

export function LiveCampusImportPage() {
  const term = useResource<TermResponse>('/v1/campus/term');
  return <Page className="campus-view">
    <CampusBack fallback="/campus">返回校园来源</CampusBack><CampusHeader title="导入课表" icon={FileSpreadsheet} subtitle="先核对文件与现有课表的差量，再确认导入。" />
    {(!term.data || term.error) && <CampusPending {...term} />}
    {term.data && (term.data.term ? <TimetableImport term={term.data.term} /> : <TermSetup reload={term.reload} />)}
  </Page>;
}
