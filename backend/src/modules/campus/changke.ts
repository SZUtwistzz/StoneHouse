import { createHmac } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { CampusCredentials, type CampusFailureReason, type CampusSnapshot, type CampusWarning } from '../../connectors/changke/browser.js';
import type { AppContext } from '../../context.js';
import { AppError, Errors } from '../../platform/errors.js';
import { errorResponses } from '../../platform/http.js';
import { newId } from '../../platform/ids.js';
import { toBjIsoOrNull } from '../../platform/time.js';
import { getConnectionRow, updateConnectionState, type ConnectionRow } from '../connections/repo.js';
import { upsertFromSource } from './assignments.js';
import { resolveCourseLink } from './sync.js';

export const SZU_ADAPTER = 'szu-changke';
const JOB = 'szu.sync';
const JOB_KEY = 'szu-private-browser';
const RESET_JOB = 'szu.reset';
const VERIFY_JOB = 'szu.verification';
const RETRY_COOLDOWN_MS = 10 * 60_000;
const resetting = new WeakMap<AppContext, Promise<void>>();
const statusSchema = z.enum(['unconfigured', 'pending', 'ok', 'needs_verification', 'credentials_rejected', 'unavailable']);
type CampusStatus = z.infer<typeof statusSchema>;
const stateSchema = z.object({
  enabled: z.boolean(), connected: z.boolean(), status: statusSchema,
  lastSuccessAt: z.string().nullable(), nextReadAt: z.string().nullable().describe('最早允许下一次读取的北京时间；暂停时为空'),
  intervalMinutes: z.number().int().nullable(),
  lastErrorCode: z.string().nullable().describe('最近一次非敏感同步错误码；正常时为空'),
  lastNote: z.string().nullable().describe('最近一次同步状态说明或诊断提示'),
  retryAvailableAt: z.string().nullable().describe('失败状态下最早允许手动重试的北京时间；不可重试时为空'),
});

const FAILURE_DIAGNOSTICS: Record<CampusFailureReason, { code: string; note: string }> = {
  busy: { code: 'SZU_BUSY', note: '畅课浏览器正在执行上一次任务，请稍后重试' },
  browser_unavailable: { code: 'SZU_BROWSER_UNAVAILABLE', note: '专用畅课浏览器暂时不可用，请稍后重试' },
  socket_unavailable: { code: 'SZU_SOCKET_UNAVAILABLE', note: '工作台暂时无法连接畅课采集服务，请稍后重试' },
  invalid_state: { code: 'SZU_INVALID_STATE', note: '畅课会话状态异常，可重试或断开后重新连接' },
  page_timeout: { code: 'SZU_PAGE_TIMEOUT', note: '打开深大畅课页面超时，请稍后重试' },
  timezone_failed: { code: 'SZU_TIMEZONE_FAILED', note: '畅课浏览器未能切换至北京时间，请稍后重试' },
  filter_failed: { code: 'SZU_FILTER_FAILED', note: '未能完成本学期课程筛选，请稍后重试' },
  roster_failed: { code: 'SZU_ROSTER_FAILED', note: '暂时无法读取本学期课程名单，请稍后重试' },
  parking_failed: { code: 'SZU_PARKING_FAILED', note: '读取后清理浏览器标签页未完成，请稍后重试' },
  invalid_snapshot: { code: 'SZU_INVALID_SNAPSHOT', note: '读取到的畅课数据未通过格式核验，请稍后重试' },
  scrape_failed: { code: 'SZU_UNAVAILABLE', note: '暂时无法完整同步，可查看上次缓存' },
};

function okNote(warnings?: CampusWarning[]) {
  if (!warnings?.length) return '已同步本人课程和作业';
  if (warnings.includes('home_todos_unavailable')) return '已按各课作业列表同步（首页待办暂未读取，个人延期状态将在下次同步补核）';
  if (warnings.includes('home_todos_partial')) return '已按各课作业列表同步（部分首页待办卡片已跳过）';
  return '已同步本人课程和作业（首页存在非作业类待办已忽略）';
}
const courseSchema = z.object({
  externalCourseId: z.string(), name: z.string(), courseId: z.string().nullable(),
  sourceUrl: z.string().nullable(), status: z.enum(['ok', 'failed']), lastSuccessAt: z.string().nullable()
});

