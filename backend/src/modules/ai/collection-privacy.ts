import type { AppContext } from '../../context.js';
import { Errors } from '../../platform/errors.js';
import type { ItemRow } from '../collections/service.js';
import { privateSavedItem } from '../collections/saved-store.js';

const visibleRows = `SELECT i.* FROM collection_items i WHERE i.owner_id=? AND NOT ${privateSavedItem}`;

export function aiCollectionRows(ctx: AppContext, ownerId: string): ItemRow[] {
  return ctx.db.all<ItemRow>(`${visibleRows} ORDER BY i.saved_at DESC LIMIT 60`, [ownerId]);
}

export function aiCollectionById(ctx: AppContext, ownerId: string, itemId: string): ItemRow {
  const row = ctx.db.get<ItemRow>(`${visibleRows} AND i.id=?`, [ownerId, itemId]);
  if (!row) throw Errors.notFound('收藏');
  return row;
}

export function isPrivateCollection(ctx: AppContext, ownerId: string, itemId: string): boolean {
  return !!ctx.db.get(`SELECT 1 FROM collection_items i WHERE i.owner_id=? AND i.id=? AND ${privateSavedItem}`, [ownerId, itemId]);
}

/** The client includes prior turns and a route. Neither may reintroduce known private source context. */
export function mentionsPrivateCollection(ctx: AppContext, ownerId: string, value: string): boolean {
  if (!value) return false;
  const text = value.toLowerCase();
  const words = new Set(text.split(/[^a-z0-9_-]+/));
  const refs = ctx.db.all<{ id: string; title: string; url: string }>(`
    SELECT i.id, i.title, i.canonical_url AS url FROM (
      SELECT item_id FROM saved_managed_items UNION SELECT item_id FROM saved_members WHERE owner_id=$owner
    ) protected JOIN collection_items i ON i.id=protected.item_id
      WHERE i.owner_id=$owner AND (instr(lower($value),lower(i.id))>0 OR instr(lower($value),lower(NULLIF(i.title,'')))>0
          OR instr(lower($value),lower(i.canonical_url))>0)
    UNION ALL
    SELECT s.entry_id, s.target_id, '' FROM saved_members s WHERE s.owner_id=$owner
      AND (instr(lower($value),lower(s.entry_id))>0 OR instr(lower($value),lower(s.target_id))>0)
    UNION ALL
    SELECT target.value->>'id', target.value->>'name', '' FROM saved_accounts a, json_each(a.targets_json) target
      WHERE a.owner_id=$owner AND (instr(lower($value),lower(NULLIF(target.value->>'name','')))>0
        OR instr(lower($value),lower(NULLIF(target.value->>'id','')))>0)`, { owner: ownerId, value });
  return refs.some(row => [row.id, row.title, row.url].some(ref => {
    if (!ref) return false;
    const term = ref.toLowerCase();
    // “LL” is YouTube's liked playlist. Ordinary words such as “hello” are unrelated.
    return /^[a-z0-9_-]{1,8}$/.test(term) ? words.has(term) : text.includes(term);
  }));
}
