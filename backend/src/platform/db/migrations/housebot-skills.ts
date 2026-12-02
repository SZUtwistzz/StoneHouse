import type { Migration } from '../db.js';

export const housebotSkillsMigration: Migration = {
  id: 'housebot_personal_skills_v1',
  sql: `
    CREATE TABLE personal_agent_skills(
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
      slug TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL, script TEXT NOT NULL,
      params_schema TEXT NOT NULL, engine TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>=1),
      source_run_id TEXT NOT NULL REFERENCES agent_material_runs(id) ON DELETE CASCADE, output_name TEXT NOT NULL,
      verified_input_sha256 TEXT NOT NULL, verified_output_sha256 TEXT NOT NULL, source_refs TEXT NOT NULL,
      usage_count INTEGER NOT NULL DEFAULT 0 CHECK(usage_count>=0), last_used_at INTEGER,
      disabled INTEGER NOT NULL DEFAULT 0 CHECK(disabled IN(0,1)), created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      UNIQUE(owner_id,slug)
    );
    -- Preserve the optimistic lock across deletion and recreation without retaining removed names or scripts.
    CREATE TABLE personal_agent_skill_versions(
      owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE, slug_hash TEXT NOT NULL,
      version INTEGER NOT NULL, PRIMARY KEY(owner_id,slug_hash)
    ) WITHOUT ROWID;
    -- A retried chat has a new audit, but the same logical calculation and material receipt.
    ALTER TABLE personal_agent_runs ADD COLUMN skill_scope TEXT;
    CREATE INDEX personal_agent_chat_skill_scope ON personal_agent_runs(owner_id,skill_scope)
      WHERE mode='chat' AND status='running';
    ALTER TABLE agent_material_runs ADD COLUMN skill_id TEXT;
    ALTER TABLE agent_material_runs ADD COLUMN skill_version INTEGER;
    CREATE TRIGGER housebot_skill_remove_refs AFTER DELETE ON personal_agent_skills BEGIN
      DELETE FROM housebot_source_uses WHERE owner_id=OLD.owner_id AND target='skill' AND target_id=OLD.id;
    END;
    CREATE TRIGGER housebot_skill_preview_remove_refs AFTER DELETE ON ai_proposals WHEN OLD.tool_name='promote_to_skill' BEGIN
      DELETE FROM housebot_source_uses WHERE owner_id=OLD.owner_id AND target='skill_preview' AND target_id=OLD.id;
    END;
  `,
};
