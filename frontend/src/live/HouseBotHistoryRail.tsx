import { SquarePen, Trash2 } from 'lucide-react';
import { Button, IconButton, Skeleton } from '../components/ui';
import { groupByBeijingDay } from './historyGroups';
import { useConversationHistory } from './useConversationHistory';

/** HouseBot's conversation list (desktop column, phone drawer). Rendered by the shell-owned chat into the page's slot. */
export function HouseBotHistoryRail({ currentId, disabled, onOpen, onNew, onDeleted }: {
  currentId: string | null;
  disabled: boolean;
  onOpen: (id: string) => void;
  onNew: () => void;
  onDeleted: (id: string) => void;
}) {
  const { history, confirming, setConfirming, deleting, failure, remove } = useConversationHistory(onDeleted);
  // Conversation times are wall-clock stamps (the demo workbench's pinned clock does not apply to them).
  const now = Date.now();
  const items = history.data?.items ?? [];
  return <div className="hb-rail">
    <Button variant="ghost" size="sm" icon={SquarePen} className="hb-rail-new" onClick={onNew} disabled={disabled}>
      <span className="hb-rail-label">新对话</span>
    </Button>
    <nav className="hb-rail-list" aria-label="对话历史">
      {history.error && <p role="alert" className="ai-card-error">暂时无法读取对话。 <Button size="sm" onClick={history.reload}>重试</Button></p>}
      {history.loading && !items.length && <Skeleton label="正在读取对话历史" lines={3} />}
      {history.data && !items.length && <p className="hb-rail-empty">还没有对话。</p>}
      {groupByBeijingDay(items, now).map(group => <section key={group.label} className="hb-rail-group" aria-label={group.label}>
        <h3 className="hb-rail-heading">{group.label}</h3>
        <ul>{group.items.map(item => <li key={item.id} className={'hb-rail-item' + (item.id === currentId ? ' is-current' : '')}>
          {confirming?.id === item.id ? <div className="hb-rail-confirm" role="group" aria-label={'删除「' + item.title + '」'}>
            <p>删除「{item.title}」？所有设备上的这段对话都会删除。</p>
            <div className="hb-rail-confirm-actions">
              <Button size="sm" variant="danger" busy={deleting} onClick={() => void remove(item)}>删除对话</Button>
              <Button size="sm" disabled={deleting} onClick={() => setConfirming(null)}>取消</Button>
            </div>
            {failure && <p role="alert" className="ai-card-error">{failure}</p>}
          </div> : <>
            <button type="button" className="hb-rail-open" aria-current={item.id === currentId ? 'true' : undefined}
              disabled={disabled} onClick={() => onOpen(item.id)}>{item.title}</button>
            <IconButton size="sm" icon={Trash2} className="hb-rail-delete" label={'删除「' + item.title + '」'} tooltip={false}
              disabled={disabled} onClick={() => setConfirming(item)} />
          </>}
        </li>)}</ul>
      </section>)}
    </nav>
  </div>;
}
