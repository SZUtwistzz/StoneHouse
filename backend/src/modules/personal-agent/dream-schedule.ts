import type { AppContext } from '../../context.js';
import { bjDateAt, bjParts, parseHHmm } from '../../platform/time.js';

const day = 86_400_000;
function latestSlot(now: number, at: string) {
  const today = bjDateAt(bjParts(now).date, parseHHmm(at));
  return today <= now ? today : today - day;
}
export function resetDreamSchedule(ctx: AppContext, owner: string, enabled: boolean, at: string) {
  const now = ctx.clock.now(),
    latest = latestSlot(now, at);
  const next = latest === now ? now : latest + day;
  ctx.db.run(
    `INSERT INTO personal_agent_dream_schedule(owner_id,dream_at,next_due) VALUES(?,?,?)
    ON CONFLICT(owner_id) DO UPDATE SET dream_at=excluded.dream_at,next_due=excluded.next_due`,
    [owner, at, enabled ? next : null],
  );
}

export function dueDreamSlot(ctx: AppContext, owner: string, at: string, now: number): number | undefined {
  type Checkpoint = { dream_at: string; next_due: number | null };
  const query = 'SELECT dream_at,next_due FROM personal_agent_dream_schedule WHERE owner_id=?';
  let row = ctx.db.get<Checkpoint>(query, [owner]);
  const latest = latestSlot(now, at);
  // A brand-new installation can join a current slot for one hour. An existing installation
  // recovers exactly the latest scheduled slot even after a long outage; older slots are skipped.
  if (!row) {
    ctx.db.run('INSERT OR IGNORE INTO personal_agent_dream_schedule VALUES(?,?,?)', [
      owner,
      at,
      now - latest < 3_600_000 ? latest : latest + day,
    ]);
    row = ctx.db.get<Checkpoint>(query, [owner])!;
  }
  if (row.dream_at !== at || row.next_due === null) {
    resetDreamSchedule(ctx, owner, true, at);
    row = ctx.db.get<Checkpoint>(query, [owner])!;
  }
  return row.next_due !== null && row.next_due <= now ? latest : undefined;
}
