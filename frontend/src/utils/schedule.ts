import type { Assignment, Course } from '../types/models';
import { toBeijingParts } from './dateTime';

export const DEMO_NOW_MINUTES = 13 * 60 + 40; // 13:40 Beijing Time (UTC+8)
export const DEMO_TODAY_DATE_KEY = '2026-11-19';

export interface UnifiedTodayItem {
  kind: 'course' | 'assignment';
  id: string;
  sortMinutes: number;
  timeLabel: string;
  title: string;
  /** Concise urgency / period pill, e.g. '20 分钟后上课' or '10 分钟后截止' */
  urgencyBadge: string | null;
  /** Desktop right-side period label, e.g. '今晚截止' or '13:50 截止' */
  periodLabel: string;
  /** Mobile subtext without duplicating the HH:mm time column */
  mobileSubtitle: string;
  course?: Course;
  assignment?: Assignment;
}

export function parseHHmm(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

/**
 * Single source of truth for Today's schedule ordering across Desktop (01) and iPhone (01).
 * Strictly converts all ISO timestamps (whether +08:00 or Z UTC) to Asia/Shanghai before
 * day-bucketing, sorting, and formatting.
 */
export function buildTodaySchedule(
  courses: Course[],
  assignments: Assignment[],
  nowMinutes = DEMO_NOW_MINUTES,
  todayDateKey = DEMO_TODAY_DATE_KEY
): UnifiedTodayItem[] {
  const items: UnifiedTodayItem[] = [];

  // Thursday (dayOfWeek === 4) courses on 2026-11-19
  const todayCourses = courses.filter((c) => c.dayOfWeek === 4);
  for (const course of todayCourses) {
    const startMin = parseHHmm(course.startTime);
    const diff = startMin - nowMinutes;
    const urgencyBadge =
      diff > 0 && diff <= 60
        ? `${diff} 分钟后上课`
        : diff <= 0 && parseHHmm(course.endTime) > nowMinutes
        ? '正在上课'
        : null;

    items.push({
      kind: 'course',
      id: course.id,
      sortMinutes: startMin,
      timeLabel: course.startTime,
      title: course.name,
      urgencyBadge,
      periodLabel: `${course.startTime}–${course.endTime}`,
      mobileSubtitle: `${course.room} · ${course.startTime}–${course.endTime}`,
      course,
    });
  }

  // Assignments due on todayDateKey AFTER converting to Asia/Shanghai (handles Z UTC & cross-midnight!)
  for (const asg of assignments) {
    const bj = toBeijingParts(asg.sourceDeadlineIso);
    if (!bj || bj.dateKey !== todayDateKey) continue;

    const dueMin = bj.minutesOfDay;
    const diff = dueMin - nowMinutes;

    let periodLabel = '今晚截止';
    let urgencyBadge: string | null = null;

    if (diff < 0) {
      urgencyBadge = '已过截止';
      periodLabel = `${bj.hhmm} 截止`;
    } else if (diff <= 60) {
      urgencyBadge = `${diff} 分钟后截止`;
      periodLabel = `${bj.hhmm} 截止`;
    } else if (dueMin < 18 * 60) {
      periodLabel = `今日 ${bj.hhmm} 截止`;
    } else {
      periodLabel = '今晚截止';
    }

    items.push({
      kind: 'assignment',
      id: asg.id,
      sortMinutes: dueMin,
      timeLabel: bj.hhmm,
      title: asg.title,
      urgencyBadge,
      periodLabel,
      mobileSubtitle: `畅课作业 · ${periodLabel}`,
      assignment: asg,
    });
  }

  // Sort strictly ascending by Beijing Time minute-of-day
  items.sort((a, b) => a.sortMinutes - b.sortMinutes);
  return items;
}
