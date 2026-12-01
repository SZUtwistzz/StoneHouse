import type { Migration } from '../db.js';

export const housebotDeliveryMigration: Migration = {
  id: 'housebot_candidates_and_retention_v1',
  sql: `
    ALTER TABLE ai_assistant_prefs ADD COLUMN public_sources TEXT NOT NULL DEFAULT '[]';
    ALTER TABLE assistant_conversation_turns ADD COLUMN answered_at INTEGER;
    ALTER TABLE assistant_conversation_turns ADD COLUMN retention_json TEXT;
    ALTER TABLE personal_agent_revisions ADD COLUMN source_refs TEXT NOT NULL DEFAULT '[]';
    ALTER TABLE personal_agent_revisions ADD COLUMN retention_conclusion TEXT;
    CREATE TABLE housebot_source_uses (
      owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
      kind TEXT NOT NULL, source_id TEXT NOT NULL, account_id TEXT NOT NULL, parent_id TEXT NOT NULL,
      target TEXT NOT NULL, target_id TEXT NOT NULL, PRIMARY KEY(owner_id,kind,source_id,target,target_id)
    );
    CREATE INDEX housebot_uses_account ON housebot_source_uses(owner_id,account_id);
    CREATE INDEX housebot_uses_source ON housebot_source_uses(owner_id,source_id);
    CREATE INDEX housebot_uses_parent ON housebot_source_uses(owner_id,parent_id);
    CREATE TABLE personal_agent_candidates (
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
      task_id TEXT NOT NULL REFERENCES personal_agent_tasks(task_id) ON DELETE CASCADE,
      digest TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('deliver','skip')),
      status TEXT NOT NULL CHECK(status IN ('pending_review','reviewing','pending_repair','repairing','unreviewed','needs_repair','ready','published','cancelled')),
      payload TEXT NOT NULL, evidence TEXT NOT NULL, source_refs TEXT NOT NULL,
      instruction TEXT NOT NULL, issues TEXT NOT NULL DEFAULT '[]', review_required INTEGER NOT NULL,
      task_version INTEGER NOT NULL, version INTEGER NOT NULL DEFAULT 1,
      lease_until INTEGER, review_claim TEXT, review_retry_at INTEGER NOT NULL DEFAULT 0, stage_error TEXT, closed_from TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
      UNIQUE(owner_id,task_id,digest)
    );
    CREATE INDEX personal_agent_candidate_due ON personal_agent_candidates(owner_id,status,created_at);
    ALTER TABLE ai_model_charges ADD COLUMN candidate_id TEXT;
    ALTER TABLE ai_model_charges ADD COLUMN review_stage TEXT;
    ALTER TABLE ai_model_charges ADD COLUMN cache_read_tokens INTEGER;
    ALTER TABLE ai_model_charges ADD COLUMN cache_write_tokens INTEGER;
    CREATE UNIQUE INDEX ai_charge_one_review_stage ON ai_model_charges(owner_id,candidate_id,review_stage)
      WHERE candidate_id IS NOT NULL;
  `,
};
