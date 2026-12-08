import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { m } from 'motion/react';
import {
  ArrowUpRight,
  BookOpen,
  ChevronRight,
  Clock,
  MapPin,
} from 'lucide-react';
import { DEMO_NOW_LABEL, DEMO_TIME_LABEL } from '../data/seedData';
import { useAppStore } from '../store/AppStore';
import { AvatarWithChannel, ChannelInlineIcon } from '../components/ChannelBadge';
import { buildTodaySchedule } from '../utils/schedule';

import { useLive, useResource, type Get } from '../live/api';
import { useSettlingRows, useTaskCompletion } from '../live/taskCompletion';
import { useOwnerProfile } from '../live/ownerProfile';
import { useEntryTransition } from '../live/sessionTransition';
import { Badge, CheckboxBox, ListGroup, ListRow, Page, PRESENCE, Presence, Section, Skeleton, rowShift, usePointerLight } from '../components/ui';
import { greeting, hourFromLabel } from '../utils/greeting';
import './Today.css';
import { CampusPending, useCampusAction } from '../live/CampusShared';
import type { MessageChannel } from '../types/models';

type TodayDto = Get<'/v1/today'>;
type TimelineItem = Pick<TodayDto['timeline'][number], 'kind' | 'id' | 'title' | 'timeLabel' | 'periodLabel' | 'mobileSubtitle' | 'urgencyBadge' | 'href' | 'key' | 'deadlineAdjusted' | 'sourceLabel'> & { room?: string };
type Reply = { id: string; title: string; avatarChar: string; channel?: MessageChannel; preview: string; href: string; showReply: boolean; };
type TaskRow = { id: string; title: string; completed: boolean };

function DemoToday() {
  const { courses, assignments, conversations, tasks, toggleTaskComplete } = useAppStore();
  const schedule = buildTodaySchedule(courses, assignments).map(item => ({
    ...item,
    key: item.id,
    href: `/${item.kind === 'course' ? 'courses' : 'assignments'}/${item.id}`,
    room: item.course?.room,
    deadlineAdjusted: item.assignment?.deadlineAdjusted ?? false,
    sourceLabel: '畅课作业',
  }));
  const replies = conversations.filter(c => c.id === 'conv-design' || c.id === 'conv-mom').map(c => ({
    ...c, href: `/messages/${c.id}`, showReply: c.id === 'conv-design',
  }));
  return <TodayLayout scheduleItems={schedule} heroItem={schedule[0]} replyTargets={replies}
    dateLabel={DEMO_NOW_LABEL} timeLabel={DEMO_TIME_LABEL} toggleTaskComplete={toggleTaskComplete}
    activeTodayTasks={tasks.filter(t => t.dueBucket === 'today' && !t.completed)}
    completedTodayTasks={tasks.filter(t => t.dueBucket === 'today' && t.completed)} />;
}

export function LiveTodayPage() {
  const result = useResource<TodayDto>('/v1/today');
  const { displayName } = useOwnerProfile();
  const action = useCampusAction(result.reload);
  const completion = useTaskCompletion(result.reload);
  const data = result.data;
  if (!data) return result.error ? <CampusPending {...result} /> : <Page width="wide"><Skeleton variant="today" label="正在读取今天" /></Page>;
  const schedule = data.timeline.map(item => ({
    ...item,
    room: item.kind !== 'assignment' && item.subtitle.endsWith(' · ' + item.periodLabel)
      ? item.subtitle.slice(0, -(item.periodLabel.length + 3)) : undefined,
  }));
  const replies: Reply[] = data.replies.map(reply => ({
    ...reply,
    channel: ['feishu','wechat','qq'].includes(reply.channel) ? reply.channel as MessageChannel : undefined,
    showReply: reply.mentionsMe && reply.canSendAsSelf,
    href: reply.href + '?highlightMessage=' + encodeURIComponent(reply.waitingMessageId),
  }));
  const tasks = [...data.tasks.open, ...data.tasks.completed].map(task => ({ ...task, completed: completion.isCompleted(task) }));
  const toggle = (id: string) => {
    const task = [...data.tasks.open, ...data.tasks.completed].find(item => item.id === id);
    if (task) completion.toggle(task);
  };
  return <><TodayLayout scheduleItems={schedule} heroItem={schedule.find(item => item.key === data.next?.key)}
    replyTargets={replies} dateLabel={data.dateLabel} timeLabel={data.nowLabel} ownerName={displayName}
    toggleTaskComplete={toggle} activeTodayTasks={tasks.filter(task => !task.completed)} completedTodayTasks={tasks.filter(task => task.completed)}
    emptyHint={data.emptyHint} />
    <Page width="wide">
      {action.notice && <p className="today-notice" role="status">{action.notice}</p>}
      {result.error && <CampusPending {...result} />}
      {(!!data.overdue.length || !!data.renewals.length) && <div className="today-extra">
        {!!data.overdue.length && <Section title="已过截止"><ListGroup>{data.overdue.map(a =>
          <ListRow key={a.id} to={a.href} state={{ returnTo: '/today' }} title={a.title} subtitle={a.deadline.label}
            meta={<Badge tone="warn">{a.platformStatusLabel}</Badge>} />)}</ListGroup></Section>}
        {!!data.renewals.length && <Section title="续费提醒"><ListGroup>{data.renewals.map(s =>
          <ListRow key={s.id} to={s.href} state={{ returnTo: '/today' }} title={s.name} subtitle={s.nextRenewalLabel}
            meta={<span className="tabular">{s.priceLabel}</span>} />)}</ListGroup></Section>}
      </div>}
    </Page>
  </>;
}

