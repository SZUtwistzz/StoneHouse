import type { AppContext } from '../../context.js';
import { addDays, bjDateAt, bjParts } from '../../platform/time.js';
import { personalRecord } from '../ai/personal-reads.js';
import type { SourceRef } from '../ai/source-access.js';
import { buildTimetableWeek } from '../campus/courses.js';
import type { WatchEvent } from './protocol.js';

const hour = 3_600_000;
const uncertain =
  /[?？]|(?:可能|是否|若|能否|可否|要不要|据传|待讨论|讨论方案|假定|也可以|也可|并非|误传|不属实|不会|不曾|建议|据说|听说|也许|如果|假如|假设|例如|举例|示例|待确认|待定|暂定|不确定|拟定|尚未|仍未|不改|未改|没有改|无需|取消|撤回|撤销|作废|更正|维持|照旧|改回|转发|原邮件|或者|二选一)|\b(?:FW|FWD):|(?:^|\n)\s*>/i;
const otherTime =
  /(?:星期|礼拜|周[一二三四五六日天]|下周|上周|明晚|隔天|后天|昨天|下个月|下月|后日|美东|美西|纽约|伦敦|东京|当地时间|时区|夏令时)|\b(?:UTC|GMT|EST|EDT|PST|PDT|CST|JST|KST)\b/i;
const change = /(?:提前(?:到|至|为)|(?:调整|变更|改|更改)(?:到|至|为|成)|→|->)/g;

interface NamedTime {
  at: number;
  minute: number;
  dated: boolean;
  index: number;
  end: number;
}
function namedTimes(text: string, sent: number): NamedTime[] | undefined {
  const today = bjParts(sent).date,
    times: NamedTime[] = [];
  const pattern =
    /(?:(\d{4}-\d{2}-\d{2}|\d{1,2}月\d{1,2}[日号]|今天|今日|今晚|明天|明日|明早)\s*)?(?:(凌晨|上午|中午|下午|晚上)\s*)?(\d{1,2}):(\d{2})(?!\d)/g;
  for (const match of text.matchAll(pattern)) {
    const [, day, period, hh, mm] = match;
    let h = Number(hh);
    if (h > 23 || Number(mm) > 59 || (match.index > 0 && /[\d:/]/.test(text[match.index - 1]!))) return;
    if ((period === '下午' || period === '晚上' || day === '今晚') && h >= 1 && h < 12) h += 12;
    let date = today;
    if (day?.includes('-')) date = day;
    else if (day?.includes('月')) {
      const parts = day.match(/\d+/g)!;
      date = today.slice(0, 4) + '-' + parts[0]!.padStart(2, '0') + '-' + parts[1]!.padStart(2, '0');
    } else if (day?.startsWith('明')) date = addDays(today, 1);
    const minute = h * 60 + Number(mm),
      at = bjDateAt(date, minute);
    if (bjParts(at).date !== date) return;
    times.push({ at, minute, dated: !!day, index: match.index, end: match.index + match[0].length });
  }
  return times;
}

interface Original {
  title: string;
  deadline_at: number | null;
  deadline_precision: string;
  platform_status: string;
  handled: number;
}
interface SourceText {
  body?: string;
  bodyState?: string;
  text?: string;
  address?: string;
  title: string;
  sentAt?: number;
  receivedAt?: number;
}
type Scope = {
  watch_event: string;
  watch_owner_bound: number;
  instruction: string;
  instruction_source_refs: string;
  conn: string | null;
  conv: string | null;
  mail: string | null;
  assignment: string | null;
};

function namesEntity(text: string, name: string) {
  if (name.trim().length < 2) return false;
  // A known subject can be a prefix of another assignment or course.
  return text
    .split(name)
    .slice(1)
    .some((after) =>
      /^(?:$|[\s，,。；;:：、（）()《》「」“”]|的|截止|提交|今天|今日|明天|原定|上课|教室|已|现)/u.test(after),
    );
}

