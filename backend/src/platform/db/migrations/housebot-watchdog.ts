import type { Migration } from '../db.js';

export const housebotWatchdogMigration: Migration = {
  id: 'housebot_multiday_watchdog_v1',
  sql: `
    ALTER TABLE personal_agent_tasks ADD COLUMN watch_event TEXT;
    ALTER TABLE personal_agent_tasks ADD COLUMN watch_owner_bound INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE personal_agent_tasks ADD COLUMN watch_since_seq INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE personal_agent_tasks ADD COLUMN watch_started_at INTEGER;
    ALTER TABLE personal_agent_tasks ADD COLUMN watch_event_seq INTEGER;
    ALTER TABLE personal_agent_tasks ADD COLUMN timeout_at INTEGER;
    ALTER TABLE personal_agent_tasks ADD COLUMN timeout_action TEXT;
    CREATE INDEX housebot_watch_waiting ON personal_agent_tasks(owner_id)
      WHERE state='waiting' AND watch_event IS NOT NULL AND watch_event_seq IS NULL;
    CREATE INDEX housebot_watch_events ON domain_events(owner_id,type,seq);
    CREATE TABLE housebot_watch_occurrences (
      owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
      task_id TEXT NOT NULL REFERENCES personal_agent_tasks(task_id) ON DELETE CASCADE,
      event_seq INTEGER NOT NULL, kind TEXT NOT NULL, entity_id TEXT NOT NULL,
      recorded_at INTEGER NOT NULL, watch_started_at INTEGER NOT NULL, watch_since_seq INTEGER NOT NULL DEFAULT 0, source_refs TEXT NOT NULL DEFAULT '[]',
      PRIMARY KEY(owner_id,task_id,event_seq)
    );
    -- A pre-Watchdog worker treats queued work and expired running leases as an
    -- ordinary delegation. Only a P1 worker knows how to process a Watch receipt.
    CREATE TRIGGER housebot_watch_preserve_owner_preview
    BEFORE UPDATE OF awaiting_effect_id ON personal_agent_tasks
    WHEN NEW.watch_event IS NOT NULL AND OLD.awaiting_effect_id IS NOT NULL AND NEW.awaiting_effect_id IS NULL
      AND NEW.state='queued' AND EXISTS (
        SELECT 1 FROM personal_agent_effects e JOIN ai_proposals p ON p.id=e.proposal_id
        WHERE e.id=OLD.awaiting_effect_id AND e.task_id=OLD.task_id AND p.owner_id=OLD.owner_id AND p.tool_name='watch_result')
    BEGIN
      SELECT RAISE(IGNORE);
    END;
    CREATE TRIGGER housebot_watch_keep_legacy_queue_closed
    AFTER UPDATE OF state,next_at,watch_event ON personal_agent_tasks
    WHEN NEW.watch_event IS NOT NULL AND (NEW.state IN ('queued','running')
      OR (NEW.state='waiting' AND NEW.next_at IS NOT NULL))
    BEGIN
      UPDATE personal_agent_tasks SET
        state=CASE WHEN OLD.state IN ('done','skipped','dismissed') AND OLD.watch_event IS NEW.watch_event
          THEN OLD.state ELSE 'waiting' END,
        next_at=NULL
      WHERE task_id=NEW.task_id;
    END;
  `,
};
