import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { Errors } from '../../platform/errors.js';
import { errorResponses } from '../../platform/http.js';
import { newId } from '../../platform/ids.js';
import { bjParts, hhmm } from '../../platform/time.js';
import { IdParams } from '../shared.js';
import {
  AppViewSchema,
  DeviceViewSchema,
  EventDetailSchema,
  EventSummarySchema,
  appView,
  deviceView,
  eventDetail,
  eventSummary,
  getEventRow,
  sampleTimestamp,
  secondsAgoLabel,
  type AppRow,
  type DeviceRow,
  type EventRow,
} from './service.js';

const PATH_STATUS_LABEL = { ok: '正常', degraded: '波动', down: '中断' } as const;
const CONN_LABEL = { direct: '直连', relay: '中继', offline: '离线' } as const;

function series(ctx: AppContext, ownerId: string, key: string, since: number) {
  return ctx.db
    .all<{ ts: number; value: number }>('SELECT ts, value FROM hl_samples WHERE owner_id = ? AND series = ? AND ts >= ? ORDER BY ts', [ownerId, key, since])
    .map((p) => ({ at: sampleTimestamp(p.ts), time: hhmm(bjParts(p.ts).minuteOfDay), value: p.value }));
}
/** Average samples into fixed buckets; each point carries the latest timestamp of its bucket. */
function bucketSeries(ctx: AppContext, ownerId: string, key: string, since: number, bucketMs: number) {
  return ctx.db
    .all<{ ts: number; value: number }>(
      'SELECT MAX(ts) AS ts, AVG(value) AS value FROM hl_samples WHERE owner_id = ? AND series = ? AND ts >= ? GROUP BY CAST(ts / ? AS INTEGER) ORDER BY ts',
      [ownerId, key, since, bucketMs],
    )
    .map((p) => ({ at: sampleTimestamp(p.ts), time: hhmm(bjParts(p.ts).minuteOfDay), value: Math.round(p.value * 10) / 10 }));
}
const PointSchema = z.object({ at: z.string(), time: z.string(), value: z.number() });
const RANGES = { '1h': { span: 60 * 60_000, bucket: 0 }, '24h': { span: 24 * 60 * 60_000, bucket: 10 * 60_000 }, '7d': { span: 7 * 24 * 60 * 60_000, bucket: 60 * 60_000 } } as const;
const RangeSchema = z.enum(['1h', '24h', '7d']);
const SPARK_BUCKET_MS = 2 * 60_000;

