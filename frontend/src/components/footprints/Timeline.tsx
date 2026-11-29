import { ArrowDownUp, MoreHorizontal, Pencil } from 'lucide-react';
import type { ReactNode } from 'react';
import { IconButton, Menu } from '../ui';
import { CATEGORY_ICON, MODE_ICON, type Category, type Mode } from './modes';

export interface TimelineStay {
  id: string; startMinute: number; endMinute: number; timeLabel: string; durationLabel: string; name: string;
  category: Category; categoryLabel: string; placeKind: string; course: { title: string; room: string } | null; blurred: boolean;
}
export interface TimelineMove {
  id: string; fromMinute: number; toMinute: number; mode: Mode; modeLabel: string; distanceLabel: string; durationLabel: string;
}

const hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(Math.floor(m % 60)).padStart(2, '0')}`;

/**
 * The day as a vertical line: a card per place, and between two places one
 * line saying how you got there. Clicking either focuses it on the map.
 */
export function Timeline({ stays, moves, newestFirst, onToggleOrder, selected, onSelect, onRename, extraHead }: {
  stays: TimelineStay[];
  moves: TimelineMove[];
  newestFirst: boolean;
  onToggleOrder: () => void;
  selected: string | null;
  onSelect: (kind: 'stay' | 'move', id: string) => void;
  onRename: (stay: TimelineStay) => void;
  extraHead?: ReactNode;
}) {
  const items = [
    ...stays.map((s) => ({ kind: 'stay' as const, at: s.startMinute, s })),
    ...moves.map((m) => ({ kind: 'move' as const, at: m.fromMinute, m })),
  ].sort((a, b) => (newestFirst ? b.at - a.at : a.at - b.at));

  return <section className="fp-tl" aria-labelledby="fp-tl-title">
    <div className="fp-tl-head">
      <h2 className="ui-section-title" id="fp-tl-title">时间线</h2>
      {extraHead}
      <button type="button" className="fp-tl-order" onClick={onToggleOrder}><ArrowDownUp size={14} aria-hidden="true" />{newestFirst ? '最新在前' : '最早在前'}</button>
    </div>
    <ol className="fp-tl-list">
      {items.map((it) => {
        if (it.kind === 'move') {
          const m = it.m;
          const Icon = MODE_ICON[m.mode];
          return <li key={m.id} className={`fp-tl-move fp-mode-${m.mode}${selected === m.id ? ' is-active' : ''}`}>
            <span className="fp-tl-rail" aria-hidden="true" />
            <button type="button" className="fp-tl-move-btn" aria-pressed={selected === m.id} onClick={() => onSelect('move', m.id)}
              aria-label={`${m.modeLabel} ${m.distanceLabel}，${m.durationLabel}，${hm(m.fromMinute)} 到 ${hm(m.toMinute)}`}>
              <span className="fp-tl-mode"><Icon size={14} aria-hidden="true" /></span>
              <span>{m.modeLabel}</span>
              <span className="fp-tl-meta">{m.distanceLabel} · {m.durationLabel}</span>
            </button>
          </li>;
        }
        const s = it.s;
        const Icon = CATEGORY_ICON[s.category];
        const sub = s.course ? `${s.course.title} · ${s.course.room}` : s.categoryLabel;
        return <li key={s.id} className={`fp-tl-stay fp-cat-${s.category}${selected === s.id ? ' is-active' : ''}`}>
          <div className="fp-tl-time tabular"><strong>{hm(s.startMinute)}</strong><small>{hm(Math.min(1439, s.endMinute))}</small></div>
          <span className="fp-tl-node" aria-hidden="true"><Icon size={14} strokeWidth={2.2} /></span>
          <div className="fp-tl-card">
            <button type="button" className="fp-tl-card-main" aria-pressed={selected === s.id} onClick={() => onSelect('stay', s.id)}
              aria-label={`${s.name}，${s.timeLabel}，${s.durationLabel}`}>
              <span className="fp-tl-name">{s.name}</span>
              <span className="fp-tl-sub">{sub}</span>
            </button>
            <span className="fp-tl-dur tabular">{s.durationLabel}</span>
            {!s.blurred || s.placeKind === 'mine'
              ? <Menu triggerLabel={`${s.name}的操作`} align="end" trigger={({ toggle, open, id }) =>
                  <IconButton label={`${s.name}的操作`} icon={MoreHorizontal} size="sm" aria-expanded={open} aria-controls={id} onClick={toggle} />}
                  items={[{ label: s.placeKind === 'mine' ? '改名' : '记为我的地点', icon: Pencil, onSelect: () => onRename(s) }]} />
              : null}
          </div>
        </li>;
      })}
    </ol>
  </section>;
}
