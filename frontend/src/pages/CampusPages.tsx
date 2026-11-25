import { useLive } from '../live/api';
import { LiveTimetableWeekPage, LiveTimetableDayPage, LiveCourseDetailPage, LiveAssignmentsPage, LiveAssignmentDetailPage, LiveCampusAccountPage, LiveCampusImportPage } from '../live/Campus';
import React, { useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  Bell,
  BookOpen,
  Calendar,
  ChevronRight,
  Clock,
  ExternalLink,
  FileSpreadsheet,
  GraduationCap,
  MapPin,
  RefreshCw,
  Upload,
} from 'lucide-react';
import { computeCampusImportDiff, useAppStore } from '../store/AppStore';
import { formatAssignmentDeadlineBeijing } from '../utils/dateTime';

const WEEK_DAYS = [
  { day: 1, label: '周一', date: '11 月 16 日', shortDate: '16' },
  { day: 2, label: '周二', date: '11 月 17 日', shortDate: '17' },
  { day: 3, label: '周三', date: '11 月 18 日', shortDate: '18' },
  { day: 4, label: '周四', date: '11 月 19 日', shortDate: '19' },
  { day: 5, label: '周五', date: '11 月 20 日', shortDate: '20' },
  { day: 6, label: '周六', date: '11 月 21 日', shortDate: '21' },
  { day: 7, label: '周日', date: '11 月 22 日', shortDate: '22' },
];

const HOURS = ['08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00', '18:00'];

/* =========================================================
   11 本周课表
========================================================= */
const DemoTimetableWeekPage: React.FC = () => {
  const navigate = useNavigate();
  const { courses } = useAppStore();
  const [weekNum, setWeekNum] = useState(12);

  return (
    <div>
      <div className="page-header">
        <div className="page-header-left">
          <div className="page-title-row">
            <div className="page-icon-box">
              <Calendar size={22} strokeWidth={1.7} />
            </div>
            <h1 className="page-title">本周课表</h1>
          </div>
          <p className="page-subtitle tabular">
            <span>第 {weekNum} 周</span>
            <span>·</span>
            <span>11 月 16 日—22 日</span>
            <span>·</span>
            <span>北京时间</span>
          </p>
        </div>

        <div className="page-header-actions demo-campus-1">
          <div className="demo-campus-2">
            <button
              type="button"
              className="btn btn-sm btn-ghost demo-campus-3"
              onClick={() => navigate('/timetable/day')}
            >
              日
            </button>
            <button
              type="button"
              className="btn btn-sm btn-primary demo-campus-3"
              aria-current="page"
            >
              周
            </button>
          </div>
          <button type="button" className="btn btn-sm" onClick={() => setWeekNum((w) => (w === 12 ? 13 : 12))}>
            切换教学周
          </button>
          <button type="button" className="btn btn-sm" onClick={() => navigate('/campus')}>
            校园来源
          </button>
          <button type="button" className="btn btn-sm btn-soft" onClick={() => navigate('/campus/import')}>
            <Upload size={14} />
            <span>导入课表</span>
          </button>
        </div>
      </div>

      {/* Responsive Week Timetable Grid */}
      <div className="card demo-campus-4">
        <div className="demo-campus-5"
        >
          {/* Header Row */}
          <div className="demo-campus-6" />
          {WEEK_DAYS.map((d) => (
            <div
              key={d.day}
              style={{
                borderBottom: '1px solid var(--border)',
                borderLeft: '1px solid var(--border)',
                padding: '10px 8px',
                textAlign: 'center',
                background: d.day === 4 ? 'var(--bg-selected-warm)' : 'transparent',
              }}
            >
              <div className="demo-campus-7">{d.label}</div>
              <div className="tabular demo-campus-8">
                {d.date}
              </div>
            </div>
          ))}

          {/* Time Rows */}
          {HOURS.map((hour) => {
            const hourInt = parseInt(hour.slice(0, 2), 10);
            return (
              <React.Fragment key={hour}>
                <div
                  className="tabular demo-campus-9"
                >
                  {hour}
                </div>
                {WEEK_DAYS.map((d) => {
                  const courseHere = courses.find(
                    (c) => c.dayOfWeek === d.day && parseInt(c.startTime.slice(0, 2), 10) === hourInt
                  );
                  const isHighlight = courseHere?.id === 'course-cn';
                  return (
                    <div className="demo-campus-10"
                      key={`${hour}-${d.day}`}
                    >
                      {courseHere && (
                        <button
                          type="button"
                          onClick={() => navigate(`/courses/${courseHere.id}`)}
                          style={{
                            width: '100%',
                            textAlign: 'left',
                            padding: '8px 9px',
                            borderRadius: 9,
                            background: isHighlight ? 'var(--bg-card-accent)' : 'var(--bg-subtle)',
                            border: isHighlight ? '1.5px solid var(--accent)' : '1px solid var(--border)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 3,
                          }}
                        >
                          <span className="demo-campus-11">
                            <span className="desktop-only">{courseHere.name}</span>
                            <span className="mobile-only">{courseHere.shortName}</span>
                          </span>
                          <span
                            className="tabular demo-campus-12"
                          >
                            <MapPin size={11} />
                            {courseHere.room}
                          </span>
                          <span className="tabular demo-campus-13">
                            {courseHere.startTime}–{courseHere.endTime}
                          </span>
                        </button>
                      )}
                    </div>
                  );
                })}
              </React.Fragment>
            );
          })}
        </div>
      </div>
    </div>
  );
};

