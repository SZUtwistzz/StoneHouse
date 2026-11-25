import type { Db } from '../../platform/db/db.js';
import { AuthSourceError, TransientSourceError, type ConnectionHandle, type LmsAdapter, type LmsAssignment, type LmsCourse } from '../types.js';

export interface MockLmsConfig {
  courses?: LmsCourse[];
  /** externalCourseIds whose fetch fails (partial sync demo: 「机器学习」未更新) */
  failScopes?: string[];
  /** How a failing scope fails: per-course permission expired (auth) or source unavailable. */
  failMode?: "auth" | "unavailable";
  /** Simulates expired 统一认证 session. */
  authExpired?: boolean;
}

/**
 * Stand-in for 畅课 (TronClass at lms.szu.edu.cn) until real student access is verified.
 * Remote state lives in `mock_lms_assignments`, so "the teacher moved the deadline" is a
 * change on the *source* side that only reaches Stone House through a normal sync —
 * exactly the path a real adapter will take.
 */
export class MockLmsAdapter implements LmsAdapter {
  readonly kind = 'lms' as const;
  constructor(private readonly db: Db) {}

  private cfg(conn: ConnectionHandle): MockLmsConfig {
    return conn.config as MockLmsConfig;
  }

  async verify(conn: ConnectionHandle) {
    return this.cfg(conn).authExpired ? { ok: false, errorCode: 'AUTH_EXPIRED' as const } : { ok: true, canRead: true, canSendAsSelf: false };
  }

  async listCourses(conn: ConnectionHandle): Promise<LmsCourse[]> {
    if (this.cfg(conn).authExpired) throw new AuthSourceError('mock: session expired');
    return this.cfg(conn).courses ?? [];
  }

  async listAssignments(conn: ConnectionHandle, externalCourseId: string): Promise<LmsAssignment[]> {
    if (this.cfg(conn).authExpired) throw new AuthSourceError('mock: session expired');
    if (this.cfg(conn).failScopes?.includes(externalCourseId)) {
      if (this.cfg(conn).failMode === "auth") throw new AuthSourceError(`mock: course ${externalCourseId} needs re-authorisation`);
      throw new TransientSourceError(`mock: course ${externalCourseId} unavailable`, 'SOURCE_UNAVAILABLE');
    }
    return this.db
      .all<{
        external_id: string;
        external_course_id: string;
        course_name: string;
        title: string;
        description: string;
        deadline_at: number | null;
        deadline_precision: LmsAssignment['deadlinePrecision'];
        platform_status: LmsAssignment['platformStatus'];
        attachments: string;
        source_url: string;
      }>('SELECT * FROM mock_lms_assignments WHERE connection_id = ? AND external_course_id = ? ORDER BY external_id', [
        conn.id,
        externalCourseId,
      ])
      .map((r) => ({
        externalId: r.external_id,
        externalCourseId: r.external_course_id,
        courseName: r.course_name,
        title: r.title,
        description: r.description,
        deadlineAt: r.deadline_at,
        deadlinePrecision: r.deadline_precision,
        platformStatus: r.platform_status,
        attachments: JSON.parse(r.attachments) as LmsAssignment['attachments'],
        sourceUrl: r.source_url,
      }));
  }
}
