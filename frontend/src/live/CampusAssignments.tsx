import { useEffect, useMemo, useState } from 'react';
import { BookOpen, Check, ChevronRight, ExternalLink, Layers } from 'lucide-react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { Badge, EmptyState, Page, PageHeader, Progress, Segmented, SourceLine, type BadgeTone, type SegmentOption } from '../components/ui';
import { ApiError, type Get, useResource, write } from './api';
import { CampusPending, beijingTime } from './CampusShared';

export type Assignment = Get<'/v1/campus/assignments'>['items'][number];
type AssignmentsResponse = Get<'/v1/campus/assignments'>;
type AssignmentCourse = AssignmentsResponse['courses'][number];
type AssignmentCounts = AssignmentsResponse['summary'];
type Source = NonNullable<AssignmentsResponse['source']>;
type StatusFilter = '' | 'pending' | 'overdue' | 'submitted' | 'no_deadline' | 'unknown';

const EMPTY_COUNTS: AssignmentCounts = {
  total: 0, pending: 0, overdue: 0, dueSoon: 0, dueWithin7Days: 0, submitted: 0, unknown: 0, noDeadline: 0, handled: 0,
};

export function assignmentStatusTone(item: Pick<Assignment, 'displayStatus' | 'urgency'>): BadgeTone {
  if (item.displayStatus === 'submitted') return 'ok';
  if (item.displayStatus === 'overdue') return 'danger';
  if (item.displayStatus === 'pending') return item.urgency === 'soon' ? 'accent' : 'neutral';
  return 'neutral';
}

function deadlineTime(item: Assignment): number | null {
  return item.deadline.at ? Date.parse(item.deadline.at) : null;
}

function sortByDeadlineAsc(items: Assignment[]): Assignment[] {
  return [...items].sort((a, b) => {
    const ta = deadlineTime(a);
    const tb = deadlineTime(b);
    if (ta === null && tb === null) return a.title.localeCompare(b.title, 'zh-CN');
    if (ta === null) return 1;
    if (tb === null) return -1;
    return ta !== tb ? ta - tb : a.title.localeCompare(b.title, 'zh-CN');
  });
}

function sortByDeadlineDesc(items: Assignment[]): Assignment[] {
  return [...items].sort((a, b) => {
    const ta = deadlineTime(a);
    const tb = deadlineTime(b);
    if (ta === null && tb === null) return a.title.localeCompare(b.title, 'zh-CN');
    if (ta === null) return 1;
    if (tb === null) return -1;
    return ta !== tb ? tb - ta : a.title.localeCompare(b.title, 'zh-CN');
  });
}

