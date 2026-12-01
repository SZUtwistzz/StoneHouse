import { useState } from 'react';
import { Button, Disclosure } from '../components/ui';
import { ApiError, useResource, write } from './api';
import type { ProposalItem } from './assistantChatState';

export function BusinessPreview({ item, refresh, onDone }: {
  item: ProposalItem; refresh?: () => Promise<ProposalItem>; onDone: () => void;
}) {
  const [proposal, setProposal] = useState(item);
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const [error, setError] = useState('');
  async function resolve(action: 'commit' | 'cancel' | 'refresh') {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (action === 'refresh' && refresh) {
        setProposal(await refresh());
        setStale(false);
      } else {
        await write('POST', '/v1/ai/assistant/proposals/' + proposal.id + '/' + action);
        onDone();
      }
    } catch (e) {
      if (e instanceof ApiError && (e.status === 412 || e.code === 'PROPOSAL_EXPIRED')) setStale(true);
      setError(e instanceof Error ? e.message : '请重试');
    } finally { setBusy(false); }
  }
  const expired = stale || proposal.status === 'expired';
  return <section className="ai-proposal" aria-label={proposal.summary}><h4>{proposal.summary}</h4>
    <dl className="ai-diff">{proposal.diff.map((row, i) => <div key={i}><dt>{row.label}</dt><dd>{row.before ?? '—'} → {row.after ?? '—'}</dd></div>)}</dl>
    {error && <p role="alert">{error}</p>}
    <div className="wb-actions">
      {expired && refresh ? <Button disabled={busy} onClick={() => void resolve('refresh')}>重新预览</Button>
        : <Button variant="primary" disabled={busy || expired} onClick={() => void resolve('commit')}>确认保存</Button>}
      <Button disabled={busy} onClick={() => void resolve('cancel')}>取消提案</Button>
    </div></section>;
}

export function BackgroundPreviews({ taskId }: { taskId?: string }) {
  const suggestions = useResource<{ items: ProposalItem[] }>('/v1/assistant/suggestions' + (taskId ? '?taskId=' + encodeURIComponent(taskId) : ''));
  const items = suggestions.data?.items;
  if (!items?.length) return null;
  return <Disclosure summary={'待确认建议 · ' + items.length}>{items.map(proposal =>
    <BusinessPreview key={proposal.id} item={proposal} onDone={suggestions.reload}
      refresh={() => write('POST', '/v1/assistant/suggestions/' + proposal.id + '/preview')} />)}</Disclosure>;
}
