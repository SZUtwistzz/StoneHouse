import type { AppContext } from '../../context.js';
import {
  savedClientFingerprint,
  SavedSourceError,
  type SavedEntry,
  type SavedProvider,
  type SavedTarget,
  type SavedToken,
} from '../../connectors/saved/types.js';
import { sha256 } from '../../platform/crypto.js';
import { newId } from '../../platform/ids.js';
import { canonicalUrl, detectPlatform, parseUserUrl, PLATFORM_NAME } from './url.js';
import { getItemRow, indexItem, setCategories } from './service.js';
import { enqueueCollectionEnrichment, isOpaqueXPlaceholder } from './enrichment.js';

const HOUR = 3600000;
const JOB = 'collections.saved.sync';
const DAY = 24 * HOUR;
type Account = {
  owner_id: string;
  provider: SavedProvider;
  revision: number;
  external_id: string;
  targets_json: string;
  credentials_enc: string;
  status: string;
  next_sync_at: number;
  last_error: string | null;
  catalog_verified_at: number;
};
type Scope = { owner: string; provider: SavedProvider; revision: number };
const account = (ctx: AppContext, owner: string, provider: SavedProvider) =>
  ctx.db.get<Account>('SELECT * FROM saved_accounts WHERE owner_id=? AND provider=?', [owner, provider]);

// Listing targets in settings and background sync may both encounter the same expiring refresh token.
const refreshing = new WeakMap<AppContext, Map<string, Promise<string>>>();
export async function getSavedAccess(
  ctx: AppContext,
  owner: string,
  provider: SavedProvider,
  rejectedAccess?: string,
): Promise<string> {
  const row = account(ctx, owner, provider);
  const source = ctx.savedSources[provider];
  if (!source || !row || row.status === 'needs_reauth') throw new SavedSourceError('auth');
  const token = JSON.parse(ctx.secrets.open(row.credentials_enc)) as SavedToken;
  if (token.clientFingerprint !== savedClientFingerprint(provider, source.app))
    throw new SavedSourceError('auth');
  if (token.accessToken !== rejectedAccess && token.expiresAt > Date.now() + 60000) return token.accessToken;
  if (!token.refreshToken) throw new SavedSourceError('auth');
  const key = JSON.stringify([owner, provider, sha256(row.credentials_enc)]);
  let pending = refreshing.get(ctx);
  if (!pending) {
    pending = new Map();
    refreshing.set(ctx, pending);
  }
  const existing = pending.get(key);
  if (existing) return existing;
  const refreshed = source.adapter
    .refresh(source.app, token.refreshToken)
    .then((next) => {
      const encrypted = ctx.secrets.seal(
        JSON.stringify({ ...token, ...next, refreshToken: next.refreshToken ?? token.refreshToken }),
      );
      // A settings change may have advanced revision without replacing the grant. Preserve
      // its newly rotated refresh token only while the old credential envelope still matches.
      const result = ctx.db.run(
        `UPDATE saved_accounts SET credentials_enc=? WHERE owner_id=? AND provider=?
        AND credentials_enc=? AND external_id=?`,
        [encrypted, owner, provider, row.credentials_enc, row.external_id],
      );
      if (!result.changes) throw new SavedSourceError('auth');
      return next.accessToken;
    })
    .finally(() => pending.delete(key));
  pending.set(key, refreshed);
  return refreshed;
}

/** Only resource reads with an explicit 401 can refresh a still-current token.
 * Recheck the session/revision on each attempt and reuse a concurrent rotation. */
export async function readSaved<T>(ctx: AppContext, owner: string, provider: SavedProvider, guard: () => void,
  read: (access: string) => Promise<T>): Promise<T> {
  guard();
  const access = await getSavedAccess(ctx, owner, provider);
  guard();
  try {
    return await read(access);
  } catch (err) {
    if (!(err instanceof SavedSourceError) || !err.rejectedAccessToken || provider === 'zhihu') throw err;
    guard();
    const rotated = await getSavedAccess(ctx, owner, provider, access);
    guard();
    return read(rotated);
  }
}

