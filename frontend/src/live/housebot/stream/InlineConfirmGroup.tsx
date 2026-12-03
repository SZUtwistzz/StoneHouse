import { Check } from 'lucide-react';
import { Button, InlineAlert, Spinner } from '../../../components/ui';
import type { StreamProposal } from './types';
import './stream.css';

/**
 * Changes 小石 has prepared, approved right where they appear in the stream — no dialog, no page change.
 *
 * One proposal shows 确定 / 取消. Several from the same turn (say, three subscriptions read out in one go)
 * share one card: every item stays visible, each can be skipped on its own, and 全部确定（N 项）approves the
 * rest together. Statuses come from the parent; once nothing is waiting the card settles into a quiet receipt.
 */
export function InlineConfirmGroup({ proposals, onConfirm, onSkip }: {
  proposals: StreamProposal[];
  /** Approve these proposals. Called with one id for a single item or a retry, all waiting ids for 全部确定. */
  onConfirm: (ids: string[]) => void;
  /** Leave this proposal out (单条跳过, or 取消 when it is the only one). */
  onSkip: (id: string) => void;
}) {
  if (!proposals.length) return null;
  const batch = proposals.length > 1;
  const waiting = proposals.filter(p => p.status === 'pending');
  const busy = proposals.some(p => p.status === 'confirming');
  const settled = proposals.every(p => p.status === 'confirmed' || p.status === 'skipped');
  const single = proposals[0]!;

  return <section className={`hb-confirm${batch ? ' is-batch' : ''}${settled ? ' is-settled' : ''}`}
    aria-label={batch ? `待确定的 ${proposals.length} 项更改` : '待确定的更改'}>
    {batch && !settled && <p className="hb-confirm-kicker">待你确定 · <span className="hb-num">{proposals.length}</span> 项</p>}
    <ul className="hb-confirm-list">
      {proposals.map(proposal => <li key={proposal.id} className={`hb-confirm-row is-${proposal.status}`}>
        <div className="hb-confirm-text">
          <span className="hb-confirm-summary">{proposal.summary}</span>
          {proposal.detail && <span className="hb-confirm-detail">{proposal.detail}</span>}
        </div>
        {proposal.diff?.length ? <dl className="hb-confirm-diff">
          {proposal.diff.map((row, i) => <div key={i}>
            <dt>{row.label}</dt>
            <dd>{row.before != null && <del>{row.before}</del>}<span>{row.after ?? '—'}</span></dd>
          </div>)}
        </dl> : null}
        <span className="hb-confirm-state">
          {proposal.status === 'pending' && batch &&
            <Button size="sm" variant="ghost" className="hb-confirm-skip" disabled={busy}
              aria-label={`跳过：${proposal.summary}`} onClick={() => onSkip(proposal.id)}>跳过</Button>}
          {proposal.status === 'confirming' && <Spinner label="正在确定" />}
          {proposal.status === 'confirmed' && <span className="hb-confirm-done"><Check size={14} strokeWidth={2} aria-hidden="true" />已确认</span>}
          {proposal.status === 'skipped' && <span className="hb-confirm-skipped">{batch ? '已跳过' : '已取消'}</span>}
        </span>
        {proposal.status === 'failed' &&
          <InlineAlert className="hb-confirm-error" onRetry={() => onConfirm([proposal.id])} retryLabel={proposal.retryLabel ?? '重试'}>
            {proposal.error ?? '这一项没能完成。'}
          </InlineAlert>}
      </li>)}
    </ul>
    {waiting.length > 0 && <div className="hb-confirm-actions">
      {batch
        ? <Button variant="primary" busy={busy} onClick={() => onConfirm(waiting.map(p => p.id))}>
          全部确定（{waiting.length} 项）
        </Button>
        : <>
          <Button variant={single.destructive ? 'danger' : 'primary'} onClick={() => onConfirm([single.id])}>确定</Button>
          <Button variant="ghost" onClick={() => onSkip(single.id)}>取消</Button>
        </>}
    </div>}
  </section>;
}
