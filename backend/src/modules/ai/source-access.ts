import { createHash } from 'node:crypto';
import type { AppContext } from '../../context.js';
import { memorySourceStatus } from '../personal-agent/memory.js';
import { MAIL_WINDOW } from '../mail/store.js';
import { chatRows, feishuConversationGrant } from './chat-reader.js';

export type SourceKind =
  | 'email'
  | 'conversation'
  | 'message'
  | 'collection'
  | 'journal'
  | 'trip'
  | 'place'
  | 'track'
  | 'health'
  | 'hour'
  | 'memory'
  | 'assistant_history'
  | 'material_file'
  | 'dream_source';
export interface SourceRef {
  ownerId: string;
  kind: SourceKind;
  id: string;
  accountId?: string;
  parentId?: string;
  generation?: string;
}

export const visibleMessage =
  "m.text<>'' AND m.text<>'消息已撤回' AND m.text<>'你撤回了一条消息' AND m.text<>m.author_name||' 撤回了一条消息'";
const tables = { journal: 'journal_entries', trip: 'footprint_trips', place: 'footprint_places' } as const;
export function readableAccount(alias: 'a'|'c'|'') {
  const column = alias ? alias + '.' : '';
  return column + "can_read=1 AND " + column + "status NOT IN ('disconnected','needs_reauth','unverified')";
}
export const canReadAccount = readableAccount('');
export const collectionAuthorization = `COALESCE((SELECT group_concat(binding,'|') FROM
  (SELECT s.provider || ':' || a.external_id || ':' || a.granted_at || ':' || s.target_id || ':' || s.entry_id AS binding
   FROM saved_members s JOIN saved_accounts a USING(owner_id,provider)
   WHERE s.owner_id=i.owner_id AND s.item_id=i.id AND a.status<>'needs_reauth' ORDER BY binding)), '')`;
export const readableCollection = `(NOT EXISTS (SELECT 1 FROM saved_managed_items sm WHERE sm.item_id=i.id AND sm.keep_local=0)
  AND NOT EXISTS (SELECT 1 FROM saved_members s WHERE s.owner_id=i.owner_id AND s.item_id=i.id)
  OR EXISTS (SELECT 1 FROM saved_members s JOIN saved_accounts a USING(owner_id,provider)
     WHERE s.owner_id=i.owner_id AND s.item_id=i.id AND a.status<>'needs_reauth'))`;

export function generationFor(ctx: AppContext, ref: Omit<SourceRef, 'generation'>, identity: string): string {
  const epochs = ctx.db.all<{ kind: string; generation: number }>(
    `SELECT kind,generation FROM housebot_read_generations
    WHERE owner_id=? AND ((kind=? AND source_id=?) OR (kind='account' AND source_id=?) OR (kind='chat-scope' AND source_id=?)) ORDER BY kind`,
    [ref.ownerId, ref.kind, ref.id, ref.accountId, ref.kind === 'conversation' ? ref.id : ref.parentId],
  );
  return createHash('sha256')
    .update(JSON.stringify([identity, epochs]))
    .digest('hex');
}

