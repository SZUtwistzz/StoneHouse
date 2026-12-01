import type { Migration } from '../db.js';

export const housebotRuntimeMigration: Migration = {
  id: 'housebot_runtime_audit_v1',
  sql: `
    ALTER TABLE personal_agent_tasks ADD COLUMN working_notes TEXT;
    ALTER TABLE personal_agent_tasks ADD COLUMN private_wait_reason TEXT;
    ALTER TABLE personal_agent_tasks ADD COLUMN wait_source_refs TEXT NOT NULL DEFAULT '[]';
    ALTER TABLE personal_agent_tasks ADD COLUMN working_note_refs TEXT NOT NULL DEFAULT '[]';
    ALTER TABLE personal_agent_tasks ADD COLUMN needs_attention INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE personal_agent_owners ADD COLUMN needs_attention INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE agent_material_runs ADD COLUMN diagnostic TEXT;
    ALTER TABLE agent_material_runs ADD COLUMN source_refs TEXT NOT NULL DEFAULT '[]';
    ALTER TABLE agent_material_runs ADD COLUMN retired INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE agent_material_snapshots ADD COLUMN source_refs TEXT NOT NULL DEFAULT '[]';
    ALTER TABLE agent_material_snapshots ADD COLUMN retired INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE agent_file_requests ADD COLUMN source_refs TEXT NOT NULL DEFAULT '[]';
    UPDATE idempotency_keys SET response_body=json_object('id',json_extract(response_body,'$.id'))
      WHERE route='/v1/assistant/runs/:id/rerun' AND status_code=200 AND json_valid(response_body);
    CREATE TABLE personal_agent_runs(
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
      task_id TEXT REFERENCES personal_agent_tasks(task_id) ON DELETE CASCADE,
      mode TEXT NOT NULL, trigger_reason TEXT NOT NULL, decision_kind TEXT, status TEXT NOT NULL, error_code TEXT, tool_names TEXT NOT NULL DEFAULT '[]',
      tainted_private INTEGER NOT NULL DEFAULT 0, rounds INTEGER NOT NULL DEFAULT 0,
      input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER,
      input_bytes INTEGER, created_at INTEGER NOT NULL, started_at INTEGER NOT NULL, finished_at INTEGER, latency_ms INTEGER
    );
    CREATE INDEX personal_agent_runs_owner ON personal_agent_runs(owner_id,created_at);
  `,
};
