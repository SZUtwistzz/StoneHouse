import type { SQLInputValue } from 'node:sqlite';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { dayView } from '../footprints/service.js';
import { MAIL_WINDOW } from '../mail/store.js';
import { hrefFor } from '../collections/service.js';
import type { Evidence } from '../personal-agent/pi-workspace.js';
import { chatRows, feishuConversationGrant } from './chat-reader.js';
import { redactValues } from './redact-secrets.js';
import {
  canReadAccount,
  visibleMessage,
  generationFor,
  collectionAuthorization,
  readableCollection,
  type SourceKind,
  type SourceRef,
} from './source-access.js';

export const personalDomains = [
  'email',
  'conversations',
  'messages',
  'collections',
  'journal',
  'trips',
  'places',
  'tracks',
  'health',
  'hourly_health',
] as const;
type Domain = (typeof personalDomains)[number];
type PersonalSourceKind = Exclude<SourceKind, 'memory' | 'dream_source' | 'assistant_history' | 'material_file'>;
type Query = {
  domain: Domain;
  query?: string;
  accountId?: string;
  threadId?: string;
  conversationId?: string;
  date?: string;
  from?: string;
  to?: string;
  limit?: number;
  offset?: number;
  unread?: boolean;
  sender?: string;
};
export const pageFields = {
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  accountId: z.string().max(180).optional(),
  threadId: z.string().max(180).optional(),
  conversationId: z.string().max(180).optional(),
  sender: z.string().max(180).optional(),
  unread: z.boolean().optional(),
  offset: z.int().min(0).max(1000000).optional(),
  limit: z.int().min(1).max(40).optional(),
};
type Row = {
  id: string;
  title: string;
  generation: string;
  accountId?: string;
  parentId?: string;
  format: string;
  extraction_status: string;
  [k: string]: unknown;
};

function href(kind: PersonalSourceKind, r: Row) {
  const id = encodeURIComponent(r.id);
  switch (kind) {
    case 'email':
      return '/email/' + id;
    case 'message':
      return '/messages/' + encodeURIComponent(r.parentId!) + '?highlightMessage=' + id;
    case 'conversation':
      return '/messages/' + id;
    case 'journal':
      return '/journal/' + id + '/edit';
    case 'collection':
      return hrefFor(r as Parameters<typeof hrefFor>[0]);
    case 'health':
    case 'hour':
      return '/health?record=' + id;
    case 'trip':
    case 'place':
      return '/footprints?' + kind + '=' + id;
    case 'track':
      return '/footprints?date=' + id;
  }
}
function evidence(
  ctx: AppContext,
  ownerId: string,
  kind: PersonalSourceKind,
  rows: Row[],
  limit: number,
  offset: number,
  detail: boolean,
): Evidence {
  const page = rows.slice(0, limit);
  const refs = page.map(({ id, accountId, parentId, generation }): SourceRef => {
    const ref = { ownerId, kind, id, ...(accountId ? { accountId } : {}), ...(parentId ? { parentId } : {}) };
    return { ...ref, generation: generationFor(ctx, ref, generation) };
  });
  const items = page.map(({ generation, ...r }) => ({ ...r, href: href(kind, { ...r, generation }) }));
  const publicUrls =
    kind === 'collection' && detail
      ? page.flatMap((r) => (typeof r.url === 'string' && r.url.startsWith('https://') ? [r.url] : []))
      : undefined;
  return redactValues({
    data: detail ? (items[0] ?? null) : { items, nextOffset: rows.length > limit ? offset + limit : null },
    citations: page.map((r) => ({ label: r.title || '原记录', href: href(kind, r) })),
    ...(publicUrls?.length ? { publicUrls } : {}),
    sourceRefs: refs,
  });
}

