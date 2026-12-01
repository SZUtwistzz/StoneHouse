import type { Migration } from '../db.js';

// Older binaries already mask an unknown ref in every response. Only their *destructive*
// fallback must wait for a reader that can attest an exact withdrawal. The idempotency
// cache deliberately receives the masked response on P0 and is reprojected by P1 on replay.
function protectDreamRetention(name: string, operation: string, table: string, refs: string, when: string, owner = 'OLD.owner_id') {
  return `CREATE TRIGGER housebot_dream_protect_${name} BEFORE ${operation} ON ${table}
    WHEN (${when}) AND EXISTS (
      SELECT 1 FROM json_each(${refs}) r WHERE r.value->>'kind' IN ('memory','dream_source'))
    AND NOT EXISTS (
      SELECT 1 FROM json_each(${refs}) r JOIN housebot_read_generations g
      ON g.owner_id=${owner} AND g.kind='dream-retired' AND g.source_id=json_array(
        r.value->>'ownerId',r.value->>'kind',r.value->>'id',COALESCE(r.value->>'accountId',''),
        COALESCE(r.value->>'parentId',''),COALESCE(r.value->>'generation','')))
    BEGIN SELECT RAISE(IGNORE); END;`;
}

// P0 does know when a native source is deleted or a grant generation changes. Attach that
// already-verified event to the Dream generation it invalidates before the P0 cleanup runs.
function witnessGrantChange(operation: 'INSERT' | 'UPDATE') {
  return `CREATE TRIGGER housebot_dream_grant_${operation} AFTER ${operation} ON housebot_read_generations
    WHEN NEW.kind IN ('account','chat-scope','email','collection','journal','trip','place','track','health','hour') BEGIN
    INSERT OR IGNORE INTO housebot_read_generations
      SELECT NEW.owner_id,'dream-retired',json_array(NEW.owner_id,s.target,s.target_id,'','',
        CASE s.target WHEN 'memory' THEN m.generation ELSE d.generation END),1
      FROM housebot_source_uses s
      LEFT JOIN personal_agent_memory m ON s.target='memory' AND m.owner_id=s.owner_id AND m.id=s.target_id
      LEFT JOIN personal_agent_dream_discoveries d ON s.target='dream_source' AND d.owner_id=s.owner_id AND d.id=s.target_id
      WHERE s.owner_id=NEW.owner_id AND COALESCE(m.generation,d.generation,'')<>''
        AND ((s.kind=NEW.kind AND s.source_id=NEW.source_id)
          OR (NEW.kind='account' AND s.account_id=NEW.source_id)
          OR (NEW.kind='chat-scope' AND (s.parent_id=NEW.source_id OR (s.kind='conversation' AND s.source_id=NEW.source_id))));
    END;`;
}

