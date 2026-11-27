import { isDeadline, isTimed, hhmm, itemsOn, toneClass, type CalendarData, type CalendarItem } from './model';

const MAX_LINES = 3;
const WEEK_HEAD = ['一', '二', '三', '四', '五', '六', '日'];

/** What a month cell lists first: my own plans and deadlines; courses collapse into one quiet count. */
export function cellSummary(items: CalendarItem[]) {
  const plans = items.filter(i => i.kind !== 'course');
  const courses = items.length - plans.length;
  return { plans, courses };
}

/**
 * Monday-first month. Desktop cells list up to three items and「还有 N 项」; a click opens that day.
 * Phone cells show colour dots only; the selected day's list sits under the grid (see Calendar).
 */
export function MonthGrid({ data, compact, selected, onPick }: {
  data: CalendarData; compact: boolean; selected: string | null; onPick: (date: string) => void;
}) {
  return <div className={`cal-month${compact ? ' is-compact' : ''}`} role="group" aria-label={data.label}>
    <div className="cal-month-head" aria-hidden="true">
      {WEEK_HEAD.map(d => <span key={d} className="cal-month-weekday">{d}</span>)}
    </div>
    <div className="cal-month-body">
      {data.days.map(day => {
        const { plans, courses } = cellSummary(itemsOn(data.items, day.date));
        const shown = plans.slice(0, MAX_LINES);
        const more = plans.length - shown.length;
        const label = `${day.dateLabel}${plans.length ? ` · ${plans.length} 项安排` : ''}${courses ? ` · ${courses} 节课` : ''}`;
        return <button key={day.date} type="button" aria-label={label} aria-pressed={compact ? selected === day.date : undefined}
          className={`cal-month-cell${day.inMonth ? '' : ' is-outside'}${day.isToday ? ' is-today' : ''}${selected === day.date ? ' is-selected' : ''}`}
          onClick={() => onPick(day.date)}>
          <span className="cal-month-cell-head">
            <span className="cal-month-num tabular">{day.day}</span>
            {!compact && courses > 0 && <span className="cal-month-courses" aria-hidden="true">{courses} 节课</span>}
          </span>
          {compact ? <span className="cal-month-dots" aria-hidden="true">
            {plans.slice(0, 4).map(i => <span key={i.key} className={`cal-dot ${toneClass(i.color)}${i.urgent ? ' is-urgent' : ''}`} />)}
            {courses > 0 && <span className="cal-dot cal-tone-course" />}
          </span> : <span className="cal-month-lines" aria-hidden="true">
            {shown.map(i => <span key={i.key} className={`cal-month-line ${toneClass(i.color)}${i.muted ? ' is-muted' : ''}${i.urgent ? ' is-urgent' : ''}${i.allDay && !isDeadline(i) ? ' is-allday' : ''}`}>
              <span className="cal-dot" />
              {isTimed(i) || (isDeadline(i) && i.startMin != null) ? <span className="cal-month-time tabular">{hhmm(i.startMin!)}</span> : null}
              <span className="cal-month-title">{i.title}</span>
            </span>)}
            {more > 0 && <span className="cal-month-more">还有 {more} 项</span>}
          </span>}
        </button>;
      })}
    </div>
  </div>;
}
