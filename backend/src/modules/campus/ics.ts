import { addDays, bjParts, daysBetween } from '../../platform/time.js';

/**
 * Minimal, strict iCalendar (RFC 5545) reader for timetable exports.
 * Supports what school timetable exports actually emit: folded lines, TZID / UTC / floating
 * DTSTART, weekly RRULE with COUNT / UNTIL / INTERVAL, and teacher/section hints in
 * DESCRIPTION. Floating times are treated as Beijing time.
 */

export interface ParsedMeeting {
  weekday: number;
  startMin: number;
  endMin: number;
  room: string;
  weekFrom: number;
  weekTo: number;
  parity: 'every' | 'odd' | 'even';
  sectionLabel: string;
}

export interface ParsedCourse {
  name: string;
  teacher: string;
  meetings: ParsedMeeting[];
}

export interface IcsParseResult {
  source?: 'szu';
  calendarName: string | null;
  courses: ParsedCourse[];
  warnings: string[];
}

export class IcsParseError extends Error {}

interface Prop {
  name: string;
  params: Record<string, string>;
  value: string;
}

function unfold(text: string): string[] {
  return text.replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '').split('\n');
}

function parseLine(line: string): Prop | null {
  const colon = line.indexOf(':');
  if (colon < 0) return null;
  const head = line.slice(0, colon);
  const value = line.slice(colon + 1);
  const [name, ...paramParts] = head.split(';');
  const params: Record<string, string> = {};
  for (const p of paramParts) {
    const eq = p.indexOf('=');
    if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, '');
  }
  return { name: name!.toUpperCase(), params, value };
}

function unescapeText(v: string): string {
  return v.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1').trim();
}

/** Returns epoch ms. */
function parseDateTime(p: Prop): number {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(p.value.trim());
  if (!m) throw new IcsParseError(`Unsupported date value: ${p.value}`);
  const [, y, mo, d, h = '00', mi = '00', s = '00', z] = m;
  const iso = `${y}-${mo}-${d}T${h}:${mi}:${s}`;
  const utc = new Date(`${iso}Z`);
  if (!Number.isFinite(utc.valueOf()) || utc.toISOString().slice(0, 19) !== iso) {
    throw new IcsParseError(`日期或时间无效：${p.value}`);
  }
  if (z) return utc.valueOf();
  const tz = p.params.TZID;
  if (tz && !/shanghai|beijing|chongqing|harbin|urumqi|hong_kong|taipei|^asia\/macau|china|\+08|gmt\+8|utc\+8/i.test(tz)) {
    throw new IcsParseError(`Unsupported TZID ${tz}; export the timetable in Asia/Shanghai`);
  }
  return Date.parse(`${iso}+08:00`);
}

function parseRrule(v: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of v.split(';')) {
    const match = /^([A-Z]+)=([^=;]+)$/i.exec(part);
    if (!match || Object.hasOwn(out, match[1]!.toUpperCase())) throw new IcsParseError('重复规则字段无效，请核对课表文件');
    out[match[1]!.toUpperCase()] = match[2]!;
  }
  return out;
}

