import type { AppContext } from '../../context.js';
import type { Migration } from '../../platform/db/db.js';
import type { ReviewInput } from './protocol.js';

export const orderingWindowMs = 15_000;
export const dispatchMigration: Migration = {
  id: 'housebot_dispatch_generation_v1',
  sql: `
    ALTER TABLE personal_agent_owners ADD COLUMN review_deadline INTEGER;
    ALTER TABLE personal_agent_tasks ADD COLUMN execution_generation INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE personal_agent_tasks ADD COLUMN order_until INTEGER;
    ALTER TABLE personal_agent_tasks ADD COLUMN claimed_through INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE personal_agent_tasks ADD COLUMN evidence_seq INTEGER NOT NULL DEFAULT 0;
    CREATE TABLE personal_agent_source_tasks(
      task_id TEXT NOT NULL REFERENCES personal_agent_tasks(task_id) ON DELETE CASCADE,
      entity_type TEXT NOT NULL, entity_id TEXT NOT NULL,
      PRIMARY KEY(entity_type, entity_id, task_id)
    );
  `,
};

export const reviewBackoffMigration: Migration = {
  id: 'housebot_review_retry_evidence_v1',
  sql: `
    ALTER TABLE personal_agent_owners ADD COLUMN review_retry_seen_seq INTEGER NOT NULL DEFAULT 0;
    UPDATE personal_agent_owners SET review_retry_seen_seq=COALESCE(
      (SELECT MAX(seq) FROM domain_events WHERE owner_id=personal_agent_owners.owner_id),0
    ) WHERE failures>0 OR lease_id IS NOT NULL;
  `,
};

// The same predicate selects the events that warrant a model review and opens
// the waiting window for due tasks. Our own UI invalidations never delay work.
export const reviewableEvent = `COALESCE(payload->>'actor','')!='personal_agent'
  AND (type NOT GLOB 'assistant.*' OR type GLOB 'assistant.material.*'
       OR type IN ('assistant.delegated','assistant.periods'))`;

export function openOrderingWindow(ctx: AppContext, owner: string, now: number, wall: number, cursor: number) {
  const latest = ctx.db.get<{ seq: number | null }>(
    'SELECT MAX(seq) seq FROM domain_events WHERE owner_id=? AND seq>? AND ' + reviewableEvent,
    [owner, cursor],
  )?.seq;
  if (latest === null || latest === undefined) return;
  ctx.db.run(
    `UPDATE personal_agent_tasks SET order_until=COALESCE(order_until,?),dispatch_after_seq=MAX(dispatch_after_seq,?)
     WHERE owner_id=? AND state IN ('queued','waiting') AND kind IN ('once','period')
     AND next_at<=? AND retry_at<=? AND claimed_through<? AND order_until IS NULL`,
    [wall + orderingWindowMs, latest, owner, now, wall, latest],
  );
}

type Event = ReviewInput['events'][number];
function isRecord(e: Event) {
  return e.entityId !== '' && !['owner', 'area', 'workspace', 'material_grant'].includes(e.entityType);
}

// Exact server-owned identities only. The same source can legitimately be
// used by several delegations; a new action must disambiguate in that case.
export function sourceTasks(ctx: AppContext, owner: string, event: Event): string[] {
  if (!isRecord(event)) return [];
  return ctx.db
    .all<{ id: string }>(
      `SELECT a.task_id AS id FROM personal_agent_tasks a JOIN tasks t ON t.id=a.task_id
     WHERE a.owner_id=? AND a.kind IN ('once','period') AND a.state NOT IN ('dismissed','suggested')
     AND ((?='task' AND a.task_id=?) OR (t.source->>'type'=? AND
          ?=COALESCE(t.source->>'assignmentId',t.source->>'messageId',t.source->>'mailId'))
       OR EXISTS (SELECT 1 FROM personal_agent_source_tasks s WHERE s.task_id=a.task_id AND s.entity_type=? AND s.entity_id=?)
       OR EXISTS (SELECT 1 FROM personal_agent_revisions r,json_each(r.citations) c
            WHERE r.task_id=a.task_id AND r.number=(SELECT MAX(number) FROM personal_agent_revisions WHERE task_id=a.task_id)
            AND substr(c.value->>'href',1,1)='/' AND instr(replace(c.value->>'href','?','/')||'/', '/'||?||'/')>0))`,
      [
        owner,
        event.entityType,
        event.entityId,
        event.entityType,
        event.entityId,
        event.entityType,
        event.entityId,
        event.entityId,
      ],
    )
    .map((r) => r.id);
}

export function rememberSources(ctx: AppContext, id: string, events: Event[]) {
  for (const event of events)
    if (isRecord(event) && event.entityType !== 'task') {
      ctx.db.run('INSERT OR IGNORE INTO personal_agent_source_tasks(task_id,entity_type,entity_id) VALUES(?,?,?)', [
        id,
        event.entityType,
        event.entityId,
      ]);
    }
}

// Persist evidence before releasing the review cursor. A task that has already
// claimed this evidence may finish. A later change is consumed by the next run.
export function noteEvidence(ctx: AppContext, owner: string, id: string, seq: number) {
  ctx.db.run(
    `UPDATE personal_agent_tasks SET evidence_seq=MAX(evidence_seq,?),
     next_at=CASE WHEN state='waiting' AND next_at IS NOT NULL THEN MIN(next_at,?) ELSE next_at END
     WHERE owner_id=? AND task_id=?`,
    [seq, ctx.clock.now(), owner, id],
  );
}

export function hasNewEvidence(
  ctx: AppContext,
  owner: string,
  task: string,
  after: number,
  citations: { href: string }[],
): boolean {
  // A source event can be committed just before delivery while another poller
  // still owns the review. Fence that case in the delivery transaction itself.
  return !!ctx.db.get(
    `SELECT 1 FROM domain_events e JOIN tasks t ON t.id=? AND t.owner_id=e.owner_id
    WHERE e.owner_id=? AND e.seq>? AND ${reviewableEvent}
    AND e.type NOT IN ('assistant.delegated','assistant.periods','workbench.viewed') AND (
      (e.entity_type='task' AND e.entity_id=t.id) OR
      (e.entity_type=t.source->>'type' AND e.entity_id=COALESCE(t.source->>'assignmentId',t.source->>'messageId',t.source->>'mailId')) OR
      EXISTS(SELECT 1 FROM personal_agent_source_tasks s WHERE s.task_id=t.id AND s.entity_type=e.entity_type AND s.entity_id=e.entity_id) OR
      EXISTS(SELECT 1 FROM json_each(?) c WHERE substr(c.value->>'href',1,1)='/' AND
        instr(replace(c.value->>'href','?','/')||'/','/'||e.entity_id||'/')>0)
    ) LIMIT 1`,
    [task, owner, after, JSON.stringify(citations)],
  );
}
