import { useRef, useState } from 'react';
import { ApiError, useResource, write } from './api';
import { CONVERSATIONS_PATH, conversationPath, type ConversationList } from './assistantChatState';

export type ConversationSummary = ConversationList['items'][number];

/** The retained-conversation list with its delete confirmation, shared by the history sheet and the HouseBot column. */
export function useConversationHistory(onDeleted: (id: string) => void) {
  const history = useResource<ConversationList>(CONVERSATIONS_PATH, { freshOnly: true });
  const [confirming, setConfirmingState] = useState<ConversationSummary | null>(null);
  const [deleting, setDeleting] = useState(false);
  const deletingRef = useRef(false);
  const [failure, setFailure] = useState('');

  const setConfirming = (item: ConversationSummary | null) => { setConfirmingState(item); setFailure(''); };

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
    setConfirmingState(null);
  }

  return { history, confirming, setConfirming, deleting, deletingRef, failure, remove };
}