export function AssignmentRow({
  item,
  showCourse = true,
  onChanged,
}: {
  item: Assignment;
  showCourse?: boolean;
  onChanged?: () => void;
}) {
  const location = useLocation();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const params = new URLSearchParams(location.search);
  const selected = params.get('selected') === item.id;
  if (location.pathname === '/assignments') params.set('selected', item.id);
  const returnTo = location.pathname + (params.size ? '?' + params : '');

  async function toggleHandled() {
    if (busy) return;
    setBusy(true);
    setErr('');
    try {
      await write(
        'PUT',
        `/v1/campus/assignments/${encodeURIComponent(item.id)}/personal`,
        { handled: !item.personal.handled },
        { version: item.personal.version },
      );
      onChanged?.();
    } catch (error) {
      setErr(error instanceof Error ? error.message : '保存失败，请重试');
      if (error instanceof ApiError && error.status === 412) onChanged?.();
    } finally {
      setBusy(false);
    }
  }

  const rowClass = [
    'asg-row',
    selected ? 'is-selected' : '',
    item.displayStatus === 'submitted' ? 'is-submitted' : '',
    item.urgency === 'soon' ? 'is-urgent' : '',
  ].filter(Boolean).join(' ');

  return (
    <div className={rowClass}>
      <button
        type="button"
        role="checkbox"
        aria-checked={item.personal.handled}
        aria-label={item.personal.handled ? `取消标记「${item.title}」为个人已处理` : `标记「${item.title}」为个人已处理`}
        data-tooltip={item.personal.handled ? '取消个人已处理' : '标记个人已处理'}
        className={'asg-check' + (item.personal.handled ? ' is-checked' : '')}
        disabled={busy}
        onClick={() => void toggleHandled()}
      >
        {item.personal.handled && <Check size={12} strokeWidth={2.5} aria-hidden="true" />}
      </button>

      <div className="asg-row-body">
        <Link to={item.href} state={{ returnTo }} className="asg-row-link" aria-current={selected ? 'true' : undefined}>
          <span className="asg-row-main">
            <span className="asg-row-title-line">
              <strong className="asg-row-title">{item.title}</strong>
              <Badge tone={assignmentStatusTone(item)}>{item.displayStatusLabel}</Badge>
              {item.deadlineAdjusted && <Badge tone="accent">截止已调整</Badge>}
            </span>
            <span className="asg-row-sub">
              {showCourse && <span className="asg-row-course-text">{item.course.name}</span>}
              <span>个人提醒 {item.personal.reminderLabel}</span>
              {item.personal.handled && <span className="asg-row-tag">个人已处理</span>}
              {item.provenance.freshness === 'cached' && <span className="asg-row-stale">暂未更新</span>}
            </span>
          </span>
          <span className="tabular asg-row-due">
            <span className={'asg-due-primary' + (item.urgency === 'soon' ? ' is-soon' : item.urgency === 'overdue' ? ' is-overdue' : '')}>
              {item.deadline.shortLabel}
            </span>
            {item.deadline.label !== item.deadline.shortLabel && (
              <small className="asg-due-exact">{item.deadline.label}</small>
            )}
          </span>
        </Link>
        {err && <p role="alert" className="asg-row-err">{err}</p>}
      </div>

      {item.provenance.sourceUrl && (
        <a
          href={item.provenance.sourceUrl}
          target="_blank"
          rel="noreferrer"
          className="ui-icon-btn ui-icon-btn--sm asg-ext"
          aria-label={`在畅课中打开「${item.title}」`}
          data-tooltip="去畅课查看"
        >
          <ExternalLink size={14} strokeWidth={1.8} aria-hidden="true" />
        </a>
      )}
    </div>
  );
}

function EmptyAssignments({
  source,
  activeCourse,
  onClearCourse,
}: {
  source: Source | null;
  activeCourse: AssignmentCourse | null;
  onClearCourse: () => void;
}) {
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
    } else if (state?.status === 'unavailable') {
      title = '畅课同步暂未完成';
      description = '可在校园来源查看原因并手动重试。';
    } else if (state?.status === 'unconfigured') {
      description = '连接深大畅课后，可以在这里查看作业和截止时间。';
    }
    return <EmptyState title={title} description={description} action={connectionLink} />;
  }
  if (activeCourse && activeCourse.counts.total === 0) {
    return (
      <EmptyState
        title={`${activeCourse.name}暂无作业`}
        description="这门课目前还没有发布作业。"
        action={
          activeCourse.sourceUrl ? (
            <a className="btn btn-sm" href={activeCourse.sourceUrl} target="_blank" rel="noreferrer">在畅课查看课程</a>
          ) : (
            <button type="button" className="btn btn-sm" onClick={onClearCourse}>查看全部课程</button>
          )
        }
      />
    );
  }
  if (source?.coverage?.failed.length || source?.status !== 'ok') {
    return <EmptyState title="已读取的作业中没有匹配项" action={connectionLink} />;
  }
  return <EmptyState title="这里是空的" description="当前筛选下没有作业。" />;
}

function AssignmentSection({
  title,
  count,
  tone = 'default',
  items,
  showCourse,
  onChanged,
}: {
  title: string;
  count: number;
  tone?: 'default' | 'urgent' | 'danger' | 'ok';
  items: Assignment[];
  showCourse: boolean;
  onChanged?: () => void;
}) {
  if (!items.length) return null;
  return (
    <section className="asg-group" aria-label={title}>
      <div className="asg-group-head">
        <h2 className={'asg-group-title' + (tone !== 'default' ? ` is-${tone}` : '')}>{title}</h2>
        <span className="tabular asg-group-count">{count}</span>
      </div>
      <div className="asg-list">
        {items.map(item => (
          <AssignmentRow
            key={item.id}
            item={item}
            showCourse={showCourse}
            onChanged={onChanged}
          />
        ))}
      </div>
    </section>
  );
}