export function registerHomelabRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const windowStart = (latest: number | null) => (latest ?? ctx.clock.now()) - 60 * 60_000;

  r.get('/v1/homelab/devices', {
    schema: {
      tags: ['homelab'],
      summary: '设备概览（36）：每台设备带近一小时处理器迷你曲线（2 分钟均值，最多 30 点）',
      response: { 200: z.object({ items: z.array(DeviceViewSchema.extend({ cpuSpark: z.array(PointSchema) })) }), ...errorResponses },
    },
    handler: async (req) => ({
      items: ctx.db.all<DeviceRow>('SELECT * FROM hl_devices WHERE owner_id = ? ORDER BY created_at, rowid', [req.ownerId]).map((d) => ({
        ...deviceView(ctx, d),
        cpuSpark: bucketSeries(ctx, req.ownerId, `device:${d.id}:cpu`, windowStart(d.last_seen_at), SPARK_BUCKET_MS).slice(-30),
      })),
    }),
  });

  r.get('/v1/homelab/devices/:id', {
    schema: {
      tags: ['homelab'],
      summary: '设备详情（37）：处理器与内存曲线（1h 原始点 / 24h 10 分钟均值 / 7d 1 小时均值）、设备应用、最近事件',
      params: IdParams,
      querystring: z.object({ range: RangeSchema.default('1h') }),
      response: {
        200: DeviceViewSchema.extend({ range: RangeSchema, cpuSeries: z.array(PointSchema), memorySeries: z.array(PointSchema), apps: z.array(AppViewSchema), recentEvents: z.array(EventSummarySchema) }),
        ...errorResponses,
      },
    },
    handler: async (req) => {
      const d = ctx.db.get<DeviceRow>('SELECT * FROM hl_devices WHERE id = ? AND owner_id = ?', [req.params.id, req.ownerId]);
      if (!d) throw Errors.notFound('设备');
      const range = RANGES[req.query.range];
      const start = (d.last_seen_at ?? ctx.clock.now()) - range.span;
      // Start on a bucket boundary so a range never yields a partial extra bucket (24h ≤ 144, 7d ≤ 168 points).
      const since = range.bucket ? Math.ceil(start / range.bucket) * range.bucket : start;
      const pick = (key: string) => (range.bucket ? bucketSeries(ctx, req.ownerId, key, since, range.bucket) : series(ctx, req.ownerId, key, since));
      return {
        ...deviceView(ctx, d),
        range: req.query.range,
        cpuSeries: pick(`device:${d.id}:cpu`),
        memorySeries: pick(`device:${d.id}:mem_gb`),
        apps: ctx.db.all<AppRow>('SELECT * FROM hl_apps WHERE host_device_id = ? ORDER BY name', [d.id]).map((a) => appView(ctx, a)),
        recentEvents: ctx.db.all<EventRow>('SELECT * FROM hl_events WHERE device_id = ? ORDER BY started_at DESC LIMIT 5', [d.id]).map((e) => eventSummary(ctx, e)),
      };
    },
  });

  r.get('/v1/homelab/apps', {
    schema: {
      tags: ['homelab'],
      summary: '应用（38）：每项服务带近一小时延迟迷你曲线（2 分钟均值，最多 30 点）',
      querystring: z.object({ device: z.string().optional() }),
      response: { 200: z.object({ items: z.array(AppViewSchema.extend({ latencySpark: z.array(PointSchema) })) }), ...errorResponses },
    },
    handler: async (req) => ({
      items: ctx.db
        .all<AppRow>(`SELECT * FROM hl_apps WHERE owner_id = ? ${req.query.device ? 'AND host_device_id = ?' : ''} ORDER BY rowid`, req.query.device ? [req.ownerId, req.query.device] : [req.ownerId])
        .map((a) => ({
          ...appView(ctx, a),
          latencySpark: bucketSeries(ctx, req.ownerId, `app:${a.id}:latency_ms`, windowStart(a.last_check_at), SPARK_BUCKET_MS).slice(-30),
        })),
    }),
  });

  r.get('/v1/homelab/apps/:id', {
    schema: {
      tags: ['homelab'],
      summary: '应用轻量详情（38 抽屉）：延迟曲线（1h 原始点 / 24h 10 分钟均值 / 7d 1 小时均值）与关联事件',
      params: IdParams,
      querystring: z.object({ range: RangeSchema.default('1h') }),
      response: { 200: AppViewSchema.extend({ range: RangeSchema, latencySeries: z.array(PointSchema), events: z.array(EventSummarySchema) }), ...errorResponses },
    },
    handler: async (req) => {
      const a = ctx.db.get<AppRow>('SELECT * FROM hl_apps WHERE id = ? AND owner_id = ?', [req.params.id, req.ownerId]);
      if (!a) throw Errors.notFound('应用');
      const range = RANGES[req.query.range];
      const start = (a.last_check_at ?? ctx.clock.now()) - range.span;
      const since = range.bucket ? Math.ceil(start / range.bucket) * range.bucket : start;
      const key = `app:${a.id}:latency_ms`;
      return {
        ...appView(ctx, a),
        range: req.query.range,
        latencySeries: range.bucket ? bucketSeries(ctx, req.ownerId, key, since, range.bucket) : series(ctx, req.ownerId, key, since),
        events: ctx.db.all<EventRow>('SELECT * FROM hl_events WHERE app_id = ? ORDER BY started_at DESC LIMIT 10', [a.id]).map((e) => eventSummary(ctx, e)),
      };
    },
  });

  r.get('/v1/homelab/events', {
    schema: {
      tags: ['homelab'],
      summary: '事件与告警（41）/ 消息中的线上告警（43）：同一份事件数据',
      querystring: z.object({
        status: z.enum(['all', 'pending', 'recovered']).default('all'),
        hours: z.coerce.number().int().min(1).max(24 * 30).default(24).describe('time range for recovered events; pending are always included'),
        device: z.string().optional(),
      }),
      response: {
        200: z.object({ items: z.array(EventSummarySchema), counts: z.object({ pending: z.number(), recovered: z.number(), total: z.number() }), rangeHours: z.number() }),
        ...errorResponses,
      },
    },
    handler: async (req) => {
      const since = ctx.clock.now() - req.query.hours * 60 * 60_000;
      const rows = ctx.db
        .all<EventRow>(
          `SELECT * FROM hl_events WHERE owner_id = ? AND (status = 'firing' OR COALESCE(resolved_at, updated_at) >= ?) ${req.query.device ? 'AND device_id = ?' : ''}
           ORDER BY status = 'firing' DESC, COALESCE(resolved_at, updated_at) DESC, started_at DESC, rowid DESC`,
          req.query.device ? [req.ownerId, since, req.query.device] : [req.ownerId, since],
        );
      const pending = rows.filter((e) => e.status === 'firing').length;
      return {
        items: rows.filter((e) => req.query.status === 'all' || (req.query.status === 'pending' ? e.status === 'firing' : e.status === 'resolved')).map((e) => eventSummary(ctx, e)),
        counts: { pending, recovered: rows.length - pending, total: rows.length },
        rangeHours: req.query.hours,
      };
    },
  });

  r.get('/v1/homelab/events/:id', {
    schema: { tags: ['homelab'], summary: '事件详情（42）：时间线与（如有真实采样）趋势', params: IdParams, response: { 200: EventDetailSchema, ...errorResponses } },
    handler: async (req) => eventDetail(ctx, getEventRow(ctx, req.ownerId, req.params.id)),
  });

  r.post('/v1/homelab/events/:id/resolve', {
    schema: {
      tags: ['homelab'],
      summary: '手动标记已处理（记录为单独的时间线节点，不伪装成自动恢复）',
      params: IdParams,
      body: z.object({ note: z.string().max(200).default('') }).default({ note: '' }),
      response: { 200: EventDetailSchema, ...errorResponses },
    },
    handler: async (req) =>
      ctx.db.tx(() => {
        const e = getEventRow(ctx, req.ownerId, req.params.id);
        if (e.status === 'firing') {
          const resolvedAt = Math.max(ctx.clock.now(), e.updated_at);
          ctx.db.run(`UPDATE hl_events SET status = 'resolved', resolved_at = ?, updated_at = ? WHERE id = ?`, [resolvedAt, resolvedAt, e.id]);
          ctx.db.run('INSERT INTO hl_event_transitions (id, event_id, at, kind, detail) VALUES (?, ?, ?, ?, ?)', [newId('evtt'), e.id, resolvedAt, 'resolved_manually', req.body.note || '本人标记已处理']);
          ctx.events.record(req.ownerId, 'homelab.event', 'event', e.id, { change: 'resolved_manually' });
        }
        return eventDetail(ctx, getEventRow(ctx, req.ownerId, e.id));
      }),
  });

  r.get('/v1/homelab/network', {
    schema: {
      tags: ['homelab'],
      summary: '路由与代理（39）：只读状态，不返回地址、凭证或开关',
      response: {
        200: z.object({
          exit: z.object({ status: z.string(), statusLabel: z.string(), latencyMs: z.number().nullable(), latencyLabel: z.string().nullable(), pathName: z.string() }).nullable(),
          paths: z.array(z.object({ key: z.string(), name: z.string(), role: z.string(), status: z.enum(['ok', 'degraded', 'down']), statusLabel: z.string(), latencyMs: z.number().nullable(), latencyLabel: z.string().nullable(), updatedLabel: z.string().nullable(), trend: z.array(PointSchema) })),
          demo: z.boolean(),
        }),
        ...errorResponses,
      },
    },
    handler: async (req) => {
      const now = ctx.clock.now();
      const rows = ctx.db.all<{ path_key: string; name: string; role: string; is_exit: number; status: 'ok' | 'degraded' | 'down'; latency_ms: number | null; updated_at: number; is_demo: number }>(
        'SELECT * FROM hl_network_paths WHERE owner_id = ? ORDER BY rowid',
        [req.ownerId],
      );
      const paths = rows.map((p) => ({
        key: p.path_key,
        name: p.name,
        role: p.role,
        status: p.status,
        statusLabel: PATH_STATUS_LABEL[p.status],
        latencyMs: p.latency_ms,
        latencyLabel: p.latency_ms != null ? `${Math.round(p.latency_ms)} ms` : null,
        updatedLabel: secondsAgoLabel(p.updated_at, now),
        trend: series(ctx, req.ownerId, `path:${p.path_key}:latency_ms`, p.updated_at - 60 * 60_000),
      }));
      const exit =
        rows.filter((p) => p.is_exit).reduce<typeof rows[number] | undefined>((best, cur) => (!best || cur.updated_at >= best.updated_at ? cur : best), undefined)
        ?? rows[0];
      return {
        exit: exit
          ? { status: exit.status, statusLabel: PATH_STATUS_LABEL[exit.status], latencyMs: exit.latency_ms, latencyLabel: exit.latency_ms != null ? `${Math.round(exit.latency_ms)} ms` : null, pathName: exit.name }
          : null,
        paths,
        demo: rows.some((p) => p.is_demo === 1),
      };
    },
  });

  r.get('/v1/homelab/tailnet', {
    schema: {
      tags: ['homelab'],
      summary: 'Tailscale 与 DERP（40）：节点与连接方式',
      response: {
        200: z.object({
          nodes: z.array(z.object({ key: z.string(), name: z.string(), device: z.object({ id: z.string(), name: z.string() }).nullable(), connection: z.enum(['direct', 'relay', 'offline']), connectionLabel: z.string(), pathLabel: z.string(), lastHandshakeLabel: z.string().nullable(), latencyLabel: z.string().nullable() })),
          counts: z.object({ direct: z.number(), relay: z.number(), offline: z.number() }),
          updatedLabel: z.string().nullable(),
          demo: z.boolean(),
        }),
        ...errorResponses,
      },
    },
    handler: async (req) => {
      const now = ctx.clock.now();
      const rows = ctx.db.all<{ node_key: string; name: string; device_id: string | null; connection: 'direct' | 'relay' | 'offline'; relay_region: string | null; path_label: string; last_handshake_at: number | null; latency_ms: number | null; updated_at: number; is_demo: number }>(
        'SELECT * FROM hl_tailnet_nodes WHERE owner_id = ? ORDER BY rowid',
        [req.ownerId],
      );
      const counts = { direct: 0, relay: 0, offline: 0 };
      for (const n of rows) counts[n.connection]++;
      return {
        nodes: rows.map((n) => ({
          key: n.node_key,
          name: n.name,
          device: n.device_id ? (ctx.db.get<{ id: string; name: string }>('SELECT id, name FROM hl_devices WHERE id = ?', [n.device_id]) ?? null) : null,
          connection: n.connection,
          connectionLabel: CONN_LABEL[n.connection],
          pathLabel: n.path_label || (n.connection === 'relay' ? `DERP ${n.relay_region ?? ''}`.trim() : n.connection === 'direct' ? '直连点对点' : '离线'),
          lastHandshakeLabel: secondsAgoLabel(n.last_handshake_at, now),
          latencyLabel: n.latency_ms != null ? `${Math.round(n.latency_ms)} ms` : null,
        })),
        counts,
        updatedLabel: rows.length ? secondsAgoLabel(Math.max(...rows.map((n) => n.updated_at)), now) : null,
        demo: rows.some((n) => n.is_demo === 1),
      };
    },
  });
}