export function parseTimetableIcs(text: string, week1Monday: string, termWeeks: number, weekStartsOn: 'sunday' | 'monday' = 'monday'): IcsParseResult {
  if (!/BEGIN:VCALENDAR/i.test(text)) throw new IcsParseError('不是有效的 .ics 日历文件');
  const lines = unfold(text);
  const warnings: string[] = [];
  let calendarName: string | null = null;
  let szuAnchor: string | undefined;
  const week1Start = weekStartsOn === 'sunday' ? addDays(week1Monday,-1) : week1Monday;
  const events: Prop[][] = [];
  let current: Prop[] | null = null;

  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line) continue;
    if (/^BEGIN:VEVENT$/i.test(line)) {
      current = [];
      continue;
    }
    if (/^END:VEVENT$/i.test(line)) {
      if (current) events.push(current);
      current = null;
      continue;
    }
    const p = parseLine(line);
    if (!p) continue;
    if (current) current.push(p);
    else if (p.name === 'X-WR-CALNAME') calendarName = unescapeText(p.value);
    else if (p.name === 'X-SZU-WEEK1-MONDAY') szuAnchor = p.value.trim();
  }
  if (szuAnchor !== undefined && szuAnchor !== week1Monday) throw new IcsParseError('深大课表的第一周日期与当前学期不同，请核对校历后再导入');

  // A detached occurrence can move or cancel an instance of its parent rule.
  // Applying just the master here would put classes on dates explicitly removed by the file.
  if (events.some((event) => event.some((p) => p.name === 'RECURRENCE-ID'))) {
    throw new IcsParseError('文件含有单次调课覆盖，请将重复课程展开为独立日期后导入');
  }
  const byName = new Map<string, ParsedCourse>();
  for (const props of events) {
    const get = (n: string) => props.find((p) => p.name === n);
    const summary = get('SUMMARY');
    const dtstart = get('DTSTART');
    const dtend = get('DTEND');
    if (!summary || !dtstart || !dtend) {
      warnings.push('跳过缺少标题或时间的事件');
      continue;
    }
    if (get('STATUS')?.value.toUpperCase() === 'CANCELLED') continue;
    const start = parseDateTime(dtstart);
    const end = parseDateTime(dtend);
    const sp = bjParts(start);
    const ep = bjParts(end);
    if (end <= start || sp.date !== ep.date) {
      warnings.push(`「${unescapeText(summary.value)}」时间不合法，已跳过`);
      continue;
    }
    if (szuAnchor && sp.weekday === 7 && weekStartsOn !== 'sunday') {
      throw new IcsParseError('深大课表含周日课程，请使用按周日起算的学期，以免教学周错位');
    }
    const firstWeek = Math.floor(daysBetween(week1Start, sp.date) / 7) + 1;
    const name = unescapeText(summary.value);
    let interval = 1;
    let lastWeek = firstWeek;
    const rr = get('RRULE');
    if (get('RDATE') || get('EXRULE') || props.filter((p) => p.name === 'RRULE').length > 1) {
      throw new IcsParseError(`「${name}」的重复日期规则暂不支持，请展开为独立日期`);
    }
    if (rr) {
      const r = parseRrule(rr.value.toUpperCase());
      const weekday = ['','MO','TU','WE','TH','FR','SA','SU'][sp.weekday];
      const supported = ['FREQ', 'BYDAY', 'WKST', 'COUNT', 'UNTIL', 'INTERVAL'];
      if (r.FREQ !== 'WEEKLY' || (r.BYDAY && r.BYDAY !== weekday) || Object.keys(r).some((k) => !supported.includes(k))) {
        throw new IcsParseError(`「${name}」的重复规则暂不支持，请展开为独立日期`);
      }
      interval = Number(r.INTERVAL ?? 1);
      if (!Number.isSafeInteger(interval) || interval < 1) throw new IcsParseError(`「${name}」的重复间隔无效`);
      lastWeek = termWeeks;
      if (r.COUNT !== undefined) {
        const count = Number(r.COUNT);
        if (!Number.isSafeInteger(count) || count < 1) throw new IcsParseError(`「${name}」的重复次数无效`);
        lastWeek = firstWeek + (count - 1) * interval;
      }
      if (r.UNTIL) {
        const until = parseDateTime({ name: 'UNTIL', params: dtstart.params, value: r.UNTIL });
        const inclusive = r.UNTIL.length === 8 ? until + 86_400_000 - 1 : until;
        lastWeek = Math.min(lastWeek, firstWeek + Math.floor((inclusive - start) / (7 * 86_400_000)));
      }
      if (!r.COUNT && !r.UNTIL) warnings.push(`「${name}」未指定结束日，仅导入本学期内的课程`);
    }
    if (szuAnchor && (firstWeek < 1 || lastWeek > termWeeks)) throw new IcsParseError('深大课表的排课周次超出当前学期，请核对学期周数');
    const excluded = new Set<number>();
    for (const ex of props.filter((p) => p.name === 'EXDATE')) {
      for (const value of ex.value.split(',')) {
        const at = parseDateTime({ ...ex, value });
        const parts = bjParts(at);
        if (parts.weekday === sp.weekday && (value.length === 8 || parts.minuteOfDay === sp.minuteOfDay)) {
          excluded.add(Math.floor(daysBetween(week1Start, parts.date) / 7) + 1);
        }
      }
    }
    const weeks: number[] = [];
    for (let w = 1; w <= Math.min(lastWeek, termWeeks); w++) {
      if (w >= firstWeek && (w - firstWeek) % interval === 0 && !excluded.has(w)) weeks.push(w);
    }
    if (!weeks.length) {
      warnings.push(`「${name}」在本学期没有上课日期，已跳过`);
      continue;
    }
    const description = get('DESCRIPTION') ? unescapeText(get('DESCRIPTION')!.value) : '';
    const teacher = /(?:任课)?(?:教师|老师|Teacher)\s*[:：]\s*([^\n,，;；]+)/i.exec(description)?.[1]?.trim() ?? '';
    let section = /第\s*\d+\s*[–\-~至]\s*\d+\s*节/.exec(description)?.[0]?.replace(/\s*[–\-~至]\s*/, '–').replace(/第\s*/, '第 ').replace(/\s*节/, ' 节') ?? '';
    const sourceParts = szuAnchor && get('X-SZU-SECTIONS')?.value;
    if (sourceParts && /^\d{1,2}-\d{1,2}(?:,\d{1,2}-\d{1,2})+$/.test(sourceParts)) {
      section += '（教务分列 '+sourceParts.replace(/-/g,'–').replace(/,/g,'、')+'）';
    }

    const key = name.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
    const course = byName.get(key) ?? { name, teacher, meetings: [] };
    if (!course.teacher && teacher) course.teacher = teacher;
    const room = get('LOCATION') ? unescapeText(get('LOCATION')!.value) : '';
    let run: ParsedMeeting | undefined;
    for (const week of weeks) {
      const existing = course.meetings.find((m) => m.weekday === sp.weekday && m.startMin === sp.minuteOfDay &&
        m.endMin === ep.minuteOfDay && m.weekFrom <= week && week <= m.weekTo &&
        (m.parity === 'every' || (week - m.weekFrom) % 2 === 0));
      if (existing) {
        if (existing.room !== room) throw new IcsParseError(`「${name}」第 ${week} 周同一时段有不同教室，请核对文件`);
        run = undefined;
        continue;
      }
      if (run && interval <= 2 && week === run.weekTo + interval) {
        run.weekTo = week;
      } else {
        run = {
          weekday: sp.weekday, startMin: sp.minuteOfDay, endMin: ep.minuteOfDay, room,
          weekFrom: week, weekTo: week, parity: interval === 2 ? (week % 2 ? 'odd' : 'even') : 'every', sectionLabel: section,
        };
        course.meetings.push(run);
      }
    }
    byName.set(key, course);
  }

  if (byName.size === 0) throw new IcsParseError('文件里没有可导入的课程');
  return { calendarName, courses: [...byName.values()], warnings, ...(szuAnchor ? { source: 'szu' as const } : {}) };
}