// Source identifiers are local, owner-scoped keys. A thread filter is the local ID of
// one mail message, so equal provider thread IDs in two accounts can never join.
export function readPersonal(ctx: AppContext, ownerId: string, q: Query, exactId?: string): Evidence {
  const limit = Math.min(40, Math.max(1, q.limit ?? 15)),
    offset = Math.max(0, q.offset ?? 0);
  const params: SQLInputValue[] = [];
  const predicates: string[] = [];
  const bind = (condition: string, ...values: SQLInputValue[]) => {
    predicates.push(condition);
    params.push(...values);
  };
  let sql: string;
  let kind: Exclude<SourceKind,'memory'|'dream_source'>;
  let order: string;
  let chat = false;
  let partial = false;
  switch (q.domain) {
    case 'email':
      kind = 'email';
      order = 'm.received_at DESC,m.id';
      sql = `SELECT m.id,substr(m.subject,1,256) title,m.connection_id accountId,c.mail_auth_epoch||':'||m.membership_rev generation,
        m.from_name AS sender,m.from_email AS address,m.received_at AS receivedAt,m.unread,m.body_state AS bodyState,
        substr(m.preview,1,400) preview ${exactId ? ',substr(m.body,1,6500) body' : ''}
        FROM mail_messages m JOIN connections c ON c.id=m.connection_id AND c.owner_id=m.owner_id`;
      bind("m.owner_id=? AND m.body_state<>'removed' AND " + canReadAccount, ownerId);
      bind('(c.is_demo=1 OR m.received_at>=?)', ctx.clock.now() - MAIL_WINDOW);
      if (q.accountId) bind('m.connection_id=?', q.accountId);
      if (q.threadId)
        bind(
          "EXISTS(SELECT 1 FROM mail_messages t WHERE t.owner_id=m.owner_id AND t.connection_id=m.connection_id AND t.id=? AND t.body_state<>'removed' AND (t.id=m.id OR (t.thread_external_id<>'' AND t.thread_external_id=m.thread_external_id)))",
          q.threadId,
        );
      if (q.unread !== undefined) bind('m.unread=?', Number(q.unread));
      if (q.sender)
        bind('(instr(lower(m.from_email),lower(?)) OR instr(lower(m.from_name),lower(?)))', q.sender, q.sender);
      if (q.from) bind('m.received_at>=?', Date.parse(q.from + 'T00:00:00+08:00'));
      if (q.to) bind('m.received_at<?', Date.parse(q.to + 'T00:00:00+08:00') + 86400000);
      if (q.date)
        bind(
          'm.received_at>=? AND m.received_at<?',
          Date.parse(q.date + 'T00:00:00+08:00'),
          Date.parse(q.date + 'T00:00:00+08:00') + 86400000,
        );
      if (q.query) bind('instr(lower(m.subject||char(10)||m.preview||char(10)||m.from_name),lower(?))', q.query);
      if (exactId) bind('m.id=?', exactId);
      break;
    case 'messages':
    case 'conversations': {
      chat = true;
      const accounts = ctx.db.all<{ id: string; epoch: number; is_demo: number; scoped: number }>(
        `SELECT id,feishu_auth_epoch epoch,is_demo,(adapter='feishu-user' AND is_demo=0) scoped,
          config->>'directRead' directRead,config->>'groupRead' groupRead FROM connections WHERE owner_id=? AND category='chat' AND ${canReadAccount}`,
        [ownerId],
      );
      const ready = !!ctx.readonlyChatPath || ctx.db.chatStorageReady;
      const readable = accounts.filter((a) => (ready || a.is_demo) && (!q.accountId || a.id === q.accountId));
      partial = !ready && accounts.some((a) => !a.is_demo && (!q.accountId || a.id === q.accountId));
      if (partial && !readable.length) return { data: { status: 'unavailable', items: [] }, citations: [] };
      kind = q.domain === 'messages' ? 'message' : 'conversation';
      order = kind === 'message' ? 'm.sent_at DESC,m.id' : 'm.last_message_at DESC,m.id';
      const extra =
        kind === 'message'
          ? 'm.author_name AS title,m.conversation_id parentId,m.sent_at AS sentAt,m.direction,substr(m.text,1,' +
            (exactId ? 6500 : 550) +
            ') AS text'
          : 'm.title,m.chat_type AS chatType,m.last_message_at AS lastMessageAt,m.unread_count AS unread';
      sql = `SELECT m.id,m.connection_id accountId,a.value->>'epoch'||':'||m.created_at${kind === 'message' ? "||':'||m.updated_at" : ''} generation,${extra}
        FROM ${kind === 'message' ? 'messages' : 'conversations'} m JOIN json_each(?) a ON a.value->>'id'=m.connection_id`;
      params.push(JSON.stringify(readable));
      bind('m.owner_id=?', ownerId);
      if (readable.some((account) => account.scoped)) {
        const grant = feishuConversationGrant(
          kind === 'message' ? 'm.conversation_id' : 'm.id',
          "a.value->>'directRead'",
          "a.value->>'groupRead'",
        );
        bind("(a.value->>'scoped'=0 OR " + grant + ')');
      }
      if (kind === 'message')
        bind(
          visibleMessage +
            ' AND EXISTS(SELECT 1 FROM conversations v WHERE v.owner_id=m.owner_id AND v.id=m.conversation_id AND v.connection_id=m.connection_id)',
        );
      if (q.conversationId && kind === 'message') bind('m.conversation_id=?', q.conversationId);
      if (kind === 'message') {
        if (q.from) bind('m.sent_at>=?', Date.parse(q.from + 'T00:00:00+08:00'));
        if (q.to) bind('m.sent_at<?', Date.parse(q.to + 'T00:00:00+08:00') + 86400000);
        if (q.date) {
          const start = Date.parse(q.date + 'T00:00:00+08:00');
          bind('m.sent_at>=? AND m.sent_at<?', start, start + 86400000);
        }
      }
      if (q.query) bind('instr(lower(' + (kind === 'message' ? 'm.text' : 'm.title') + '),lower(?))', q.query);
      if (exactId) bind('m.id=?', exactId);
      break;
    }
    case 'collections':
      kind = 'collection';
      order = 'i.saved_at DESC,i.id';
      sql = `SELECT i.id,i.title,i.format,i.extraction_status,
        i.saved_at AS savedAt,date(i.saved_at/1000,'unixepoch','+8 hours') AS savedDate,
        CAST(i.saved_at AS TEXT)||':'||${collectionAuthorization} generation,
        substr(i.personal_note,1,400) note ${exactId ? ',substr(i.description,1,1300) description,substr(i.site_summary,1,1300) summary,i.canonical_url AS url,i.content' : ''} FROM collection_items i`;
      bind('i.owner_id=? AND ' + readableCollection, ownerId);
      if (q.from) bind('i.saved_at>=?', Date.parse(q.from + 'T00:00:00+08:00'));
      if (q.to) bind('i.saved_at<?', Date.parse(q.to + 'T00:00:00+08:00') + 86400000);
      if (q.date) {
        const start = Date.parse(q.date + 'T00:00:00+08:00');
        bind('i.saved_at>=? AND i.saved_at<?', start, start + 86400000);
      }
      if (q.query) bind('instr(lower(i.title||i.personal_note||i.description||i.site_summary),lower(?))', q.query);
      if (exactId) bind('i.id=?', exactId);
      break;
    case 'journal':
      kind = 'journal';
      order = 'entry_date DESC,id';
      sql =
        'SELECT id,title,entry_date AS day,status,CAST(created_at AS TEXT) generation,substr(body,1,' +
        (exactId ? 6500 : 400) +
        ') AS body FROM journal_entries';
      bind('owner_id=?', ownerId);
      if (q.from) bind('entry_date>=?', q.from);
      if (q.to) bind('entry_date<=?', q.to);
      if (q.date) bind('entry_date=?', q.date);
      if (q.query) bind('instr(lower(title||body),lower(?))', q.query);
      if (exactId) bind('id=?', exactId);
      break;
    case 'trips':
    case 'places': {
      const trip = q.domain === 'trips';
      kind = trip ? 'trip' : 'place';
      order = trip ? 'start_date DESC,id' : 'name,id';
      sql =
        'SELECT id,CAST(created_at AS TEXT) generation,' +
        (trip
          ? 'title,start_date AS startDate,end_date AS endDate,city_id AS cityId FROM footprint_trips'
          : 'name AS title,kind,blur FROM footprint_places');
      bind('owner_id=?', ownerId);
      if (trip) bind('hidden=0');
      if (q.query) bind('instr(' + (trip ? 'title' : 'name') + ',?)', q.query);
      if (q.date && trip) bind('start_date<=? AND end_date>=?', q.date, q.date);
      if (exactId) bind('id=?', exactId);
      break;
    }
    case 'tracks': {
      kind = 'track';
      order = 'id DESC';
      const day = exactId ?? q.date;
      const localDay = "date(ts/1000,'unixepoch','+8 hours')";
      sql =
        'SELECT ' +
        localDay +
        ' id,' +
        localDay +
        " AS title,'track-day' generation,COUNT(*) AS samples,MIN(ts) AS firstAt,MAX(ts) AS lastAt,GROUP_CONCAT(DISTINCT activity) activities FROM footprint_points";
      bind('owner_id=?', ownerId);
      if (day) {
        const from = Date.parse(day + 'T00:00:00+08:00');
        bind('ts>=? AND ts<?', from, from + 86400000);
      }
      break;
    }
    case 'health':
    case 'hourly_health': {
      const hourly = q.domain === 'hourly_health';
      kind = hourly ? 'hour' : 'health';
      order = 'day DESC,' + (hourly ? 'hour,' : '') + 'source';
      const key = "day||'/'||source" + (hourly ? "||'/'||hour" : '');
      sql = `SELECT ${key} AS id,day AS title,day,source,steps,day generation,${hourly ? 'hour FROM health_hourly' : 'active_minutes AS activeMinutes,distance_m AS distanceM,floors FROM health_daily'}`;
      bind('owner_id=?', ownerId);
      if (q.date) bind('day=?', q.date);
      if (exactId) bind(key + '=?', exactId);
      break;
    }
  }
  const stmt =
    sql +
    ' WHERE ' +
    predicates.join(' AND ') +
    (kind === 'track' ? ' GROUP BY id' : '') +
    ' ORDER BY ' +
    order +
    ' LIMIT ? OFFSET ?';
  params.push(limit + 1, offset);
  const rows = chat ? chatRows<Row>(ctx, stmt, params) : ctx.db.all<Row>(stmt, params);
  if (!rows) return { data: { status: 'unavailable', items: [] }, citations: [] };
  if (kind === 'track') {
    const requestedDay = exactId ?? q.date;
    if (requestedDay && !rows.length) {
      const manual = ctx.db.get<{ c: number }>('SELECT COUNT(*) AS c FROM footprints WHERE owner_id=? AND visit_date=?', [
        ownerId,
        requestedDay,
      ]);
      if (manual && manual.c > 0) {
        rows.push({
          id: requestedDay,
          title: requestedDay,
          generation: 'track-day',
          samples: 0,
          firstAt: null,
          lastAt: null,
          activities: null,
          format: '',
          extraction_status: '',
        });
      }
    }
    // Enrich daily track rows with semantic stay names & travel modes from dayView, strictly excluding GPS coordinates.
    const enrichLimit = exactId || q.date ? rows.length : Math.min(rows.length, 7);
    for (let i = 0; i < enrichLimit; i++) {
      const row = rows[i]!;
      try {
        const view = dayView(ctx, ownerId, row.id);
        row.stays = view.stays.map((s) => ({
          time: s.timeLabel,
          duration: s.durationLabel,
          place: s.name,
          category: s.categoryLabel,
          placeKind: s.placeKind,
          ...(s.course ? { course: `${s.course.title} (${s.course.room})` } : {}),
        }));
        row.moves = view.moves.map((m) => ({
          time: m.timeLabel,
          mode: m.modeLabel,
          distance: m.distanceLabel,
          duration: m.durationLabel,
        }));
        row.visits = view.visits.map((v) => ({
          place: v.place,
          detail: v.detail,
          source: v.sourceLabel,
        }));
        row.movedLabel = view.movedLabel;
        row.placesCount = view.placesCount;
      } catch {
        // Future date or unavailable dayView: keep basic sample summary.
      }
    }
  }
  if (exactId && !rows.length) throw Error('原记录不可读');
  if (kind === 'collection' && exactId) {
    for (const row of rows) {
      const blocks = JSON.parse(typeof row.content === 'string' ? row.content : '[]') as {
        text?: string;
        items?: string[];
      }[];
      row.excerpt = Array.isArray(blocks)
        ? blocks
            .map((b) => b?.text ?? (Array.isArray(b?.items) ? b.items.join('\n') : ''))
            .join('\n')
            .slice(0, 6500)
        : '';
      delete row.content;
    }
  }
  const page = evidence(ctx, ownerId, kind, rows, limit, offset, !!exactId);
  if (partial && !exactId) page.data = { ...(page.data as object), status: 'partial' };
  return page;
}