function selectedSubject(
  ctx: AppContext,
  owner: string,
  task: string,
  seq: number,
  ref: SourceRef,
  source: SourceText,
) {
  const scope = ctx.db.get<Scope>(
    `SELECT a.watch_event,a.watch_owner_bound,a.instruction,a.instruction_source_refs,
      t.source->>'connectionId' conn,t.source->>'conversationId' conv,t.source->>'mailId' mail,
      COALESCE(t.source->>'assignmentId',m.linked_assignment_id) assignment
    FROM personal_agent_tasks a JOIN tasks t ON t.id=a.task_id AND t.owner_id=a.owner_id
    LEFT JOIN mail_messages m ON m.owner_id=t.owner_id AND m.id=t.source->>'mailId' AND m.connection_id=t.source->>'connectionId' AND m.body_state<>'removed'
    WHERE a.owner_id=? AND a.task_id=? AND a.origin='user' AND a.watch_event_seq=?`,
    [owner, task, seq],
  );
  if (!scope) return;
  const watch = JSON.parse(scope.watch_event) as WatchEvent;
  const request = scope.instruction_source_refs === '[]' ? scope.instruction.split('\n\n与本次交办有关的讨论')[0]! : '';
  let selected = false;
  if (
    watch.kind === 'message.received' &&
    ref.kind === 'message' &&
    ref.accountId === watch.connectionId &&
    ref.parentId === watch.conversationId
  ) {
    selected =
      (!watch.sender || watch.sender === source.title) &&
      (!!scope.watch_owner_bound ||
        (scope.conn === ref.accountId && scope.conv === ref.parentId) ||
        request.match(/[\w.-]+/g)?.includes(watch.conversationId) === true);
  } else if (
    watch.kind === 'mail.received' &&
    ref.kind === 'email' &&
    ref.accountId === watch.connectionId &&
    source.address
  ) {
    const sender = source.address.toLowerCase();
    if (watch.sender && watch.sender.toLowerCase() !== sender) return;
    const addresses = request.toLowerCase().match(/[a-z\d.!#$%&'*+/=?^_\x60{|}~-]+@[a-z\d.-]*[a-z\d]/g);
    selected =
      !!scope.watch_owner_bound ||
      addresses?.includes(sender) === true ||
      (scope.conn === ref.accountId &&
        !!ctx.db.get(
          `SELECT 1 FROM mail_messages m WHERE m.owner_id=? AND m.connection_id=? AND m.id=? AND lower(m.from_email)=? AND m.body_state<>'removed'`,
          [owner, ref.accountId, scope.mail, sender],
        ));
  }
  if (!selected) return;
  if (scope.assignment)
    return ctx.db.get<{ assignment: string; course: string | null }>(
      'SELECT id assignment,course_id course FROM assignments WHERE owner_id=? AND id=?',
      [owner, scope.assignment],
    );
  if (!request) return;
  const assignments = ctx.db
    .all<{ assignment: string; course: string | null; title: string }>(
      `SELECT id assignment,course_id course,title FROM assignments
    WHERE owner_id=? AND length(title)>=2 AND instr(?,title)>0 LIMIT 3`,
      [owner, request],
    )
    .filter((a) => namesEntity(request, a.title));
  if (assignments.length === 1) return assignments[0];
  if (assignments.length) return;
  const courses = ctx.db
    .all<{
      course: string;
      name: string;
    }>('SELECT id course,name FROM courses WHERE owner_id=? AND length(name)>=2 AND instr(?,name)>0 LIMIT 3', [
      owner,
      request,
    ])
    .filter((c) => namesEntity(request, c.name));
  if (courses.length === 1) return { assignment: null, course: courses[0]!.course };
}

function earlierDeadline(
  ctx: AppContext,
  owner: string,
  id: string,
  description: string,
  clause: string,
  changeEnd: number,
  sent: number,
  now: number,
  seq: number,
): boolean {
  const assignment = ctx.db.get<Original>(
    `SELECT a.title,a.deadline_at,a.deadline_precision,a.platform_status,COALESCE(p.handled,0) handled
    FROM assignments a LEFT JOIN assignment_personal p ON p.owner_id=a.owner_id AND p.assignment_id=a.id
    WHERE a.owner_id=? AND a.id=?`,
    [owner, id],
  );
  if (
    !assignment?.deadline_at ||
    assignment.deadline_precision !== 'datetime' ||
    assignment.handled ||
    assignment.platform_status === 'submitted' ||
    !namesEntity(description, assignment.title) ||
    !/(截止|提交时间|提交期限)/.test(clause.slice(0, changeEnd))
  )
    return false;
  // A later authoritative reschedule supersedes this single-source interpretation.
  if (
    ctx.db.get(
      `SELECT 1 FROM domain_events e JOIN assignment_deadline_history h ON h.owner_id=e.owner_id
    AND h.assignment_id=e.entity_id AND h.sync_run_id=e.payload->>'syncRunId' WHERE e.owner_id=? AND e.entity_id=?
    AND e.type='assignment.updated' AND e.seq>? LIMIT 1`,
      [owner, id, seq],
    )
  )
    return false;
  const times = namedTimes(clause, sent);
  if (!times || times.length < 1 || times.length > 2) return false;
  const next = times.at(-1)!;
  const changeStart = [...clause.matchAll(change)][0]!.index;
  const old = times.length === 2 ? times[0] : undefined;
  const before = clause.slice(0, old?.index ?? changeStart);
  const qualifier = /^(?:[\s,:，]*(?:现已|现在|已|已经|临时|正式|统一|将|确定)?\s*)$/u;
  const label = /(?:截止(?:时间|日期)?|提交期限|提交时间)([\s\S]*)$/u.exec(before);
  if (!label) return false;
  if (old) {
    if (
      !/^\s*(?:[,:，]\s*)?(?:由|从|原定为|原为|原定)?\s*(?:北京时间\s*)?$/u.test(label[1]!) ||
      !qualifier.test(clause.slice(old.end, changeStart))
    )
      return false;
  } else if (!qualifier.test(label[1]!)) return false;
  if (next.index < changeEnd || !/^\s*(?:北京时间\s*)?$/.test(clause.slice(changeEnd, next.index))) return false;
  if (times.length === 2) {
    const before = times[0]!;
    if (
      before.end > changeEnd ||
      (before.dated
        ? before.at !== assignment.deadline_at
        : before.minute !== bjParts(assignment.deadline_at).minuteOfDay)
    )
      return false;
    if (before.at > now && before.at <= now + hour) return false;
  }
  return next.at > now && next.at <= now + hour && next.at < assignment.deadline_at;
}

function upcomingRoom(
  ctx: AppContext,
  owner: string,
  course: string,
  description: string,
  clause: string,
  changeEnd: number,
  sent: number,
  now: number,
): boolean {
  const times = namedTimes(clause, sent);
  if (times?.length !== 1 || times[0]!.at <= now || times[0]!.at > now + hour || !/(教室|机房|上课地点)/.test(clause))
    return false;
  const destination = /^\s*([\p{L}0-9-]{2,32})(?=$|[\s,，。;；])/u.exec(clause.slice(changeEnd))?.[1];
  if (!destination || !/\d/.test(destination)) return false;
  const date = bjParts(times[0]!.at).date;
  const slots =
    buildTimetableWeek(ctx, owner, date, undefined)
      .days.find((day) => day.date === date)
      ?.entries.filter(
        (slot) =>
          slot.courseId === course &&
          namesEntity(description, slot.name) &&
          Date.parse(date + 'T' + slot.startTime + ':00+08:00') === times[0]!.at,
      ) ?? [];
  if (slots.length !== 1) return false;
  const old = slots[0]!.room.normalize('NFKC').trim();
  if (!old || destination === old) return false;
  const before = clause
    .slice(0, changeEnd)
    .split(change)[0]!
    .trim()
    .replace(/(?:临时|现已|现在|现|已)$/, '')
    .trim();
  const from = /(?:教室|机房|上课地点)\s*(?:由|从|原为|原在)\s*([^，,。;；]{1,40})$/u.exec(before)?.[1]?.trim();
  return from === old;
}

/** The model neither nominates an urgent source nor supplies dates. Both the live, redacted
 * original and the pre-existing workbench task are resolved again when the relay claims it. */
export function confirmedInstructorChangeUntil(
  ctx: AppContext,
  owner: string,
  task: string,
  seq: number,
  ref: SourceRef,
  now: number,
): number | undefined {
  const href =
    ref.kind === 'email'
      ? '/email/' + ref.id
      : ref.kind === 'message'
        ? '/messages/' + ref.parentId + '?highlightMessage=' + ref.id
        : '';
  let data: SourceText | undefined;
  try {
    data = personalRecord(ctx, owner, href)?.data as SourceText | undefined;
  } catch {
    return;
  }
  if (!data) return;
  const subject = selectedSubject(ctx, owner, task, seq, ref, data);
  if (!subject) return;
  const { assignment, course } = subject;
  const sent = data.receivedAt ?? data.sentAt;
  const body = (ref.kind === 'email' && data.bodyState === 'cached' ? data.body : data.text)?.normalize('NFKC').trim();
  if (!sent || sent > now || !body || body.length >= 6500 || uncertain.test(body) || otherTime.test(body)) return;
  const changes = [...body.matchAll(change)];
  if (changes.length !== 1) return;
  const clause = body.split(/[。!；;\n]/).find((part) => [...part.matchAll(change)].length === 1);
  if (!clause || /(?:不|未|没)[\p{Script=Han}]{0,6}(?:提前|改到|改为|调整|变更)/u.test(clause)) return;
  const at = [...clause.matchAll(change)][0]!;
  const end = at.index + at[0].length;
  const description = clause + ' ' + (ref.kind === 'email' ? data.title : '');
  const imminent = namedTimes(body, sent)?.filter(t => t.at > now && t.at <= now + hour);
  if (imminent?.length !== 1) return;
  if ((assignment && earlierDeadline(ctx, owner, assignment, description, clause, end, sent, now, seq)) ||
      (course && upcomingRoom(ctx, owner, course, description, clause, end, sent, now))) return imminent[0]!.at;
}