export function sourceStatus(
  ctx: AppContext,
  ownerId: string,
  ref: SourceRef,
): 'readable' | 'revoked' | 'unavailable' {
  if (ref.ownerId !== ownerId) return 'revoked';
  if (ref.kind === 'assistant_history') {
    return ctx.db.get('SELECT 1 FROM assistant_conversations WHERE owner_id=? AND id=?', [ownerId, ref.id]) ? 'readable' : 'revoked';
  }
  if (ref.kind === 'material_file') {
    const current = materialFileRef(ctx, ownerId, ref.id);
    return current && current.generation === ref.generation && current.accountId === ref.accountId ? 'readable' : 'revoked';
  }
  if (ref.kind === 'memory' || ref.kind === 'dream_source') return memorySourceStatus(ctx, ownerId, ref);
  const { kind, id } = ref;
  let row: { generation: string } | undefined;
  if (kind === 'email') {
    const mail = ctx.db.get<{ generation: string; is_demo: number; received_at: number }>(
      `SELECT c.mail_auth_epoch || ':' || m.membership_rev AS generation,c.is_demo,m.received_at FROM mail_messages m
      JOIN connections c ON c.id=m.connection_id AND c.owner_id=m.owner_id
      WHERE m.owner_id=? AND m.id=? AND m.connection_id=? AND m.body_state<>'removed' AND ${canReadAccount}`,
      [ownerId, id, ref.accountId],
    );
    if (!mail) {
      const expired = ctx.db.get<{ account_generation: string; mail_auth_epoch: number }>(
        `SELECT e.account_generation,c.mail_auth_epoch FROM housebot_expired_mail e
         JOIN connections c ON c.id=e.account_id AND c.owner_id=e.owner_id
         WHERE e.owner_id=? AND e.source_id=? AND e.account_id=? AND e.generation=? AND ${canReadAccount}`,
        [ownerId, id, ref.accountId, ref.generation],
      );
      if (
        expired &&
        expired.account_generation === mailAccountGeneration(ctx, ownerId, ref.accountId!, expired.mail_auth_epoch)
      )
        return 'unavailable';
    } else if (!mail.is_demo && mail.received_at < ctx.clock.now() - MAIL_WINDOW) {
      return generationFor(ctx, ref, mail.generation) === ref.generation ? 'unavailable' : 'revoked';
    }
    row = mail;
  } else if (kind === 'message' || kind === 'conversation') {
    const conn = ctx.db.get<{
      epoch: number;
      is_demo: number;
      scoped: number;
      directRead: number;
      groupRead: number;
    }>(
      `SELECT feishu_auth_epoch AS epoch,is_demo,(adapter='feishu-user' AND is_demo=0) scoped,config->>'directRead' directRead,config->>'groupRead' groupRead FROM connections
      WHERE owner_id=? AND id=? AND ${canReadAccount}`,
      [ownerId, ref.accountId],
    );
    if (!conn) return 'revoked';
    if (!conn.is_demo && !ctx.db.chatStorageReady && !ctx.readonlyChatPath) return 'unavailable';
    if (conn.scoped) {
      const grants = chatRows(ctx, 'SELECT 1 WHERE ' + feishuConversationGrant('?', '?', '?'), [
        kind === 'message' ? ref.parentId! : id,
        conn.directRead ?? 0,
        conn.groupRead ?? 0,
      ]);
      if (!grants) return 'unavailable';
      if (!grants.length) return 'revoked';
    }
    const chat = chatRows<{ gen: string }>(
      ctx,
      kind === 'message'
        ? `SELECT m.created_at||':'||m.updated_at AS gen FROM messages m WHERE owner_id=? AND id=? AND connection_id=? AND conversation_id=? AND ${visibleMessage}`
        : 'SELECT CAST(created_at AS TEXT) AS gen FROM conversations WHERE owner_id=? AND id=? AND connection_id=?',
      [ownerId, id, ref.accountId ?? '', ...(kind === 'message' ? [ref.parentId ?? ''] : [])],
    );
    if (!chat) return 'unavailable';
    if (chat[0]) row = { generation: conn.epoch + ':' + chat[0].gen };
  } else if (kind === 'collection') {
    row = ctx.db.get(
      `SELECT CAST(i.saved_at AS TEXT)||':'||${collectionAuthorization} AS generation
      FROM collection_items i WHERE i.owner_id=? AND i.id=? AND ${readableCollection}`,
      [ownerId, id],
    );
  } else if (kind === 'journal' || kind === 'place' || kind === 'trip') {
    row = ctx.db.get(
      `SELECT CAST(created_at AS TEXT) AS generation FROM ${tables[kind]} WHERE owner_id=? AND id=? ${kind === 'trip' ? 'AND hidden=0' : ''}`,
      [ownerId, id],
    );
  } else if (kind === 'track') {
    const start = Date.parse(id + 'T00:00:00+08:00');
    row =
      ctx.db.get(
        "SELECT 'track-day' AS generation FROM footprint_points WHERE owner_id=? AND ts>=? AND ts<? LIMIT 1",
        [ownerId, start, start + 86400000],
      ) ??
      ctx.db.get("SELECT 'track-day' AS generation FROM footprints WHERE owner_id=? AND visit_date=? LIMIT 1", [
        ownerId,
        id,
      ]);
  } else if (kind === 'health' || kind === 'hour') {
    const [day, source, hour] = id.split('/');
    row = ctx.db.get(
      `SELECT day AS generation FROM ${kind === 'hour' ? 'health_hourly' : 'health_daily'}
      WHERE owner_id=? AND day=? AND source=? ${kind === 'hour' ? 'AND hour=?' : ''}`,
      [ownerId, day, source, ...(kind === 'hour' ? [Number(hour)] : [])],
    );
  }
  return row && generationFor(ctx, ref, row.generation) === ref.generation ? 'readable' : 'revoked';
}

export function materialFileRef(ctx: AppContext, ownerId: string, id: string): SourceRef | undefined {
  const row = ctx.db.get<{ digest: string; grant: string }>(`SELECT f.sha256 || ':' || f.changed_at AS digest,g.id AS grant
    FROM agent_material_files f JOIN agent_file_grants g ON g.id=f.grant_id
    WHERE g.owner_id=? AND g.revoked_at IS NULL AND f.id=? AND f.present=1`, [ownerId, id]);
  if (row) return { ownerId, kind: 'material_file', id, accountId: row.grant, generation: row.digest };
}

export function mailAccountGeneration(ctx: AppContext, ownerId: string, accountId: string, epoch: number): string {
  return generationFor(ctx, { ownerId, kind: 'email', id: '', accountId }, String(epoch));
}
