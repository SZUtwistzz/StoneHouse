import type { AppContext } from '../../context.js';
import { personalRecord } from '../ai/personal-reads.js';
import type { Evidence } from './pi-workspace.js';

// A delegated original is resolved from the server's task pointer. An absent or
// mismatched original grants no access to a historical task title or instruction.
export function taskOriginal(ctx: AppContext, ownerId: string, id: string): Evidence | null | undefined {
  const pointer = ctx.db.get<{ href: string; account: string; blocked: number }>(
    `SELECT t.source->>'href' AS href,
    t.source->>'connectionId' AS account,a.private_input AS blocked FROM tasks t
    JOIN personal_agent_tasks a ON a.task_id=t.id AND a.owner_id=t.owner_id
    WHERE t.owner_id=? AND t.id=? AND t.source->>'type' IN ('email','message')`,
    [ownerId, id],
  );
  if (!pointer) return undefined;
  if (pointer.blocked) return null;
  try {
    const original = personalRecord(ctx, ownerId, pointer.href);
    return original?.sourceRefs?.[0]?.accountId === pointer.account ? original : null;
  } catch {
    return null;
  }
}
