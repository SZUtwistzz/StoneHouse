import type { AppContext } from '../../context.js';
import { AuthSourceError, type LmsCourse } from '../../connectors/types.js';
import { newId } from '../../platform/ids.js';
import { connectionHandle, getConnectionRow, updateConnectionState, type ConnectionRow } from '../connections/repo.js';
import { upsertFromSource } from './assignments.js';
import { nameKey } from './courses.js';

export interface SyncSummary {
  syncRunId: string;
  status: 'ok' | 'partial' | 'failed';
  scopesTotal: number;
  scopesOk: number;
  changes: number;
  deadlineChanges: number;
  errorCode: string | null;
}

/** Links an LMS course to a timetable course by normalised name (kept once established). */
export function resolveCourseLink(ctx: AppContext, conn: ConnectionRow, c: LmsCourse): string | null {
  const link = ctx.db.get<{ course_id: string | null }>(
    'SELECT course_id FROM course_links WHERE connection_id = ? AND external_course_id = ?',
    [conn.id, c.externalCourseId],
  );
  if (link?.course_id) return link.course_id;
  const match = ctx.db.get<{ id: string }>('SELECT id FROM courses WHERE owner_id = ? AND name_key = ? LIMIT 1', [conn.owner_id, nameKey(c.name)]);
  ctx.db.run(
    `INSERT INTO course_links (connection_id, external_course_id, owner_id, course_id, external_name) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(connection_id, external_course_id) DO UPDATE SET course_id = excluded.course_id, external_name = excluded.external_name`,
    [conn.id, c.externalCourseId, conn.owner_id, match?.id ?? null, c.name],
  );
  return match?.id ?? null;
}

/**
 * Pulls every visible course's assignments from an LMS connection.
 *
 * - Each course is its own scope: one failing course keeps its cached assignments, is marked
 *   `failed`, and the rest still update (「5/6 门课已同步 · 机器学习未更新」).
 * - Auth failures flip the connection to `needs_reauth` but keep all cached data readable.
 * - Only source columns change; personal reminders and 已处理 are never touched.
 */
export async function syncLmsConnection(ctx: AppContext, ownerId: string, connectionId: string, trigger: string): Promise<SyncSummary> {
  const conn = getConnectionRow(ctx, ownerId, connectionId);
  const adapter = ctx.adapters.lms(conn.adapter);
  const handle = connectionHandle(ctx, conn);
  const runId = newId('sync');
  const startedAt = ctx.clock.now();
  const realStart = Date.now();
  ctx.db.run(
    `INSERT INTO sync_runs (id, owner_id, connection_id, trigger, status, started_at) VALUES (?, ?, ?, ?, 'running', ?)`,
    [runId, ownerId, conn.id, trigger, startedAt],
  );
  const log = ctx.log.child({ syncRunId: runId, connectionId: conn.id, provider: conn.provider });

  const finish = (s: Omit<SyncSummary, 'syncRunId'>): SyncSummary => {
    ctx.db.tx(() => {
      ctx.db.run(
        `UPDATE sync_runs SET status = ?, finished_at = ?, scopes_total = ?, scopes_ok = ?, changes = ?, error_code = ? WHERE id = ?`,
        [s.status, ctx.clock.now(), s.scopesTotal, s.scopesOk, s.changes, s.errorCode, runId],
      );
      ctx.events.record(ownerId, 'sync.completed', 'connection', conn.id, { syncRunId: runId, ...s });
    });
    log.info({ ...s, durationMs: Date.now() - realStart }, 'lms sync finished');
    return { syncRunId: runId, ...s };
  };

  let courses: LmsCourse[];
  try {
    courses = await adapter.listCourses(handle);
  } catch (err) {
    const auth = err instanceof AuthSourceError;
    const errorCode = auth ? err.code : 'SOURCE_UNAVAILABLE';
    const total = ctx.db.tx(() => {
      const scopes = ctx.db.run(
        "UPDATE sync_scopes SET status = 'failed', last_attempt_at = ?, last_error_code = ? WHERE connection_id = ?",
        [ctx.clock.now(), errorCode, conn.id],
      ).changes;
      updateConnectionState(
        ctx,
        conn,
        { status: auth ? 'needs_reauth' : conn.status, last_error_code: errorCode, read_scope: `读取课程与作业（0/${scopes} 门课已同步）` },
        'sync_failed',
      );
      return scopes;
    });
    return finish({ status: 'failed', scopesTotal: total, scopesOk: 0, changes: 0, deadlineChanges: 0, errorCode });
  }

  let scopesOk = 0;
  let changes = 0;
  let deadlineChanges = 0;
  let authFailed: AuthSourceError | null = null;

  for (const course of courses) {
    const attemptAt = ctx.clock.now();
    try {
      const items = await adapter.listAssignments(handle, course.externalCourseId);
      ctx.db.tx(() => {
        const courseId = resolveCourseLink(ctx, conn, course);
        for (const item of items) {
          const r = upsertFromSource(ctx, ownerId, conn.id, item, courseId, runId);
          if (r.change !== 'unchanged') changes++;
          if (r.deadlineChanged) deadlineChanges++;
        }
        ctx.db.run(
          `INSERT INTO sync_scopes (connection_id, scope_key, owner_id, scope_label, status, last_success_at, last_attempt_at, last_error_code)
           VALUES (?, ?, ?, ?, 'ok', ?, ?, NULL)
           ON CONFLICT(connection_id, scope_key) DO UPDATE SET scope_label = excluded.scope_label, status = 'ok',
             last_success_at = excluded.last_success_at, last_attempt_at = excluded.last_attempt_at, last_error_code = NULL`,
          [conn.id, course.externalCourseId, ownerId, course.name, attemptAt, attemptAt],
        );
      });
      scopesOk++;
    } catch (err) {
      if (err instanceof AuthSourceError) authFailed = err;
      const code = err instanceof AuthSourceError ? err.code : ((err as { code?: string }).code ?? 'SOURCE_UNAVAILABLE');
      log.warn({ scope: course.externalCourseId, code }, 'lms scope failed; keeping cache');
      ctx.db.run(
        `INSERT INTO sync_scopes (connection_id, scope_key, owner_id, scope_label, status, last_attempt_at, last_error_code)
         VALUES (?, ?, ?, ?, 'failed', ?, ?)
         ON CONFLICT(connection_id, scope_key) DO UPDATE SET scope_label = excluded.scope_label, status = 'failed',
           last_attempt_at = excluded.last_attempt_at, last_error_code = excluded.last_error_code`,
        [conn.id, course.externalCourseId, ownerId, course.name, attemptAt, code],
      );
    }
  }

  const total = courses.length;
  const status: SyncSummary['status'] = scopesOk === total ? 'ok' : scopesOk === 0 ? 'failed' : 'partial';
  const fresh = getConnectionRow(ctx, ownerId, conn.id);
  ctx.db.tx(() =>
    updateConnectionState(
      ctx,
      fresh,
      {
        status: authFailed ? 'needs_reauth' : 'ok',
        last_success_at: scopesOk > 0 ? ctx.clock.now() : fresh.last_success_at,
        last_error_code: status === 'ok' ? null : (authFailed?.code ?? 'PARTIAL_SYNC'),
        read_scope: `读取课程与作业（${scopesOk}/${total} 门课已同步）`,
      },
      'sync_finished',
    ),
  );
  return finish({ status, scopesTotal: total, scopesOk, changes, deadlineChanges, errorCode: status === 'ok' ? null : (authFailed?.code ?? 'PARTIAL_SYNC') });
}