/* =========================================================
   12 当日课表
========================================================= */
const DemoTimetableDayPage: React.FC = () => {
  const navigate = useNavigate();
  const { courses, updateCourseReminder } = useAppStore();
  const [selectedDay, setSelectedDay] = useState(4); // Default Thursday 11 月 19 日

  const dayMeta = WEEK_DAYS.find((d) => d.day === selectedDay) ?? WEEK_DAYS[3];
  const dayCourses = courses.filter((c) => c.dayOfWeek === selectedDay);

  return (
    <div className="demo-campus-14">
      <div className="page-header">
        <div className="page-header-left">
          <div className="page-title-row">
            <div className="page-icon-box">
              <Calendar size={22} strokeWidth={1.7} />
            </div>
            <h1 className="page-title">当日课表</h1>
          </div>
          <p className="page-subtitle tabular">
            <span>{dayMeta.date} · {dayMeta.label}</span>
            <span>·</span>
            <span>第 12 周</span>
          </p>
        </div>

        <div className="page-header-actions">
          <div className="demo-campus-2">
            <button type="button" className="btn btn-sm btn-primary demo-campus-3">
              日
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost demo-campus-3"
              onClick={() => navigate('/timetable/week')}
            >
              周
            </button>
          </div>
        </div>
      </div>

      {/* Day Picker Strip */}
      <div className="demo-campus-15"
      >
        {WEEK_DAYS.map((d) => {
          const active = d.day === selectedDay;
          return (
            <button
              key={d.day}
              type="button"
              onClick={() => setSelectedDay(d.day)}
              style={{
                padding: '10px 4px',
                borderRadius: 12,
                border: active ? '1.5px solid var(--accent)' : '1px solid var(--border)',
                background: active ? 'var(--bg-card-accent)' : 'var(--bg-main)',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 4,
              }}
            >
              <span className="demo-campus-8">{d.label}</span>
              <span className="tabular demo-campus-16">
                {d.shortDate}
              </span>
            </button>
          );
        })}
      </div>

      {dayCourses.length === 0 ? (
        <div className="card-subtle demo-campus-17">
          {dayMeta.label}暂无排课 · 可切换其他日期或查看整周课表
        </div>
      ) : (
        <div className="demo-campus-18">
          {dayCourses.map((course) => (
            <div key={course.id} className="card-accent demo-campus-19">
              <div className="demo-campus-20"
                onClick={() => navigate(`/courses/${course.id}`)}
              >
                <div>
                  <div className="tabular demo-campus-21">
                    {course.startTime}–{course.endTime} · {course.section}
                  </div>
                  <h2 className="demo-campus-22">{course.name}</h2>
                  <div className="demo-campus-23">
                    <span className="demo-campus-24">
                      <MapPin size={15} />
                      <strong>{course.room}</strong>
                    </span>
                    <span>{course.teacher}</span>
                    <span>{course.weeks}</span>
                  </div>
                </div>
                <ChevronRight size={18} color="var(--text-muted)" />
              </div>

              <div className="demo-campus-25"
              >
                <span className="demo-campus-26">
                  <Bell size={14} color="var(--accent)" />
                  <span>上课提醒：提前 {course.reminderMinutes} 分钟</span>
                </span>
                <div className="demo-campus-27">
                  {[10, 15, 20, 30].map((m) => (
                    <button
                      key={m}
                      type="button"
                      className={`btn btn-sm ${course.reminderMinutes === m ? 'btn-primary' : ''}`}
                      onClick={() => updateCourseReminder(course.id, m)}
                    >
                      {m} 分
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

/* =========================================================
   13 课程详情
========================================================= */
const DemoCourseDetailPage: React.FC = () => {
  const { courseId } = useParams<{ courseId: string }>();
  const navigate = useNavigate();
  const { courses, assignments } = useAppStore();

  const course = courses.find((c) => c.id === courseId);
  if (!course) return <div className="card"><p>找不到这门课程。</p><button className="btn" onClick={() => navigate('/timetable/week')}>返回课表</button></div>;
  const courseAssignments = assignments.filter((a) => a.courseId === course.id);

  return (
    <div className="demo-campus-14">
      <div className="page-header">
        <div className="page-header-left">
          <button
            type="button"
            className="link-muted demo-campus-28"
            onClick={() => navigate('/timetable/week')}
          >
            <ArrowLeft size={15} />
            <span>返回课程表</span>
          </button>
          <h1 className="page-title demo-campus-29">
            {course.name}
          </h1>
          <p className="page-subtitle tabular">
            {course.dayLabel} {course.startTime}–{course.endTime} · {course.room}
          </p>
        </div>

        <button type="button" className="btn btn-sm" onClick={() => navigate('/campus')}>
          调课与来源设置
        </button>
      </div>

      <div className="two-col">
        <div className="card">
          <h2 className="demo-campus-30">课程信息</h2>
          <div className="demo-campus-31">
            <span className="demo-campus-32">上课时间</span>
            <span className="tabular demo-campus-33">
              {course.dayLabel} {course.startTime}–{course.endTime}（{course.section}）
            </span>
            <span className="demo-campus-32">上课地点</span>
            <span className="demo-campus-34">{course.room}</span>
            <span className="demo-campus-32">教学周</span>
            <span>
              {course.weeks} · {course.frequency}
            </span>
            <span className="demo-campus-32">任课教师</span>
            <span>{course.teacher}</span>
            <span className="demo-campus-32">时区口径</span>
            <span>北京时间（UTC+8）</span>
          </div>
        </div>

        <div className="card">
          <div className="section-heading">
            <h2>关联作业</h2>
            <button type="button" className="link-muted" onClick={() => navigate('/assignments')}>
              <span>全部作业</span>
              <ChevronRight size={14} />
            </button>
          </div>

          {courseAssignments.length === 0 ? (
            <div className="demo-campus-35">该课程暂无待处理作业</div>
          ) : (
            <div className="demo-campus-36">
              {courseAssignments.map((asg) => (
                <div
                  key={asg.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => navigate(`/assignments/${asg.id}`)}
                  className="card-subtle demo-campus-37"
                >
                  <div className="demo-campus-38">{asg.title}</div>
                  <div className="tabular demo-campus-39">
                    截止：{asg.sourceDeadlineDisplay} ·{' '}
                    {asg.platformStatus === 'submitted' ? '已提交' : '待提交'}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

/* =========================================================
   14 畅课作业
========================================================= */
const DemoAssignmentsPage: React.FC = () => {
  const navigate = useNavigate();
  const {
    assignments,
    campusSyncedCount,
    campusTotalCount,
    campusFailedCourse,
    viewFilters,
    setViewFilter,
  } = useAppStore();

  const filter = (viewFilters['assignments'] as 'all' | 'pending' | 'submitted' | 'no-ddl') || 'all';

  const visibleAssignments = useMemo(() => {
    const filtered = assignments.filter((a) => {
      if (filter === 'pending') return a.platformStatus === 'pending';
      if (filter === 'submitted') return a.platformStatus === 'submitted';
      if (filter === 'no-ddl') return a.sourceDeadlineIso === null;
      return true;
    });
    return [...filtered].sort((a, b) => {
      if (!a.sourceDeadlineIso) return 1;
      if (!b.sourceDeadlineIso) return -1;
      return new Date(a.sourceDeadlineIso).getTime() - new Date(b.sourceDeadlineIso).getTime();
    });
  }, [assignments, filter]);

  const hasPartialFailure = campusSyncedCount < campusTotalCount;

  return (
    <div>
      <div className="page-header">
        <div className="page-header-left">
          <div className="page-title-row">
            <div className="page-icon-box">
              <BookOpen size={22} strokeWidth={1.7} />
            </div>
            <h1 className="page-title">畅课作业</h1>
          </div>
          <p className="page-subtitle tabular">
            {campusSyncedCount}/{campusTotalCount} 门课已同步
            {campusFailedCourse ? `（${campusFailedCourse} 未获取最新作业）` : ' · 全部课程正常'}
          </p>
        </div>

        {hasPartialFailure && (
          <button
            type="button"
            className="card-accent demo-campus-40"
            onClick={() => navigate('/campus')}
          >
            <AlertCircle size={16} color="var(--accent)" />
            <span>部分课程同步失败，可能有作业未更新。</span>
            <strong className="demo-campus-41">查看详情 &gt;</strong>
          </button>
        )}
      </div>

      <div className="filter-bar demo-campus-42">
        {(
          [
            ['all', '全部课程'],
            ['pending', '待提交'],
            ['submitted', '已提交'],
            ['no-ddl', '未设截止'],
          ] as const
        ).map(([k, lbl]) => (
          <button
            key={k}
            type="button"
            className={`filter-chip ${filter === k ? 'active-soft' : ''}`}
            onClick={() => setViewFilter('assignments', k)}
          >
            {lbl}
          </button>
        ))}
      </div>

      <div className="two-col">
        {/* Assignment List */}
        <div className="demo-campus-36">
          {visibleAssignments.map((asg, idx) => {
            const ddl = formatAssignmentDeadlineBeijing(asg.sourceDeadlineIso, asg.sourceDeadlineShort);
            return (
            <button
              key={asg.id}
              type="button"
              onClick={() => navigate(`/assignments/${asg.id}`)}
              style={{
                width: '100%',
                textAlign: 'left',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 14,
                padding: '15px 16px',
                borderRadius: 12,
                background: idx === 0 && asg.platformStatus === 'pending' ? 'var(--bg-selected-warm)' : 'var(--bg-main)',
                border: idx === 0 && asg.platformStatus === 'pending' ? '1px solid #EEDBD0' : '1px solid var(--border)',
                cursor: 'pointer',
              }}
            >
              <div className="demo-campus-43">
                <div className="demo-campus-44">
                  <span className="demo-campus-45">{asg.title}</span>
                  {asg.deadlineAdjusted && (
                    <span className="pill pill-accent demo-campus-46">
                      截止已调整
                    </span>
                  )}
                </div>
                <div className="demo-campus-47">
                  {asg.courseName} · 个人提醒：{asg.personalReminder}
                </div>
              </div>

              <div className="demo-campus-48">
                <div
                  className="tabular"
                  style={{
                    fontSize: 13.5,
                    fontWeight: 650,
                    color: ddl.short.includes('今晚') || ddl.short.includes('今天') ? 'var(--accent-text)' : 'var(--text-primary)',
                  }}
                >
                  {ddl.short}
                </div>
                <div
                  style={{
                    fontSize: 12,
                    marginTop: 3,
                    color: asg.platformStatus === 'submitted' ? 'var(--status-ok)' : 'var(--text-secondary)',
                  }}
                >
                  {asg.platformStatus === 'submitted' ? '✓ 已提交' : '○ 待提交'}
                </div>
              </div>
            </button>
            );
          })}
        </div>

        {/* Right Sync Summary */}
        <div className="demo-campus-49">
          <div className="card">
            <h2 className="demo-campus-50">课程同步</h2>
            {hasPartialFailure ? (
              <div className="card-accent demo-campus-51">
                <div className="demo-campus-52">
                  部分课程同步失败
                </div>
                <div className="demo-campus-53">
                  受影响课程：<strong>{campusFailedCourse}</strong>（已保留上次缓存）
                </div>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => navigate('/campus')}
                >
                  查看详情
                </button>
              </div>
            ) : null /* §6.3: normal state says nothing */}

            <div className="demo-campus-54">
              <div
                style={{
                  width: 78,
                  height: 78,
                  borderRadius: '50%',
                  background: `conic-gradient(var(--accent) 0 ${(campusSyncedCount / campusTotalCount) * 360}deg, var(--border) 0 360deg)`,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <div
                  className="tabular demo-campus-55"
                >
                  {campusSyncedCount}/{campusTotalCount}
                </div>
              </div>
              <div className="demo-campus-56">
                <div>已同步：{campusSyncedCount} 门课</div>
                <div>同步失败：{campusTotalCount - campusSyncedCount} 门课</div>
              </div>
            </div>
          </div>

          <div className="card-subtle demo-campus-57">
            来源说明：作业截止时间与「待提交／已提交」状态均来自深圳大学畅课，按北京时间显示；个人提醒与待办勾选独立保存。
          </div>
        </div>
      </div>
    </div>
  );
};

/* =========================================================
   15 作业详情
========================================================= */
const DemoAssignmentDetailPage: React.FC = () => {
  const { assignmentId } = useParams<{ assignmentId: string }>();
  const navigate = useNavigate();
  const {
    assignments,
    courses,
    updateAssignmentPersonalReminder,
    toggleAssignmentPersonalHandled,
    simulateDeadlineShift,
  } = useAppStore();

  const asg = assignments.find((a) => a.id === assignmentId);
  if (!asg) return <div className="card"><p>找不到这份作业。</p><button className="btn" onClick={() => navigate('/assignments')}>返回畅课作业</button></div>;
  const course = courses.find((c) => c.id === asg.courseId);
  const formattedDdl = formatAssignmentDeadlineBeijing(
    asg.sourceDeadlineIso,
    asg.sourceDeadlineDisplay
  );
  const isShiftedEarlier = formattedDdl.parts?.hhmm === '13:50';

  return (
    <div className="demo-campus-58">
      <div className="page-header">
        <div className="page-header-left">
          <button
            type="button"
            className="link-muted demo-campus-28"
            onClick={() => navigate('/assignments')}
          >
            <ArrowLeft size={15} />
            <span>返回畅课作业</span>
          </button>
          <div className="page-title-row demo-campus-29">
            <div className="page-icon-box">
              <BookOpen size={22} strokeWidth={1.7} />
            </div>
            <div>
              <h1 className="page-title">{asg.title}</h1>
              <div className="demo-campus-59">
                <span className="demo-campus-60">{asg.courseName}</span>
                <span
                  className={`pill ${asg.platformStatus === 'submitted' ? 'pill-ok' : 'pill-accent'}`}
                >
                  {asg.platformStatus === 'submitted' ? '已提交（畅课）' : '待提交'}
                </span>
              </div>
            </div>
          </div>
        </div>

        <button
          type="button"
          className="btn btn-sm"
          onClick={() => simulateDeadlineShift(asg.id, !isShiftedEarlier)}
        >
          <Clock size={14} />
          <span>{isShiftedEarlier ? '恢复源截止 23:59' : '演示：老师改期至 13:50'}</span>
        </button>
      </div>

      {/* Key Facts Bar (Source DDL vs Personal Reminder strictly separated) */}
      <div
        className="card-accent demo-campus-61"
      >
        <div>
          <div className="demo-campus-62">
            课程来源截止（北京时间）
          </div>
          <div className="demo-campus-44">
            <strong className="tabular demo-campus-63">
              {formattedDdl.full}
            </strong>
            {asg.deadlineAdjusted && (
              <span className="pill pill-accent demo-campus-64">
                截止已调整
              </span>
            )}
          </div>
          {asg.previousDeadlineDisplay && (
            <div className="tabular demo-campus-65">
              原截止：{asg.previousDeadlineDisplay}
            </div>
          )}
        </div>

        <div>
          <label className="demo-campus-66"
            htmlFor="personal-reminder-select"
          >
            个人提醒（独立于课程截止）
          </label>
          <select
            id="personal-reminder-select"
            className="select demo-campus-67"
            value={asg.personalReminder}
            onChange={(e) => updateAssignmentPersonalReminder(asg.id, e.target.value)}
          >
            <option value="提前 30 分钟">提前 30 分钟</option>
            <option value="提前 1 小时">提前 1 小时</option>
            <option value="提前 2 小时">提前 2 小时</option>
            <option value="提前 3 小时">提前 3 小时</option>
            <option value="提前 1 天">提前 1 天</option>
            <option value="不提醒">不提醒</option>
          </select>
        </div>

        <div>
          <div className="demo-campus-62">
            上次同步
          </div>
          <div className="tabular demo-campus-68">
            {asg.lastSyncAt}
          </div>
          <div className="demo-campus-65">
            深圳大学畅课教学平台
          </div>
        </div>
      </div>

      <div className="two-col">
        <div className="card">
          <h2 className="demo-campus-69">作业内容</h2>
          <p className="demo-campus-70">{asg.description}</p>

          <div
            className="card-subtle demo-campus-71"
          >
            <div>
              <div className="demo-campus-72">个人进度标记</div>
              <div className="demo-campus-73">
                勾选「个人已处理」仅用于个人待办，不会把畅课状态改成「已提交」
              </div>
            </div>
            <label className="demo-campus-74">
              <input
                type="checkbox"
                checked={asg.personalHandled}
                onChange={() => toggleAssignmentPersonalHandled(asg.id)}
              />
              <span className="demo-campus-75">已处理</span>
            </label>
          </div>
        </div>

        <div className="card demo-campus-18">
          <h2 className="demo-campus-76">课程信息</h2>
          <div className="demo-campus-77">
            <div>
              <GraduationCap size={15} style={{ verticalAlign: -2, marginRight: 6 }} />
              {asg.courseName}
            </div>
            {course && (
              <>
                <div>任课教师：{course.teacher}</div>
                <div className="tabular">
                  课程时间：{course.dayLabel} {course.startTime}–{course.endTime} · {course.room}
                </div>
              </>
            )}
          </div>

          <a
            href={asg.sourceUrl}
            target="_blank"
            rel="noreferrer"
            className="btn btn-primary demo-campus-78"
          >
            <ExternalLink size={15} />
            <span>查看畅课原文</span>
          </a>

          {course && (
            <button
              type="button"
              className="btn"
              onClick={() => navigate(`/courses/${course.id}`)}
            >
              打开课程详情
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

/* =========================================================
   16 校园账号与来源
========================================================= */
const DemoCampusAccountPage: React.FC = () => {
  const navigate = useNavigate();
  const {
    courses,
    campusSyncedCount,
    campusTotalCount,
    campusFailedCourse,
    campusLastSync,
    campusSnapshotUpdatedAt,
    reauthorizeCampus,
  } = useAppStore();

  const needsReauth = campusSyncedCount < campusTotalCount;

  return (
    <div className="demo-campus-79">
      <div className="page-header">
        <div className="page-header-left">
          <div className="page-title-row">
            <div className="page-icon-box">
              <GraduationCap size={22} strokeWidth={1.7} />
            </div>
            <h1 className="page-title">校园账号与来源</h1>
          </div>
          <p className="page-subtitle">校园连接 · 深圳大学 · 区分文件快照与持续同步</p>
        </div>
      </div>

      <div
        className="card demo-campus-80"
      >
        <div className="demo-campus-81">
          <div className="page-icon-box">
            <GraduationCap size={20} />
          </div>
          <div>
            <div className="demo-campus-82">深圳大学</div>
            <div className="tabular demo-campus-83">
              畅课上次同步 {campusLastSync} · 课表快照更新 {campusSnapshotUpdatedAt}
            </div>
          </div>
        </div>

        <div className="demo-campus-84">
          <button type="button" className="btn" onClick={reauthorizeCampus}>
            <RefreshCw size={14} />
            <span>重新授权</span>
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => navigate('/campus/import')}
          >
            <Upload size={14} />
            <span>导入课表</span>
          </button>
        </div>
      </div>

      <h2 className="demo-campus-85">数据来源</h2>
      <div className="demo-campus-19">
        <div className="card demo-campus-86">
          <div>
            <div className="demo-campus-87">
              <strong className="demo-campus-63">课程表</strong>
              <span className="pill">文件快照</span>
              <span className="pill pill-ok">当前 {courses.length} 门课</span>
            </div>
            <div className="demo-campus-88">
              深圳大学教务课表 · 快照更新：{campusSnapshotUpdatedAt} · 文件快照不会自动同步临时调课
            </div>
          </div>
          <button type="button" className="btn btn-sm" onClick={() => navigate('/timetable/week')}>
            查看课表
          </button>
        </div>

        <div className="card demo-campus-86">
          <div>
            <div className="demo-campus-89">
              <strong className="demo-campus-63">畅课教学平台</strong>
              {needsReauth ? (
                <>
                  <span className="pill pill-accent">授权待更新</span>
                  <span className="pill">保留缓存</span>
                </>
              ) : (
                <span className="pill pill-ok">持续同步正常</span>
              )}
            </div>
            <div className="demo-campus-88">
              上次同步 {campusLastSync} · 已同步 {campusSyncedCount}/{campusTotalCount} 门课
              {campusFailedCourse
                ? ` · 受影响课程：${campusFailedCourse}（授权已过期，数据暂以缓存显示）`
                : ' · 所有课程作业与截止已同步'}
            </div>
          </div>
          <div className="demo-campus-90">
            <button type="button" className="btn btn-sm" onClick={() => navigate('/assignments')}>
              查看作业
            </button>
            <button type="button" className="btn btn-sm btn-soft" onClick={() => navigate('/connections')}>
              连接管理
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

/* =========================================================
   17 课表导入预览 (P0-5: 真实计算差量并在确认时写入课表)
========================================================= */
const DemoCampusImportPage: React.FC = () => {
  const navigate = useNavigate();
  const { courses, importSnapshot, confirmCampusImport } = useAppStore();

  const diff = useMemo(
    () => computeCampusImportDiff(courses, importSnapshot.courses),
    [courses, importSnapshot.courses]
  );

  return (
    <div className="demo-campus-91">
      <div className="page-header">
        <div className="page-header-left">
          <button
            type="button"
            className="link-muted demo-campus-28"
            onClick={() => navigate('/campus')}
          >
            <ArrowLeft size={15} />
            <span>返回校园来源</span>
          </button>
          <div className="page-title-row demo-campus-29">
            <div className="page-icon-box">
              <FileSpreadsheet size={22} strokeWidth={1.7} />
            </div>
            <h1 className="page-title">课表导入预览</h1>
          </div>
        </div>
      </div>

      <div className="two-col">
        <div className="card">
          <h2 className="demo-campus-50">
            将导入的课程（新增 {diff.toAdd.length} 门课 · 合并 {diff.duplicates.length} 项重复）
          </h2>

          {diff.toAdd.length === 0 ? (
            <div className="card-subtle demo-campus-92">
              快照中的 {importSnapshot.courses.length} 门课程均已在当前课表中，重复导入差量为 0。
            </div>
          ) : (
            <div className="demo-campus-93">
              {diff.toAdd.map((c) => (
                <div className="demo-campus-94"
                  key={c.id}
                >
                  <div className="demo-campus-95">
                    <span className="pill pill-accent demo-campus-46">
                      新
                    </span>
                    <strong>{c.name}</strong>
                  </div>
                  <div className="tabular demo-campus-83">
                    {c.dayLabel} {c.startTime}–{c.endTime} · {c.room}
                  </div>
                </div>
              ))}
            </div>
          )}

          {diff.duplicates.length > 0 && (
            <>
              <div className="demo-campus-96">
                已存在将自动合并去重（{diff.duplicates.length} 项）
              </div>
              <div className="demo-campus-97">
                {diff.duplicates.map((c) => (
                  <div className="demo-campus-98"
                    key={c.id}
                  >
                    <span>
                      <span className="pill demo-campus-99">
                        合并
                      </span>
                      {c.name}
                    </span>
                    <span className="tabular">
                      {c.dayLabel} {c.startTime}–{c.endTime} · {c.room}
                    </span>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>

        <div className="card demo-campus-18">
          <div className="card-accent demo-campus-100">
            <div className="demo-campus-73">导入课表文件</div>
            <div className="demo-campus-101">{importSnapshot.fileName}</div>
          </div>

          <div className="demo-campus-102">
            <span className="demo-campus-32">学期</span>
            <strong>{importSnapshot.term}</strong>
            <span className="demo-campus-32">当前课表</span>
            <strong className="tabular">{courses.length} 门课</strong>
            <span className="demo-campus-32">新增课程</span>
            <strong className="tabular demo-campus-41">
              新增 {diff.toAdd.length} 门课
            </strong>
            <span className="demo-campus-32">去重结果</span>
            <strong className="tabular demo-campus-41">
              合并 {diff.duplicates.length} 项重复
            </strong>
          </div>

          <div className="card-subtle demo-campus-83">
            <strong>本次为快照：</strong>
            {importSnapshot.snapshotNote}
          </div>

          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              confirmCampusImport();
              navigate('/timetable/week');
            }}
          >
            {diff.toAdd.length === 0 ? '确认（无新增变更）' : '确认导入'}
          </button>
        </div>
      </div>
    </div>
  );
};

export const TimetableWeekPage = () => useLive() ? <LiveTimetableWeekPage /> : <DemoTimetableWeekPage />;
export const TimetableDayPage = () => useLive() ? <LiveTimetableDayPage /> : <DemoTimetableDayPage />;
export const CourseDetailPage = () => useLive() ? <LiveCourseDetailPage /> : <DemoCourseDetailPage />;
export const AssignmentsPage = () => useLive() ? <LiveAssignmentsPage /> : <DemoAssignmentsPage />;
export const AssignmentDetailPage = () => useLive() ? <LiveAssignmentDetailPage /> : <DemoAssignmentDetailPage />;
export const CampusAccountPage = () => useLive() ? <LiveCampusAccountPage /> : <DemoCampusAccountPage />;
export const CampusImportPage = () => useLive() ? <LiveCampusImportPage /> : <DemoCampusImportPage />;
