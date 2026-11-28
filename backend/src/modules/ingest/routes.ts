import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { sha256 } from '../../platform/crypto.js';
import { AppError, Errors } from '../../platform/errors.js';
import { errorResponses } from '../../platform/http.js';
import { newId, randomToken } from '../../platform/ids.js';
import { RateLimiter } from '../../platform/ratelimit.js';
import { bjParts, toBjIso, toBjIsoOrNull } from '../../platform/time.js';
import { IdParams } from '../shared.js';
import {
  OFFLINE_AFTER_MS,
  addSamples,
  applyEventSignal,
  upsertApp,
  upsertDevice,
  type AppRow,
  type DeviceRow,
} from '../homelab/service.js';
import { ProxyReportSchema, applyProxyReport, takePendingCheck } from '../homelab/proxy.js';
import { insertFootprint, upsertHealthDay, upsertHealthHours } from '../life/routes.js';
import { syncCelebrations } from '../footprints/stats.js';
import { OverlandBatch, OwnTracksMessage, fromOverland, fromOwnTracks, storePoints } from '../footprints/locations.js';

const SCOPES = ['homelab', 'health', 'footprints', 'locations'] as const;
type Scope = (typeof SCOPES)[number];

const Time = z.string().datetime({ offset: true });
const Key = z.string().regex(/^[A-Za-z0-9_.:-]{1,64}$/);
const DeviceIdentity = z.object({ key: Key, name: z.string().max(60).optional(), kind: z.enum(['desktop', 'laptop', 'phone', 'server', 'other']).optional() });
const DiskInput = z.object({
  id: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(60),
  usedGb: z.number().min(0),
  totalGb: z.number().positive(),
}).refine((d) => d.usedGb <= d.totalGb, { message: 'usedGb 不能大于 totalGb' });
const SeriesKey = z.string().regex(/^(custom|app|device|path):[A-Za-z0-9_.:-]{1,120}$/);
const SERIES_RE = /^(custom|app|device|path):[A-Za-z0-9_.:-]{1,120}$/;
const DateStr = z.iso.date();
const ingestLimiter = new RateLimiter(600, 60_000);

/**
 * Ingest endpoints authenticate with *scoped ingest tokens*, never the owner's session:
 * an agent on a home machine or an iOS Shortcut can push data but cannot read anything.
 * All writes are natural upserts (device key, sample timestamp, event fingerprint, date),
 * so agents can safely retry.
 */
function authIngest(ctx: AppContext, req: FastifyRequest, scope: Scope): string {
  const h = req.headers.authorization;
  const token = h?.startsWith('Bearer ') ? h.slice(7).trim() : undefined;
  if (!token) throw Errors.unauthenticated();
  const row = ctx.db.get<{ id: string; owner_id: string; scopes: string; revoked_at: number | null; last_used_at: number | null }>(
    'SELECT id, owner_id, scopes, revoked_at, last_used_at FROM ingest_tokens WHERE token_hash = ?',
    [sha256(token)],
  );
  if (!row || row.revoked_at) throw Errors.unauthenticated();
  if (!(JSON.parse(row.scopes) as string[]).includes(scope)) {
    throw new AppError(403, 'TOKEN_SCOPE', `这个上报令牌没有「${scope}」权限`, { nextAction: { kind: 'none' } });
  }
  const wait = ingestLimiter.check(row.id);
  if (wait) throw Errors.rateLimited(wait);
  if (!row.last_used_at || Date.now() - row.last_used_at > 60_000) ctx.db.run('UPDATE ingest_tokens SET last_used_at = ? WHERE id = ?', [Date.now(), row.id]);
  return row.owner_id;
}

const at = (ctx: AppContext, iso?: string) => (iso ? Date.parse(iso) : ctx.clock.now());
const Ok = z.object({ ok: z.literal(true), accepted: z.number().int() });