function clearGrant(ctx: AppContext, owner: string, provider: SavedProvider) {
  pruneSavedMembership(ctx, owner, provider, []);
  ctx.db.run(
    `UPDATE saved_accounts SET credentials_enc='',targets_json='[]',account_name=?,external_id='',
     status='needs_reauth',revision=revision+1,last_success_at=NULL,last_error='auth' WHERE owner_id=? AND provider=?`,
    [PLATFORM_NAME[provider], owner, provider],
  );
}

function releaseOrphans(ctx: AppContext, owner: string, provider: SavedProvider) {
  const rows = ctx.db.all<{ id: string; keep_local: number }>(
    `SELECT i.id,m.keep_local FROM collection_items i
     JOIN saved_managed_items m ON m.item_id=i.id WHERE i.owner_id=? AND i.platform=?
       AND NOT EXISTS(SELECT 1 FROM saved_members s WHERE s.item_id=i.id)`,
    [owner, provider],
  );
  for (const row of rows) {
    if (row.keep_local) {
      const changed = ctx.db.run(
        `UPDATE collection_items
            SET title = CASE WHEN title_from_owner=0 THEN source_name ELSE title END,
                author = NULL,
                site_summary = '',
                ai_description = '',
                version = version + 1,
                updated_at = ?
          WHERE id = ?
            AND ((title_from_owner=0 AND title<>source_name) OR author IS NOT NULL OR site_summary<>'' OR ai_description<>'')`,
        [Date.now(), row.id],
      );
      if (changed.changes) {
        indexItem(ctx, getItemRow(ctx, owner, row.id));
        ctx.events.record(owner, 'collection.updated', 'collection', row.id);
      }
    } else {
      ctx.db.run('DELETE FROM collection_items WHERE id=?', [row.id]);
      ctx.search.remove(owner, 'collection', row.id);
      ctx.events.record(owner, 'collection.deleted', 'collection', row.id);
    }
  }
}
export function pruneSavedMembership(
  ctx: AppContext,
  owner: string,
  provider: SavedProvider,
  keepTargetIds: string[],
) {
  const params = [owner, provider];
  ctx.db.tx(() => {
    ctx.db.run('DELETE FROM saved_scans WHERE owner_id=? AND provider=?', params);
    ctx.db.run(
      `DELETE FROM saved_members WHERE owner_id=? AND provider=? AND target_id NOT IN (SELECT value FROM json_each(?))`,
      [...params, JSON.stringify(keepTargetIds)],
    );
    if (!keepTargetIds.length)
      ctx.db.run('DELETE FROM saved_hidden_items WHERE owner_id=? AND provider=?', params);
    releaseOrphans(ctx, owner, provider);
  });
}

function stageEntry(ctx: AppContext, s: Scope, target: string, entry: SavedEntry) {
  const parsed = parseUserUrl(entry.url);
  if (
    parsed.protocol !== 'https:' ||
    detectPlatform(parsed) !== s.provider ||
    !entry.id ||
    entry.id.length > 512
  ) {
    throw new SavedSourceError('target');
  }
  const author = entry.author?.trim().slice(0, 120) || null;
  const summary = entry.summary?.trim().slice(0, 600) ?? '';
  ctx.db.run(
    `INSERT INTO saved_snapshot(owner_id,provider,target_id,entry_id,canonical_url,title,author,summary) VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(owner_id,provider,target_id,entry_id) DO UPDATE SET canonical_url=excluded.canonical_url,title=excluded.title,author=excluded.author,summary=excluded.summary`,
    [
      s.owner,
      s.provider,
      target,
      entry.id,
      canonicalUrl(parsed),
      entry.title.trim().slice(0, 300) || PLATFORM_NAME[s.provider],
      author,
      summary,
    ],
  );
}

