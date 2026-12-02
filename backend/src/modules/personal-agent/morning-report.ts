import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { bjDateAt, bjParts, parseHHmm } from '../../platform/time.js';
import { getDaySettings } from './day-settings.js';
import { hasCurrentUrgency } from './quiet.js';

const day = 86_400_000;
const integer = z.number().int().nonnegative();
export const ReportWindow = z.enum(['night', '24h']);
export const MorningReport = z.object({
  window: ReportWindow,
  startAt: integer,
  endAt: integer,
  windowMs: integer,
  sleepingMs: integer,
  sleepingBps: integer,
  activeMs: integer,
  unknownMs: integer,
  dreamingCount: integer,
  partialDreams: integer,
  deliveredCount: integer,
  quietCount: integer,
  costCents: integer,
  pendingCharges: integer,
  summary: z.string(),
  sleepLabel: z.string(),
  costLabel: z.string(),
  activity: z.enum(['idle', 'dreaming', 'urgent']),
});
type Interval = { at: number; duration: number; unknown: number };

// A run and its individual model calls may overlap each other and other tasks. A known active
// interval wins over unknown usage; unknown usage never increases the amount reported as asleep.
function coverage(start: number, end: number, spans: Interval[]) {
  const edges: { at: number; active: number; unknown: number }[] = [];
  for (const span of spans) {
    const from = Math.max(start, span.at),
      to = Math.min(end, span.at + span.duration);
    if (to <= from) continue;
    const active = span.unknown ? 0 : 1,
      unknown = span.unknown ? 1 : 0;
    edges.push({ at: from, active, unknown }, { at: to, active: -active, unknown: -unknown });
  }
  edges.sort((a, b) => a.at - b.at);
  let active = 0,
    unknown = 0,
    activeMs = 0,
    unknownMs = 0,
    last = start;
  for (const edge of edges) {
    if (active) activeMs += edge.at - last;
    else if (unknown) unknownMs += edge.at - last;
    active += edge.active;
    unknown += edge.unknown;
    last = edge.at;
  }
  return { activeMs, unknownMs, sleepingMs: end - start - activeMs - unknownMs };
}

function durationLabel(ms: number) {
  const minutes = Math.floor(ms / 60_000);
  const hours = Math.floor(minutes / 60);
  return hours ? hours + ' 小时' + (minutes % 60 ? ' ' + (minutes % 60) + ' 分钟' : '') : minutes + ' 分钟';
}

export function morningReport(ctx: AppContext, owner: string, window: z.infer<typeof ReportWindow>) {
  const now = ctx.clock.now(),
    wall = Date.now(),
    settings = getDaySettings(ctx, owner);
  const date = bjParts(now).date;
  let startAt = now - day,
    endAt = now;
  if (window === 'night') {
    startAt = bjDateAt(date, parseHHmm(settings.quietStart));
    if (startAt > now) startAt -= day;
    endAt = bjDateAt(bjParts(startAt).date, parseHHmm(settings.quietEnd));
    if (endAt <= startAt) endAt += day;
    endAt = Math.min(now, endAt);
  }
  const windowMs = endAt - startAt;
  // created_at is business time, latencies use elapsed wall time. This also works with a pinned demo clock.
  const runs = ctx.db.all<Interval>(
    `SELECT created_at AS at, COALESCE(latency_ms,MAX(0,?-started_at)) AS duration,
    input_tokens IS NULL OR output_tokens IS NULL AS unknown FROM personal_agent_runs
    WHERE owner_id=? AND mode IN ('review','execute','dreaming') AND created_at<? AND created_at+COALESCE(latency_ms,MAX(0,?-started_at))>?
    AND (input_tokens>0 OR output_tokens>0 OR (rounds>0 AND (input_tokens IS NULL OR output_tokens IS NULL)))`,
    [wall, owner, endAt, wall, startAt],
  );
  const background = "((task GLOB 'pi.*' AND task <> 'pi.chat') OR task GLOB 'housebot_*')";
  const charges = ctx.db.all<Interval>(
    `SELECT created_at AS at, COALESCE(meter_elapsed_ms,MAX(0,?-meter_started_at)) AS duration,
    charged_microcents IS NULL AS unknown FROM ai_model_charges WHERE owner_id=? AND ` +
      background +
      `
    AND meter_started_at IS NOT NULL AND created_at<? AND created_at+COALESCE(meter_elapsed_ms,MAX(0,?-meter_started_at))>?
    AND (input_tokens>0 OR output_tokens>0 OR charged_microcents IS NULL)`,
    [wall, owner, endAt, wall, startAt],
  );
  const times = coverage(startAt, endAt, [...runs, ...charges]);
  const bounds = [owner, startAt, endAt];
  const n = (sql: string) => ctx.db.get<{ n: number }>(sql, bounds)!.n;
  const dreamingCount = n(
    "SELECT COUNT(*) AS n FROM personal_agent_runs WHERE owner_id=? AND created_at>=? AND created_at<? AND mode='dreaming'",
  );
  const partialDreams =
    n(`SELECT COUNT(*) AS n FROM personal_agent_dream_days d JOIN personal_agent_runs r ON r.id=d.run_id
    WHERE d.owner_id=? AND r.created_at>=? AND r.created_at<? AND r.status!='running' AND d.coverage!='complete'`);
  const deliveredCount =
    n(`SELECT COUNT(*) AS n FROM personal_agent_revisions r JOIN personal_agent_tasks t ON t.task_id=r.task_id
    WHERE t.owner_id=? AND r.created_at>=? AND r.created_at<?`);
  const quietCount =
    n(`SELECT COUNT(*) AS n FROM personal_agent_outbox WHERE owner_id=? AND created_at>=? AND created_at<?
    AND kind!='digest' AND quiet_until>0 AND urgent_at IS NULL`);
  const bill = ctx.db.get<{ micro: number; pending: number }>(
    `SELECT COALESCE(SUM(charged_microcents),0) AS micro,
    COUNT(*)-COUNT(charged_microcents) AS pending FROM ai_model_charges WHERE owner_id=? AND created_at>=? AND created_at<? AND ` +
      background,
    bounds,
  )!;
  const costCents = Math.round(bill.micro / 1_000_000);
  const sleepingBps = windowMs ? Math.round((times.sleepingMs / windowMs) * 10_000) : 0;
  const percent =
    sleepingBps === 10_000 && times.sleepingMs < windowMs ? '>99.99%' : (sleepingBps / 100).toFixed(2) + '%';
  const dreaming = ctx.db.get(
    "SELECT 1 FROM personal_agent_runs WHERE owner_id=? AND mode='dreaming' AND status='running' AND created_at>=? LIMIT 1",
    [owner, now - day],
  );
  const activity = hasCurrentUrgency(ctx, owner, now)
    ? ('urgent' as const)
    : dreaming
      ? ('dreaming' as const)
      : ('idle' as const);
  return {
    window,
    startAt,
    endAt,
    windowMs,
    ...times,
    sleepingBps,
    dreamingCount,
    partialDreams,
    deliveredCount,
    quietCount,
    costCents,
    pendingCharges: bill.pending,
    activity,
    summary: '整理 ' + dreamingCount + ' 次 · 交付 ' + deliveredCount + ' 份 · 静音 ' + quietCount + ' 条',
    sleepLabel: durationLabel(times.sleepingMs) + '（' + percent + '）',
    costLabel: costCents + ' 分' + (bill.pending ? ' · ' + bill.pending + ' 笔待结算' : ''),
  };
}
