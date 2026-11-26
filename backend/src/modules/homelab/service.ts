import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { Errors } from '../../platform/errors.js';
import { newId } from '../../platform/ids.js';
import { bjParts, hhmm, listTimeLabel, toBjIso, toBjIsoOrNull } from '../../platform/time.js';
import { IsoTime } from '../shared.js';

export const OFFLINE_AFTER_MS = 5 * 60_000;
export const SAMPLE_RETENTION_MS = 14 * 24 * 60 * 60_000;

// ---------------------------------------------------------------- rows

export interface DeviceRow {
  id: string;
  owner_id: string;
  agent_key: string;
  name: string;
  kind: 'desktop' | 'laptop' | 'phone' | 'server' | 'other';
  last_seen_at: number | null;
  cpu_percent: number | null;
  cpu_model: string | null;
  gpu_model: string | null;
  mem_used_gb: number | null;
  mem_total_gb: number | null;
  disk_used_gb: number | null;
  disk_total_gb: number | null;
  disks_json: string | null;
  source_note: string;
  is_demo: number;
}

export interface AppRow {
  id: string;
  owner_id: string;
  agent_key: string;
  name: string;
  host_device_id: string | null;
  status: 'up' | 'degraded' | 'down' | 'unknown';
  port_label: string;
  description: string;
  latency_ms: number | null;
  up_since: number | null;
  last_check_at: number | null;
  is_demo: number;
}

export interface EventRow {
  id: string;
  owner_id: string;
  fingerprint: string;
  source: string;
  title: string;
  service: string;
  metric: string;
  unit: string;
  series: string | null;
  device_id: string | null;
  app_id: string | null;
  status: 'firing' | 'resolved';
  summary: string;
  peak_label: string | null;
  current_label: string | null;
  started_at: number;
  resolved_at: number | null;
  updated_at: number;
}

// ---------------------------------------------------------------- labels

const clock = (ms: number, now: number) => {
  const l = listTimeLabel(ms, now);
  const t = hhmm(bjParts(ms).minuteOfDay);
  return l === t ? t : `${l} ${t}`;
};

export function secondsAgoLabel(ms: number | null, now: number): string | null {
  if (ms == null) return null;
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return `${s} 秒前`;
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
  return clock(ms, now);
}