// Publish one complete snapshot. Mid-pagination failure cannot be mistaken for upstream deletion.
function publish(ctx: AppContext, s: Scope) {
  const params = [s.owner, s.provider];
  const rows = ctx.db.all<{ entry_id: string; target_id: string; canonical_url: string; title: string; author: string | null; summary: string }>(
    `SELECT s.* FROM saved_snapshot s
    WHERE s.owner_id=? AND s.provider=? AND NOT EXISTS(SELECT 1 FROM saved_hidden_items h WHERE h.owner_id=s.owner_id
      AND h.provider=s.provider AND h.canonical_url=s.canonical_url) ORDER BY s.rowid`,
    params,
  );
  ctx.db.run('DELETE FROM saved_members WHERE owner_id=? AND provider=?', params);
  for (const r of rows) {
    const existing = ctx.db.get<{
      id: string;
      title: string;
      title_from_owner: number;
      author: string | null;
      site_summary: string;
      categories_from_owner: number;
      description_from_owner: number;
      ai_description: string;
      managed: number;
    }>(
      `SELECT i.id,i.title,i.title_from_owner,i.author,i.site_summary,i.categories_from_owner,i.description_from_owner,i.ai_description,
      EXISTS(SELECT 1 FROM saved_managed_items m WHERE m.item_id=i.id) managed FROM collection_items i WHERE i.owner_id=? AND i.canonical_url=?`,
      [s.owner, r.canonical_url],
    );
    const id = existing?.id ?? newId('col');
    const now = Date.now();
    if (!existing) {
      const video = s.provider === 'youtube';
      ctx.db.run(
        `INSERT INTO collection_items(id,owner_id,url,canonical_url,title,title_from_owner,format_from_owner,source_name,platform,format,
        extraction_status,author,site_summary,saved_at,updated_at) VALUES(?,?,?,?,?,0,0,?,?,?,?,?,?,?,?)`,
        [
          id,
          s.owner,
          r.canonical_url,
          r.canonical_url,
          r.title,
          PLATFORM_NAME[s.provider],
          s.provider,
          video ? 'video' : 'link',
          video ? 'not_applicable' : 'restricted',
          r.author ?? null,
          r.summary ?? '',
          now,
          now,
        ],
      );
      ctx.db.run('INSERT INTO saved_managed_items(item_id) VALUES(?)', [id]);
      setCategories(ctx, s.owner, id, []);
      const createdRow = getItemRow(ctx, s.owner, id);
      indexItem(ctx, createdRow);
      if (!isOpaqueXPlaceholder(createdRow)) {
        enqueueCollectionEnrichment(ctx, s.owner, id);
      }
      ctx.events.record(s.owner, 'collection.created', 'collection', id);
    } else if (existing.managed) {
      const nextTitle = existing.title_from_owner ? existing.title : r.title;
      const nextAuthor = r.author ?? existing.author;
      const nextSummary = r.summary ? r.summary : existing.site_summary;
      const metaChanged = nextTitle !== existing.title || nextAuthor !== existing.author || nextSummary !== existing.site_summary;
      if (metaChanged) {
        ctx.db.run('UPDATE collection_items SET title=?,author=?,site_summary=?,updated_at=?,version=version+1 WHERE id=?', [
          nextTitle,
          nextAuthor,
          nextSummary,
          now,
          id,
        ]);
        const updatedRow = getItemRow(ctx, s.owner, id);
        indexItem(ctx, updatedRow);
        if (!isOpaqueXPlaceholder(updatedRow) && (updatedRow.categories_from_owner === 0 || (updatedRow.description_from_owner === 0 && !updatedRow.ai_description))) {
          enqueueCollectionEnrichment(ctx, s.owner, id);
        }
        ctx.events.record(s.owner, 'collection.updated', 'collection', id);
      }
    }
    ctx.db.run('INSERT INTO saved_members(owner_id,provider,target_id,entry_id,item_id) VALUES(?,?,?,?,?)', [
      ...params,
      r.target_id,
      r.entry_id,
      id,
    ]);
  }
  releaseOrphans(ctx, s.owner, s.provider);
  ctx.db.run(
    `DELETE FROM saved_hidden_items AS h WHERE owner_id=? AND provider=? AND NOT EXISTS(
    SELECT 1 FROM saved_snapshot s WHERE s.owner_id=h.owner_id AND s.provider=h.provider AND s.canonical_url=h.canonical_url)`,
    params,
  );
  ctx.db.run('DELETE FROM saved_scans WHERE owner_id=? AND provider=?', params);
  const now = Date.now();
  ctx.db.run(
    "UPDATE saved_accounts SET status='connected',last_success_at=?,next_sync_at=?,last_error=NULL WHERE owner_id=? AND provider=?",
    [now, now + (s.provider === 'youtube' ? 6 * HOUR : DAY), ...params],
  );
  ctx.events.record(s.owner, 'connection.updated', 'saved_account', s.provider);
}

