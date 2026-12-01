import { z } from 'zod';
import type { Migration } from '../../platform/db/db.js';

import { allowedLabel, allowedMaterialName, catalogLimit, fileByteLimit } from './materials-policy.js';

export const FILE_BYTES = fileByteLimit;
export const TOTAL_INPUT_BYTES = 12 * 1024 * 1024;
export const OUTPUT_BYTES = 2 * 1024 * 1024;
export const CATALOG_LIMIT = catalogLimit;
export const MaterialId = z.string().min(1).max(100);
export const Hash = z.string().regex(/^[0-9a-f]{64}$/);
export const Label = z.string().trim().min(1).max(100).refine(allowedLabel, '名称含受保护信息或路径字符');
export const MaterialName = z
  .string()
  .min(1)
  .max(100)
  .refine(allowedMaterialName, 'name 必须含允许的后缀，例如 清单.csv、报告.md 或 总结.pdf')
  .describe('文件名含扩展名，例如 清单.csv');
export const GrantInput = z.object({ label: Label, kind: z.enum(['project', 'course']) }).strict();
export const Grant = GrantInput.extend({
  id: MaterialId,
  revoked: z.boolean(),
  createdAt: z.string(),
  lastSeenAt: z.string().nullable(),
});
export const Entry = z
  .object({ key: Hash, name: MaterialName, size: z.number().int().min(0).max(FILE_BYTES), sha256: Hash })
  .strict();
export type Entry = z.infer<typeof Entry>;
export const Inventory = z
  .object({ revision: z.number().int().min(0), files: z.array(Entry).max(CATALOG_LIMIT) })
  .strict()
  .refine((data) => new Set(data.files.map((f) => f.key)).size === data.files.length, '文件标识重复');
export const ScriptSpec = z
  .object({
    name: MaterialName,
    script: z.string().min(1).max(48_000),
    inputIds: z.array(MaterialId).max(16),
    params: z.record(z.string().max(200), z.json()),
  })
  .strict();
export type ScriptSpec = z.infer<typeof ScriptSpec>;
// Pi's tool validator accepts ordinary JSON object properties. The execution boundary
// still parses the recursive JSON values against ScriptSpec before storing or running them.
export const ScriptToolSpec = ScriptSpec.extend({
  name: z.string().min(1).max(100).regex(/\.[A-Za-z0-9]{1,10}$/).refine(allowedMaterialName).describe('文件名及后缀，例如 清单.csv'),
  params: z.record(z.string().max(200),z.unknown()),
});
export const scriptArgumentsHint = '请使用 name（如 清单.csv）、script、inputIds、params。name 须含支持的后缀。';

export const Artifact = z.object({
  id: MaterialId,
  name: MaterialName,
  size: z.number().int(),
  sha256: Hash,
  downloadHref: z.string(),
});
export const RunInput = z.object({
  id: MaterialId,
  name: MaterialName,
  sha256: Hash,
  size: z.number().int(),
  taskId: MaterialId,
  downloadHref: z.string(),
});
export const MaterialRun = z.object({
  id: MaterialId,
  taskId: MaterialId,
  name: MaterialName,
  status: z.enum(['succeeded', 'failed']),
  engine: z.string(),
  script: z.string(),
  params: z.record(z.string(), z.unknown()),
  inputs: z.array(RunInput),
  artifact: Artifact.nullable(),
  createdAt: z.string(),
  rerunOf: MaterialId.nullable(),
  errorCode: z.string().nullable(),
});
export type MaterialRun = z.infer<typeof MaterialRun>;

export const materialsMigration: Migration = {
  id: 'personal_agent_materials_v1',
  sql: `
    CREATE TABLE agent_file_grants(
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE, label TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('project','course')), token_hash TEXT NOT NULL UNIQUE, creation_key TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, seen_at INTEGER, revoked_at INTEGER, UNIQUE(owner_id,creation_key)
    );
    CREATE TABLE agent_material_files(
      id TEXT PRIMARY KEY, grant_id TEXT NOT NULL REFERENCES agent_file_grants(id) ON DELETE CASCADE,
      file_key TEXT NOT NULL, name TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL,
      present INTEGER NOT NULL, changed_at INTEGER NOT NULL, UNIQUE(grant_id,file_key)
    );
    -- Retention is independent of the original task and of subsequent device revocation.
    CREATE TABLE agent_material_snapshots(
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE, task_id TEXT NOT NULL,
      file_id TEXT NOT NULL REFERENCES agent_material_files(id), name TEXT NOT NULL, size INTEGER NOT NULL,
      sha256 TEXT NOT NULL, bytes BLOB NOT NULL, created_at INTEGER NOT NULL, UNIQUE(file_id,sha256)
    );
    CREATE INDEX agent_material_snapshot_owner ON agent_material_snapshots(owner_id,created_at);
    CREATE TABLE agent_file_requests(
      id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES personal_agent_tasks(task_id) ON DELETE CASCADE,
      file_id TEXT NOT NULL REFERENCES agent_material_files(id) ON DELETE CASCADE, sha256 TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('requested','ready','unavailable')), snapshot_id TEXT REFERENCES agent_material_snapshots(id),
      created_at INTEGER NOT NULL, UNIQUE(task_id,file_id,sha256)
    );
    CREATE INDEX agent_file_requested ON agent_file_requests(file_id,state);
    CREATE TABLE agent_material_runs(
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE, task_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
      name TEXT NOT NULL, script TEXT NOT NULL, params TEXT NOT NULL, inputs TEXT NOT NULL, engine TEXT NOT NULL, rerun_of TEXT,
      artifact_id TEXT UNIQUE, output_sha256 TEXT, output_size INTEGER, output_bytes BLOB, error_code TEXT, created_at INTEGER NOT NULL,
      UNIQUE(owner_id,task_id,fingerprint)
    );
    CREATE TABLE agent_run_inputs(run_id TEXT NOT NULL REFERENCES agent_material_runs(id) ON DELETE CASCADE, input_id TEXT NOT NULL, PRIMARY KEY(run_id,input_id));
    CREATE INDEX agent_material_consumers ON agent_run_inputs(input_id,run_id);
    CREATE INDEX agent_material_run_owner ON agent_material_runs(owner_id,created_at);
  `,
};

// Historical snapshots were not screened against the real communications store at
// ingestion. They remain downloadable and can be used by the local script engine.
export const materialsPrivacyMigration: Migration = {
  id: 'personal_agent_material_privacy_v1',
  sql: 'ALTER TABLE agent_material_snapshots ADD COLUMN preview_allowed INTEGER NOT NULL DEFAULT 0 CHECK(preview_allowed IN (0,1))',
};

// Only literal names cleared for this owner are stored here. Old records start without
// approval. A renamed file cannot inherit its former name's decision.
export const materialsMetadataMigration: Migration = {
  id: 'personal_agent_material_metadata_v1',
  sql: `CREATE TABLE agent_material_model_names(
    owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
    name TEXT NOT NULL COLLATE BINARY, PRIMARY KEY(owner_id,name)
  ) WITHOUT ROWID`,
};
