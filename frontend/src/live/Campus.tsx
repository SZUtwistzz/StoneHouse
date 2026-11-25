import { BookOpen, GraduationCap, School } from 'lucide-react';
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { Badge, EmptyState, Page, SourceLine } from '../components/ui';
import { type Get, useLocalSimulation, useResource, write } from './api';
import { CampusBack, CampusHeader, CampusPending, beijingTime, useCampusAction } from './CampusShared';
import { ChangkeAccount } from './ChangkeAccount';
import { toBeijingParts } from '../utils/dateTime';
export { LiveCampusImportPage, LiveTimetableDayPage, LiveTimetableWeekPage } from './CampusTimetable';
export { LiveSearchPage } from './CampusSearch';

type Assignment = Get<'/v1/campus/assignments'>['items'][number];
type AssignmentDetail = Get<'/v1/campus/assignments/{id}'>;
type Course = Get<'/v1/campus/courses/{id}'>;
type Source = NonNullable<Get<'/v1/campus/sources'>['lms']>;

function AssignmentRow({ item }: { item: Assignment }) {
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  const selected = params.get('selected') === item.id;
  if (location.pathname === '/assignments') params.set('selected', item.id);
  const returnTo = location.pathname + (params.size ? '?' + params : '');
  return <Link to={item.href} state={{ returnTo }} className={'campus-row campus-line' + (selected ? ' is-selected' : '')} aria-current={selected ? 'true' : undefined}>
    <span><strong>{item.title}</strong> {item.deadlineAdjusted && <Badge tone="accent">截止已调整</Badge>}
      <small>{item.course.name} · 个人提醒 {item.personal.reminderLabel}{item.personal.handled && ' · 个人已处理'}</small>
    </span>
    <span className="tabular campus-line-meta">{item.deadline.shortLabel}<small>{item.platformStatusLabel}</small></span>
  </Link>;
}

/** Failed course scopes are an exception: always on the page, one line each. */
function CoverageIssues({ source }: { source: Source | null }) {
  if (!source?.coverage?.failed.length) return null;
  return <section className="campus-issues" aria-label="暂未更新的课程">
    <h3>{source.coverage.failed.length} 门课的作业暂未更新</h3>
    {source.coverage.failed.map(scope => <p key={scope.scopeKey}>{scope.label} · {scope.lastSuccessAt ? '显示的是 ' + beijingTime(scope.lastSuccessAt) + ' 的内容' : '还没有成功更新过'}</p>)}
  </section>;
}

/** L-设 detail for the campus page: scope, permissions and sync time, folded under 高级. */
function Coverage({ source }: { source: Source | null }) {
  if (!source) return <p className="campus-muted">尚未连接畅课。</p>;
  return <div className="campus-stack">
    <div className="campus-source-line"><strong>{source.displayName}</strong><Badge tone={source.status === 'ok' ? 'ok' : 'warn'}>{source.statusLabel}</Badge>
      <span className="campus-muted">最近更新 {source.lastSuccessLabel || '尚无记录'}</span></div>
    <CoverageIssues source={source} />
    <details className="campus-advanced"><summary>高级</summary>
      <p className="campus-muted">{source.coverage?.label || source.readScope} · {source.replyScope}{source.demo && ' · 演示来源'}</p>
      {source.note && <p className="campus-muted">{source.note}</p>}
    </details>
  </div>;
}

function EmptyAssignments({ source }: { source: Source | null }) {
  const awaitingFirstRead = !source?.demo && !source?.lastSuccessAt;
  const setup = useResource<Get<'/v1/campus/changke'>>(awaitingFirstRead ? '/v1/campus/changke' : null);
  const connectionLink = <Link className="link-muted" to="/campus">查看畅课连接</Link>;
  if (awaitingFirstRead) {
    const state = setup.data;
    let title = '尚未读到畅课作业';
    let description = '可在校园来源查看读取进度。';
    if (state?.status === 'pending') {
      title = '等待首份作业列表';
      description = state.nextReadAt ? '下次最早读取时间 · ' + beijingTime(state.nextReadAt) : '读取完成后，这里会显示作业和截止时间。';
    } else if (state?.status === 'needs_verification') {
      description = '请在校园来源完成学校验证。';
    } else if (state?.status === 'credentials_rejected') {
      description = '请在校园来源更新深大登录信息。';
    } else if (state?.status === 'unconfigured') {
      description = '连接深大畅课后，可以在这里查看作业和截止时间。';
    }
    return <EmptyState title={title} description={description} action={connectionLink} />;
  }
  if (source?.coverage?.failed.length || source?.status !== 'ok') {
    return <EmptyState title="已读取的作业中没有匹配项" action={connectionLink} />;
  }
  return <EmptyState title="这里是空的" description="当前筛选下没有作业。" />;
}