function durationLabel(ms: number): string {
  const m = Math.max(1, Math.round(ms / 60_000));
  if (m < 60) return `${m} 分钟`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} 小时${m % 60 ? ` ${m % 60} 分钟` : ''}`;
  return `${Math.floor(h / 24)} 天 ${h % 24} 小时`;
}

const KIND_LABEL = { desktop: '台式机', laptop: '笔记本', phone: '手机', server: '服务器', other: '设备' } as const;
const APP_STATUS_LABEL = { up: '运行中', degraded: '延迟偏高', down: '已停止', unknown: '未知' } as const;

const round1 = (n: number) => Math.round(n * 10) / 10;

function formatCapacityGb(gb: number): string {
  const safe = Math.max(0, gb);
  return safe >= 1024 ? `${round1(safe / 1024)} TB` : `${round1(safe)} GB`;
}

function formatUsagePairGb(usedGb: number, totalGb: number): string {
  if (totalGb >= 1024) return `${formatCapacityGb(usedGb)} / ${formatCapacityGb(totalGb)}`;
  return `${round1(usedGb)} / ${round1(totalGb)} GB`;
}

export const DiskViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  usedGb: z.number(),
  totalGb: z.number(),
  freeGb: z.number(),
  usedPercent: z.number(),
  label: z.string(),
  freeLabel: z.string(),
});

interface StoredDisk {
  id: string;
  name: string;
  usedGb: number;
  totalGb: number;
}

function parseStoredDisks(raw: string | null | undefined): z.infer<typeof DiskViewSchema>[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: z.infer<typeof DiskViewSchema>[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const d = item as Partial<StoredDisk>;
      if (typeof d.id !== 'string' || !d.id.trim() || typeof d.name !== 'string' || !d.name.trim()) continue;
      if (typeof d.usedGb !== 'number' || typeof d.totalGb !== 'number' || !Number.isFinite(d.usedGb) || !Number.isFinite(d.totalGb)) continue;
      if (d.totalGb <= 0 || d.usedGb < 0 || d.usedGb > d.totalGb) continue;
      const usedGb = round1(d.usedGb);
      const totalGb = round1(d.totalGb);
      const freeGb = Math.max(0, round1(totalGb - usedGb));
      const usedPercent = Math.min(100, Math.max(0, round1((usedGb / totalGb) * 100)));
      out.push({
        id: d.id.trim(),
        name: d.name.trim(),
        usedGb,
        totalGb,
        freeGb,
        usedPercent,
        label: formatUsagePairGb(usedGb, totalGb),
        freeLabel: `剩余 ${formatCapacityGb(freeGb)}`,
      });
    }
    return out;
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------- views

export const DeviceViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(['desktop', 'laptop', 'phone', 'server', 'other']),
  kindLabel: z.string(),
  status: z.enum(['online', 'offline', 'unknown']),
  statusLabel: z.string().describe('在线 / 离线 / 未接入'),
  presenceSource: z
    .enum(['agent', 'network'])
    .nullable()
    .describe('agent = status comes from the device\'s own hardware reports; network = from private-network observation; null = never reported'),
  lastSeenAt: IsoTime.nullable(),
  lastUpdatedLabel: z.string().nullable().describe('最近更新 14:30'),
  cpuPercent: z.number().nullable(),
  cpuModel: z.string().nullable(),
  gpuModel: z.string().nullable(),
  memory: z.object({ usedGb: z.number(), totalGb: z.number(), label: z.string() }).nullable(),
  disk: z.object({ usedGb: z.number(), totalGb: z.number(), label: z.string(), freeLabel: z.string() }).nullable(),
  disks: z.array(DiskViewSchema),
  pendingEvents: z.number().int(),
  sourceNote: z.string().describe('Where the numbers come from; explains missing data when no agent reports'),
  demo: z.boolean(),
  href: z.string(),
});

function devicePresence(ctx: AppContext, d: DeviceRow, now: number) {
  if (d.last_seen_at != null && now - d.last_seen_at <= OFFLINE_AFTER_MS) {
    return { status: 'online' as const, label: '在线', networkAt: null };
  }
  const peer = ctx.db.get<{ connection: string; updated_at: number }>(
    'SELECT connection, updated_at FROM hl_tailnet_nodes WHERE owner_id = ? AND device_id = ? AND is_demo = 0 ORDER BY updated_at DESC LIMIT 1',
    [d.owner_id, d.id],
  );
  if (peer && now - peer.updated_at <= OFFLINE_AFTER_MS) {
    const online = peer.connection !== 'offline';
    return { status: online ? 'online' as const : 'offline' as const, label: online ? '网络在线' : '网络离线', networkAt: peer.updated_at };
  }
  if (d.last_seen_at == null || d.kind === 'phone') {
    const label = peer ? '网络状态待更新' : d.last_seen_at == null ? '未接入' : '最近未上报';
    return { status: 'unknown' as const, label, networkAt: peer?.updated_at ?? null };
  }
  return { status: 'offline' as const, label: '离线', networkAt: null };
}

export function deviceView(ctx: AppContext, d: DeviceRow): z.infer<typeof DeviceViewSchema> {
  const now = ctx.clock.now();
  const presence = devicePresence(ctx, d, now);
  const pending = ctx.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM hl_events WHERE device_id = ? AND status = 'firing'`, [d.id])!.n;
  const disks = parseStoredDisks(d.disks_json);
  const disk = disks.length === 1
    ? { usedGb: disks[0]!.usedGb, totalGb: disks[0]!.totalGb, label: disks[0]!.label, freeLabel: disks[0]!.freeLabel }
    : disks.length > 1
      ? (() => {
          const usedGb = round1(disks.reduce((s, x) => s + x.usedGb, 0));
          const totalGb = round1(disks.reduce((s, x) => s + x.totalGb, 0));
          const freeGb = Math.max(0, round1(totalGb - usedGb));
          return { usedGb, totalGb, label: formatUsagePairGb(usedGb, totalGb), freeLabel: `总剩余 ${formatCapacityGb(freeGb)}` };
        })()
      : d.disk_used_gb != null && d.disk_total_gb
        ? {
            usedGb: d.disk_used_gb,
            totalGb: d.disk_total_gb,
            label: formatUsagePairGb(d.disk_used_gb, d.disk_total_gb),
            freeLabel: `剩余 ${formatCapacityGb(d.disk_total_gb - d.disk_used_gb)}`,
          }
        : null;
  return {
    id: d.id,
    name: d.name,
    kind: d.kind,
    kindLabel: KIND_LABEL[d.kind],
    status: presence.status,
    statusLabel: presence.label,
    presenceSource: presence.networkAt != null ? 'network' : d.last_seen_at != null ? 'agent' : null,
    lastSeenAt: toBjIsoOrNull(d.last_seen_at),
    lastUpdatedLabel: presence.networkAt != null ? `网络观测 ${clock(presence.networkAt, now)}` : d.last_seen_at ? `最近更新 ${clock(d.last_seen_at, now)}` : null,
    cpuPercent: d.cpu_percent,
    cpuModel: d.cpu_model,
    gpuModel: d.gpu_model,
    memory: d.mem_used_gb != null && d.mem_total_gb ? { usedGb: d.mem_used_gb, totalGb: d.mem_total_gb, label: `${d.mem_used_gb} / ${d.mem_total_gb} GB` } : null,
    disk,
    disks,
    pendingEvents: pending,
    sourceNote: presence.networkAt != null ? '网络状态来自私有网络观测。' + (d.last_seen_at ? `性能数据最后上报于 ${toBjIsoOrNull(d.last_seen_at)}。` : '尚未收到本机性能数据。') : d.source_note || (d.last_seen_at ? '本机 Agent 上报' : '尚未接入采集，安装 Agent 或配置上报后显示'),
    demo: d.is_demo === 1,
    href: `/devices/${d.id}`,
  };
}

