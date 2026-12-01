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