const personalLinks: [RegExp, (m: RegExpExecArray) => [Query, string | undefined]][] = [
  [/^\/email\/([\w-]+)$/, (m) => [{ domain: 'email' }, m[1]]],
  [
    /^\/messages\/([\w-]+)(?:\?highlightMessage=([\w-]+))?$/,
    (m) => [{ domain: m[2] ? 'messages' : 'conversations', conversationId: m[1] }, m[2] ?? m[1]],
  ],
  [/^\/collection\/(?:article|video|link)\/([\w-]+)$/, (m) => [{ domain: 'collections' }, m[1]]],
  [/^\/journal\/([\w-]+)\/edit$/, (m) => [{ domain: 'journal' }, m[1]]],
  [
    /^\/footprints\?(trip|place|date)=([\w-]+)$/,
    (m) => [{ domain: m[1] === 'trip' ? 'trips' : m[1] === 'place' ? 'places' : 'tracks' }, m[2]],
  ],
  [
    /^\/health\?record=([\w%-]+)$/,
    (m) => {
      const id = decodeURIComponent(m[1]!);
      return [{ domain: id.split('/').length === 3 ? 'hourly_health' : 'health' }, id];
    },
  ],
];
export const personalHref = (href: string) => personalLinks.some(([pattern]) => pattern.test(href));

