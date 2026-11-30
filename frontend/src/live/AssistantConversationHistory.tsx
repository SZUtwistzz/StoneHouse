import { useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { Button, IconButton, ListGroup, ListRow, Sheet, Skeleton } from '../components/ui';
import { beijingDateTimeLabel } from '../utils/dateTime';
import { ApiError, useResource, write } from './api';
import { CONVERSATIONS_PATH, conversationPath, type ConversationList } from './assistantChatState';

type ConversationSummary = ConversationList['items'][number];

export function AssistantConversationHistory({ currentId, onOpen, onDeleted, onClose }: {
  currentId: string | null;
  onOpen: (id: string) => void;
  onDeleted: (id: string) => void;
  onClose: () => void;
}) {
  const history = useResource<ConversationList>(CONVERSATIONS_PATH, { freshOnly: true });
  const [confirming, setConfirming] = useState<ConversationSummary | null>(null);
  const [deleting, setDeleting] = useState(false);
  const deletingRef = useRef(false);
  const [failure, setFailure] = useState('');

  async function remove(item: ConversationSummary) {
    if (deletingRef.current) return;
    deletingRef.current = true;
    setDeleting(true);
    setFailure('');
    try {
      await write('DELETE', conversationPath(item.id));
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404)) {
        setFailure(error instanceof Error ? error.message : '删除失败，请重试。');
        return;
      }
      history.reload();
    } finally {
      deletingRef.current = false;
      setDeleting(false);
    }
    onDeleted(item.id);
    setConfirming(null);
  }

  return <Sheet title="对话历史" onClose={() => { if (!deletingRef.current) onClose(); }}>
    {confirming ? <>
      <p>删除「{confirming.title}」？所有设备上的这段对话都会删除。</p>
      <div className="ai-proposal-actions">
        <Button variant="danger" busy={deleting} onClick={() => void remove(confirming)}>删除对话</Button>
        <Button disabled={deleting} onClick={() => { setConfirming(null); setFailure(''); }}>取消</Button>
      </div>
      {failure && <p role="alert" className="ai-card-error">{failure}</p>}
    </> : <>
      {history.error && <p role="alert" className="ai-card-error">暂时无法读取对话。 <Button size="sm" onClick={history.reload}>重试</Button></p>}
      {history.loading && <Skeleton label="正在读取对话历史" lines={3} />}
      {history.data?.items?.length === 0 && <p className="wb-meta">还没有对话。</p>}
      {!!history.data?.items?.length && <ListGroup label="已保留的对话">{history.data.items.map(item =>
        <ListRow key={item.id} title={item.title} subtitle={beijingDateTimeLabel(item.updatedAt)} selected={item.id === currentId}
          label={item.title} onClick={() => onOpen(item.id)}
          actions={<IconButton size="sm" icon={Trash2} label={'删除「' + item.title + '」'} onClick={() => setConfirming(item)} />} />,
      )}</ListGroup>}
    </>}
  </Sheet>;
}