export const TodayPage = () => useLive() ? <LiveTodayPage /> : <DemoToday />;

let consumedTodayEntryId = 0;

function TodayLayout({ scheduleItems, heroItem, dateLabel, timeLabel, replyTargets, activeTodayTasks, completedTodayTasks, toggleTaskComplete, emptyHint, ownerName }: {
  scheduleItems: TimelineItem[]; heroItem?: TimelineItem; dateLabel: string; timeLabel: string; replyTargets: Reply[];
  activeTodayTasks: TaskRow[]; completedTodayTasks: TaskRow[]; toggleTaskComplete: (id: string) => void; emptyHint?: string | null;
  ownerName?: string | null;
}) {
  const navigate = useNavigate();
  const { setMobileOriginTab } = useAppStore();
  const [showCompletedTasks, setShowCompletedTasks] = useState(false);
  const activeRows = useSettlingRows(activeTodayTasks, completedTodayTasks);
  const completedRows = useSettlingRows(completedTodayTasks, activeTodayTasks);
  const nextLight = usePointerLight();
  const tick = (task: TaskRow) => {
    (task.completed ? completedRows : activeRows).hold(task.id);
    toggleTaskComplete(task.id);
  };
  const entry = useEntryTransition();
  const [entering, setEntering] = useState(() => entry.mode === 'fresh-login' && entry.id > consumedTodayEntryId);
  useEffect(() => {
    if (entry.mode === 'fresh-login' && entry.id > consumedTodayEntryId) {
      consumedTodayEntryId = entry.id;
      setEntering(true);
      const timer = window.setTimeout(() => setEntering(false), 1280);
      return () => window.clearTimeout(timer);
    }
  }, [entry.id, entry.mode]);
  const subsequentItems = scheduleItems.filter(item => item.key !== heroItem?.key);
  const hello = greeting(ownerName, hourFromLabel(timeLabel));
  const goFromToday = (path: string) => {
    setMobileOriginTab('today');
    navigate(path, { state: { returnTo: '/today' } });
  };
  const openReply = (conv: Reply, mobile = false) => {
    if (mobile) setMobileOriginTab('messages');
    navigate(conv.href, { state: { returnTo: '/today' } });
  };
  const sourceName = (label: string) => label === '深圳大学畅课' ? '畅课作业' : label;

  return (
    <div className={`today${entering ? ' today--entering' : ''}`}>
      {/* DESKTOP (01-today-desktop.png) */}
      <div className="desktop-only">
        <Page width="wide">
          <header className="today-head">
            <h1 className="today-greeting">{hello}</h1>
            <p className="today-date tabular"><span>{dateLabel}</span><span>{timeLabel}</span></p>
          </header>

          <div className="today-grid">
            <Section title="今日安排" className="today-timeline-section"
              action={<button type="button" className="link-muted" onClick={() => navigate('/calendar')}><span>查看日程</span><ChevronRight size={15} /></button>}>
              {emptyHint && <p className="today-empty">{emptyHint}</p>}
              <ol className="today-timeline">
                {scheduleItems.map((entry, idx) => {
                  const isFirst = entry.key === heroItem?.key;
                  const isLast = idx === scheduleItems.length - 1;
                  return (
                    <li key={entry.key} data-schedule-index={idx} data-schedule-id={entry.id}
                      className={`today-slot${isFirst ? ' is-next' : ''}${isLast ? ' is-last' : ''}`}>
                      <span className="today-slot-time tabular">{entry.timeLabel}</span>
                      <span className="today-slot-rail" aria-hidden="true"><span className="today-slot-dot" /></span>
                      <button type="button" className="today-entry" onClick={() => goFromToday(entry.href)}
                        {...(isFirst ? nextLight : {})}>
                        {isFirst && (entry.urgencyBadge || entry.deadlineAdjusted) && (
                          <span className="today-entry-flags">
                            {entry.urgencyBadge && <Badge tone="accent">{entry.urgencyBadge}</Badge>}
                            {entry.kind !== 'course' && entry.deadlineAdjusted && <Badge>截止已调整</Badge>}
                          </span>
                        )}
                        {!isFirst && entry.kind !== 'assignment' && entry.urgencyBadge && <span className="today-entry-flags"><Badge tone="accent">{entry.urgencyBadge}</Badge></span>}
                        <span className="today-entry-title">{entry.title}</span>
                        {entry.kind !== 'assignment' ? (
                          <span className="today-entry-meta tabular">
                            {entry.room && <span className="today-entry-meta-item"><MapPin size={14} strokeWidth={1.7} aria-hidden="true" />{entry.room}</span>}
                            <span>{entry.periodLabel}</span>
                          </span>
                        ) : (
                          <span className="today-entry-meta">
                            <span className="today-entry-meta-item"><BookOpen size={14} strokeWidth={1.6} aria-hidden="true" />{sourceName(entry.sourceLabel)}</span>
                            <span className="today-entry-due tabular">{entry.periodLabel}<ChevronRight size={14} aria-hidden="true" /></span>
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ol>
            </Section>

            <div className="today-side">
              <Section title="需要回复">
                {replyTargets.length === 0 ? <p className="today-quiet">没有人在等你回复。</p> : (
                  <ul className="today-list">
                    {replyTargets.map((conv) => (
                      <li key={conv.id} className="today-reply">
                        <button type="button" className="today-reply-main" onClick={() => openReply(conv)}>
                          <AvatarWithChannel char={conv.avatarChar}
                            color={conv.showReply ? 'var(--avatar-violet-bg)' : 'var(--avatar-rose-bg)'} textColor={conv.showReply ? 'var(--avatar-violet-fg)' : 'var(--avatar-rose-fg)'}
                            channel={conv.showReply ? conv.channel : undefined} size={40} />
                          <span className="today-reply-text">
                            <span className="today-reply-name">{conv.title}</span>
                            <span className="today-reply-preview">{conv.preview}</span>
                          </span>
                        </button>
                        {conv.showReply && (
                          <button type="button" className="today-reply-action" onClick={() => openReply(conv)}>
                            <span>回复</span><ArrowUpRight size={14} aria-hidden="true" />
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </Section>

              <Section title="待办"
                action={<button type="button" className="link-muted" onClick={() => navigate('/tasks')}><span>查看待办</span><ChevronRight size={15} /></button>}>
                {activeTodayTasks.length === 0 && completedTodayTasks.length === 0 && <p className="today-quiet">今天没有待办。</p>}
                <ul className="today-list"><Presence initial={false}>
                  {activeRows.rows.map((task) => (
                    <m.li key={task.id} layout="position" variants={rowShift} {...PRESENCE} className="today-task">
                      <CheckboxBox standalone size="md" checked={task.completed} ariaLabel={task.title}
                        onChange={() => tick(task)} />
                      <span className={`today-task-title ui-strike${task.completed ? ' is-struck' : ''}`}>{task.title}</span>
                    </m.li>
                  ))}
                </Presence></ul>
                {completedTodayTasks.length > 0 && (
                  <div className="today-done">
                    <button type="button" className="today-done-toggle" aria-expanded={showCompletedTasks}
                      onClick={() => setShowCompletedTasks((v) => !v)}>
                      {showCompletedTasks ? '收起已完成' : `已完成（${completedTodayTasks.length}）`}
                    </button>
                    {showCompletedTasks && (
                      <ul className="today-list"><Presence initial={false}>
                        {completedRows.rows.map((task) => (
                          <m.li key={task.id} layout="position" variants={rowShift} {...PRESENCE} className="today-task is-done">
                            <CheckboxBox standalone size="md" checked={task.completed} ariaLabel={task.title}
                              onChange={() => tick(task)} />
                            <span className={`today-task-title ui-strike${task.completed ? ' is-struck' : ''}`}>{task.title}</span>
                          </m.li>
                        ))}
                      </Presence></ul>
                    )}
                  </div>
                )}
              </Section>
            </div>
          </div>
        </Page>
      </div>

      {/* PHONE (01-today-iphone.png) */}
      <div className="mobile-only">
        <header className="today-head">
          <h1 className="today-greeting">{hello}</h1>
          <p className="today-date tabular"><span>{dateLabel}</span></p>
        </header>

        {emptyHint && <p className="today-empty">{emptyHint}</p>}
        {heroItem && (
          <button type="button" data-mobile-hero-id={heroItem.id} className="today-hero" onClick={() => goFromToday(heroItem.href)}>
            {heroItem.urgencyBadge && (
              <span className="today-hero-flag">
                <span>{heroItem.urgencyBadge}</span>
                {heroItem.deadlineAdjusted && <Badge tone="accent">截止已调整</Badge>}
              </span>
            )}
            <span className="today-hero-body">
              <span className="today-hero-time tabular">{heroItem.timeLabel}</span>
              <span className="today-hero-text">
                <span className="today-hero-title">{heroItem.title}</span>
                {heroItem.kind !== 'assignment' ? (
                  <span className="today-entry-meta tabular">
                    {heroItem.room && <span className="today-entry-meta-item"><MapPin size={14} aria-hidden="true" />{heroItem.room}</span>}
                    <span className="today-entry-meta-item"><Clock size={14} aria-hidden="true" />{heroItem.periodLabel}</span>
                  </span>
                ) : <span className="today-entry-meta">{heroItem.mobileSubtitle}</span>}
              </span>
            </span>
          </button>
        )}

        <Section title="接下来的安排"
          action={<button type="button" className="link-muted today-touch" onClick={() => goFromToday('/calendar/day')}><span>日程</span><ChevronRight size={15} /></button>}>
          <ul className="today-list">
            {subsequentItems.map((item) => (
              <li key={item.key}>
                <button type="button" data-mobile-sub-id={item.id} className="today-next" onClick={() => goFromToday(item.href)}>
                  <span className="today-next-time tabular">{item.timeLabel}</span>
                  <span className="today-next-text">
                    <span className="today-next-title">{item.title}</span>
                    <span className="today-next-sub">{item.mobileSubtitle}</span>
                  </span>
                  <ChevronRight size={18} className="today-chevron" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        </Section>

        <Section title="需要回复">
          {replyTargets.length === 0 ? <p className="today-quiet">没有人在等你回复。</p> : (
            <ul className="today-list">
              {replyTargets.map((conv) => (
                <li key={conv.id} className="today-reply">
                  <button type="button" className="today-reply-main" onClick={() => openReply(conv, true)}>
                    <AvatarWithChannel char={conv.avatarChar}
                      color={conv.showReply ? 'var(--avatar-violet-bg)' : 'var(--avatar-rose-bg)'} textColor={conv.showReply ? 'var(--avatar-violet-fg)' : 'var(--avatar-rose-fg)'} size={44} />
                    <span className="today-reply-text">
                      <span className="today-reply-name">
                        {conv.showReply && conv.channel && <ChannelInlineIcon channel={conv.channel} />}
                        <span>{conv.title}</span>
                      </span>
                      <span className="today-reply-preview">{conv.preview}</span>
                    </span>
                  </button>
                  {conv.showReply ? (
                    <button type="button" className="touch-target-btn today-reply-pill" aria-label={`回复 ${conv.title}`} onClick={() => openReply(conv, true)}>
                      <span>回复</span>
                    </button>
                  ) : <ChevronRight size={18} className="today-chevron" aria-hidden="true" />}
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>
    </div>
  );
};
