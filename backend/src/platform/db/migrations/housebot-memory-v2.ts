import type { Migration } from '../db.js';

// Additive only. A rolled-back binary keeps reading and writing personal_agent_memory exactly as
// before; the new tables are ignored, and progress_json stays NULL on the rows it writes.
export const housebotMemoryV2Migration: Migration = {
  id: 'housebot_memory_v2',
  sql: `
    CREATE TABLE personal_agent_memory_files(
      owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
      path TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('global','playbook','lesson','project','entity')),
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      content_sha256 TEXT NOT NULL,
      tier INTEGER NOT NULL CHECK(tier IN (1,2)),
      confidence REAL NOT NULL DEFAULT 1 CHECK(confidence BETWEEN 0 AND 1),
      evidence_json TEXT NOT NULL DEFAULT '[]',
      source_refs_json TEXT NOT NULL DEFAULT '[]',
      generation TEXT NOT NULL,
      recall_hits INTEGER NOT NULL DEFAULT 0,
      last_used_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY(owner_id,path)
    );
    CREATE TABLE personal_agent_memory_vectors(
      owner_id TEXT NOT NULL, path TEXT NOT NULL, model TEXT NOT NULL, dims INTEGER NOT NULL,
      content_sha256 TEXT NOT NULL, vector BLOB NOT NULL, updated_at INTEGER NOT NULL,
      PRIMARY KEY(owner_id,path,model),
      FOREIGN KEY(owner_id,path) REFERENCES personal_agent_memory_files(owner_id,path) ON DELETE CASCADE ON UPDATE CASCADE
    );
    CREATE TABLE personal_agent_memory_revisions(
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
      path TEXT NOT NULL,
      operation TEXT NOT NULL,
      prev_content TEXT,
      next_content TEXT,
      actor TEXT NOT NULL CHECK(actor IN ('owner','dreaming','system')),
      reason TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX personal_agent_memory_revisions_path ON personal_agent_memory_revisions(owner_id,path,created_at);
    CREATE TRIGGER remove_memory_file_source_uses AFTER DELETE ON personal_agent_memory_files BEGIN
      DELETE FROM housebot_source_uses WHERE owner_id=OLD.owner_id AND target='memory_file' AND target_id=OLD.path;
    END;
    ALTER TABLE personal_agent_tasks ADD COLUMN progress_json TEXT;
  `,
};
