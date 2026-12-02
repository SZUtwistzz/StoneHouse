import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { resetDreamSchedule } from './dream-schedule.js';
import { Errors } from '../../platform/errors.js';

const localTime = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const fields = z.object({
  dreamingEnabled: z.boolean(),
  dreamAt: localTime,
  quietEnabled: z.boolean(),
  quietStart: localTime,
  quietEnd: localTime,
});
export const DaySettings = fields.extend({ version: z.number().int().positive() });
export const DaySettingsPatch = fields
  .partial()
  .strict()
  .refine((p) => Object.keys(p).length > 0);
export type DaySettings = z.infer<typeof DaySettings>;
const defaults: DaySettings = {
  dreamingEnabled: true,
  dreamAt: '04:00',
  quietEnabled: true,
  quietStart: '23:00',
  quietEnd: '07:30',
  version: 1,
};

export function getDaySettings(ctx: AppContext, owner: string): DaySettings {
  const row = ctx.db.get<{
    dreaming_enabled: number;
    dream_at: string;
    quiet_enabled: number;
    quiet_start: string;
    quiet_end: string;
    version: number;
  }>('SELECT * FROM personal_agent_day_settings WHERE owner_id=?', [owner]);
  return row
    ? {
        dreamingEnabled: !!row.dreaming_enabled,
        dreamAt: row.dream_at,
        quietEnabled: !!row.quiet_enabled,
        quietStart: row.quiet_start,
        quietEnd: row.quiet_end,
        version: row.version,
      }
    : { ...defaults };
}

export function updateDaySettings(
  ctx: AppContext,
  owner: string,
  patch: z.infer<typeof DaySettingsPatch>,
  version: number | null,
) {
  return ctx.db.tx(() => {
    const current = getDaySettings(ctx, owner);
    if (version !== null && current.version !== version) throw Errors.versionConflict(current);
    const next = { ...current, ...patch, version: current.version + 1 };
    if (next.quietStart === next.quietEnd)
      throw Errors.validation([{ path: 'quietEnd', message: '开始与结束时间必须不同。' }]);
    ctx.db.run(
      `INSERT INTO personal_agent_day_settings(owner_id,dreaming_enabled,dream_at,quiet_enabled,quiet_start,quiet_end,version)
      VALUES(?,?,?,?,?,?,?) ON CONFLICT(owner_id) DO UPDATE SET dreaming_enabled=excluded.dreaming_enabled,
      dream_at=excluded.dream_at,quiet_enabled=excluded.quiet_enabled,quiet_start=excluded.quiet_start,
      quiet_end=excluded.quiet_end,version=excluded.version`,
      [owner, next.dreamingEnabled, next.dreamAt, next.quietEnabled, next.quietStart, next.quietEnd, next.version],
    );
    if (next.dreamingEnabled !== current.dreamingEnabled || next.dreamAt !== current.dreamAt)
      resetDreamSchedule(ctx, owner, next.dreamingEnabled, next.dreamAt);
    ctx.events.record(owner, 'assistant.updated', 'owner', owner);
    return next;
  });
}