export const changkeMigration = {
  id: 'szu_private_browser', sql: `
  CREATE TABLE szu_profile (
    singleton INTEGER PRIMARY KEY CHECK (singleton=1), owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
    connection_id TEXT NOT NULL REFERENCES connections(id), generation INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL, reset_pending INTEGER NOT NULL DEFAULT 0, reset_before_login INTEGER NOT NULL DEFAULT 0, failures INTEGER NOT NULL DEFAULT 0,
    last_attempt_at INTEGER NOT NULL DEFAULT 0, next_read_at INTEGER NOT NULL DEFAULT 0
  );
  ALTER TABLE course_links ADD COLUMN source_url TEXT;
  ALTER TABLE assignments ADD COLUMN source_listed INTEGER NOT NULL DEFAULT 1;
` };
interface Profile {
  connection_id: string; owner_id: string; generation: number; status: CampusStatus;
  reset_pending: number; reset_before_login: number; failures: number; last_attempt_at: number; next_read_at: number;
}

function profile(ctx: AppContext) {
  return ctx.db.get<Profile>('SELECT * FROM szu_profile WHERE singleton=1');
}
function primaryOwner(ctx: AppContext, ownerId: string) {
  const owner = ctx.db.get<{ id: string }>('SELECT id FROM owners ORDER BY created_at, rowid LIMIT 1');
  const p = profile(ctx);
  if (owner?.id !== ownerId || (p && p.owner_id !== ownerId)) throw new AppError(403, 'SZU_OWNER_ONLY', '此浏览器仅供工作台所有者使用');
}
function enabled(ctx: AppContext, ownerId: string) {
  if (!ctx.changke) throw new AppError(409, 'SZU_DISABLED', '当前环境未启用深大畅课连接');
  primaryOwner(ctx, ownerId);
  return ctx.changke;
}
function retryAtMs(ctx: AppContext, p: Profile) {
  return Math.max(ctx.changke!.notBefore ?? 0, p.last_attempt_at ? p.last_attempt_at + RETRY_COOLDOWN_MS : 0);
}
function state(ctx: AppContext, ownerId: string) {
  if (ctx.changke) primaryOwner(ctx, ownerId);
  const p = profile(ctx);
  const row = p?.owner_id === ownerId ? getConnectionRow(ctx, ownerId, p.connection_id) : null;
  const connected = !!row?.credentials_enc;
  const nextRead = ctx.changke && connected && p && p.status !== 'credentials_rejected' && p.status !== 'unconfigured'
    ? Math.max(row.created_at, dueAt(ctx, p)) : null;
  const retryAt = ctx.changke && connected && p && !p.reset_pending && p.status === 'unavailable'
    ? Math.max(row.created_at, retryAtMs(ctx, p)) : null;
  return {
    enabled: !!ctx.changke, connected, status: row && p ? p.status : 'unconfigured' as const,
    nextReadAt: toBjIsoOrNull(nextRead === null ? null : Math.ceil(nextRead / 1000) * 1000),
    lastSuccessAt: toBjIsoOrNull(row?.last_success_at ?? null), intervalMinutes: ctx.changke?.intervalMinutes ?? null,
    lastErrorCode: row?.last_error_code ?? null,
    lastNote: row?.note ?? null,
    retryAvailableAt: toBjIsoOrNull(retryAt === null ? null : Math.ceil(retryAt / 1000) * 1000),
  };
}
function dueAt(ctx: AppContext, p: Profile) {
  return Math.max(p.next_read_at, ctx.changke!.notBefore ?? 0, p.last_attempt_at ? p.last_attempt_at + ctx.changke!.intervalMinutes * 60_000 : 0);
}
function cancelSync(ctx: AppContext) {
  ctx.db.run('DELETE FROM jobs WHERE dedupe_key IN (?,?)', [JOB_KEY, VERIFY_JOB]);
}
export function queueChangke(ctx: AppContext, ownerId: string, connectionId: string) {
  enabled(ctx, ownerId);
  const p = profile(ctx);
  if (!p || p.connection_id !== connectionId || p.reset_pending || p.status === 'unconfigured') {
    throw Errors.conflict('SZU_NOT_CONNECTED', '请先在校园来源连接本人畅课账号');
  }
  if (p.status === 'credentials_rejected') throw Errors.conflict('SZU_PASSWORD_REJECTED', '学校拒绝了凭据，请更新校园密码');
  return ctx.jobs.enqueue(JOB, { generation: p.generation }, {
    ownerId, dedupeKey: JOB_KEY, serialKey: JOB_KEY, runAt: dueAt(ctx, p), maxAttempts: 1,
  });
}