export function LiveAssignmentsPage() {
  const [params, setParams] = useSearchParams();
  const filters = [['', '全部课程'], ['pending','待提交'], ['submitted','已提交'], ['no_deadline','未设截止']] as const;
  const selected = filters.find(([key]) => key === params.get('status'))?.[0] || '';
  const result = useResource<Get<'/v1/campus/assignments'>>('/v1/campus/assignments' + (selected ? '?status=' + selected : ''));
  const data = result.data;
  return <Page className="campus-view">
    <CampusHeader title="畅课作业" icon={BookOpen} />
    <div className="filter-bar campus-choices">{filters.map(([key,label]) => <button key={key} className={'filter-chip ' + (key === selected ? 'active-soft' : '')}
      onClick={() => setParams(key ? { status: key } : {}, { replace: true })} aria-pressed={selected === key}>{label}</button>)}</div>
    {(!data || result.error) && <CampusPending {...result} />}
    {data && <div className="campus-stack campus-list-page">
      {!!data.source?.coverage?.failed.length && <p className="campus-issue-line"><span className="campus-issue-dot" aria-hidden="true" />
        {data.source.coverage.failed.length} 门课的作业暂未更新 <Link className="link-muted" to="/campus">查看</Link></p>}
      <div className="campus-lines">{data.items.map(item => <AssignmentRow key={item.id} item={item} />)}</div>
      {!data.items.length && <EmptyAssignments source={data.source} />}
      {data.source && <SourceLine source={data.source.displayName} updatedLabel={data.source.lastSuccessLabel ?? undefined}
        permission={data.source.readScope} extra={<Link className="ui-source-pop-link" to="/campus">查看校园来源</Link>} />}
    </div>}
  </Page>;
}

function MinutesSelect({ value, label, id, pending, change, options }: {
  value: number | null; label: string; id: string; pending: boolean; change: (value: number | null) => void; options: number[];
}) {
  const minutes = [...new Set([...options, ...(value === null ? [] : [value])])].sort((a,b) => a-b);
  return <select id={id} className="select" value={value ?? ''} disabled={pending}
    onChange={event => change(event.target.value === '' ? null : Number(event.target.value))}>
    <option value="">不提醒</option>
    {minutes.map(m => <option key={m} value={m}>{value === m ? label : m === 0 ? '准时提醒' : m === 1440 ? '提前 1 天' : m % 60 === 0 ? `提前 ${m / 60} 小时` : `提前 ${m} 分钟`}</option>)}
  </select>;
}