export function registerIngestRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const ingest = { public: true, idempotency: false as const };

  // ---------------- token management (owner session) ----------------
  r.post('/v1/ingest-tokens', {
    schema: {
      tags: ['ingest'],
      summary: '创建上报令牌（只返回一次）。用于 Homelab Agent、iOS 快捷指令',
      body: z.object({ name: z.string().trim().min(1).max(60), scopes: z.array(z.enum(SCOPES)).min(1) }),
      response: {
        201: z.object({ id: z.string(), token: z.string(), scopes: z.array(z.string()) }),
        200: z.object({ id: z.string(), scopes: z.array(z.string()) }).describe('同一创建动作已完成，密钥只在首次响应中显示'),
        ...errorResponses,
      },
    },
    handler: async (req, reply) => {
      const scopes = [...new Set(req.body.scopes)];
      const key = req.idem!.key;
      const result = ctx.db.tx(() => {
        // The token remembers its creation action even after the generic response cache expires.
        const existing = ctx.db.get<{ id: string; scopes: string; name: string }>(
          'SELECT id, scopes, name FROM ingest_tokens WHERE owner_id = ? AND creation_key = ?', [req.ownerId, key],
        );
        if (existing) {
          if (existing.name !== req.body.name || existing.scopes !== JSON.stringify(scopes)) throw Errors.idempotencyMismatch();
          return { id: existing.id, scopes };
        }
        const token = `shi_${randomToken(32)}`;
        const id = newId('itk');
        const now = Date.now();
        ctx.db.run('INSERT INTO ingest_tokens (id, owner_id, name, token_hash, scopes, created_at, creation_key) VALUES (?, ?, ?, ?, ?, ?, ?)',
          [id, req.ownerId, req.body.name, sha256(token), JSON.stringify(scopes), now, key]);
        // Commit the replay receipt with the token hash. A crash cannot mint a second token.
        ctx.db.run('UPDATE idempotency_keys SET status_code = 200, response_body = ?, completed_at = ? WHERE owner_id = ? AND key = ?',
          [JSON.stringify({ id, scopes }), now, req.ownerId, key]);
        return { id, token, scopes };
      });
      reply.header('cache-control', 'no-store');
      if ('token' in result && result.token) return reply.status(201).send({ id: result.id, token: result.token, scopes });
      return reply.status(200).send({ id: result.id, scopes });
    },
  });

  r.get('/v1/ingest-tokens', {
    schema: {
      tags: ['ingest'],
      response: { 200: z.object({ items: z.array(z.object({ id: z.string(), name: z.string(), scopes: z.array(z.string()), createdAt: z.string(), lastUsedAt: z.string().nullable() })) }), ...errorResponses },
    },
    handler: async (req) => ({
      items: ctx.db
        .all<{ id: string; name: string; scopes: string; created_at: number; last_used_at: number | null }>(
          'SELECT * FROM ingest_tokens WHERE owner_id = ? AND revoked_at IS NULL ORDER BY created_at',
          [req.ownerId],
        )
        .map((t) => ({ id: t.id, name: t.name, scopes: JSON.parse(t.scopes) as string[], createdAt: toBjIso(t.created_at), lastUsedAt: toBjIsoOrNull(t.last_used_at) })),
    }),
  });

  r.delete('/v1/ingest-tokens/:id', {
    schema: { tags: ['ingest'], params: IdParams, response: { 200: z.object({ ok: z.literal(true) }), ...errorResponses } },
    config: { idempotency: false },
    handler: async (req) => {
      if (!ctx.db.run('UPDATE ingest_tokens SET revoked_at = ? WHERE id = ? AND owner_id = ? AND revoked_at IS NULL', [Date.now(), req.params.id, req.ownerId]).changes) {
        throw Errors.notFound('上报令牌');
      }
      return { ok: true as const };
    },
  });

  // ---------------- homelab ----------------
  r.post('/v1/ingest/homelab/inventory', {
    config: ingest,
    schema: {
      tags: ['ingest'],
      summary: '登记设备清单，保留真实心跳与最后采样',
      body: z.object({ devices: z.array(DeviceIdentity).min(1).max(100) }),
      response: { 200: Ok, ...errorResponses },
    },
    handler: async (req) => {
      const ownerId = authIngest(ctx, req, 'homelab');
      ctx.db.tx(() => {
        for (const device of req.body.devices) upsertDevice(ctx, ownerId, device.key, device);
        ctx.events.record(ownerId, 'homelab.device', 'device', req.body.devices[0]!.key);
      });
      return { ok: true as const, accepted: req.body.devices.length };
    },
  });

  r.post('/v1/ingest/homelab/heartbeat', {
    config: ingest,
    schema: {
      tags: ['ingest'],
      summary: 'Agent 心跳：设备指标 + 本机应用状态。应用转为 down 会自动开启事件，恢复后自动关闭',
      body: z.object({
        device: DeviceIdentity,
        at: Time.optional(),
        cpuModel: z.string().trim().min(1).max(160).optional(),
        gpuModel: z.string().trim().min(1).max(160).optional(),
        cpuPercent: z.number().min(0).max(100).optional(),
        memUsedGb: z.number().min(0).optional(),
        memTotalGb: z.number().min(0).optional(),
        diskUsedGb: z.number().min(0).optional(),
        diskTotalGb: z.number().min(0).optional(),
        disks: z.array(DiskInput).min(1).max(32).optional(),
        apps: z
          .array(z.object({ key: Key, name: z.string().max(60).optional(), status: z.enum(['up', 'degraded', 'down']), latencyMs: z.number().min(0).optional(), portLabel: z.string().max(60).optional(), description: z.string().max(200).optional() }))
          .max(100)
          .default([]),
      }),
      response: { 200: Ok, ...errorResponses },
    },
    handler: async (req) => {
      const ownerId = authIngest(ctx, req, 'homelab');
      const b = req.body;
      const t = at(ctx, b.at);
      ctx.db.tx(() => {
        const prevDevice = ctx.db.get<DeviceRow>('SELECT * FROM hl_devices WHERE owner_id = ? AND agent_key = ?', [ownerId, b.device.key]);
        const isLatestDevice = !prevDevice || prevDevice.last_seen_at == null || t >= prevDevice.last_seen_at;
        const d = prevDevice && !isLatestDevice
          ? prevDevice
          : upsertDevice(ctx, ownerId, b.device.key, { name: b.device.name, kind: b.device.kind });
        if (isLatestDevice) {
          let nextDiskUsed = b.diskUsedGb ?? null;
          let nextDiskTotal = b.diskTotalGb ?? null;
          let nextDisksJson: string | null = null;
          let updateDisksJson = false;
          if (b.disks && b.disks.length > 0) {
            const seenIds = new Set<string>();
            const deduped = [];
            for (const item of b.disks) {
              if (seenIds.has(item.id)) continue;
              seenIds.add(item.id);
              deduped.push({
                id: item.id,
                name: item.name,
                usedGb: Math.round(item.usedGb * 10) / 10,
                totalGb: Math.round(item.totalGb * 10) / 10,
              });
            }
            nextDiskUsed = Math.round(deduped.reduce((s, x) => s + x.usedGb, 0) * 10) / 10;
            nextDiskTotal = Math.round(deduped.reduce((s, x) => s + x.totalGb, 0) * 10) / 10;
            nextDisksJson = JSON.stringify(deduped);
            updateDisksJson = true;
          } else if (b.diskUsedGb != null && b.diskTotalGb != null) {
            nextDisksJson = null;
            updateDisksJson = true;
          }
          ctx.db.run(
            `UPDATE hl_devices SET last_seen_at = ?, cpu_percent = COALESCE(?, cpu_percent), mem_used_gb = COALESCE(?, mem_used_gb),
               mem_total_gb = COALESCE(?, mem_total_gb), disk_used_gb = COALESCE(?, disk_used_gb), disk_total_gb = COALESCE(?, disk_total_gb),
               disks_json = CASE WHEN ? = 1 THEN ? ELSE disks_json END,
               cpu_model = COALESCE(?, cpu_model), gpu_model = COALESCE(?, gpu_model),
               source_note = '本机 Agent 上报', is_demo = 0 WHERE id = ?`,
            [t, b.cpuPercent ?? null, b.memUsedGb ?? null, b.memTotalGb ?? null, nextDiskUsed, nextDiskTotal, updateDisksJson ? 1 : 0, nextDisksJson, b.cpuModel ?? null, b.gpuModel ?? null, d.id],
          );
          if (ctx.clock.now() - t <= OFFLINE_AFTER_MS) {
            applyEventSignal(ctx, ownerId, {
              fingerprint: `device-offline:${d.id}`,
              source: 'sweeper',
              status: 'resolved',
              at: t,
              title: `${d.name} 离线`,
              summary: `${d.name} 已恢复上报`,
            });
          }
        }
        if (b.cpuPercent != null) addSamples(ctx, ownerId, `device:${d.id}:cpu`, [{ at: t, value: b.cpuPercent }]);
        if (b.memUsedGb != null) addSamples(ctx, ownerId, `device:${d.id}:mem_gb`, [{ at: t, value: b.memUsedGb }]);
        for (const a of b.apps) {
          const prev = ctx.db.get<AppRow>('SELECT * FROM hl_apps WHERE owner_id = ? AND agent_key = ?', [ownerId, a.key]);
          const isLatestApp = !prev || prev.last_check_at == null || t >= prev.last_check_at;
          const row = prev && !isLatestApp
            ? prev
            : upsertApp(ctx, ownerId, a.key, { name: a.name, hostDeviceId: d.id, portLabel: a.portLabel, description: a.description });
          if (a.latencyMs != null) addSamples(ctx, ownerId, `app:${row.id}:latency_ms`, [{ at: t, value: a.latencyMs }]);
          if (!isLatestApp) continue;
          const upSince = a.status === 'down' ? null : prev && prev.status !== 'down' && prev.up_since ? prev.up_since : t;
          ctx.db.run('UPDATE hl_apps SET status = ?, latency_ms = ?, last_check_at = ?, up_since = ?, is_demo = 0 WHERE id = ?', [
            a.status, a.latencyMs ?? null, t, upSince, row.id,
          ]);
          const fp = `app-down:${row.id}`;
          if (a.status === 'down') applyEventSignal(ctx, ownerId, { fingerprint: fp, source: 'agent', status: 'firing', at: t, title: `${row.name} 已停止`, service: row.name, metric: '可用性', appId: row.id, deviceId: d.id, summary: `${row.name} 健康检查失败` });
          else applyEventSignal(ctx, ownerId, { fingerprint: fp, source: 'agent', status: 'resolved', at: t, title: `${row.name} 已停止`, summary: `${row.name} 已恢复运行` });
        }
        ctx.events.record(ownerId, 'homelab.device', 'device', d.id);
      });
      return { ok: true as const, accepted: 1 + b.apps.length };
    },
  });

  r.post('/v1/ingest/homelab/samples', {
    config: ingest,
    schema: {
      tags: ['ingest'],
      summary: '任意时间序列（供事件趋势图引用，series 以 custom: 开头）',
      body: z.object({ series: z.array(z.object({ key: z.string().regex(/^custom:[A-Za-z0-9_.:-]{1,80}$/), points: z.array(z.object({ at: Time, value: z.number() })).max(1000) })).max(50) }),
      response: { 200: Ok, ...errorResponses },
    },
    handler: async (req) => {
      const ownerId = authIngest(ctx, req, 'homelab');
      let n = 0;
      ctx.db.tx(() => {
        const touchedSeries = new Set<string>();
        for (const s of req.body.series) {
          addSamples(ctx, ownerId, s.key, s.points.map((p) => ({ at: Date.parse(p.at), value: p.value })));
          if (s.points.length > 0) touchedSeries.add(s.key);
          n += s.points.length;
        }
        const notifiedEvents = new Set<string>();
        for (const key of touchedSeries) {
          const linked = ctx.db.all<{ id: string }>(
            'SELECT id FROM hl_events WHERE owner_id = ? AND series = ? ORDER BY updated_at DESC LIMIT 5',
            [ownerId, key],
          );
          for (const row of linked) {
            if (notifiedEvents.has(row.id)) continue;
            notifiedEvents.add(row.id);
            ctx.events.record(ownerId, 'homelab.event', 'event', row.id, { change: 'samples' });
          }
        }
      });
      return { ok: true as const, accepted: n };
    },
  });

  const EventInput = z.object({
    fingerprint: z.string().min(1).max(200),
    status: z.enum(['firing', 'resolved']),
    title: z.string().min(1).max(120),
    service: z.string().max(60).optional(),
    metric: z.string().max(60).optional(),
    unit: z.string().max(10).optional(),
    series: SeriesKey.optional(),
    deviceKey: Key.optional(),
    appKey: Key.optional(),
    summary: z.string().max(300).optional(),
    detail: z.string().max(300).optional(),
    peakLabel: z.string().max(40).optional(),
    currentLabel: z.string().max(40).optional(),
    at: Time.optional(),
  });

  function applyInputs(ownerId: string, source: string, events: Array<z.infer<typeof EventInput> & { cycleStartedAt?: number }>): number {
    return ctx.db.tx(() => {
      let n = 0;
      for (const e of events) {
        const fingerprint = e.fingerprint.trim();
        const title = e.title.trim();
        if (!fingerprint || !title) {
          throw Errors.validation({ field: !fingerprint ? 'fingerprint' : 'title', message: '不能为空白字符串' });
        }
        const device = e.deviceKey ? ctx.db.get<{ id: string }>('SELECT id FROM hl_devices WHERE owner_id = ? AND agent_key = ?', [ownerId, e.deviceKey]) : undefined;
        const appRow = e.appKey ? ctx.db.get<{ id: string }>('SELECT id FROM hl_apps WHERE owner_id = ? AND agent_key = ?', [ownerId, e.appKey]) : undefined;
        const res = applyEventSignal(ctx, ownerId, {
          ...e,
          title,
          source,
          at: at(ctx, e.at),
          fingerprint: `${source}:${fingerprint}`,
          deviceId: device?.id ?? null,
          appId: appRow?.id ?? null,
        });
        if (res.change !== 'ignored') n++;
      }
      return n;
    });
  }

  r.post('/v1/ingest/homelab/events', {
    config: ingest,
    schema: { tags: ['ingest'], summary: '通用事件上报（同一 fingerprint 聚合为一个事件）', body: z.object({ events: z.array(EventInput).min(1).max(100) }), response: { 200: Ok, ...errorResponses } },
    handler: async (req) => ({ ok: true as const, accepted: applyInputs(authIngest(ctx, req, 'homelab'), 'generic', req.body.events) }),
  });

  const parseAlertmanagerTime = (raw?: string): string | undefined => {
    const trimmed = raw?.trim();
    if (!trimmed || /^000[01]-/.test(trimmed)) return undefined;
    const ms = Date.parse(trimmed);
    if (Number.isNaN(ms) || ms <= 0) return undefined;
    return new Date(ms).toISOString();
  };

  const alertmanagerFallbackFingerprint = (labels: Record<string, string>): string => {
    const canonical = Object.keys(labels)
      .sort()
      .map((k) => `${k}=${labels[k]}`)
      .join('\n');
    return `labels:${sha256(canonical).slice(0, 16)}`;
  };

  r.post('/v1/ingest/homelab/alertmanager', {
    config: ingest,
    schema: {
      tags: ['ingest'],
      summary: 'Prometheus Alertmanager webhook（version 4）',
      body: z.object({
        alerts: z.array(
          z.object({
            status: z.enum(['firing', 'resolved']),
            labels: z.record(z.string(), z.string()),
            annotations: z.record(z.string(), z.string()).default({}),
            startsAt: z.string(),
            endsAt: z.string().optional(),
            fingerprint: z.string().optional(),
          }),
        ),
      }).passthrough(),
      response: { 200: Ok, ...errorResponses },
    },
    handler: async (req) => {
      const ownerId = authIngest(ctx, req, 'homelab');
      const events = req.body.alerts.map((a) => {
        const name = a.labels.alertname?.trim() || 'alert';
        const rawFp = a.fingerprint?.trim();
        const rawSeries = (a.labels.stonehouse_series ?? a.annotations.stonehouse_series)?.trim();
        const series = rawSeries && SERIES_RE.test(rawSeries) ? rawSeries : undefined;
        const unit = (a.labels.stonehouse_unit ?? a.annotations.stonehouse_unit)?.trim().slice(0, 10) || undefined;
        const deviceKey = a.labels.stonehouse_device?.trim() || undefined;
        const start = parseAlertmanagerTime(a.startsAt);
        const atIso = a.status === 'resolved'
          ? parseAlertmanagerTime(a.endsAt)
          : start;
        return {
          fingerprint: (rawFp || alertmanagerFallbackFingerprint(a.labels)).slice(0, 200),
          status: a.status,
          title: (a.annotations.summary?.trim() || name).slice(0, 120),
          service: (a.labels.service?.trim() || a.labels.job?.trim() || '').slice(0, 60),
          metric: name.slice(0, 60),
          unit,
          series,
          deviceKey,
          summary: (a.annotations.description?.trim() || a.annotations.summary?.trim() || '').slice(0, 300),
          at: atIso,
          cycleStartedAt: start ? Date.parse(start) : undefined,
        };
      });
      return { ok: true as const, accepted: applyInputs(ownerId, 'alertmanager', events) };
    },
  });

  const UPTIME_KUMA_TZ_SUFFIX_RE = /(?:[zZ]|[+-]\d{2}:?\d{2})$/;
  const UPTIME_KUMA_TZ_OFFSET_RE = /^(?:[zZ]|[+-]\d{2}:?\d{2})$/;

  const parseUptimeKumaTime = (hb: { time?: string; localDateTime?: unknown; timezone?: unknown; timezoneOffset?: unknown }): string | undefined => {
    const parseIso = (raw: string, fallbackOffset: string): string | undefined => {
      const trimmed = raw.trim();
      if (!trimmed) return undefined;
      const normalized = trimmed.replace(' ', 'T');
      const candidate = UPTIME_KUMA_TZ_SUFFIX_RE.test(normalized) ? normalized : `${normalized}${fallbackOffset}`;
      const ms = Date.parse(candidate);
      if (Number.isNaN(ms) || ms <= 0) return undefined;
      return new Date(ms).toISOString();
    };

    if (hb.time && UPTIME_KUMA_TZ_SUFFIX_RE.test(hb.time.trim())) {
      const parsed = parseIso(hb.time, 'Z');
      if (parsed) return parsed;
    }

    const localDt = typeof hb.localDateTime === 'string' ? hb.localDateTime.trim() : '';
    const tzOffset = typeof hb.timezoneOffset === 'string' ? hb.timezoneOffset.trim() : '';
    if (localDt && UPTIME_KUMA_TZ_OFFSET_RE.test(tzOffset)) {
      const parsed = parseIso(localDt, tzOffset);
      if (parsed) return parsed;
    }
    if (localDt && UPTIME_KUMA_TZ_SUFFIX_RE.test(localDt)) {
      const parsed = parseIso(localDt, 'Z');
      if (parsed) return parsed;
    }

    if (hb.time) {
      const hasTzMeta = (typeof hb.timezone === 'string' && hb.timezone.trim().length > 0) || tzOffset.length > 0;
      return parseIso(hb.time, hasTzMeta ? 'Z' : '+08:00');
    }

    return localDt ? parseIso(localDt, '+08:00') : undefined;
  };

  r.post('/v1/ingest/homelab/uptime-kuma', {
    config: ingest,
    schema: {
      tags: ['ingest'],
      summary: 'Uptime Kuma webhook（application/json）',
      body: z
        .object({
          heartbeat: z.object({ status: z.number(), msg: z.string().optional(), time: z.string().optional(), ping: z.number().nullable().optional() }).passthrough().nullable().optional(),
          monitor: z.object({ id: z.number().optional(), name: z.string() }).passthrough().nullable().optional(),
          msg: z.string().optional(),
        })
        .passthrough(),
      response: { 200: Ok, ...errorResponses },
    },
    handler: async (req) => {
      const ownerId = authIngest(ctx, req, 'homelab');
      const { heartbeat, monitor } = req.body;
      if (!heartbeat || !monitor) return { ok: true as const, accepted: 0 }; // test notification
      // Uptime Kuma status enum: 0 = DOWN, 1 = UP, 2 = PENDING, 3 = MAINTENANCE.
      // Only explicit DOWN (0) and UP (1) drive incident state; PENDING / MAINTENANCE / unknown values never fire false outages.
      if (heartbeat.status !== 0 && heartbeat.status !== 1) return { ok: true as const, accepted: 0 };

      const hb = heartbeat as typeof heartbeat & { monitorID?: unknown; localDateTime?: unknown; timezone?: unknown; timezoneOffset?: unknown };
      const monitorId = typeof monitor.id === 'number' && Number.isInteger(monitor.id) && monitor.id >= 0
        ? monitor.id
        : typeof hb.monitorID === 'number' && Number.isInteger(hb.monitorID) && hb.monitorID >= 0
          ? hb.monitorID
          : undefined;
      const rawName = monitor.name.trim();
      const name = rawName || (monitorId != null ? `Monitor #${monitorId}` : '');
      if (!name) throw Errors.validation({ field: 'monitor.name', message: '不能为空白字符串' });

      const fingerprint = monitorId != null ? `monitor:${monitorId}` : `name:${name.slice(0, 180)}`;
      const atIso = parseUptimeKumaTime(hb);
      const ping = typeof heartbeat.ping === 'number' && Number.isFinite(heartbeat.ping) && heartbeat.ping >= 0
        ? Math.round(heartbeat.ping)
        : undefined;
      const seriesKey = monitorId != null ? `custom:uptime_kuma.monitor_${monitorId}.ping_ms` : undefined;
      if (ping != null && seriesKey) {
        const sampleTs = at(ctx, atIso);
        ctx.db.tx(() => {
          addSamples(ctx, ownerId, seriesKey, [{ at: sampleTs, value: ping }]);
        });
      }

      const n = applyInputs(ownerId, 'uptime_kuma', [
        {
          fingerprint,
          status: heartbeat.status === 1 ? 'resolved' : 'firing',
          title: `${name} 不可用`.slice(0, 120),
          service: name.slice(0, 60),
          metric: '可用性',
          unit: ping != null && seriesKey ? 'ms' : undefined,
          series: ping != null && seriesKey ? seriesKey : undefined,
          summary: (heartbeat.msg?.trim() || req.body.msg?.trim() || '').slice(0, 300),
          currentLabel: ping != null ? `${ping} ms` : undefined,
          at: atIso,
        },
      ]);
      return { ok: true as const, accepted: n };
    },
  });

  r.post('/v1/ingest/homelab/network', {
    config: ingest,
    schema: {
      tags: ['ingest'],
      summary: '网络通路与 Tailscale 节点状态（例如由本机脚本读取 tailscale status --json 后上报）。不要上报 IP',
      body: z.object({
        at: Time.optional(),
        paths: z.array(z.object({ key: Key, name: z.string().max(40), role: z.string().max(60).default(''), isExit: z.boolean().default(false), status: z.enum(['ok', 'degraded', 'down']), latencyMs: z.number().min(0).optional() })).max(30).default([]),
        tailnet: z
          .array(z.object({ key: Key, name: z.string().max(60), deviceKey: Key.optional(), connection: z.enum(['direct', 'relay', 'offline']), relayRegion: z.string().max(40).optional(), pathLabel: z.string().max(40).optional(), lastHandshakeAt: Time.optional(), latencyMs: z.number().min(0).optional() }))
          .max(100)
          .default([]),
      }),
      response: { 200: Ok, ...errorResponses },
    },
    handler: async (req) => {
      const ownerId = authIngest(ctx, req, 'homelab');
      const t = at(ctx, req.body.at);
      ctx.db.tx(() => {
        if (req.body.paths.length > 0) {
          for (const p of req.body.paths) {
            if (!p.name.trim()) {
              throw Errors.validation({ field: 'name', message: '不能为空白字符串' });
            }
          }
          const demoPaths = ctx.db.all<{ path_key: string }>('SELECT path_key FROM hl_network_paths WHERE owner_id = ? AND is_demo = 1', [ownerId]);
          if (demoPaths.length > 0) {
            for (const dp of demoPaths) {
              ctx.db.run('DELETE FROM hl_samples WHERE owner_id = ? AND series = ?', [ownerId, `path:${dp.path_key}:latency_ms`]);
            }
            ctx.db.run('DELETE FROM hl_network_paths WHERE owner_id = ? AND is_demo = 1', [ownerId]);
          }
        }
        for (const p of req.body.paths) {
          const name = p.name.trim();
          const role = p.role.trim();
          const prev = ctx.db.get<{ role: string; is_exit: number; updated_at: number; is_demo: number }>(
            'SELECT role, is_exit, updated_at, is_demo FROM hl_network_paths WHERE owner_id = ? AND path_key = ?',
            [ownerId, p.key],
          );
          const isLatestPath = !prev || prev.is_demo === 1 || t >= prev.updated_at;
          if (isLatestPath) {
            const newerExit = p.isExit
              ? ctx.db.get('SELECT 1 FROM hl_network_paths WHERE owner_id = ? AND path_key != ? AND is_exit = 1 AND updated_at > ? LIMIT 1', [ownerId, p.key, t])
              : undefined;
            const isExit = p.isExit && !newerExit ? 1 : 0;
            if (isExit) {
              ctx.db.run('UPDATE hl_network_paths SET is_exit = 0 WHERE owner_id = ? AND path_key != ? AND updated_at < ?', [ownerId, p.key, t]);
            }
            const nextRole = role || (prev && prev.is_demo === 0 ? prev.role : '');
            ctx.db.run(
              `INSERT INTO hl_network_paths (owner_id, path_key, name, role, is_exit, status, latency_ms, updated_at, is_demo) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)
               ON CONFLICT(owner_id, path_key) DO UPDATE SET name = excluded.name, role = excluded.role, is_exit = excluded.is_exit, status = excluded.status,
                 latency_ms = excluded.latency_ms, updated_at = excluded.updated_at, is_demo = 0`,
              [ownerId, p.key, name, nextRole, isExit, p.status, p.latencyMs ?? null, t],
            );
          }
          if (p.latencyMs != null) addSamples(ctx, ownerId, `path:${p.key}:latency_ms`, [{ at: t, value: p.latencyMs }]);
        }
        if (req.body.tailnet.length > 0) {
          for (const n of req.body.tailnet) {
            if (!n.name.trim()) {
              throw Errors.validation({ field: 'name', message: '不能为空白字符串' });
            }
          }
          ctx.db.run('DELETE FROM hl_tailnet_nodes WHERE owner_id = ? AND is_demo = 1', [ownerId]);
        }
        for (const n of req.body.tailnet) {
          const name = n.name.trim();
          const relayRegion = n.connection === 'relay' ? (n.relayRegion?.trim() || null) : null;
          const pathLabel = n.pathLabel?.trim() ?? '';
          const prevNode = ctx.db.get<{ updated_at: number; is_demo: number }>(
            'SELECT updated_at, is_demo FROM hl_tailnet_nodes WHERE owner_id = ? AND node_key = ?',
            [ownerId, n.key],
          );
          if (!prevNode || prevNode.is_demo === 1 || t >= prevNode.updated_at) {
            const dev = n.deviceKey ? ctx.db.get<{ id: string }>('SELECT id FROM hl_devices WHERE owner_id = ? AND agent_key = ?', [ownerId, n.deviceKey]) : undefined;
            ctx.db.run(
              `INSERT INTO hl_tailnet_nodes (owner_id, node_key, name, device_id, connection, relay_region, path_label, last_handshake_at, latency_ms, updated_at, is_demo) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
               ON CONFLICT(owner_id, node_key) DO UPDATE SET name = excluded.name, device_id = excluded.device_id, connection = excluded.connection, relay_region = excluded.relay_region,
                 path_label = excluded.path_label, last_handshake_at = excluded.last_handshake_at, latency_ms = excluded.latency_ms, updated_at = excluded.updated_at, is_demo = 0`,
              [ownerId, n.key, name, dev?.id ?? null, n.connection, relayRegion, pathLabel, n.lastHandshakeAt ? Date.parse(n.lastHandshakeAt) : null, n.latencyMs ?? null, t],
            );
          }
        }
        ctx.events.record(ownerId, 'homelab.network', 'network', 'all');
      });
      return { ok: true as const, accepted: req.body.paths.length + req.body.tailnet.length };
    },
  });

  r.post('/v1/ingest/homelab/proxy', {
    config: ingest,
    schema: {
      tags: ['ingest'],
      summary: '路由与代理测速结果（由本人 Mac 上的测速程序上报）。只收名称、地区、状态与测量值；IP、主机名、订阅链接与凭据一律拒收',
      body: ProxyReportSchema,
      response: { 200: Ok, ...errorResponses },
    },
    handler: async (req) => {
      const ownerId = authIngest(ctx, req, 'homelab');
      const t = at(ctx, req.body.at);
      const accepted = ctx.db.tx(() => applyProxyReport(ctx, ownerId, req.body, t));
      return { ok: true as const, accepted };
    },
  });

  r.get('/v1/ingest/homelab/proxy/pending', {
    config: ingest,
    schema: {
      tags: ['ingest'],
      summary: 'Mac 测速程序轮询「立即检测」请求。只返回请求编号，不含任何个人数据',
      response: { 200: z.object({ request: z.object({ id: z.string() }).nullable() }), ...errorResponses },
    },
    handler: async (req) => {
      const ownerId = authIngest(ctx, req, 'homelab');
      return { request: ctx.db.tx(() => takePendingCheck(ctx, ownerId)) };
    },
  });

  // ---------------- life (iOS Shortcuts) ----------------
  r.post('/v1/ingest/health', {
    config: ingest,
    schema: {
      tags: ['ingest'],
      summary: 'iOS 快捷指令上报 Apple 健康每日汇总（可附步行距离、爬楼层数与每小时步数）。按日更新已提供的指标，accepted 只计含指标的输入记录',
      body: z.object({
        days: z.array(z.object({
          date: DateStr,
          steps: z.number().int().min(0).max(200_000).optional(),
          activeMinutes: z.number().int().min(0).max(1440).optional(),
          distanceM: z.number().int().min(0).max(300_000).optional().describe('步行 + 跑步距离（米）'),
          floors: z.number().int().min(0).max(2000).optional(),
          hours: z.array(z.object({ hour: z.number().int().min(0).max(23), steps: z.number().int().min(0).max(60_000) })).max(24).optional().describe('北京时间每小时步数'),
        })).min(1).max(62),
      }),
      response: { 200: Ok, ...errorResponses },
    },
    handler: async (req) => {
      const ownerId = authIngest(ctx, req, 'health');
      const days = req.body.days.filter(day => day.steps !== undefined || day.activeMinutes !== undefined || day.distanceM !== undefined || day.floors !== undefined || day.hours?.length);
      const lastDay = days.at(-1);
      if (!lastDay) return { ok: true as const, accepted: 0 };
      ctx.db.tx(() => {
        for (const day of days) {
          upsertHealthDay(ctx, ownerId, day.date, 'apple_health', day.steps, day.activeMinutes, { distanceM: day.distanceM, floors: day.floors });
          if (day.hours?.length) upsertHealthHours(ctx, ownerId, day.date, 'apple_health', day.hours);
        }
        syncCelebrations(ctx, ownerId);
        ctx.events.record(ownerId, 'health.updated', 'health', lastDay.date);
      });
      return { ok: true as const, accepted: days.length };
    },
  });

  r.post('/v1/ingest/locations', {
    config: ingest,
    bodyLimit: 2 * 1024 * 1024,
    schema: {
      tags: ['ingest'],
      summary: 'iPhone 后台定位上报（Overland 批量格式；兼容 OwnTracks 单条 location）。只保存时间、经纬度、精度与速度，重发的点自动去重',
      body: z.union([OverlandBatch, OwnTracksMessage]),
      response: {
        200: z.union([
          z.object({ result: z.literal('ok'), accepted: z.number().int() }).describe('Overland 回执'),
          z.array(z.never()).describe('OwnTracks 回执（空数组）'),
        ]),
        ...errorResponses,
      },
    },
    handler: async (req) => {
      const ownerId = authIngest(ctx, req, 'locations');
      const body = req.body;
      if ('locations' in body && Array.isArray(body.locations)) {
        const accepted = storePoints(ctx, ownerId, 'overland', fromOverland(body as z.infer<typeof OverlandBatch>));
        return { result: 'ok' as const, accepted };
      }
      storePoints(ctx, ownerId, 'owntracks', fromOwnTracks(body as z.infer<typeof OwnTracksMessage>));
      return [] as never[];
    },
  });

  r.post('/v1/ingest/footprints', {
    config: ingest,
    schema: {
      tags: ['ingest'],
      summary: 'iOS 快捷指令记录到访地点（只收地点名称，不收坐标）。externalRef 用于去重',
      body: z.object({ visits: z.array(z.object({ date: DateStr.optional(), place: z.string().trim().min(1).max(100), detail: z.string().max(200).default(''), externalRef: z.string().max(100).optional() })).min(1).max(50) }),
      response: { 200: Ok, ...errorResponses },
    },
    handler: async (req) => {
      const ownerId = authIngest(ctx, req, 'footprints');
      const n = ctx.db.tx(
        () =>
          req.body.visits.filter((v) => insertFootprint(ctx, ownerId, { date: v.date ?? bjParts(ctx.clock.now()).date, place: v.place, detail: v.detail, source: 'shortcut', externalRef: v.externalRef ?? null }).created)
            .length,
      );
      return { ok: true as const, accepted: n };
    },
  });
}
