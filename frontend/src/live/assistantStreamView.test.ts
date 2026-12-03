import { expect, it } from 'vitest';
import { anchorFor, beijingNow, mergeTurns, proposalView, settledTurns, streamHasReply, unreadStartId, type StreamTurn } from './assistantStreamView';
import type { ProposalItem, TurnResponse } from './assistantChatState';
import { storedTurn } from '../test/assistantStreamServer';

const proposal = (status: ProposalItem['status'], extra: Partial<ProposalItem> = {}) => ({
  id: 'aip_1', tier: 'L1', module: 'ledger', moduleLabel: '记账', toolName: 'create_transaction', summary: '记一笔午饭',
  diff: [{ label: '金额', before: null, after: '−¥28.00' }], status, entityHref: '/ledger', actionAuditId: null,
  expiresAt: '2026-12-03T23:55:00+08:00', createdAt: '2026-12-03T13:30:00+08:00', ...extra,
}) as ProposalItem;

it('writes now the way the server writes turn times, in Beijing time', () => {
  expect(beijingNow(Date.parse('2026-12-02T17:30:00Z'))).toBe('2026-12-03T01:30:00+08:00');
});

it('puts older pages above the newest and keeps the newer copy of a turn in both', () => {
  const older = [storedTurn('a', 'user', '一'), storedTurn('b', 'assistant', '旧的二')];
  const latest = [storedTurn('b', 'assistant', '新的二'), storedTurn('c', 'user', '三')];
  expect(mergeTurns(older, latest).map(turn => turn.text)).toEqual(['一', '新的二', '三']);
});

it('starts unread at the earliest of the counted messages from 小石, skipping replies to the owner', () => {
  const turns: StreamTurn[] = [
    { ...storedTurn('t1', 'assistant', '简报'), origin: 'briefing' },
    storedTurn('t2', 'user', '问'),
    storedTurn('t3', 'assistant', '答'),
    { ...storedTurn('t4', 'assistant', '成品'), origin: 'delivery' },
  ];
  expect(unreadStartId(turns, 0)).toBeNull();
  expect(unreadStartId(turns, 1)).toBe('t4');
  expect(unreadStartId(turns, 2)).toBe('t1');
});

it('quotes a single plain line, from the bubbles when a turn has them', () => {
  const turn = { ...storedTurn('t1', 'assistant', '整段'), segments: [
    { id: 's1', type: 'text' as const, text: '**先**核对\n课表' },
    { id: 'e1', type: 'event' as const, event: { id: 'e1', kind: 'routine_created' as const, title: '已建立例行任务' } },
    { id: 's2', type: 'text' as const, text: '再记账' },
  ] };
  expect(anchorFor(turn)).toEqual({ turnId: 't1', author: 'pebble', excerpt: '先核对 课表 再记账' });
  expect(anchorFor(storedTurn('t2', 'user', '我的话')).author).toBe('owner');
});

it('shows each preview as the server left it, with this tab only adding busy and failure states', () => {
  const l1 = proposalView(proposal('pending'));
  expect(l1).toMatchObject({ status: 'pending', diff: [{ label: '金额', before: null, after: '−¥28.00' }], destructive: false });
  expect(l1.detail).toBeUndefined();
  expect(proposalView(proposal('pending', { tier: 'L2', toolName: 'delete_transaction' }))).toMatchObject({ detail: '需确认', destructive: true });
  expect(proposalView(proposal('pending', {
    diff: [
      { label: '标题', before: null, after: '交作业' },
      { label: '截止时间', before: null, after: '无截止时间' },
    ],
  })).diff).toEqual([{ label: '标题', before: null, after: '交作业' }]);
  expect(proposalView(proposal('pending'), { busy: true }).status).toBe('confirming');
  expect(proposalView(proposal('committed')).status).toBe('confirmed');
  expect(proposalView(proposal('cancelled')).status).toBe('skipped');
  expect(proposalView(proposal('expired'))).toMatchObject({ status: 'failed', error: '这份预览已过期。', retryLabel: '重新预览' });
  expect(proposalView(proposal('pending'), { error: '记录已变化，请重新预览。', repreview: true })).toMatchObject({ status: 'failed', retryLabel: '重新预览' });
  expect(proposalView(proposal('pending'), { error: '网络中断' })).not.toHaveProperty('retryLabel');
});

it('holds a finished reply under the server turn id until the stream carries it', () => {
  const response = { reply: '好的', proposals: [], citations: [], executedActions: [], blocked: null, turnId: 'att_9' } as unknown as TurnResponse;
  const held = settledTurns('k1', '记一笔', { turnId: 'att_2', author: 'pebble', excerpt: '要记吗' }, response, '2026-12-03T13:40:00+08:00');
  expect(held.map(turn => turn.id)).toEqual(['u-k1', 'att_9']);
  expect(held[0]!.replyTo?.turnId).toBe('att_2');
  expect(streamHasReply([storedTurn('att_1', 'user', '记一笔')], response)).toBe(false);
  expect(streamHasReply([storedTurn('att_9', 'assistant', '好的')], response)).toBe(true);
  expect(streamHasReply([storedTurn('att_9', 'assistant', '好的')], { ...response, turnId: undefined } as TurnResponse)).toBe(false);
});