export function LiveAssignmentDetailPage() {
  const { assignmentId } = useParams();
  const result = useResource<AssignmentDetail>(assignmentId ? '/v1/campus/assignments/' + encodeURIComponent(assignmentId) : null);
  const local = useLocalSimulation();
  const action = useCampusAction(result.reload);
  const item = result.data;
  if (!item || item.id !== assignmentId) return <Page><CampusBack fallback="/assignments">返回畅课作业</CampusBack><CampusPending {...result} /></Page>;
  const save = (body: { handled?: boolean; reminderOffsetMinutes?: number | null }) => action.run(async () => {
    await write('PUT', `/v1/campus/assignments/${encodeURIComponent(item.id)}/personal`, body, { version: item.personal.version });
  }, '个人设置已保存');
  const currentTime = toBeijingParts(item.deadline.at);
  const shifted = currentTime?.hhmm === '13:50';
  const fixture = local && item.provenance.demo && item.provenance.provider === 'changke' && item.sourceExternalId === 'lms-a-db-lab3';
  return <Page className="campus-view">
    <CampusBack fallback="/assignments">返回畅课作业</CampusBack>
    <CampusHeader title={item.title} icon={BookOpen} subtitle={<>{item.course.name}
      <span className="campus-badges"><span className="campus-badge-label">畅课</span><Badge tone="accent" title="畅课状态">{item.platformStatusLabel}</Badge>
        {item.personal.handled && <Badge tone="ok" title="个人状态">个人已处理</Badge>}</span></>}>
      {fixture && currentTime && <button className="btn" disabled={action.pending} onClick={() => action.run(async () => {
        await write('PATCH', '/v1/dev/mock/changke/assignments/' + encodeURIComponent(item.sourceExternalId),
          { deadlineAt: currentTime.dateKey + (shifted ? 'T23:59' : 'T13:50') + ':00+08:00' });
      }, '已同步演示畅课来源')}>{shifted ? '恢复源截止 23:59' : '演示：老师改期至 13:50'}</button>}
    </CampusHeader>
    {result.error && <CampusPending {...result} />}
    <section className="campus-facts">
      <div><small>课程截止</small><strong className="tabular campus-deadline">{item.deadline.label}</strong> {item.deadlineAdjusted && <Badge tone="accent">截止已调整</Badge>}
        {item.previousDeadline && <small>原截止 {item.previousDeadline.label}</small>}</div>
      <div><label htmlFor="assignment-reminder">个人提醒（独立于课程截止）</label>
        <MinutesSelect id="assignment-reminder" value={item.personal.reminderOffsetMinutes} label={item.personal.reminderLabel} options={[30,60,120,180,1440]}
          pending={action.pending} change={reminderOffsetMinutes => void save({ reminderOffsetMinutes })} /></div>
      <div><small>来源</small><SourceLine source={item.provenance.sourceName} updatedLabel={item.lastSyncLabel || '尚无记录'}
        cached={item.provenance.freshness === 'cached' ? true : undefined}
        extra={item.provenance.demo ? <span className="ui-source-pop-row"><span>数据</span><strong>演示样例</strong></span> : undefined}
        openHref={item.sourceUrl} openLabel="在畅课中打开" /></div>
    </section>
    {action.notice && <p role="status" className="campus-notice">{action.notice}</p>}
    <div className="two-col campus-sections"><section className="campus-panel"><h2>作业内容</h2><p className="campus-prose">{item.description || '来源未提供作业说明。'}</p>
      {!!item.attachments.length && <div><h3>原文附件</h3>{item.attachments.map((file,i) => <p key={i} className="campus-muted">{file.name} · {file.size}</p>)}</div>}
      <label className="campus-toggle"><input type="checkbox" checked={item.personal.handled} disabled={action.pending}
        onChange={e => void save({ handled: e.target.checked })} /><strong>个人已处理</strong></label>
    </section><section className="campus-panel"><h2>课程信息</h2><strong>{item.course.name}</strong>
      {item.sourceUrl && <a className="btn" href={item.sourceUrl} target="_blank" rel="noreferrer">查看畅课原文</a>}
      {item.course.id && <Link className="btn" to={'/courses/' + item.course.id} state={{ returnTo: item.href }}>打开课程详情</Link>}
      {!!item.deadlineHistory.length && <details><summary>截止变更记录（{item.deadlineHistory.length}）</summary>{item.deadlineHistory.map((h,i) =>
        <p key={i} className="campus-muted">{h.previousLabel} → {h.newLabel} · {h.detectedLabel || beijingTime(h.detectedAt)}</p>)}</details>}
    </section></div>
  </Page>;
}