export function personalRecord(ctx: AppContext, owner: string, href: string): Evidence | undefined {
  for (const [pattern, target] of personalLinks) {
    const match = pattern.exec(href);
    if (match) return readPersonal(ctx, owner, ...target(match));
  }
}

/**
 * Resolves live authorization & SourceRefs for a task created from an email or chat message.
 * Keeps private_input tasks hidden and automatically revokes access when the backing account or original is revoked.
 */
export function authorizedTaskSource(ctx: AppContext, ownerId: string, taskId: string): SourceRef[] | null {
  const row = ctx.db.get<{ type: string | null; href: string | null; account: string | null; blocked: number | null }>(
    `SELECT t.source->>'type' AS type, t.source->>'href' AS href, t.source->>'connectionId' AS account, a.private_input AS blocked
     FROM tasks t LEFT JOIN personal_agent_tasks a ON a.task_id=t.id AND a.owner_id=t.owner_id
     WHERE t.owner_id=? AND t.id=?`,
    [ownerId, taskId],
  );
  if (!row || row.blocked || (row.type !== 'email' && row.type !== 'message') || !row.href || !row.account) return null;
  try {
    const original = personalRecord(ctx, ownerId, row.href);
    if (original?.sourceRefs?.length && original.sourceRefs[0]?.accountId === row.account) {
      return original.sourceRefs;
    }
  } catch {
    // Original unavailable or revoked
  }
  return null;
}

// Re-open only the exact records that produced this decision. If the input set is
// too large or an original changed, keep no independent conclusion for that run.
export function conclusionEvidence(ctx: AppContext, ownerId: string, refs: SourceRef[]): unknown[] | undefined {
  if (refs.length > 96) return;
  const domains: Record<PersonalSourceKind, Domain> = {
    email: 'email',
    conversation: 'conversations',
    message: 'messages',
    collection: 'collections',
    journal: 'journal',
    trip: 'trips',
    place: 'places',
    track: 'tracks',
    health: 'health',
    hour: 'hourly_health',
  };
  const items = [];
  for (const ref of refs) {
    if (ref.kind === 'memory' || ref.kind === 'dream_source' || ref.kind === 'assistant_history' || ref.kind === 'material_file') return;
    try {
      const original = readPersonal(
        ctx,
        ownerId,
        { domain: domains[ref.kind], accountId: ref.accountId, conversationId: ref.parentId },
        ref.id,
      );
      if (!original.sourceRefs?.some((r) => r.generation === ref.generation && r.ownerId === ref.ownerId)) return;
      items.push(original.data, original.citations);
    } catch {
      return;
    }
  }
  return items;
}