function connect(ctx: AppContext, ownerId: string, input: CampusCredentials) {
  enabled(ctx, ownerId);
  return ctx.db.tx(() => {
    const p = profile(ctx);
    if (p?.reset_pending) throw Errors.conflict('SZU_RESET_REQUIRED', '浏览器尚未清理，请再点一次断开连接');
    const previous = p ? getConnectionRow(ctx, ownerId, p.connection_id) : null;
    if (previous?.credentials_enc) {
      const saved = CampusCredentials.parse(JSON.parse(ctx.secrets.open(previous.credentials_enc)));
      if (saved.account !== input.account) throw Errors.conflict('SZU_ACCOUNT_BOUND', '更换校园账号前请先断开当前连接');
      if (saved.password === input.password) return state(ctx, ownerId);
    }
    const accountKey = createHmac('sha256', ctx.config.credentialsKey!).update('szu-account\0').update(ownerId).update('\0').update(input.account).digest('base64url');
    const old = ctx.db.get<ConnectionRow>('SELECT * FROM connections WHERE owner_id=? AND adapter=? AND external_account_id=?', [ownerId, SZU_ADAPTER, accountKey]);
    const id = old?.id ?? newId('conn');
    const now = Date.now();
    const sealed = ctx.secrets.seal(JSON.stringify(input));
    ctx.db.run(`INSERT INTO connections (id,owner_id,provider,category,display_name,external_account_id,adapter,status,can_read,can_send_as_self,read_scope,credentials_enc,created_at,updated_at)
      VALUES (?,?,'changke','campus','深圳大学畅课',?,?,'unverified',0,0,'等待同步课程和作业',?,?,?)
      ON CONFLICT(id) DO UPDATE SET credentials_enc=excluded.credentials_enc,status='unverified',last_error_code=NULL,version=version+1,updated_at=excluded.updated_at`,
      [id, ownerId, accountKey, SZU_ADAPTER, sealed, now, now]);
    ctx.db.run(`INSERT INTO szu_profile (singleton,owner_id,connection_id,status,reset_before_login) VALUES (1,?,?,'pending',?)
      ON CONFLICT(singleton) DO UPDATE SET connection_id=excluded.connection_id,status='pending',reset_before_login=excluded.reset_before_login,failures=0,generation=generation+1`,
      [ownerId, id, !!previous?.credentials_enc || !!p?.reset_before_login]);
    cancelSync(ctx);
    queueChangke(ctx, ownerId, id);
    ctx.events.record(ownerId, 'connection.updated', 'connection', id, { reason: 'szu_connected' });
    return state(ctx, ownerId);
  });
}

// Mark missing activities outside this complete snapshot as archived. Personal flags, deadlines and deep links survive.
function applySnapshot(ctx: AppContext, row: ConnectionRow, snapshot: Extract<CampusSnapshot, { status: 'ok' }>, runId: string) {
  const now = ctx.clock.now();
  let scopesOk = 0, changes = 0;
  const courseIds = JSON.stringify(snapshot.courses.map(c => c.externalCourseId));
  ctx.db.run('DELETE FROM sync_scopes WHERE connection_id=? AND scope_key NOT IN (SELECT value FROM json_each(?))', [row.id, courseIds]);
  ctx.db.run('UPDATE assignments SET source_listed=0 WHERE connection_id=? AND external_course_id NOT IN (SELECT value FROM json_each(?))', [row.id, courseIds]);
  for (const course of snapshot.courses) {
    const courseId = resolveCourseLink(ctx, row, course);
    if (course.sourceUrl) ctx.db.run('UPDATE course_links SET source_url=? WHERE connection_id=? AND external_course_id=?', [course.sourceUrl, row.id, course.externalCourseId]);
    const ok = course.assignments !== null;
    if (course.assignments) {
      scopesOk++;
      const ids = JSON.stringify(course.assignments.map(a => a.externalId));
      ctx.db.run(`UPDATE assignments SET source_listed=(external_id IN (SELECT value FROM json_each(?)))
        WHERE connection_id=? AND external_course_id=?`, [ids, row.id, course.externalCourseId]);
      for (const item of course.assignments) {
        const outcome = upsertFromSource(ctx, row.owner_id, row.id, { ...item, courseName: course.name }, courseId, runId);
        if (outcome.change !== 'unchanged') changes++;
      }
    }
    ctx.db.run(`INSERT INTO sync_scopes (connection_id,scope_key,owner_id,scope_label,status,last_attempt_at,last_success_at,last_error_code)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(connection_id,scope_key) DO UPDATE SET scope_label=excluded.scope_label,status=excluded.status,
      last_attempt_at=excluded.last_attempt_at,last_success_at=coalesce(excluded.last_success_at,sync_scopes.last_success_at),last_error_code=excluded.last_error_code`,
      [row.id, course.externalCourseId, row.owner_id, course.name, ok ? 'ok' : 'failed', now, ok ? now : null, ok ? null : 'SOURCE_UNAVAILABLE']);
  }
  return { scopesOk, scopesTotal: snapshot.courses.length, changes };
}

