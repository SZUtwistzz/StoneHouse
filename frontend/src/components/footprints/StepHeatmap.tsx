/** A year of steps, one square per day, weeks as columns (Monday on top). Darker = more steps. */
export interface HeatDay { date: string; steps: number | null; level: number }

const CELL = 11;
const GAP = 3;

function weekdayMon(date: string) {
  const d = new Date(date + 'T12:00:00Z').getUTCDay();
  return (d + 6) % 7;
}

export function StepHeatmap({ days, goal, today }: { days: HeatDay[]; goal: number; today: string }) {
  if (!days.length) return null;
  const offset = weekdayMon(days[0]!.date);
  const cols = Math.ceil((days.length + offset) / 7);
  const months: { col: number; label: string }[] = [];
  days.forEach((d, i) => {
    if (d.date.endsWith('-01') || i === 0) {
      const col = Math.floor((i + offset) / 7);
      if (!months.some(m => Math.abs(m.col - col) < 3)) months.push({ col, label: `${Number(d.date.slice(5, 7))} 月` });
    }
  });
  const width = cols * (CELL + GAP);
  const top = 16;
  const reached = days.filter(d => (d.steps ?? 0) >= goal).length;
  return <figure className="fp-heat">
    <div className="fp-heat-scroll">
      <svg viewBox={`0 0 ${width} ${top + 7 * (CELL + GAP)}`} role="img"
        aria-label={`过去一年每天的步数，${reached} 天达到 ${goal.toLocaleString('en-US')} 步`}>
        {months.map(m => <text key={m.col} x={m.col * (CELL + GAP)} y={10} className="fp-heat-month">{m.label}</text>)}
        {days.map((d, i) => {
          const col = Math.floor((i + offset) / 7);
          const row = (i + offset) % 7;
          return <rect key={d.date} x={col * (CELL + GAP)} y={top + row * (CELL + GAP)} width={CELL} height={CELL} rx={2.5}
            className={`fp-heat-cell l${d.level}${d.date === today ? ' is-today' : ''}`}>
            <title>{`${Number(d.date.slice(5, 7))} 月 ${Number(d.date.slice(8, 10))} 日：${d.steps != null ? d.steps.toLocaleString('en-US') + ' 步' : '没有记录'}`}</title>
          </rect>;
        })}
      </svg>
    </div>
    <figcaption className="fp-heat-legend"><span>少</span>{[0, 1, 2, 3, 4].map(l => <i key={l} className={`fp-heat-swatch l${l}`} />)}<span>多</span><span className="fp-heat-sum">{reached} 天达到 {goal.toLocaleString('en-US')} 步</span></figcaption>
  </figure>;
}