export const AppFreshnessSchema = z.enum(['live', 'host_offline', 'stale', 'never']);

export const AppViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  host: z.object({ id: z.string(), name: z.string() }).nullable(),
  status: z.enum(['up', 'degraded', 'down', 'unknown']),
  statusLabel: z.string(),
  freshness: AppFreshnessSchema.describe('live = checked within 5 min; host_offline = host device offline; stale = host online but app stopped reporting; never = never checked'),
  lastStatus: z.enum(['up', 'degraded', 'down', 'unknown']).describe('Raw status reported by the latest probe before staleness degradation'),
  latencyMs: z.number().nullable(),
  lastCheckAt: IsoTime.nullable(),
  lastCheckLabel: z.string().nullable().describe('最近检查 14:30'),
  portLabel: z.string().describe('Descriptive only — no addresses are ever returned'),
  uptimeLabel: z.string().nullable(),
  description: z.string(),
  pendingEvents: z.number().int(),
  openEventId: z.string().nullable(),
  demo: z.boolean(),
});

function appFreshness(ctx: AppContext, a: AppRow, hostRow: DeviceRow | undefined, now: number) {
  if (a.last_check_at == null) {
    return { freshness: 'never' as const, status: 'unknown' as const, statusLabel: '未上报' };
  }
  if (a.is_demo === 0 && now - a.last_check_at > OFFLINE_AFTER_MS) {
    const hostOffline = hostRow != null && devicePresence(ctx, hostRow, now).status === 'offline';
    return hostOffline
      ? { freshness: 'host_offline' as const, status: 'unknown' as const, statusLabel: '宿主离线' }
      : { freshness: 'stale' as const, status: 'unknown' as const, statusLabel: '未再上报' };
  }
  return { freshness: 'live' as const, status: a.status, statusLabel: APP_STATUS_LABEL[a.status] };
}