export function LiveCourseDetailPage() {
  const { courseId } = useParams();
  const result = useResource<Course>(courseId ? '/v1/campus/courses/' + encodeURIComponent(courseId) : null);
  const action = useCampusAction(result.reload);
  const course = result.data;
  if (!course || course.id !== courseId) return <Page><CampusBack fallback="/timetable/week">返回课表</CampusBack><CampusPending {...result} /></Page>;
  return <Page className="campus-view">
    <CampusBack fallback="/timetable/week">返回课表</CampusBack>
    <CampusHeader icon={GraduationCap} title={course.name} subtitle={[course.term.name, course.teacher, course.originLabel].filter(Boolean).join(' · ')} />
    <div className="two-col campus-sections"><section className="campus-panel"><h2>上课安排</h2>
      {course.meetings.map(m => <div key={m.id}><strong>{m.timeLabel} · {m.room}</strong><p className="campus-muted">{m.weeksLabel} · {m.frequencyLabel} {m.sectionLabel}</p></div>)}
      {!course.meetings.length && <p>尚无上课时间。</p>}
      <label htmlFor="course-reminder">上课提醒</label><MinutesSelect id="course-reminder" value={course.personal.reminderMinutes} label={course.personal.reminderLabel}
        options={[5,10,20,30,60]} pending={action.pending} change={reminderMinutes => void action.run(async () => {
          await write('PUT', `/v1/campus/courses/${encodeURIComponent(course.id)}/personal`, { reminderMinutes }, { version: course.personal.version });
        }, '上课提醒已保存')} />
      <span className="campus-muted">最近更新 · {beijingTime(course.updatedAt)}</span>
      {action.notice && <p role="status">{action.notice}</p>}{result.error && <CampusPending {...result} />}
    </section><section className="campus-panel"><h2>课程作业</h2>
      <div className="campus-lines">{course.assignments.map(a => <AssignmentRow key={a.id} item={a} />)}</div>{!course.assignments.length && <p className="campus-muted">这门课程暂无已同步的作业。</p>}
      <Link className="btn" to="/assignments">查看全部作业</Link>
    </section></div>
  </Page>;
}

export function LiveCampusAccountPage() {
  const result = useResource<Get<'/v1/campus/sources'>>('/v1/campus/sources');
  const action = useCampusAction(result.reload);
  const data = result.data;
  const source = data?.lms;
  return <Page className="campus-view">
    <CampusHeader title="校园账号与来源" icon={School} />
    {(!data || result.error) && <CampusPending {...result} />}
    {data && <div className="two-col campus-sections">
      <section className="campus-panel"><h2>畅课</h2><ChangkeAccount source={data.lms} reloadSources={result.reload}><Coverage source={data.lms} />
        <div className="campus-actions">
          {source?.status === 'needs_reauth' && source.demo && <button className="btn btn-primary" disabled={action.pending}
            onClick={() => action.run(async () => { await write('POST', `/v1/connections/${encodeURIComponent(source.id)}/reauthorize`); }, '授权已更新，正在重新同步')}>重新授权</button>}
          {source?.canRead && <button className="btn" disabled={action.pending} onClick={() => action.run(async () => {
            await write('POST', `/v1/connections/${encodeURIComponent(source.id)}/sync`);
          }, '同步已加入队列')}>立即同步</button>}
          <Link className="btn" to={source ? '/connections?focus=' + encodeURIComponent(source.id) : '/connections'}>管理连接</Link>
          <Link className="btn" to="/assignments">查看作业</Link>
        </div>
        {action.notice && <p role="status">{action.notice}</p>}</ChangkeAccount>
      </section>
      <section className="campus-panel"><h2>课表</h2>
        {data.timetable.lastImport ? <div className="campus-stack"><div className="campus-source-line"><strong>{data.timetable.lastImport.fileName}</strong>
          <span className="campus-muted">导入于 {beijingTime(data.timetable.lastImport.confirmedAt)}</span></div><p>{data.timetable.lastImport.headline}</p></div> : <p>暂无已确认的导入记录。</p>}
        <details className="campus-advanced"><summary>高级</summary><p className="campus-muted">{data.timetable.note}</p></details>
        <div className="campus-actions"><Link className="btn btn-primary" to="/campus/import">导入课表</Link><Link className="btn" to="/timetable/week">查看课表</Link></div>
      </section>
    </div>}
  </Page>;
}
