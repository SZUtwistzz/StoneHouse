import { proposalReadable } from '../ai/assistant.js';
import { retentionStatus } from '../ai/source-retention.js';
import type { z } from 'zod';
import type { AppContext } from '../../context.js';
import { Errors } from '../../platform/errors.js';
import type { HousebotBoard } from './protocol.js';
import { displayAssignmentState, findAssignment, notifyChange, type Assignment } from './store.js';

export { amendAssignment, prioritizeAssignment } from './store.js';

type Board = z.infer<typeof HousebotBoard>;
type BoardTask = Board['tasks'][number];
type DecisionKind = Board['decisions'][number]['kind'];

// A proposal may be settled from another screen or expire while the Pi worker is offline.
// Choose one outstanding decision per original task in both the board and navigation badge.
const assignments = `WITH pending_effects AS (
  SELECT e.task_id,e.summary,p.expires_at,p.payload_json,
    ROW_NUMBER() OVER (PARTITION BY e.task_id ORDER BY p.expires_at,e.rowid) AS position
  FROM personal_agent_effects e JOIN personal_agent_tasks a ON a.task_id=e.task_id
  JOIN ai_proposals p ON p.id=e.proposal_id AND p.owner_id=a.owner_id
  WHERE a.owner_id=$owner AND p.status='pending' AND p.expires_at>$now
), assignments AS (
  SELECT a.task_id AS taskId,t.title,a.kind,a.state,a.watch_event_seq,a.lease_id,a.origin,a.priority,a.owner_priority_seq,
    a.rowid AS sequence,a.received_revision_number,a.source_title,a.instruction_source_refs,e.payload_json,
    (a.origin='discovery' AND a.logical_key NOT LIKE 'adopt:%' AND a.discovery_opened_at IS NULL
      AND a.state NOT IN ('suggested','dismissed','skipped','paused')) AS discovery,
    CASE WHEN a.state='waiting' AND NULLIF(TRIM(a.question),'') IS NOT NULL THEN 'question'
      WHEN a.state='suggested' THEN 'suggestion' WHEN e.task_id IS NOT NULL OR draft.id IS NOT NULL THEN 'effect' END AS decision,
    CASE WHEN a.state='waiting' AND NULLIF(TRIM(a.question),'') IS NOT NULL THEN a.question
      WHEN a.state='suggested' AND a.kind='suggestion' THEN '接受这项长期委托建议吗？'
      WHEN a.state='suggested' THEN '让 HouseBot 接手这条待办吗？' ELSE COALESCE(e.summary,CASE WHEN draft.id IS NOT NULL THEN '有一份草稿等你核对。' END) END AS label,
    COALESCE(MIN(t.due_at,e.expires_at),t.due_at,e.expires_at) AS deadline
  FROM personal_agent_tasks a JOIN tasks t ON t.id=a.task_id AND t.owner_id=a.owner_id
  LEFT JOIN personal_agent_candidates draft ON draft.task_id=a.task_id AND draft.owner_id=a.owner_id AND (draft.status IN ('unreviewed','needs_repair') OR (draft.kind='skip' AND draft.status='ready'))
  LEFT JOIN pending_effects e ON e.task_id=a.task_id AND e.position=1 WHERE a.owner_id=$owner
)`;

export function countHousebotDecisions(ctx: AppContext, ownerId: string): number {
  return ctx.db.get<{ total: number }>(
    assignments + ` SELECT (SELECT COUNT(*) FROM assignments WHERE decision IS NOT NULL) +
      (SELECT COUNT(*) FROM personal_agent_suggestions s JOIN ai_proposals p ON p.id=s.proposal_id
       WHERE s.owner_id=$owner AND p.owner_id=$owner AND p.status='pending' AND p.expires_at>$now) AS total`,
    {
      owner: ownerId,
      now: ctx.clock.now(),
    },
  )!.total;
}

