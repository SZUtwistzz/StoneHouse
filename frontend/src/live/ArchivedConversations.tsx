import { useState } from 'react';
import { ChevronLeft } from 'lucide-react';
import { Button, EmptyState, InlineAlert, ListGroup, ListRow, Sheet, Skeleton } from '../components/ui';
import { beijingDateTimeLabel } from '../utils/dateTime';
import { useResource } from './api';
import { AssistantMarkdown } from './assistantMarkdown';
import { conversationPath, type ConversationDetail, type ConversationList } from './assistantChatState';
import { ARCHIVED_PATH } from './assistantStreamView';

/**
 * Conversations from before HouseBot became one stream, kept for reading only: a list, then one transcript.
 * Nothing here sends, confirms or deletes; changes happen in the stream.
 */
export function ArchivedConversations({ onClose, side }: { onClose: () => void; side?: boolean }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const list = useResource<ConversationList>(ARCHIVED_PATH, { freshOnly: true });
  const detail = useResource<ConversationDetail>(openId ? conversationPath(openId) : null, { viewKey: openId ?? undefined });
  const items = list.data?.items ?? [];

  return <Sheet title={openId && detail.data ? detail.data.title : '旧对话归档'} placement={side ? 'side' : 'center'} onClose={onClose}>
    {openId ? <div className="ai-archive">
      <Button size="sm" variant="ghost" icon={ChevronLeft} className="ai-archive-back" onClick={() => setOpenId(null)}>返回归档列表</Button>
      {detail.loading && <Skeleton lines={3} label="正在读取这段对话" />}
      {detail.error && !detail.data && <InlineAlert onRetry={detail.reload}>暂时无法读取这段对话。</InlineAlert>}
      {detail.data && <div className="ai-archive-log" role="log" aria-label="归档对话记录">
        {detail.data.turns.map(turn => turn.role === 'user'
          ? <div key={turn.id} className="ai-msg ai-msg--user"><div className="ai-user-text">{turn.text}</div></div>
          : <div key={turn.id} className="ai-msg ai-msg--assistant"><div className="ai-reply"><AssistantMarkdown text={turn.response?.reply ?? turn.text} /></div></div>)}
      </div>}
    </div> : <>
      <p className="ai-archive-note">改成一条对话之前的记录，只能查看。</p>
      {list.loading && <Skeleton lines={3} label="正在读取旧对话" />}
      {list.error && !list.data && <InlineAlert onRetry={list.reload}>暂时无法读取旧对话。</InlineAlert>}
      {list.data && !items.length && <EmptyState title="没有旧对话" />}
      {!!items.length && <ListGroup label="旧对话">{items.map(item =>
        <ListRow key={item.id} title={item.title} subtitle={beijingDateTimeLabel(item.updatedAt)} label={item.title} onClick={() => setOpenId(item.id)} />)}
      </ListGroup>}
    </>}
  </Sheet>;
}