async function sync(ctx: AppContext, owner: string, generation: number) {
  const conf = ctx.changke;
  if (!conf) return;
  const p = profile(ctx);
  if (!p || p.owner_id !== owner || p.generation !== generation || p.reset_pending || p.status === 'credentials_rejected' || p.status === 'unconfigured') return;
  const row = getConnectionRow(ctx, owner, p.connection_id);
  if (!row.credentials_enc) return;
  const startedAt = Date.now();
  const due = dueAt(ctx, p);
  if (due > startedAt) return { rescheduleAt: due };
  const interval = conf.intervalMinutes * 60_000;
  // Reserve the entire interval before crossing the process boundary, including ambiguous timeouts and restart recovery.
  const reserved = ctx.db.run(`UPDATE szu_profile SET last_attempt_at=?,next_read_at=? WHERE singleton=1 AND generation=?
    AND reset_pending=0 AND last_attempt_at=? AND next_read_at=?`, [startedAt, startedAt + interval, generation, p.last_attempt_at, p.next_read_at]);
  if (!reserved.changes) return;
  let result: CampusSnapshot;
  try {
    if (p.reset_before_login) {
      await conf.browser.reset();
      const cleared = ctx.db.run('UPDATE szu_profile SET reset_before_login=0 WHERE singleton=1 AND generation=?', [generation]);
      if (!cleared.changes) return;
    }
    const credentials = CampusCredentials.parse(JSON.parse(ctx.secrets.open(row.credentials_enc)));
    result = await conf.browser.sync(credentials, p.status !== 'needs_verification');
  } catch { result = { status: 'unavailable', reason: 'socket_unavailable' }; }
  const snapshot = result;
  return ctx.db.tx(() => {
    if (profile(ctx)?.generation !== generation) return;
    const runId = newId('sync');
    const now = Date.now();
    const summary = snapshot.status === 'ok' ? applySnapshot(ctx, row, snapshot, runId) : null;
    const complete = summary !== null && summary.scopesTotal === summary.scopesOk;
    const partial = !complete && (summary?.scopesOk ?? 0) > 0;
    const status = snapshot.status === 'ok' && !complete ? 'unavailable' : snapshot.status;
    const failureDiag = snapshot.status !== 'ok' && snapshot.reason ? FAILURE_DIAGNOSTICS[snapshot.reason] : null;
    const error = complete ? null : summary ? 'PARTIAL_SYNC' : failureDiag ? failureDiag.code : 'SZU_' + status.toUpperCase();
    if (!summary) ctx.db.run("UPDATE sync_scopes SET status='failed',last_error_code=?,last_attempt_at=? WHERE connection_id=?", [error, now, row.id]);
    const total = summary?.scopesTotal ?? ctx.db.get<{ n: number }>('SELECT count(*) AS n FROM sync_scopes WHERE connection_id=?', [row.id])!.n;
    const ok = summary?.scopesOk ?? 0;
    const note = status === 'ok'
      ? okNote(snapshot.status === 'ok' ? snapshot.warnings : undefined)
      : status === 'needs_verification'
        ? '需要本人在深大页面完成验证'
        : status === 'credentials_rejected'
          ? '学校拒绝了凭据，请更新校园密码'
          : summary
            ? `部分课程同步未完成（${ok}/${total} 门课已同步），可查看上次缓存或稍后重试`
            : failureDiag?.note ?? '暂时无法完整同步，可查看上次缓存';
    const keepRead = complete || partial || (
      status === 'unavailable' &&
      !!row.credentials_enc &&
      (row.can_read === 1 || row.last_success_at !== null || row.last_verified_at !== null)
    );
    updateConnectionState(ctx, row, {
      status: complete || partial ? 'ok' : status === 'unavailable' ? 'error' : 'needs_reauth',
      can_read: keepRead ? 1 : 0, last_error_code: error,
      last_success_at: complete || partial ? now : row.last_success_at,
      read_scope: `读取课程与作业（${ok}/${total} 门课已同步）`, note,
    }, 'szu_sync');
    ctx.db.run(`INSERT INTO sync_runs (id,owner_id,connection_id,trigger,status,started_at,finished_at,scopes_total,scopes_ok,changes,error_code)
      VALUES (?,?,?,'szu',?,?,?,?,?,?,?)`, [runId, owner, row.id, complete ? 'ok' : partial ? 'partial' : 'failed', startedAt, now, total, ok, summary?.changes ?? 0, error]);
    const failures = status === 'unavailable' ? Math.min(p.failures + 1, 2) : 0;
    const next = now + interval * 2 ** Math.max(0, failures - 1);
    ctx.db.run('UPDATE szu_profile SET status=?,failures=?,next_read_at=? WHERE singleton=1', [status, failures, next]);
    ctx.events.record(owner, 'sync.completed', 'connection', row.id, { syncRunId: runId, scopesTotal: total, scopesOk: ok, errorCode: error });
    if (status !== 'credentials_rejected') return { rescheduleAt: next };
  });
}

