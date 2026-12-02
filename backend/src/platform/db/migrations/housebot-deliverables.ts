import type { Migration } from '../db.js';

export const housebotDeliverablesMigration: Migration = {
  id: 'housebot_deliverable_blocks_v1',
  sql: `
    ALTER TABLE personal_agent_revisions ADD COLUMN blocks TEXT CHECK(blocks IS NULL OR json_type(blocks)='array');
    ALTER TABLE personal_agent_revisions ADD COLUMN block_evidence TEXT CHECK(block_evidence IS NULL OR json_type(block_evidence)='array');
    ALTER TABLE personal_agent_candidates ADD COLUMN blocks TEXT CHECK(blocks IS NULL OR json_type(blocks)='array');
    CREATE TABLE personal_agent_checklist_state (
      task_id TEXT NOT NULL REFERENCES personal_agent_tasks(task_id) ON DELETE CASCADE,
      item_id TEXT NOT NULL,
      PRIMARY KEY (task_id, item_id)
    );
    -- Keep the previous binary's source-retention writes effective after a rollback.
    CREATE TRIGGER retire_revision_blocks AFTER UPDATE OF body ON personal_agent_revisions
    WHEN NEW.blocks IS NOT NULL AND NEW.citations='[]' AND NEW.run_ids='[]'
    BEGIN
      UPDATE personal_agent_revisions SET blocks=NULL,block_evidence=NULL WHERE id=NEW.id;
    END;
    CREATE TRIGGER retire_candidate_blocks AFTER UPDATE OF payload ON personal_agent_candidates
    WHEN NEW.blocks IS NOT NULL AND NEW.status='cancelled' AND NEW.instruction='' AND NEW.evidence='[]'
    BEGIN
      UPDATE personal_agent_candidates SET blocks=NULL WHERE id=NEW.id;
    END;
  `,
};
