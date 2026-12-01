import type { AppContext } from '../../context.js';
import { resolveOwnerModelClient } from '../ai/model-resolver.js';
import { sourceStatus } from '../ai/source-access.js';
import { readMailBody } from '../mail/sync.js';
import { resolveDreamRecord, type DreamRecord } from './dream-evidence.js';

export async function hydrateDreamMail(
  ctx: AppContext,
  owner: string,
  now: number,
  records: DreamRecord[],
  active: () => void,
  unavailable: (domain: string) => void,
  tool: (name: string) => void,
) {
  const incomplete = new Set<string>();
  const unopened = records.filter((r) => r.needsBody && r.at >= now - 86_400_000 && r.at <= now);
  if (!unopened.length) return incomplete;
  const allowed = resolveOwnerModelClient(ctx, owner).client !== null;
  for (const r of unopened) {
    active();
    const ref = r.pointer.refs.find((ref) => ref.kind === 'email');
    if (!allowed || !ref || sourceStatus(ctx, owner, ref) !== 'readable') {
      incomplete.add(r.id);
      unavailable('email');
      continue;
    }
    // Only this currently authorized local pointer reaches the read-only source adapter. Its
    // server-side membership and credentials recheck fences disconnects while the body is in flight.
    try {
      tool('read_mail_body');
      await readMailBody(ctx, owner, ref.id);
    } catch {
      incomplete.add(r.id);
      unavailable('email');
      continue;
    }
    active();
    const current = resolveDreamRecord(ctx, owner, r.pointer);
    if (!current || current.needsBody || sourceStatus(ctx, owner, ref) !== 'readable') {
      incomplete.add(r.id);
      unavailable('email');
      continue;
    }
    Object.assign(r, current, { id: r.id });
  }
  return incomplete;
}