export function housebotBoard(ctx: AppContext, ownerId: string): Board {
  const rows = ctx.db.all<
    BoardTask & Pick<Assignment, 'watch_event_seq' | 'lease_id'> & {
      source_title: string | null; instruction_source_refs: string; payload_json: string | null;
      decision: DecisionKind | null;
      label: string | null;
      discovery: number;
      revisionId: string | null;
      number: number | null;
    }
  >(
    assignments +
      `
    SELECT a.*,r.id AS revisionId,r.number FROM assignments a
    LEFT JOIN personal_agent_revisions r ON r.id=(
      SELECT last.id FROM personal_agent_revisions last WHERE last.task_id=a.taskId ORDER BY last.number DESC LIMIT 1
    ) AND EXISTS (SELECT 1 FROM personal_agent_revisions outstanding
      WHERE outstanding.task_id=a.taskId AND outstanding.number>a.received_revision_number
      AND (outstanding.number=1 OR outstanding.changes_next_action=1))
    ORDER BY (a.priority + CASE WHEN a.deadline<=$now+3600000 THEN 20 WHEN a.deadline<=$now+86400000 THEN 8 ELSE 0 END) DESC,
      a.owner_priority_seq DESC,a.deadline NULLS LAST,(a.decision IS NOT NULL) DESC,a.sequence DESC`,
    { owner: ownerId, now: ctx.clock.now() },
  );
  const board: Board = { tasks: [], deliveries: [], decisions: [], spotlight: null };
  for (const row of rows) {
    const { taskId, kind, origin, priority, decision, discovery, revisionId, number } = row;
    const state = displayAssignmentState(row);
    const title = row.source_title && retentionStatus(ctx, ownerId, JSON.parse(row.instruction_source_refs)) === 'readable' ? row.source_title : row.title;
    const label = decision === 'effect' && !proposalReadable(ctx, ownerId, JSON.parse(row.payload_json ?? '{}')) ? '来源当前不可用' : row.label;
    if (state !== 'suggested' && state !== 'dismissed')
      board.tasks.push({ taskId, title, kind, state, origin, priority });
    if (revisionId && number !== null) board.deliveries.push({ taskId, title, revisionId, number });
    if (decision) {
      const item = { taskId, title, label: label || title };
      board.decisions.push({ ...item, kind: decision });
      board.spotlight ??= { ...item, kind: 'decision' };
    } else if (discovery) board.spotlight ??= { taskId, title, label: title, kind: 'discovery' };
  }
  return board;
}

export function receiveRevision(ctx: AppContext, ownerId: string, id: string, revisionId: string): boolean {
  return ctx.db.tx(() => {
    const revision = ctx.db.get<{ number: number }>(
      `SELECT r.number FROM personal_agent_revisions r JOIN personal_agent_tasks a ON a.task_id=r.task_id
      WHERE a.owner_id=? AND a.task_id=? AND r.id=?`,
      [ownerId, id, revisionId],
    );
    if (!revision) throw Errors.notFound('委托成果版本');
    // Another device can already have opened a newer version while this one was rendering.
    const updated = ctx.db.run(
      `UPDATE personal_agent_tasks SET received_revision_number=?
      WHERE owner_id=? AND task_id=? AND received_revision_number<?`,
      [revision.number, ownerId, id, revision.number],
    );
    if (updated.changes) notifyChange(ctx, ownerId, id);
    return updated.changes > 0;
  });
}

export function openDiscovery(ctx: AppContext, ownerId: string, id: string): boolean {
  return ctx.db.tx(() => {
    if (!findAssignment(ctx, ownerId, id)) throw Errors.notFound('助手委托');
    const updated = ctx.db.run(
      `UPDATE personal_agent_tasks SET discovery_opened_at=? WHERE owner_id=? AND task_id=?
      AND origin='discovery' AND discovery_opened_at IS NULL`,
      [ctx.clock.now(), ownerId, id],
    );
    if (updated.changes) notifyChange(ctx, ownerId, id);
    return updated.changes > 0;
  });
}