// An owner retry and a recovered cleanup job can arrive together. Share one socket operation.
async function clearDisconnectedProfile(ctx: AppContext, generation: number) {
  const p = profile(ctx);
  if (!p?.reset_pending || p.generation !== generation || !ctx.changke) return;
  const existing = resetting.get(ctx);
  if (existing) return existing;
  const reset = ctx.changke.browser.reset().then(() => {
    ctx.db.run("UPDATE szu_profile SET reset_pending=0,status='unconfigured' WHERE singleton=1 AND generation=?", [generation]);
  }).finally(() => resetting.delete(ctx));
  resetting.set(ctx, reset);
  return reset;
}

function enqueueCleanup(ctx: AppContext, ownerId: string, generation: number) {
  return ctx.jobs.enqueue(RESET_JOB, { generation }, {
    ownerId, dedupeKey: 'szu-reset:' + generation, serialKey: JOB_KEY, runAt: Date.now() + 60_000,
  });
}

// Check the existing browser window only. Initial verification queues the first course read;
// subsequent re-verifications keep the regular 180-minute schedule and existing cache.
async function observeVerification(ctx: AppContext, ownerId: string, generation: number) {
  const p = profile(ctx);
  if (!ctx.changke || p?.owner_id !== ownerId || p.generation !== generation || p.status !== 'needs_verification' || p.reset_pending) return;
  const observed = await ctx.changke.browser.status().catch(() => 'unavailable' as const);
  if (observed !== 'ok' && observed !== 'credentials_rejected') return {rescheduleAt: Date.now() + 60_000};

  ctx.db.tx(() => {
    const approved = observed === 'ok';
    const now = Date.now();
    const row = getConnectionRow(ctx, ownerId, p.connection_id);
    const initialRead = approved && row.last_success_at === null;
    const firstReadAt = Math.max(now, ctx.changke!.notBefore ?? 0);
    const change = initialRead
      ? ctx.db.run(`UPDATE szu_profile SET status='pending',last_attempt_at=0,next_read_at=? WHERE singleton=1 AND owner_id=? AND generation=?
          AND status='needs_verification' AND reset_pending=0`, [firstReadAt, ownerId, generation])
      : ctx.db.run(`UPDATE szu_profile SET status=? WHERE singleton=1 AND owner_id=? AND generation=?
          AND status='needs_verification' AND reset_pending=0`, [approved ? 'pending' : 'credentials_rejected', ownerId, generation]);
    if (!change.changes) return;
    if (approved) {
      if (initialRead) {
        ctx.db.run('DELETE FROM jobs WHERE dedupe_key=?', [JOB_KEY]);
        queueChangke(ctx, ownerId, p.connection_id);
      }
      updateConnectionState(ctx, row, {status:'unverified', last_error_code:null, last_verified_at:now,
        note: initialRead ? '学校验证已完成，即将开始首次课程和作业同步' : '学校验证已完成，等待下一次课程同步'}, 'szu_verified');
    } else {
      ctx.db.run('DELETE FROM jobs WHERE dedupe_key=?', [JOB_KEY]);
      updateConnectionState(ctx, row, {status:'needs_reauth', last_error_code:'SZU_CREDENTIALS_REJECTED',
        note:'学校拒绝了凭据，请更新校园密码'}, 'szu_credentials_rejected');
    }
  });
}

