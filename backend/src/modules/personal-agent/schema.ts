import type { Migration } from '../../platform/db/db.js';

export const personalAgentMigration: Migration = {
  id: 'personal_agent_runtime_v1',
  sql: `
    CREATE TABLE personal_agent_demo_clock(singleton INTEGER PRIMARY KEY CHECK(singleton=1), pinned_at INTEGER);
    CREATE TABLE personal_agent_owners(
      owner_id TEXT PRIMARY KEY REFERENCES owners(id) ON DELETE CASCADE,
      enabled INTEGER NOT NULL DEFAULT 1, event_seq INTEGER NOT NULL DEFAULT 0, next_review_at INTEGER NOT NULL,
      last_review_at INTEGER, last_worker_at INTEGER, lease_id TEXT, lease_until INTEGER, retry_at INTEGER NOT NULL DEFAULT 0,
      failures INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE personal_agent_tasks(
      task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
      owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE, logical_key TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('once','standing','period','suggestion')),
      origin TEXT NOT NULL CHECK(origin IN ('user','discovery','habit','period')),
      state TEXT NOT NULL CHECK(state IN ('queued','running','waiting','done','skipped','paused','suggested','dismissed')),
      dispatch_after_seq INTEGER NOT NULL DEFAULT 0, instruction TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', priority INTEGER NOT NULL DEFAULT 50,
      parent_id TEXT REFERENCES personal_agent_tasks(task_id) ON DELETE SET NULL, period_at INTEGER,
      cadence TEXT, anchor_at INTEGER, period_index INTEGER NOT NULL DEFAULT 0,
      next_at INTEGER, lease_id TEXT, lease_until INTEGER, retry_at INTEGER NOT NULL DEFAULT 0, failures INTEGER NOT NULL DEFAULT 0,
      UNIQUE(owner_id,logical_key), UNIQUE(parent_id,period_at)
    );
    CREATE INDEX personal_agent_due ON personal_agent_tasks(owner_id,state,next_at,priority);
    CREATE TABLE personal_agent_revisions(
      id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES personal_agent_tasks(task_id) ON DELETE CASCADE,
      number INTEGER NOT NULL, body TEXT NOT NULL, citations TEXT NOT NULL, run_ids TEXT NOT NULL,
      digest TEXT NOT NULL, created_at INTEGER NOT NULL, UNIQUE(task_id,number)
    );
    CREATE TABLE personal_agent_preferences(
      owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE, key TEXT NOT NULL, value TEXT NOT NULL,
      evidence TEXT NOT NULL, updated_at INTEGER NOT NULL, dismissed INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(owner_id,key)
    );
    CREATE TABLE personal_agent_effects(
      id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES personal_agent_tasks(task_id) ON DELETE CASCADE,
      signature TEXT NOT NULL, summary TEXT NOT NULL, diff TEXT NOT NULL, tier TEXT NOT NULL,
      proposal_id TEXT REFERENCES ai_proposals(id) ON DELETE SET NULL, audit_id TEXT REFERENCES ai_action_audit(id) ON DELETE SET NULL,
      UNIQUE(task_id, signature)
    );
    CREATE TABLE personal_agent_outbox(
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
      task_id TEXT NOT NULL REFERENCES personal_agent_tasks(task_id) ON DELETE CASCADE, message TEXT NOT NULL,
      created_at INTEGER NOT NULL, delivered_at INTEGER
    );
    CREATE INDEX personal_agent_outbox_due ON personal_agent_outbox(delivered_at,created_at);
  `,
};

export const assistantClarificationMigration: Migration = {
  id: 'personal_agent_private_input_and_questions_v1',
  sql: `ALTER TABLE personal_agent_tasks ADD COLUMN private_input INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE personal_agent_tasks ADD COLUMN question TEXT;
    ALTER TABLE personal_agent_tasks ADD COLUMN clarification TEXT;`,
};

export const housebotMigration: Migration = {
  id: 'personal_agent_housebot_v1',
  sql: `ALTER TABLE personal_agent_tasks ADD COLUMN received_revision_number INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE personal_agent_tasks ADD COLUMN discovery_opened_at INTEGER;
    ALTER TABLE personal_agent_tasks ADD COLUMN owner_priority_seq INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE personal_agent_tasks ADD COLUMN revision_instruction TEXT;
    ALTER TABLE personal_agent_revisions ADD COLUMN changes_next_action INTEGER NOT NULL DEFAULT 0 CHECK(changes_next_action IN (0,1));`,
};