export function appView(ctx: AppContext, a: AppRow): z.infer<typeof AppViewSchema> {
  const now = ctx.clock.now();
  const hostRow = a.host_device_id ? ctx.db.get<DeviceRow>('SELECT * FROM hl_devices WHERE id = ?', [a.host_device_id]) : undefined;
  const open = ctx.db.get<{ id: string }>(`SELECT id FROM hl_events WHERE app_id = ? ORDER BY status = 'firing' DESC, started_at DESC LIMIT 1`, [a.id]);
  const pendingEvents = ctx.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM hl_events WHERE app_id = ? AND status = 'firing'`, [a.id])!.n;
  const state = appFreshness(ctx, a, hostRow, now);
  return {
    id: a.id,
    name: a.name,
    host: hostRow ? { id: hostRow.id, name: hostRow.name } : null,
    status: state.status,
    statusLabel: state.statusLabel,
    freshness: state.freshness,
    lastStatus: a.status,
    latencyMs: a.latency_ms,
    lastCheckAt: toBjIsoOrNull(a.last_check_at),
    lastCheckLabel: a.last_check_at ? `最近检查 ${clock(a.last_check_at, now)}` : null,
    portLabel: a.port_label,
    uptimeLabel: state.freshness === 'live' && a.up_since && a.status !== 'down' ? durationLabel(Math.max(0, (a.last_check_at ?? now) - a.up_since)).replace(/ \d+ 分钟$/, '') : null,
    description: a.description,
    pendingEvents,
    openEventId: open?.id ?? null,
    demo: a.is_demo === 1,
  };
}

export const EventSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  service: z.string(),
  metric: z.string(),
  status: z.enum(['pending', 'recovered']).describe('pending = still firing'),
  statusLabel: z.string(),
  startedAt: IsoTime,
  recoveredAt: IsoTime.nullable(),
  timeLabel: z.string().describe('Latest relevant time: recovery time, else last update'),
  durationLabel: z.string().nullable(),
  summary: z.string(),
  peakLabel: z.string().nullable(),
  currentLabel: z.string().nullable(),
  device: z.object({ id: z.string(), name: z.string() }).nullable(),
  app: z.object({ id: z.string(), name: z.string() }).nullable(),
  source: z.string(),
  href: z.string(),
});

export const EventDetailSchema = EventSummarySchema.extend({
  timeline: z.array(z.object({ at: IsoTime, time: z.string(), kind: z.string(), label: z.string(), detail: z.string() })),
  trend: z
    .object({
      title: z.string(),
      unit: z.string(),
      yMax: z.number(),
      points: z.array(z.object({ at: IsoTime, time: z.string(), value: z.number(), note: z.string().nullable() })),
    })
    .nullable()
    .describe('Only when real samples exist for this event; never synthesised (P0-6)'),
});

const TRANSITION_LABEL = { triggered: '首次触发', updated: '状态更新', resolved: '已恢复', resolved_manually: '手动标记已处理' } as const;

export function eventSummary(ctx: AppContext, e: EventRow): z.infer<typeof EventSummarySchema> {
  const now = ctx.clock.now();
  const device = e.device_id ? ctx.db.get<{ id: string; name: string }>('SELECT id, name FROM hl_devices WHERE id = ?', [e.device_id]) : undefined;
  const app = e.app_id ? ctx.db.get<{ id: string; name: string }>('SELECT id, name FROM hl_apps WHERE id = ?', [e.app_id]) : undefined;
  const last = e.resolved_at ?? e.updated_at;
  const manual = e.status === 'resolved' && ctx.db.get(
    "SELECT 1 FROM hl_event_transitions WHERE event_id = ? AND kind = 'resolved_manually' LIMIT 1", [e.id],
  );
  return {
    id: e.id,
    title: e.title,
    service: e.service,
    metric: e.metric,
    status: e.status === 'firing' ? 'pending' : 'recovered',
    statusLabel: e.status === 'firing' ? '待处理' : manual ? '手动已处理' : '已恢复',
    startedAt: toBjIso(e.started_at),
    recoveredAt: toBjIsoOrNull(e.resolved_at),
    timeLabel: clock(last, now),
    durationLabel: e.resolved_at ? `持续 ${durationLabel(e.resolved_at - e.started_at)}` : null,
    summary: e.summary,
    peakLabel: e.peak_label,
    currentLabel: e.current_label,
    device: device ?? null,
    app: app ?? null,
    source: e.source,
    href: `/events/${e.id}`,
  };
}

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const exp = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((m) => m * exp).find((m) => m >= v * 1.1) ?? 10 * exp;
}

export function sampleTimestamp(ts: number): string {
  const iso = toBjIso(ts);
  const millis = new Date(ts).getUTCMilliseconds();
  return millis ? iso.replace('+08:00', `.${String(millis).padStart(3, '0')}+08:00`) : iso;
}

export function eventDetail(ctx: AppContext, e: EventRow): z.infer<typeof EventDetailSchema> {
  const now = ctx.clock.now();
  const transitions = ctx.db.all<{ at: number; kind: keyof typeof TRANSITION_LABEL; detail: string }>(
    'SELECT at, kind, detail FROM hl_event_transitions WHERE event_id = ? ORDER BY at, rowid',
    [e.id],
  );
  const summary = eventSummary(ctx, e);
  let trend: z.infer<typeof EventDetailSchema>['trend'] = null;
  if (e.series) {
    const end = (e.resolved_at ?? Math.max(now, e.updated_at)) + 10 * 60_000;
    const pts = ctx.db.all<{ ts: number; value: number }>('SELECT ts, value FROM hl_samples WHERE owner_id = ? AND series = ? AND ts BETWEEN ? AND ? ORDER BY ts', [
      e.owner_id, e.series, e.started_at - 15 * 60_000, end,
    ]);
    if (pts.length >= 2) {
      const peak = pts.reduce((a, b) => (b.value > a.value ? b : a));
      const nearest = (t: number) => pts.reduce((a, b) => (Math.abs(b.ts - t) < Math.abs(a.ts - t) ? b : a));
      const trig = nearest(e.started_at);
      const rec = e.resolved_at ? nearest(e.resolved_at) : null;
      const fmt = (v: number) => {
        const num = v !== 0 && Math.abs(v) < 0.01 ? Number(v.toPrecision(3)) : Math.round(v * 100) / 100;
        return `${num} ${e.unit}`.trim();
      };
      trend = {
        title: e.metric || e.title,
        unit: e.unit,
        yMax: niceMax(peak.value),
        points: pts.map((p) => ({
          at: sampleTimestamp(p.ts),
          time: hhmm(bjParts(p.ts).minuteOfDay),
          value: p.value,
          note:
            p === rec ? `${hhmm(bjParts(e.resolved_at!).minuteOfDay)} ${summary.statusLabel}` : p === peak && p !== trig ? `峰值 ${fmt(p.value)}` : p === trig ? `${hhmm(bjParts(e.started_at).minuteOfDay)} 触发` : null,
        })),
      };
    }
  }
  return {
    ...summary,
    timeline: transitions.map((t) => {
      const time = hhmm(bjParts(t.at).minuteOfDay);
      return { at: toBjIso(t.at), time, kind: t.kind, label: `${time} ${TRANSITION_LABEL[t.kind]}`, detail: t.detail };
    }),
    trend,
  };
}

export function getEventRow(ctx: AppContext, ownerId: string, id: string): EventRow {
  const e = ctx.db.get<EventRow>('SELECT * FROM hl_events WHERE id = ? AND owner_id = ?', [id, ownerId]);
  if (!e) throw Errors.notFound('事件');
  return e;
}

// ---------------------------------------------------------------- writes (all must run inside a tx)

export function upsertDevice(ctx: AppContext, ownerId: string, key: string, info: { name?: string; kind?: DeviceRow['kind'] }): DeviceRow {
  const existing = ctx.db.get<DeviceRow>('SELECT * FROM hl_devices WHERE owner_id = ? AND agent_key = ?', [ownerId, key]);
  if (existing) {
    if ((info.name && info.name !== existing.name) || (info.kind && info.kind !== existing.kind)) {
      ctx.db.run('UPDATE hl_devices SET name = ?, kind = ? WHERE id = ?', [info.name ?? existing.name, info.kind ?? existing.kind, existing.id]);
    }
    return ctx.db.get<DeviceRow>('SELECT * FROM hl_devices WHERE id = ?', [existing.id])!;
  }
  const id = newId('dev');
  ctx.db.run(`INSERT INTO hl_devices (id, owner_id, agent_key, name, kind, created_at) VALUES (?, ?, ?, ?, ?, ?)`, [id, ownerId, key, info.name ?? key, info.kind ?? 'other', Date.now()]);
  return ctx.db.get<DeviceRow>('SELECT * FROM hl_devices WHERE id = ?', [id])!;
}

export function upsertApp(ctx: AppContext, ownerId: string, key: string, info: { name?: string; hostDeviceId?: string | null; portLabel?: string; description?: string }): AppRow {
  const existing = ctx.db.get<AppRow>('SELECT * FROM hl_apps WHERE owner_id = ? AND agent_key = ?', [ownerId, key]);
  if (existing) {
    ctx.db.run('UPDATE hl_apps SET name = ?, host_device_id = ?, port_label = ?, description = ? WHERE id = ?', [
      info.name ?? existing.name, info.hostDeviceId !== undefined ? info.hostDeviceId : existing.host_device_id, info.portLabel ?? existing.port_label,
      info.description ?? existing.description, existing.id,
    ]);
    return ctx.db.get<AppRow>('SELECT * FROM hl_apps WHERE id = ?', [existing.id])!;
  }
  const id = newId('app');
  ctx.db.run(`INSERT INTO hl_apps (id, owner_id, agent_key, name, host_device_id, status, port_label, description) VALUES (?, ?, ?, ?, ?, 'unknown', ?, ?)`, [
    id, ownerId, key, info.name ?? key, info.hostDeviceId ?? null, info.portLabel ?? '', info.description ?? '',
  ]);
  return ctx.db.get<AppRow>('SELECT * FROM hl_apps WHERE id = ?', [id])!;
}

export function addSamples(ctx: AppContext, ownerId: string, series: string, points: Array<{ at: number; value: number }>): void {
  for (const p of points) {
    if (!Number.isFinite(p.value)) continue;
    ctx.db.run('INSERT INTO hl_samples (owner_id, series, ts, value) VALUES (?, ?, ?, ?) ON CONFLICT(owner_id, series, ts) DO UPDATE SET value = excluded.value', [ownerId, series, p.at, p.value]);
  }
}

export interface EventSignal {
  fingerprint: string;
  cycleStartedAt?: number;
  source: string;
  status: 'firing' | 'resolved';
  at: number;
  title: string;
  service?: string;
  metric?: string;
  unit?: string;
  series?: string | null;
  deviceId?: string | null;
  appId?: string | null;
  summary?: string;
  detail?: string;
  peakLabel?: string | null;
  currentLabel?: string | null;
}

/**
 * Aggregates repeated signals into one event per incident:
 * firing with no open event → new event (triggered); firing again → `updated` transition;
 * resolved → closes the open event. A resolved signal with nothing open is ignored.
 */
export function applyEventSignal(ctx: AppContext, ownerId: string, s: EventSignal): { eventId: string | null; change: 'opened' | 'updated' | 'resolved' | 'ignored' } {
  const open = ctx.db.get<EventRow>(`SELECT * FROM hl_events WHERE owner_id = ? AND fingerprint = ? AND status = 'firing'`, [ownerId, s.fingerprint]);
  // A replay belongs to its original incident. Older signals must never rewind this fingerprint.
  if (open && s.at < open.updated_at) return { eventId: open.id, change: 'ignored' };
  // A delayed Alertmanager resolution can have a new delivery/end time but an old startsAt.
  if (open && s.status === 'resolved' && s.cycleStartedAt !== undefined && s.cycleStartedAt < open.started_at) {
    return { eventId: open.id, change: 'ignored' };
  }
  if (!open && s.status === 'firing') {
    const last = ctx.db.get<{ resolved_at: number }>(
      "SELECT resolved_at FROM hl_events WHERE owner_id = ? AND fingerprint = ? AND status = 'resolved' ORDER BY resolved_at DESC LIMIT 1",
      [ownerId, s.fingerprint],
    );
    if (last && s.at <= last.resolved_at) return { eventId: null, change: 'ignored' };
  }
  const detail = s.detail?.trim() ? s.detail : s.summary?.trim() ? s.summary : '';
  if (s.status === 'firing') {
    if (!open) {
      const id = newId('evt');
      ctx.db.run(
        `INSERT INTO hl_events (id, owner_id, fingerprint, source, title, service, metric, unit, series, device_id, app_id, status, summary, peak_label, current_label, started_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'firing', ?, ?, ?, ?, ?)`,
        [id, ownerId, s.fingerprint, s.source, s.title, s.service ?? '', s.metric ?? '', s.unit ?? '', s.series ?? null, s.deviceId ?? null, s.appId ?? null,
          s.summary ?? '', s.peakLabel ?? s.currentLabel ?? null, s.currentLabel ?? null, s.at, s.at],
      );
      ctx.db.run('INSERT INTO hl_event_transitions (id, event_id, at, kind, detail) VALUES (?, ?, ?, ?, ?)', [newId('evtt'), id, s.at, 'triggered', detail]);
      ctx.events.record(ownerId, 'homelab.event', 'event', id, { change: 'opened' });
      return { eventId: id, change: 'opened' };
    }
    const lastTransition = ctx.db.get<{ detail: string }>(
      'SELECT detail FROM hl_event_transitions WHERE event_id = ? ORDER BY at DESC, rowid DESC LIMIT 1',
      [open.id],
    );
    const nextSummary = s.summary?.trim() ? s.summary : open.summary;
    const nextCurrent = s.currentLabel?.trim() ? s.currentLabel : open.current_label;
    const nextPeak = s.peakLabel?.trim() ? s.peakLabel : open.peak_label;
    const nextService = s.service?.trim() ? s.service : open.service;
    const nextSeries = s.series ?? open.series;
    const nextUnit = s.unit?.trim() ? s.unit : open.unit;
    const nextMetric = s.metric?.trim() ? s.metric : open.metric;
    const nextDeviceId = s.deviceId ?? open.device_id;
    const nextAppId = s.appId ?? open.app_id;
    const detailChanged = Boolean(s.detail?.trim() && s.detail !== (lastTransition?.detail ?? ''));
    const changed = nextSummary !== open.summary || nextCurrent !== open.current_label || detailChanged;
    const metaChanged =
      nextPeak !== open.peak_label ||
      nextService !== open.service ||
      nextSeries !== open.series ||
      nextUnit !== open.unit ||
      nextMetric !== open.metric ||
      nextDeviceId !== open.device_id ||
      nextAppId !== open.app_id;
    if (s.at === open.updated_at && !changed && !metaChanged) {
      return { eventId: open.id, change: 'ignored' };
    }
    ctx.db.run(
      'UPDATE hl_events SET summary = ?, current_label = ?, peak_label = ?, service = ?, series = ?, unit = ?, metric = ?, device_id = ?, app_id = ?, updated_at = ? WHERE id = ?',
      [nextSummary, nextCurrent, nextPeak, nextService, nextSeries, nextUnit, nextMetric, nextDeviceId, nextAppId, Math.max(s.at, open.updated_at), open.id],
    );
    if (changed) {
      ctx.db.run('INSERT INTO hl_event_transitions (id, event_id, at, kind, detail) VALUES (?, ?, ?, ?, ?)', [newId('evtt'), open.id, s.at, 'updated', detail]);
      ctx.events.record(ownerId, 'homelab.event', 'event', open.id, { change: 'updated' });
    } else if (metaChanged) {
      ctx.events.record(ownerId, 'homelab.event', 'event', open.id, { change: 'updated' });
    }
    return { eventId: open.id, change: 'updated' };
  }
  if (!open) return { eventId: null, change: 'ignored' };
  const nextSummary = s.summary?.trim() ? s.summary : open.summary;
  const nextCurrent = s.currentLabel?.trim() ? s.currentLabel : open.current_label;
  const nextPeak = s.peakLabel?.trim() ? s.peakLabel : open.peak_label;
  const nextService = s.service?.trim() ? s.service : open.service;
  const nextSeries = s.series ?? open.series;
  const nextUnit = s.unit?.trim() ? s.unit : open.unit;
  const nextMetric = s.metric?.trim() ? s.metric : open.metric;
  const nextDeviceId = s.deviceId ?? open.device_id;
  const nextAppId = s.appId ?? open.app_id;
  ctx.db.run(
    `UPDATE hl_events SET status = 'resolved', resolved_at = ?, summary = ?, current_label = ?, peak_label = ?, service = ?, series = ?, unit = ?, metric = ?, device_id = ?, app_id = ?, updated_at = ? WHERE id = ?`,
    [s.at, nextSummary, nextCurrent, nextPeak, nextService, nextSeries, nextUnit, nextMetric, nextDeviceId, nextAppId, s.at, open.id],
  );
  ctx.db.run('INSERT INTO hl_event_transitions (id, event_id, at, kind, detail) VALUES (?, ?, ?, ?, ?)', [newId('evtt'), open.id, s.at, 'resolved', detail]);
  ctx.events.record(ownerId, 'homelab.event', 'event', open.id, { change: 'resolved' });
  return { eventId: open.id, change: 'resolved' };
}

/** Marks devices that stopped reporting as offline events (and clears them when they return). */
export function sweepHomelab(ctx: AppContext): void {
  const now = ctx.clock.now();
  ctx.db.tx(() => {
    for (const d of ctx.db.all<DeviceRow>('SELECT * FROM hl_devices WHERE is_demo = 0 AND last_seen_at IS NOT NULL')) {
      const presence = devicePresence(ctx, d, now);
      const stale = presence.status === 'offline';
      const fp = `device-offline:${d.id}`;
      const open = ctx.db.get('SELECT 1 FROM hl_events WHERE owner_id = ? AND fingerprint = ? AND status = ?', [d.owner_id, fp, 'firing']);
      if (stale && !open) {
        applyEventSignal(ctx, d.owner_id, { fingerprint: fp, source: 'sweeper', status: 'firing', at: d.last_seen_at! + OFFLINE_AFTER_MS, title: `${d.name} 离线`, service: 'agent', metric: '心跳', deviceId: d.id, summary: `超过 5 分钟没有收到 ${d.name} 的上报` });
      } else if (presence.status === 'online' && open) {
        applyEventSignal(ctx, d.owner_id, { fingerprint: fp, source: 'sweeper', status: 'resolved', at: presence.networkAt ?? d.last_seen_at!, title: `${d.name} 离线`, summary: `${d.name} 已恢复上报` });
      }
    }
    ctx.db.run('DELETE FROM hl_samples WHERE ts < ?', [now - SAMPLE_RETENTION_MS]);
  });
}
