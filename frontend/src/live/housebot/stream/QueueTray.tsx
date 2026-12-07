import { useState } from 'react';
import { m } from 'motion/react';
import { CornerUpLeft, Pencil, X } from 'lucide-react';
import { IconButton } from '../../../components/ui';
import { MotionScope, Presence, SPRING } from '../../../components/ui/motion';
import './stream.css';

export interface QueueTrayItem {
  key: string;
  text: string;
  quoted: boolean;
}

/** Why the queue is not sending: stopped by the owner, a reply that failed, or a preview above waiting for 确定. */
export type QueueTrayHold = 'stopped' | 'failed' | 'preview' | null;

/** Rows shown before the rest fold under 还有 N 条, so the tray never pushes the composer off a phone screen. */
const SHOWN = 3;

const HOLD_LABEL: Record<Exclude<QueueTrayHold, null>, string> = {
  stopped: '已暂停',
  failed: '上一条没发出去，已暂停',
  preview: '确认上面的预览后继续',
};

const LEAVE = { duration: 0.14, ease: [0.4, 0, 1, 1] } as const;

/** A dashed ring: written, waiting its turn — the same mark as a not-yet-started step. */
function WaitingMark() {
  return <svg className="hb-queue-mark" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
    <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.4" strokeDasharray="2.4 2.3" strokeLinecap="round" />
  </svg>;
}

/**
 * Messages written while 小石 is replying, sitting on top of the composer like a tab. They go out one by one, in
 * order, once each reply ends. Normally the tray says nothing beyond the messages themselves; a short line and
 * 继续发送 appear only while it is held.
 */
export function QueueTray({ items, hold, onEdit, onRemove, onResume }: {
  items: QueueTrayItem[];
  hold: QueueTrayHold;
  onEdit: (key: string) => void;
  onRemove: (key: string) => void;
  onResume: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  if (expanded && items.length <= SHOWN) setExpanded(false);
  const folded = expanded ? 0 : Math.max(0, items.length - SHOWN);
  const shown = folded ? items.slice(0, SHOWN) : items;
  return <MotionScope><Presence initial={false}>
    {items.length > 0 && <m.section key="tray" className={'hb-queue' + (hold ? ' is-held' : '')} aria-label={`排队的消息，共 ${items.length} 条，回复完依次发送`}
      initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0, transition: SPRING }} exit={{ opacity: 0, y: 4, transition: LEAVE }}>
      {hold && <div className="hb-queue-head" role="status">
        <span>{HOLD_LABEL[hold]}</span>
        {hold !== 'preview' && <button type="button" className="hb-queue-resume" onClick={onResume}>继续发送</button>}
      </div>}
      <ol className="hb-queue-list">
        <Presence initial={false}>
          {shown.map(item => <m.li key={item.key} layout="position" className="hb-queue-item"
            initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0, transition: SPRING }}
            exit={{ opacity: 0, height: 0, transition: LEAVE }}>
            <WaitingMark />
            {item.quoted && <CornerUpLeft size={13} strokeWidth={1.8} className="hb-queue-quoted" aria-label="引用回复" />}
            <span className="hb-queue-text">{item.text}</span>
            <span className="hb-queue-actions">
              <IconButton size="sm" icon={Pencil} label="改这条" onClick={() => onEdit(item.key)} />
              <IconButton size="sm" icon={X} label="不发这条" onClick={() => onRemove(item.key)} />
            </span>
          </m.li>)}
        </Presence>
      </ol>
      {folded > 0 && <button type="button" className="hb-queue-more" onClick={() => setExpanded(true)}>还有 {folded} 条</button>}
    </m.section>}
  </Presence></MotionScope>;
}