// Google can rename a channel or remove a playlist. Revalidate names separately
// from video pages, never widening the owner's selection.
async function verifyYoutubeCatalog(
  ctx: AppContext,
  s: Scope,
  row: Account,
  selected: SavedTarget[],
  guard: () => void,
) {
  const { adapter } = ctx.savedSources.youtube!;
  const current = () => account(ctx, s.owner, s.provider)?.revision === s.revision;
  const channel = await readSaved(ctx,s.owner,s.provider,guard,access => adapter.identity(access));
  if (!current()) return false;
  if (channel.id !== row.external_id) throw new SavedSourceError('auth');
  const catalog = await readSaved(ctx,s.owner,s.provider,guard,access => adapter.targets(access));
  const available = new Map(catalog.map((target) => [target.id, target]));
  if (!current()) return false;
  const verified = selected.flatMap((target) => available.get(target.id) ?? []);
  const names = JSON.stringify(verified);
  const changed = names !== row.targets_json;
  ctx.db.tx(() => {
    if (changed)
      pruneSavedMembership(
        ctx,
        s.owner,
        s.provider,
        verified.map((target) => target.id),
      );
    ctx.db.run(
      `UPDATE saved_accounts SET account_name=?,targets_json=?,catalog_verified_at=?,last_error=NULL,
      status=CASE WHEN ? THEN 'connected' ELSE status END,revision=revision+? WHERE owner_id=? AND provider=?`,
      [channel.name, names, Date.now(), !verified.length, Number(changed), s.owner, s.provider],
    );
    ctx.events.record(s.owner, 'connection.updated', 'saved_account', s.provider);
  });
  return !changed;
}