function retry(ctx: AppContext, ownerId: string) {
  enabled(ctx, ownerId);
  return ctx.db.tx(() => {
    const p = profile(ctx);
    const row = p?.owner_id === ownerId ? getConnectionRow(ctx, ownerId, p.connection_id) : null;
    if (!p || !row?.credentials_enc || p.reset_pending || p.status === 'unconfigured') {
      throw Errors.conflict('SZU_NOT_CONNECTED', '请先在校园来源连接本人畅课账号');
    }
    if (p.status === 'credentials_rejected') {
      throw Errors.conflict('SZU_PASSWORD_REJECTED', '学校拒绝了凭据，请更新校园密码');
    }
    if (p.status !== 'unavailable') {
      throw Errors.conflict('SZU_RETRY_NOT_NEEDED', '当前状态无需手动重试');
    }
    const now = Date.now();
    const earliest = retryAtMs(ctx, p);
    if (now < earliest) {
      throw new AppError(409, 'SZU_RETRY_COOLDOWN', '距离上次尝试未满 10 分钟，请稍后再试', { retryable: true });
    }
    ctx.db.run("UPDATE szu_profile SET status='pending',last_attempt_at=0,next_read_at=? WHERE singleton=1 AND generation=?", [now, p.generation]);
    cancelSync(ctx);
    queueChangke(ctx, ownerId, p.connection_id);
    updateConnectionState(ctx, row, {
      status: row.last_success_at ? 'ok' : 'unverified',
      can_read: row.last_success_at || row.last_verified_at ? 1 : row.can_read,
      last_error_code: null,
      note: '已安排手动重试同步',
    }, 'szu_retry');
    return state(ctx, ownerId);
  });
}

export function registerChangkeJobs(ctx: AppContext) {
  ctx.jobs.register<{generation:number}>(VERIFY_JOB, async job => {
    if (job.ownerId) return observeVerification(ctx, job.ownerId, job.payload.generation);
  }, {concurrency:1});
  ctx.jobs.register<{ generation: number }>(RESET_JOB, async job => {
    try { await clearDisconnectedProfile(ctx, job.payload.generation); }
    catch { return { rescheduleAt: Date.now() + 60_000 }; }
  }, { concurrency: 1 });
  ctx.jobs.register<{ generation: number }>(JOB, async job => { if (job.ownerId) return sync(ctx, job.ownerId, job.payload.generation); }, { concurrency: 1 });
}

export function maintainChangke(ctx: AppContext) {
  if (!ctx.changke) return;
  const p = profile(ctx);
  if (p?.status === 'needs_verification' && !p.reset_pending) {
    ctx.jobs.enqueue(VERIFY_JOB, {generation:p.generation}, {ownerId:p.owner_id, dedupeKey:VERIFY_JOB, serialKey:JOB_KEY});
  }
  if (p?.reset_pending) enqueueCleanup(ctx, p.owner_id, p.generation);
  else if (p && !['credentials_rejected', 'unconfigured'].includes(p.status)) queueChangke(ctx, p.owner_id, p.connection_id);
}