function CourseRail({
  courses,
  selectedCourseId,
  totalPending,
  totalUrgent,
  onSelect,
}: {
  courses: AssignmentCourse[];
  selectedCourseId: string;
  totalPending: number;
  totalUrgent: number;
  onSelect: (externalCourseId: string) => void;
}) {
  const activeCourses = courses.filter(c => c.counts.total > 0);
  const emptyCourses = courses.filter(c => c.counts.total === 0);

  const renderCourseItem = (course: AssignmentCourse, muted = false) => {
    const active = selectedCourseId === course.externalCourseId;
    const urgent = course.counts.overdue > 0 || course.counts.dueSoon > 0;
    const allDone = course.counts.total > 0 && course.counts.pending === 0 && course.counts.submitted === course.counts.total;
    return (
      <button
        key={course.externalCourseId}
        type="button"
        className={'asg-rail-item' + (active ? ' is-active' : '') + (muted ? ' is-quiet' : '')}
        aria-pressed={active}
        onClick={() => onSelect(course.externalCourseId)}
      >
        <span className="asg-rail-name">
          {course.syncStatus === 'failed' && <span className="asg-rail-warn-dot" aria-label="暂未更新" />}
          <span className="asg-rail-label">{course.name}</span>
        </span>
        <span className="tabular asg-rail-meta">
          {course.counts.pending > 0 ? (
            <span className={'asg-rail-count' + (urgent ? ' is-urgent' : '')}>{course.counts.pending}</span>
          ) : allDone ? (
            <Check size={13} className="asg-rail-done" aria-label="已全部提交" />
          ) : (
            <span className="asg-rail-zero">{course.counts.total}</span>
          )}
        </span>
      </button>
    );
  };

  return (
    <nav className="asg-rail" aria-label="课程目录">
      <button
        type="button"
        className={'asg-rail-item asg-rail-all' + (!selectedCourseId ? ' is-active' : '')}
        aria-pressed={!selectedCourseId}
        onClick={() => onSelect('')}
      >
        <span className="asg-rail-name">
          <Layers size={15} strokeWidth={1.8} aria-hidden="true" />
          <span className="asg-rail-label">全部课程</span>
        </span>
        <span className="tabular asg-rail-meta">
          {totalPending > 0 ? (
            <span className={'asg-rail-count' + (totalUrgent > 0 ? ' is-urgent' : '')}>{totalPending}</span>
          ) : (
            <span className="asg-rail-zero">0</span>
          )}
        </span>
      </button>

      {!!activeCourses.length && (
        <div className="asg-rail-section">
          <p className="asg-rail-heading">本学期课程</p>
          <div className="asg-rail-list">{activeCourses.map(c => renderCourseItem(c, false))}</div>
        </div>
      )}

      {!!emptyCourses.length && (
        <div className="asg-rail-section asg-rail-section--quiet">
          <p className="asg-rail-heading">暂无作业</p>
          <div className="asg-rail-list">{emptyCourses.map(c => renderCourseItem(c, true))}</div>
        </div>
      )}
    </nav>
  );
}