async function syncPage(ctx: AppContext, s: Scope) {
  const source = ctx.savedSources[s.provider];
  const row = account(ctx, s.owner, s.provider);
  if (
    !source ||
    !row ||
    row.revision !== s.revision ||
    row.status === 'needs_reauth' ||
    row.next_sync_at > Date.now()
  )
    return;
  const targets = JSON.parse(row.targets_json) as SavedTarget[];
  if (!targets.length) return;
  const params = [s.owner, s.provider];
  try {
    const guard = () => {
      if (account(ctx, s.owner, s.provider)?.revision !== s.revision) throw new SavedSourceError('temporary');
    };
    if (
      s.provider === 'youtube' &&
      (row.last_error === 'target' || row.catalog_verified_at <= Date.now() - 7 * DAY)
    ) {
      if (!(await verifyYoutubeCatalog(ctx, s, row, targets, guard))) return;
    }
    const scan = ctx.db.tx(() => {
      ctx.db.run(
        'DELETE FROM saved_scans WHERE owner_id=? AND provider=? AND (revision<>? OR started_at<?)',
        [...params, s.revision, Date.now() - 7 * DAY],
      );
      for (const target of targets) {
        ctx.db.run(
          'INSERT OR IGNORE INTO saved_scans(owner_id,provider,revision,target_id,started_at) VALUES(?,?,?,?,?)',
          [...params, s.revision, target.id, Date.now()],
        );
      }
      return ctx.db.get<{ target_id: string; cursor: string | null }>(
        'SELECT target_id,cursor FROM saved_scans WHERE owner_id=? AND provider=? AND done=0 ORDER BY rowid LIMIT 1',
        params,
      );
    });
    if (!scan) return;
    const page = await readSaved(ctx,s.owner,s.provider,guard,access => source.adapter.page(access,scan.target_id,scan.cursor));
    return ctx.db.tx(() => {
      if (account(ctx, s.owner, s.provider)?.revision !== s.revision) return;
      // A lease retry or configuration update may already have advanced this page.
      const advanced = ctx.db.run(
        'UPDATE saved_scans SET cursor=?,done=? WHERE owner_id=? AND provider=? AND target_id=? AND revision=? AND cursor IS ? AND done=0',
        [page.next, page.next === null, ...params, scan.target_id, s.revision, scan.cursor],
      );
      if (!advanced.changes) return;
      if (page.next !== null) {
        const fresh = ctx.db.run('INSERT OR IGNORE INTO saved_seen_cursors VALUES(?,?,?,?)', [
          ...params,
          scan.target_id,
          page.next,
        ]);
        if (!fresh.changes) throw new SavedSourceError('target');
      }
      for (const entry of page.items) stageEntry(ctx, s, scan.target_id, entry);
      if (ctx.db.get('SELECT 1 FROM saved_scans WHERE owner_id=? AND provider=? AND done=0', params))
        return { rescheduleAt: Date.now() };
      publish(ctx, s);
    });
  } catch (err) {
    if (account(ctx, s.owner, s.provider)?.revision !== s.revision) return;
    const fault = err instanceof SavedSourceError ? err : new SavedSourceError('temporary');
    ctx.db.tx(() => {
      if (fault.kind === 'auth') clearGrant(ctx, s.owner, s.provider);
      if (fault.kind === 'target')
        ctx.db.run('DELETE FROM saved_scans WHERE owner_id=? AND provider=?', params);
      const fallback = fault.kind === 'billing' || fault.kind === 'quota' ? DAY : 15 * 60000;
      const delay = Math.max(60_000, fault.retryAfterMs ?? fallback);
      ctx.db.run(
        'UPDATE saved_accounts SET status=?,last_error=?,next_sync_at=? WHERE owner_id=? AND provider=? AND revision=?',
        [
          fault.kind === 'auth' ? 'needs_reauth' : 'error',
          fault.kind,
          Date.now() + delay,
          ...params,
          s.revision,
        ],
      );
      ctx.events.record(s.owner, 'connection.updated', 'saved_account', s.provider);
    });
  }
}
export function registerSavedJobs(ctx: AppContext) {
  ctx.jobs.register<Scope>(
    JOB,
    async (job) => {
      if (job.ownerId === job.payload.owner) return syncPage(ctx, job.payload);
    },
    { concurrency: 2 },
  );
}
export function maintainSavedCollections(ctx: AppContext) {
  const now = Date.now();
  // YouTube authorizations or cached data which could not be revalidated for 30 days must expire.
  for (const row of ctx.db.all<Account>(
    "SELECT * FROM saved_accounts WHERE provider='youtube' AND status<>'needs_reauth' AND MIN(COALESCE(last_success_at,granted_at),catalog_verified_at)<=?",
    [now - 30 * DAY],
  )) {
    ctx.db.tx(() => {
      clearGrant(ctx, row.owner_id, row.provider);
      ctx.events.record(row.owner_id, 'connection.updated', 'saved_account', row.provider);
    });
  }
  for (const row of ctx.db.all<Account>(
    "SELECT * FROM saved_accounts WHERE status IN ('connected','error') AND next_sync_at<=? AND targets_json<>'[]'",
    [now],
  )) {
    if (!ctx.savedSources[row.provider]) continue;
    const scope: Scope = { owner: row.owner_id, provider: row.provider, revision: row.revision };
    const key = JSON.stringify([scope.owner, scope.provider]);
    ctx.jobs.enqueue(JOB, scope, {
      ownerId: scope.owner,
      dedupeKey: JOB + key,
      serialKey: JOB + key,
      maxAttempts: 1,
    });
  }
}
