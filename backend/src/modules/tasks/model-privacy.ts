import { createHash } from 'node:crypto';
import type { AppContext } from '../../context.js';
import type { Migration } from '../../platform/db/db.js';
import { canComparePrivateCommunications, protectedInput } from '../personal-agent/pi-guard.js';

export const taskModelPrivacyMigration: Migration = {
  id: 'task_model_text_reviews_v1',
  sql: `CREATE TABLE task_model_text_reviews(
    task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
    digest TEXT NOT NULL, permitted INTEGER NOT NULL CHECK(permitted IN (0,1))
  );`,
};

type TaskText = { title: string; notes: string; source: string | null; source_key: string | null };
const digest = (task: TaskText) =>
  createHash('sha256')
    .update(JSON.stringify([task.title, task.notes, task.source, task.source_key]))
    .digest('hex');

// Persist only a decision tied to these exact fields. An undo, direct SQL update or older task
// cannot inherit a cleared record's permission when the worker has no private chat volume.
export function reviewTaskText(ctx: AppContext, ownerId: string, id: string, modelGenerated = false): void {
  const row = ctx.db.get<TaskText>('SELECT title,notes,source,source_key FROM tasks WHERE owner_id=? AND id=?', [
    ownerId,
    id,
  ]);
  if (!row) return;
  const permitted =
    (modelGenerated || !row.source || ctx.db.chatStorageReady) &&
    !protectedInput(ctx, ownerId, row.title) &&
    !protectedInput(ctx, ownerId, row.notes);
  ctx.db.run(
    `INSERT INTO task_model_text_reviews(task_id,digest,permitted) VALUES(?,?,?)
    ON CONFLICT(task_id) DO UPDATE SET digest=excluded.digest,permitted=excluded.permitted`,
    [id, digest(row), permitted],
  );
}

export function taskModelAccess(ctx: AppContext, ownerId: string, id: string): 'public' | 'private' | 'absent' {
  const row = ctx.db.get<
    TaskText & {
      source_type: string | null;
      private_input: number | null;
      digest: string | null;
      permitted: number | null;
    }
  >(
    `SELECT t.title,t.notes,t.source,t.source_key,t.source->>'type' AS source_type,
      a.private_input,r.digest,r.permitted FROM tasks t LEFT JOIN personal_agent_tasks a ON a.task_id=t.id
      LEFT JOIN task_model_text_reviews r ON r.task_id=t.id WHERE t.owner_id=? AND t.id=?`,
    [ownerId, id],
  );
  if (!row) return 'absent';
  if (row.private_input || ((row.source !== null || row.source_key !== null) && row.source_type !== 'assignment'))
    return 'private';
  if (canComparePrivateCommunications(ctx, ownerId)) {
    return protectedInput(ctx, ownerId, row.title) || protectedInput(ctx, ownerId, row.notes) ? 'private' : 'public';
  }
  return row.permitted === 1 && row.digest === digest(row) ? 'public' : 'private';
}