export function LiveAssignmentsPage() {
  const [params, setParams] = useSearchParams();
  const validStatuses: StatusFilter[] = ['', 'pending', 'overdue', 'submitted', 'no_deadline', 'unknown'];
  const rawStatus = params.get('status') ?? '';
  const statusFilter: StatusFilter = (validStatuses.includes(rawStatus as StatusFilter) ? rawStatus : '') as StatusFilter;
  const selectedCourseId = params.get('course') ?? '';

  const query = new URLSearchParams();
  if (selectedCourseId) query.set('externalCourseId', selectedCourseId);
  if (statusFilter) query.set('status', statusFilter);
  const path = '/v1/campus/assignments' + (query.size ? '?' + query.toString() : '');

  const result = useResource<AssignmentsResponse>(path);
  const data = result.data;
  const [stableCourses, setStableCourses] = useState<AssignmentCourse[]>([]);
  useEffect(() => {
    if (data) setStableCourses(data.courses ?? []);
  }, [data]);
  const courses = data ? (data.courses ?? []) : stableCourses;
  const summary = data?.summary ?? EMPTY_COUNTS;
  const activeCourse = useMemo(
    () => (selectedCourseId ? courses.find(c => c.externalCourseId === selectedCourseId) ?? null : null),
    [courses, selectedCourseId],
  );

  const totalPendingAll = useMemo(
    () => (courses.length ? courses.reduce((acc, c) => acc + c.counts.pending, 0) : summary.pending),
    [courses, summary.pending],
  );
  const totalUrgentAll = useMemo(
    () => (courses.length ? courses.reduce((acc, c) => acc + c.counts.overdue + c.counts.dueSoon, 0) : summary.overdue + summary.dueSoon),
    [courses, summary.overdue, summary.dueSoon],
  );

  function updateQuery(nextCourse: string, nextStatus: StatusFilter) {
    const next: Record<string, string> = {};
    if (nextCourse) next.course = nextCourse;
    if (nextStatus) next.status = nextStatus;
    setParams(next, { replace: true });
  }

  const filterOptions = useMemo<Array<SegmentOption<StatusFilter>>>(() => {
    const opts: Array<SegmentOption<StatusFilter>> = [
      { value: '', label: '全部', count: summary.total },
      { value: 'pending', label: '待提交', count: summary.pending },
    ];
    if (summary.overdue > 0 || statusFilter === 'overdue') {
      opts.push({ value: 'overdue', label: '逾期未交', count: summary.overdue, alert: summary.overdue > 0, alertLabel: '有逾期未交作业' });
    }
    opts.push({ value: 'submitted', label: '已提交', count: summary.submitted });
    if (summary.noDeadline > 0 || statusFilter === 'no_deadline') {
      opts.push({ value: 'no_deadline', label: '未设截止', count: summary.noDeadline });
    }
    if (summary.unknown > 0 || statusFilter === 'unknown') {
      opts.push({ value: 'unknown', label: '状态未知', count: summary.unknown });
    }
    return opts;
  }, [summary, statusFilter]);

  const grouped = useMemo(() => {
    const items = data?.items ?? [];
    const upcomingPending = sortByDeadlineAsc(items.filter(a => a.displayStatus === 'pending' && a.deadline.precision !== 'none'));
    const overduePending = sortByDeadlineDesc(items.filter(a => a.displayStatus === 'overdue'));
    const noDeadlinePending = sortByDeadlineAsc(items.filter(a => a.displayStatus === 'pending' && a.deadline.precision === 'none'));
    const submitted = sortByDeadlineDesc(items.filter(a => a.displayStatus === 'submitted'));
    const unknown = sortByDeadlineDesc(items.filter(a => a.displayStatus === 'unknown'));
    const history = sortByDeadlineDesc(items.filter(a => a.displayStatus === 'submitted' || a.displayStatus === 'unknown'));
    const flat = statusFilter === 'pending'
      ? sortByDeadlineAsc(items)
      : statusFilter === 'submitted' || statusFilter === 'overdue' || statusFilter === 'unknown'
        ? sortByDeadlineDesc(items)
        : items;
    return { upcomingPending, overduePending, noDeadlinePending, submitted, unknown, history, flat };
  }, [data?.items, statusFilter]);

  const showCourseRail = courses.length > 0;
  const hasActivePending = grouped.upcomingPending.length + grouped.overduePending.length + grouped.noDeadlinePending.length > 0;
  const pageTitle = activeCourse ? activeCourse.name : '畅课作业';
  const pageSubtitle = activeCourse
    ? (
      <>
        <span>{summary.pending > 0 ? `待提交 ${summary.pending} 项` : '当前无待交作业'}</span>
        <span>·</span>
        <span>已提交 {summary.submitted} / {summary.total}</span>
      </>
    )
    : data && courses.length > 0
      ? (
        <>
          <span>共 {courses.length} 门课程</span>
          {summary.pending > 0 && <><span>·</span><span>{summary.pending} 项待提交</span></>}
        </>
      )
      : undefined;

  return (
    <Page width="wide" className="campus-view asg-page">
      <div className={showCourseRail ? 'asg-shell' : 'asg-shell asg-shell--single'}>
        {showCourseRail && (
          <CourseRail
            courses={courses}
            selectedCourseId={selectedCourseId}
            totalPending={totalPendingAll}
            totalUrgent={totalUrgentAll}
            onSelect={courseKey => updateQuery(courseKey, '')}
          />
        )}

        <div className="asg-main">
          <PageHeader
            eyebrow={activeCourse ? (
              <button type="button" className="asg-crumb" onClick={() => updateQuery('', '')}>
                <span>全部课程</span>
                <ChevronRight size={13} aria-hidden="true" />
                <span>单课作业</span>
              </button>
            ) : undefined}
            title={pageTitle}
            icon={!activeCourse ? BookOpen : undefined}
            subtitle={pageSubtitle}
            actions={activeCourse ? (
              <>
                {activeCourse.courseId && (
                  <Link className="btn btn-sm" to={'/courses/' + encodeURIComponent(activeCourse.courseId)}>课程详情</Link>
                )}
                {activeCourse.sourceUrl && (
                  <a className="btn btn-sm" href={activeCourse.sourceUrl} target="_blank" rel="noreferrer">畅课原页</a>
                )}
              </>
            ) : undefined}
          />

          {(!data || result.error) && <CampusPending {...result} />}

          {data && (
            <div className="campus-stack asg-content">
              {!activeCourse && !!data.source?.coverage?.failed.length && (
                <p className="campus-issue-line">
                  <span className="campus-issue-dot" aria-hidden="true" />
                  {data.source.coverage.failed.length} 门课的作业暂未更新
                  <Link className="link-muted" to="/campus">查看</Link>
                </p>
              )}

              {activeCourse && activeCourse.syncStatus === 'failed' && (
                <p className="campus-issue-line">
                  <span className="campus-issue-dot" aria-hidden="true" />
                  {activeCourse.name}本次暂未更新
                  {activeCourse.lastSuccessAt ? `，显示的是 ${beijingTime(activeCourse.lastSuccessAt)} 的内容` : ''}
                  <Link className="link-muted" to="/campus">查看</Link>
                </p>
              )}

              {summary.total > 0 && (
                <div className="asg-metrics" aria-label="作业概况">
                  {activeCourse ? (
                    <>
                      <button
                        type="button"
                        className={'asg-metric' + (statusFilter === 'pending' ? ' is-selected' : '')}
                        onClick={() => updateQuery(selectedCourseId, statusFilter === 'pending' ? '' : 'pending')}
                      >
                        <span className="asg-metric-label">待提交</span>
                        <strong className={'tabular asg-metric-value' + (summary.dueSoon > 0 ? ' is-accent' : '')}>{summary.pending}</strong>
                      </button>
                      <button
                        type="button"
                        className={'asg-metric' + (statusFilter === 'submitted' ? ' is-selected' : '')}
                        onClick={() => updateQuery(selectedCourseId, statusFilter === 'submitted' ? '' : 'submitted')}
                      >
                        <span className="asg-metric-label">已提交</span>
                        <strong className="tabular asg-metric-value is-ok">{summary.submitted}</strong>
                      </button>
                      <div className="asg-metric asg-metric--progress">
                        <span className="asg-metric-label">完成进度</span>
                        <strong className="tabular asg-metric-value">{summary.submitted} / {summary.total}</strong>
                        <Progress className="asg-progress" value={summary.submitted} max={Math.max(summary.total, 1)} label={`已提交 ${summary.submitted} / ${summary.total}`} />
                      </div>
                      <div className="asg-metric">
                        <span className="asg-metric-label">最近截止</span>
                        <strong className="tabular asg-metric-value asg-metric-value--text">
                          {activeCourse.nextDeadline ? activeCourse.nextDeadline.shortLabel : '暂无待交'}
                        </strong>
                      </div>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        className={'asg-metric' + (statusFilter === 'pending' ? ' is-selected' : '')}
                        onClick={() => updateQuery('', statusFilter === 'pending' ? '' : 'pending')}
                      >
                        <span className="asg-metric-label">待提交</span>
                        <strong className={'tabular asg-metric-value' + (summary.dueSoon > 0 ? ' is-accent' : '')}>{summary.pending}</strong>
                      </button>
                      <div className="asg-metric">
                        <span className="asg-metric-label">7 天内截止</span>
                        <strong className="tabular asg-metric-value">{summary.dueWithin7Days}</strong>
                      </div>
                      {summary.overdue > 0 && (
                        <button
                          type="button"
                          className={'asg-metric' + (statusFilter === 'overdue' ? ' is-selected' : '')}
                          onClick={() => updateQuery('', statusFilter === 'overdue' ? '' : 'overdue')}
                        >
                          <span className="asg-metric-label">逾期未交</span>
                          <strong className="tabular asg-metric-value is-danger">{summary.overdue}</strong>
                        </button>
                      )}
                      <button
                        type="button"
                        className={'asg-metric' + (statusFilter === 'submitted' ? ' is-selected' : '')}
                        onClick={() => updateQuery('', statusFilter === 'submitted' ? '' : 'submitted')}
                      >
                        <span className="asg-metric-label">已提交</span>
                        <strong className="tabular asg-metric-value is-ok">{summary.submitted}</strong>
                      </button>
                      {summary.unknown > 0 && (
                        <button
                          type="button"
                          className={'asg-metric' + (statusFilter === 'unknown' ? ' is-selected' : '')}
                          onClick={() => updateQuery('', statusFilter === 'unknown' ? '' : 'unknown')}
                        >
                          <span className="asg-metric-label">状态未知</span>
                          <strong className="tabular asg-metric-value">{summary.unknown}</strong>
                        </button>
                      )}
                    </>
                  )}
                </div>
              )}

              {(summary.total > 0 || statusFilter !== '') && (
                <div className="asg-toolbar">
                  <Segmented
                    label="按提交状态筛选"
                    options={filterOptions}
                    value={statusFilter}
                    onChange={next => updateQuery(selectedCourseId, next)}
                  />
                </div>
              )}

              {data.items.length === 0 ? (
                <EmptyAssignments
                  source={data.source}
                  activeCourse={activeCourse}
                  onClearCourse={() => updateQuery('', '')}
                />
              ) : statusFilter !== '' ? (
                <div className="asg-list">
                  {grouped.flat.map(item => (
                    <AssignmentRow
                      key={item.id}
                      item={item}
                      showCourse={!activeCourse}
                      onChanged={result.reload}
                    />
                  ))}
                </div>
              ) : !activeCourse ? (
                <div className="asg-groups">
                  <AssignmentSection
                    title="待提交 · 即将截止"
                    count={grouped.upcomingPending.length}
                    tone={grouped.upcomingPending.some(a => a.urgency === 'soon') ? 'urgent' : 'default'}
                    items={grouped.upcomingPending}
                    showCourse
                    onChanged={result.reload}
                  />
                  <AssignmentSection
                    title="逾期未交"
                    count={grouped.overduePending.length}
                    tone="danger"
                    items={grouped.overduePending}
                    showCourse
                    onChanged={result.reload}
                  />
                  <AssignmentSection
                    title="未设截止"
                    count={grouped.noDeadlinePending.length}
                    items={grouped.noDeadlinePending}
                    showCourse
                    onChanged={result.reload}
                  />
                  {!hasActivePending && grouped.history.length > 0 && (
                    <p className="asg-all-clear">当前没有待提交的作业，以下为已提交与历史记录。</p>
                  )}
                  {grouped.history.length > 0 && (
                    <details className="asg-history" open={!hasActivePending}>
                      <summary className="asg-history-summary">
                        <span>已提交与历史</span>
                        <span className="tabular asg-group-count">{grouped.history.length}</span>
                      </summary>
                      <div className="asg-list">
                        {grouped.history.map(item => (
                          <AssignmentRow
                            key={item.id}
                            item={item}
                            showCourse
                            onChanged={result.reload}
                          />
                        ))}
                      </div>
                    </details>
                  )}
                </div>
              ) : (
                <div className="asg-groups">
                  <AssignmentSection
                    title="待提交"
                    count={grouped.upcomingPending.length + grouped.noDeadlinePending.length}
                    tone={grouped.upcomingPending.some(a => a.urgency === 'soon') ? 'urgent' : 'default'}
                    items={[...grouped.upcomingPending, ...grouped.noDeadlinePending]}
                    showCourse={false}
                    onChanged={result.reload}
                  />
                  <AssignmentSection
                    title="逾期未交"
                    count={grouped.overduePending.length}
                    tone="danger"
                    items={grouped.overduePending}
                    showCourse={false}
                    onChanged={result.reload}
                  />
                  <AssignmentSection
                    title="已提交"
                    count={grouped.submitted.length}
                    tone="ok"
                    items={grouped.submitted}
                    showCourse={false}
                    onChanged={result.reload}
                  />
                  <AssignmentSection
                    title="提交状态未知"
                    count={grouped.unknown.length}
                    items={grouped.unknown}
                    showCourse={false}
                    onChanged={result.reload}
                  />
                </div>
              )}

              {data.source && (
                <SourceLine
                  source={data.source.displayName}
                  updatedLabel={data.source.lastSuccessLabel ?? undefined}
                  permission={data.source.readScope}
                  extra={<Link className="ui-source-pop-link" to="/campus">查看校园来源</Link>}
                />
              )}
            </div>
          )}
        </div>
      </div>
    </Page>
  );
}
