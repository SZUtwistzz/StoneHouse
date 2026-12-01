import type { RecordRef } from './assistant.js';
import type { AppContext } from '../../context.js';
import { sha256 } from '../../platform/crypto.js';
import type { Migration } from '../../platform/db/db.js';
import { hhmm, toBjIsoOrNull } from '../../platform/time.js';
import { findListedAssignment } from '../campus/assignments.js';
import { privateSavedItem } from '../collections/saved-store.js';
import { canComparePrivateCommunications } from '../personal-agent/pi-guard.js';
import { findAssignment } from '../personal-agent/store.js';
import { focusedAssignment } from './assignment-commands.js';
import { taskModelAccess } from '../tasks/model-privacy.js';
import { protectedAssistantText } from './assistant-privacy.js';

export type ContextSource = RecordRef & { digest: string };
export const recordContextMigration: Migration = {
  id: 'housebot_record_context_v1',
  sql: 'ALTER TABLE assistant_conversation_turns ADD COLUMN context_sources TEXT;',
};

const records = {
  collection: `SELECT title,format,substr(site_summary,1,800) AS summary FROM collection_items i
    WHERE i.owner_id=? AND i.id=? AND i.extraction_status<>'restricted' AND NOT ${privateSavedItem}`,
  portfolio: `SELECT p.name AS title,p.role,substr(p.summary,1,800) AS summary FROM portfolio_items p
    WHERE p.owner_id=? AND p.id=? AND p.hidden=0 AND p.needs_review IS NULL AND (p.repo_id IS NULL OR EXISTS
      (SELECT 1 FROM github_repos r WHERE r.id=p.repo_id AND r.owner_id=p.owner_id AND r.is_public=1 AND r.removed_at IS NULL))`,
  transaction: 'SELECT title,type AS direction,amount_cents AS amountCents,category FROM transactions WHERE owner_id=? AND id=?',
  subscription: 'SELECT name AS title,amount_cents AS amountCents,cycle,next_renewal_date AS nextRenewal FROM subscriptions WHERE owner_id=? AND id=?',
  event: 'SELECT title,status FROM hl_events WHERE owner_id=? AND id=?',
  device: 'SELECT name AS title,kind FROM hl_devices WHERE owner_id=? AND id=?',
  journal: 'SELECT title,entry_date AS date,status FROM journal_entries WHERE owner_id=? AND id=?',
};

function readRecord(ctx: AppContext, ownerId: string, ref: RecordRef): Record<string, unknown> | undefined {
  if (ref.type === 'message' || ref.type === 'email') return;
  if (ref.type === 'task') {
    if (taskModelAccess(ctx, ownerId, ref.id) !== 'public') return;
    const row = ctx.db.get<{ title: string; notes: string; due_at: number | null; completed: number }>(
      'SELECT title,notes,due_at,completed FROM tasks WHERE owner_id=? AND id=?', [ownerId, ref.id]);
    if (!row) return;
    const assigned = findAssignment(ctx, ownerId, ref.id);
    const assignment = assigned ? focusedAssignment(ctx, ownerId, ref.id) : undefined;
    if (assigned && !assignment) return;
    return { title: row.title, notes: row.notes.slice(0, 800), dueAt: toBjIsoOrNull(row.due_at), completed: !!row.completed,
      ...(assignment ? { assignment } : {}) };
  }
  if (ref.type === 'course') {
    const course = ctx.db.get<{ title: string; teacher: string }>('SELECT name AS title,teacher FROM courses WHERE owner_id=? AND id=?', [ownerId, ref.id]);
    if (!course) return;
    const meetings = ctx.db.all<{ weekday: number; start_min: number; end_min: number; room: string; weekFrom: number; weekTo: number; parity: string }>(
      `SELECT weekday,start_min,end_min,room,week_from AS weekFrom,week_to AS weekTo,parity FROM course_meetings
       WHERE owner_id=? AND course_id=? ORDER BY weekday,start_min,id LIMIT 12`, [ownerId, ref.id]);
    return { ...course, meetings: meetings.map(({ start_min, end_min, ...schedule }) => ({ ...schedule, starts: hhmm(start_min), ends: hhmm(end_min) })) };
  }
  if (ref.type === 'assignment') {
    const row = findListedAssignment(ctx, ownerId, ref.id);
    if (row) return { title: row.title, course: row.course_name, deadline: toBjIsoOrNull(row.deadline_at),
      precision: row.deadline_precision, status: row.platform_status, description: row.description.slice(0, 800) };
    return;
  }
  return ctx.db.get<Record<string, unknown>>(records[ref.type], [ownerId, ref.id]);
}

function containsProtectedField(ctx: AppContext, ownerId: string, value: unknown): boolean {
  if (typeof value === 'string') return protectedAssistantText(ctx, ownerId, value);
  return !!value && typeof value === 'object' && Object.values(value).some(field => containsProtectedField(ctx, ownerId, field));
}

/** The model receives only selected business facts. Paths, IDs and source provenance remain on the server. */
export function resolveRecordContext(ctx: AppContext, ownerId: string, ref: RecordRef) {
  if (!canComparePrivateCommunications(ctx, ownerId)) return;
  const data = readRecord(ctx, ownerId, ref);
  if (!data || containsProtectedField(ctx, ownerId, data) || protectedAssistantText(ctx, ownerId, JSON.stringify(data))) return;
  const page: Record<string, unknown> = { ...data, type: ref.type };
  const source: ContextSource = { type: ref.type, id: ref.id, digest: sha256(JSON.stringify(page)) };
  return { page, source };
}

export function readableSources(ctx: AppContext, ownerId: string, refs: RecordRef[]) {
  return refs.every(ref => resolveRecordContext(ctx, ownerId, ref) !== undefined);
}

/** A model round may await I/O. Its facts must still match when it uses tools or commits effects. */
export function unchangedSources(ctx: AppContext, ownerId: string, snapshots: ContextSource[]) {
  return snapshots.every(({ type, id, digest }) => resolveRecordContext(ctx, ownerId, { type, id })?.source.digest === digest);
}

export function storedSources(raw: string | null | undefined): RecordRef[] {
  return raw ? JSON.parse(raw) as RecordRef[] : [];
}