export const housebotDreamingMigration: Migration = {
  id: 'housebot_dreaming_v1',
  sql: `
    ALTER TABLE ai_proposals ADD COLUMN housebot_owner_cancelled_at INTEGER;
    CREATE INDEX housebot_owner_cancellations ON ai_proposals(owner_id,housebot_owner_cancelled_at) WHERE housebot_owner_cancelled_at IS NOT NULL;
    CREATE TRIGGER housebot_dream_saved_revoked AFTER UPDATE OF status,targets_json ON saved_accounts
    WHEN (OLD.status<>'needs_reauth' AND NEW.status='needs_reauth') OR EXISTS (
      SELECT 1 FROM json_each(OLD.targets_json) previous WHERE NOT EXISTS (
        SELECT 1 FROM json_each(NEW.targets_json) current WHERE current.value->>'id'=previous.value->>'id'))
    BEGIN
      INSERT INTO housebot_read_generations VALUES(OLD.owner_id,'dream-saved',OLD.provider,1)
      ON CONFLICT(owner_id,kind,source_id) DO UPDATE SET generation=generation+1;
    END;
    CREATE TRIGGER housebot_dream_saved_deleted BEFORE DELETE ON saved_accounts BEGIN
      INSERT INTO housebot_read_generations VALUES(OLD.owner_id,'dream-saved',OLD.provider,1)
      ON CONFLICT(owner_id,kind,source_id) DO UPDATE SET generation=generation+1;
    END;
    CREATE TABLE personal_agent_dream_schedule(
      owner_id TEXT PRIMARY KEY REFERENCES owners(id) ON DELETE CASCADE, dream_at TEXT NOT NULL, next_due INTEGER
    );
    CREATE TRIGGER housebot_dream_owner_toggle AFTER UPDATE OF enabled ON personal_agent_owners WHEN NEW.enabled<>OLD.enabled BEGIN
      INSERT INTO personal_agent_dream_schedule VALUES(NEW.owner_id,'',NULL) ON CONFLICT(owner_id) DO UPDATE SET next_due=NULL;
    END;
    CREATE TRIGGER housebot_dream_ai_toggle AFTER UPDATE OF enabled ON ai_assistant_prefs WHEN NEW.enabled<>OLD.enabled BEGIN
      INSERT INTO personal_agent_dream_schedule VALUES(NEW.owner_id,'',NULL) ON CONFLICT(owner_id) DO UPDATE SET next_due=NULL;
    END;
    CREATE TABLE personal_agent_dream_days(
      owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE, local_day TEXT NOT NULL,
      run_id TEXT NOT NULL UNIQUE REFERENCES personal_agent_runs(id) ON DELETE CASCADE,
      lease_until INTEGER NOT NULL, coverage TEXT NOT NULL DEFAULT 'partial', PRIMARY KEY(owner_id,local_day)
    );
    CREATE TABLE personal_agent_dream_sources(
      run_id TEXT NOT NULL REFERENCES personal_agent_runs(id) ON DELETE CASCADE, domain TEXT NOT NULL,
      observed INTEGER NOT NULL, presented INTEGER NOT NULL DEFAULT 0, cited INTEGER NOT NULL DEFAULT 0, unavailable INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(run_id,domain)
    );
    CREATE TABLE personal_agent_dream_feedback(
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, kind TEXT NOT NULL,
      detail TEXT NOT NULL, source_refs TEXT NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE INDEX personal_agent_dream_feedback_owner ON personal_agent_dream_feedback(owner_id,created_at);
    CREATE TABLE personal_agent_memory(
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN ('playbook','knowledge_link','lesson')),
      summary TEXT NOT NULL, confidence REAL NOT NULL CHECK(confidence BETWEEN 0 AND 1),
      evidence TEXT NOT NULL, topic_hash TEXT NOT NULL, evidence_hash TEXT NOT NULL, generation TEXT NOT NULL,
      last_used_at INTEGER, updated_at INTEGER NOT NULL,
      UNIQUE(owner_id,kind,topic_hash), UNIQUE(owner_id,kind,evidence_hash)
    );
    CREATE INDEX personal_agent_memory_owner ON personal_agent_memory(owner_id,updated_at);
    CREATE TABLE personal_agent_memory_keys(
      owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE, fingerprint TEXT NOT NULL,
      memory_id TEXT NOT NULL REFERENCES personal_agent_memory(id) ON DELETE CASCADE, PRIMARY KEY(owner_id,fingerprint)
    );
    CREATE INDEX personal_agent_memory_keys_memory ON personal_agent_memory_keys(memory_id);
    CREATE TABLE personal_agent_dream_discoveries(
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
      logical_key TEXT NOT NULL, evidence TEXT NOT NULL, generation TEXT NOT NULL, outbox_id TEXT,
      UNIQUE(owner_id,logical_key)
    );
    CREATE TABLE personal_agent_forgotten(
      owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE, fingerprint TEXT NOT NULL,
      PRIMARY KEY(owner_id,fingerprint)
    );
    CREATE TRIGGER remove_memory_source_uses AFTER DELETE ON personal_agent_memory BEGIN
      DELETE FROM housebot_source_uses WHERE owner_id=OLD.owner_id AND target='memory' AND target_id=OLD.id;
    END;
    CREATE TRIGGER remove_feedback_source_uses AFTER DELETE ON personal_agent_dream_feedback BEGIN
      DELETE FROM housebot_source_uses WHERE owner_id=OLD.owner_id AND target='dream_feedback' AND target_id=OLD.id;
    END;
    ${witnessGrantChange('INSERT')}
    ${witnessGrantChange('UPDATE')}
    ${protectDreamRetention('revision', 'UPDATE OF body', 'personal_agent_revisions', 'OLD.source_refs',
      "NEW.citations='[]' AND NEW.run_ids='[]'", '(SELECT owner_id FROM personal_agent_tasks WHERE task_id=OLD.task_id)')}
    ${protectDreamRetention('turn', 'UPDATE OF retention_json', 'assistant_conversation_turns', "OLD.retention_json->'refs'",
      "NEW.retention_json->>'retired'=1")}
    ${protectDreamRetention('candidate', 'UPDATE OF payload', 'personal_agent_candidates', 'OLD.source_refs',
      "NEW.status='cancelled' AND NEW.instruction='' AND NEW.evidence='[]'")}
    ${protectDreamRetention('material', 'UPDATE OF retired', 'agent_material_runs', 'OLD.source_refs',
      "NEW.retired=1 AND NEW.error_code='SOURCE_REVOKED'")}
    ${protectDreamRetention('snapshot', 'UPDATE OF retired', 'agent_material_snapshots', 'OLD.source_refs', 'NEW.retired=1')}
    ${protectDreamRetention('assignment', 'UPDATE OF instruction', 'personal_agent_tasks', 'OLD.instruction_source_refs',
      "NEW.instruction='委托来源当前不可用。' AND NEW.source_title IS NULL AND NEW.revision_instruction IS NULL")}
    ${protectDreamRetention('wait', 'UPDATE OF private_wait_reason', 'personal_agent_tasks', 'OLD.wait_source_refs',
      "OLD.private_wait_reason IS NOT NULL AND NEW.private_wait_reason IS NULL AND NEW.wait_source_refs='[]' AND NEW.state=OLD.state AND NEW.next_at IS OLD.next_at")}
    ${protectDreamRetention('preference', 'DELETE', 'personal_agent_preferences', 'OLD.source_refs',
      'EXISTS (SELECT 1 FROM owners WHERE id=OLD.owner_id)')}
  `,
};