async function disconnect(ctx: AppContext, ownerId: string) {
  enabled(ctx, ownerId);
  const p = profile(ctx);
  if (!p || (!p.reset_pending && p.status === 'unconfigured')) return state(ctx, ownerId);
  const generation = p.reset_pending ? p.generation : p.generation + 1;
  if (!p.reset_pending) ctx.db.tx(() => {
    cancelSync(ctx);
    ctx.db.run(`UPDATE connections SET credentials_enc=NULL,can_read=0,status='disconnected',read_scope='读取已关闭',last_error_code=NULL,
      note='已停止读取，保留上次缓存',version=version+1,updated_at=? WHERE id=?`, [Date.now(), p.connection_id]);
    ctx.db.run("UPDATE sync_scopes SET status='failed',last_error_code='SZU_DISCONNECTED' WHERE connection_id=?", [p.connection_id]);
    ctx.db.run("UPDATE szu_profile SET reset_pending=1,reset_before_login=0,generation=generation+1,status='unavailable' WHERE singleton=1");
    enqueueCleanup(ctx, ownerId, generation);
    ctx.events.record(ownerId, 'connection.updated', 'connection', p.connection_id, { reason: 'szu_disconnected' });
  });
  try { await clearDisconnectedProfile(ctx, generation); }
  catch { throw new AppError(503, 'SZU_RESET_UNAVAILABLE', '已撤销凭据并停止同步。浏览器暂时无法清理，请再点一次断开连接', { retryable: true }); }
  ctx.db.run("DELETE FROM jobs WHERE dedupe_key=? AND status='queued'", ['szu-reset:' + generation]);
  return state(ctx, ownerId);
}

export function registerChangkeRoutes(app: FastifyInstance, ctx: AppContext) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const root = '/v1/campus/changke';
  const standard = { tags: ['campus'], response: { 200: stateSchema, ...errorResponses } };
  r.get(root, { schema: standard }, async req => state(ctx, req.ownerId));
  r.get(root + '/courses', { schema: { tags: ['campus'], response: { 200: z.object({ items: z.array(courseSchema) }), ...errorResponses } } }, async req => {
    const rows = ctx.db.all<{ externalCourseId: string; name: string; courseId: string | null; sourceUrl: string | null; status: 'ok' | 'failed'; last_success_at: number | null }>(`SELECT s.scope_key AS externalCourseId,s.scope_label AS name,l.course_id AS courseId,l.source_url AS sourceUrl,
      s.status,s.last_success_at FROM szu_profile p JOIN sync_scopes s ON s.connection_id=p.connection_id
      LEFT JOIN course_links l ON l.connection_id=s.connection_id AND l.external_course_id=s.scope_key
      WHERE p.owner_id=? ORDER BY s.scope_label,s.scope_key`, [req.ownerId]);
    return { items: rows.map(({ last_success_at, ...c }) => ({ ...c, lastSuccessAt: toBjIsoOrNull(last_success_at) })) };
  });
  // Credentials and ephemeral viewer passwords must never enter the shared idempotency receipt store.
  r.post(root + '/connect', { config: { idempotency: false }, schema: { ...standard, body: CampusCredentials } }, async req => connect(ctx, req.ownerId, req.body));
  r.post(root + '/verify', { config: { idempotency: false }, schema: { tags: ['campus'], response: { 200: z.object({ url: z.string() }), ...errorResponses } } }, async (req, reply) => {
    const conf = enabled(ctx, req.ownerId);
    const p = profile(ctx);
    if (p?.status !== 'needs_verification' || p.reset_pending) throw Errors.conflict('SZU_VERIFICATION_NOT_PENDING', '当前没有待处理的学校验证');
    let password: string;
    try { password = await conf.browser.viewer(); }
    catch { throw new AppError(503, 'SZU_VIEWER_UNAVAILABLE', '私有验证窗口暂时不可用', { retryable: true }); }
    const live = profile(ctx);
    const session = ctx.db.get('SELECT 1 FROM sessions WHERE id=? AND owner_id=? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>?)', [req.sessionId, req.ownerId, Date.now()]);
    if (!session) throw Errors.unauthenticated();
    if (live?.generation !== p.generation || live.status !== 'needs_verification') throw Errors.conflict('SZU_STATE_CHANGED', '连接已变化，请刷新');
    reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer');
    return { url: 'http://127.0.0.1:5177/vnc.html?autoconnect=true&resize=scale#password=' + encodeURIComponent(password) };
  });
  r.post(root + '/retry', { schema: standard }, async req => retry(ctx, req.ownerId));
  r.post(root + '/disconnect', { schema: standard }, async req => disconnect(ctx, req.ownerId));
}
