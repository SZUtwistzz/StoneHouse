import { z } from 'zod';
import { bjParts, hhmm, daysBetween } from '../platform/time.js';

export const IsoTime = z.string().describe('ISO 8601 with +08:00 offset (Beijing time)');

/** Where a fact came from, so every important conclusion can be traced back to its source. */
export const ProvenanceSchema = z.object({
  connectionId: z.string().nullable(),
  provider: z.string().describe('changke | wechat | feishu | gmail | ics | manual …'),
  sourceName: z.string().describe('Display name, e.g. 深圳大学畅课'),
  syncedAt: IsoTime.nullable(),
  freshness: z
    .enum(['live', 'cached', 'snapshot', 'manual'])
    .describe('live = last sync of this scope succeeded; cached = last attempt failed, showing cache; snapshot = one-off file import; manual = entered by the owner'),
  demo: z.boolean().describe('true when the data comes from a demo/mock adapter, not a real account'),
  sourceUrl: z.string().nullable(),
});
export type Provenance = z.infer<typeof ProvenanceSchema>;

export const IdParams = z.object({ id: z.string().min(1).max(64) });

/** `刚刚` · `3 分钟前` · `今天 12:40` · `昨天 22:03` · `11 月 17 日` */
export function agoLabel(ms: number | null, now: number): string | null {
  if (ms == null) return null;
  const diff = now - ms;
  if (diff < 60_000 && diff > -60_000) return '刚刚';
  if (diff > 0 && diff < 60 * 60_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  const t = bjParts(ms);
  const d = daysBetween(bjParts(now).date, t.date);
  if (d === 0) return `今天 ${hhmm(t.minuteOfDay)}`;
  if (d === -1) return `昨天 ${hhmm(t.minuteOfDay)}`;
  return `${t.month} 月 ${t.day} 日`;
}

/** 提前 30 分钟 · 提前 2 小时 · 提前 1 天 · 不提醒 */
export function reminderLabel(minutes: number | null): string {
  if (minutes == null) return '不提醒';
  if (minutes === 0) return '到点提醒';
  if (minutes % 1440 === 0) return `提前 ${minutes / 1440} 天`;
  if (minutes % 60 === 0) return `提前 ${minutes / 60} 小时`;
  return `提前 ${minutes} 分钟`;
}

export function parseJson<T>(s: string | null | undefined, fallback: T): T {
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}
