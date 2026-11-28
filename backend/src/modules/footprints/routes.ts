import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { AppError, Errors } from '../../platform/errors.js';

const invalid = (message: string) => new AppError(400, 'VALIDATION_FAILED', message, { nextAction: { kind: 'fix_input' } });
import { errorResponses, ifMatchVersion, setEtag } from '../../platform/http.js';
import { newId } from '../../platform/ids.js';
import { bjParts, daysBetween } from '../../platform/time.js';
import { IdParams } from '../shared.js';
import { cityById, countryName, provinceName, searchCities } from './gazetteer.js';
import { placesOf, type PlaceRow } from './privacy.js';
import { AtlasSchema, DaySchema, RecapSchema, TripDetailSchema, TripSummarySchema, atlasView, dayView, getTrip, recapView, tripDetail, tripSummary } from './service.js';
import { syncCelebrations } from './stats.js';
import { refreshTrips } from './trips.js';

const DateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const PlaceKind = z.enum(['home', 'dorm', 'custom']);

const PlaceSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: PlaceKind,
  kindLabel: z.string(),
  blur: z.boolean(),
  radiusM: z.number().int(),
  version: z.number().int(),
});

const KIND_LABEL = { home: '家', dorm: '宿舍', custom: '我的地点' } as const;

function placeView(p: PlaceRow): z.infer<typeof PlaceSchema> {
  return { id: p.id, name: p.name, kind: p.kind, kindLabel: KIND_LABEL[p.kind], blur: !!p.blur, radiusM: p.radius_m, version: p.version };
}

function getPlace(ctx: AppContext, ownerId: string, id: string): PlaceRow {
  const p = ctx.db.get<PlaceRow>('SELECT * FROM footprint_places WHERE id = ? AND owner_id = ?', [id, ownerId]);
  if (!p) throw Errors.notFound('地点');
  return p;
}

/** Home / dorm / trips changed: re-derive trips and first-visit moments. */
export function refreshFootprints(ctx: AppContext, ownerId: string): void {
  refreshTrips(ctx, ownerId);
  syncCelebrations(ctx, ownerId);
}

export function registerFootprintRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const today = () => bjParts(ctx.clock.now()).date;

  r.get('/v1/life/footprints/day', {
    schema: {
      tags: ['life'],
      summary: '足迹 · 今天：步数、24 小时步数、当日路线（家/宿舍附近已模糊为光晕）、停留点',
      querystring: z.object({ date: DateStr.optional().describe('default today') }),
      response: { 200: DaySchema, ...errorResponses },
    },
    handler: async (req) => dayView(ctx, req.ownerId, req.query.date ?? today()),
  });

  r.get('/v1/life/footprints/atlas', {
    schema: {
      tags: ['life'],
      summary: '足迹 · 一生：点亮的城市/省份/国家、旅程与航线、365 天步数、换算、里程碑、常去地点、待播放的首次点亮',
      response: { 200: AtlasSchema, ...errorResponses },
    },
    handler: async (req) => atlasView(ctx, req.ownerId),
  });

  r.get('/v1/life/footprints/recap', {
    schema: {
      tags: ['life'],
      summary: '年度回顾：分享卡数据（只含城市级位置，不含轨迹）',
      querystring: z.object({ year: z.coerce.number().int().min(2000).max(2100).optional() }),
      response: { 200: RecapSchema, ...errorResponses },
    },
    handler: async (req) => recapView(ctx, req.ownerId, req.query.year ?? Number(today().slice(0, 4))),
  });

  // ---------------- trips ----------------
  r.get('/v1/life/footprints/trips/:id', {
    schema: { tags: ['life'], summary: '旅程详情：按天的路线、步数与订票信息', params: IdParams, response: { 200: TripDetailSchema, ...errorResponses } },
    handler: async (req, reply) => {
      const v = tripDetail(ctx, req.ownerId, req.params.id);
      setEtag(reply, v.version);
      return v;
    },
  });

  r.post('/v1/life/footprints/trips', {
    schema: {
      tags: ['life'],
      summary: '补录一段旅程（城市 + 日期）',
      body: z.object({ cityId: z.string().min(1).max(40), startDate: DateStr, endDate: DateStr, title: z.string().trim().max(60).optional() }),
      response: { 201: TripSummarySchema, ...errorResponses },
    },
    handler: async (req, reply) => {
      const city = cityById(req.body.cityId);
      if (!city) throw invalid('找不到这座城市');
      if (req.body.endDate < req.body.startDate) throw invalid('结束日期早于开始日期');
      if (req.body.startDate > today()) throw invalid('只能补录已经去过的旅程');
      if (daysBetween(req.body.startDate, req.body.endDate) > 366) throw invalid('一段旅程最长一年');
      const v = ctx.db.tx(() => {
        const id = newId('trip');
        const now = Date.now();
        ctx.db.run(
          `INSERT INTO footprint_trips (id, owner_id, title, title_from_owner, start_date, end_date, city_id, origin, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?)`,
          [id, req.ownerId, req.body.title || city.name, req.body.title ? 1 : 0, req.body.startDate, req.body.endDate, city.id, now, now],
        );
        refreshFootprints(ctx, req.ownerId);
        ctx.events.record(req.ownerId, 'footprint.trip.created', 'trip', id);
        return tripSummary(ctx, getTrip(ctx, req.ownerId, id));
      });
      return reply.status(201).send(v);
    },
  });

  r.patch('/v1/life/footprints/trips/:id', {
    schema: {
      tags: ['life'],
      summary: '改名 / 隐藏 / 合并旅程。If-Match 防止两端互相覆盖',
      params: IdParams,
      body: z.object({ title: z.string().trim().min(1).max(60).optional(), hidden: z.boolean().optional(), mergeWith: z.string().min(1).max(64).optional() }),
      response: { 200: TripSummarySchema, ...errorResponses },
    },
    handler: async (req, reply) => {
      const v = ctx.db.tx(() => {
        const t = getTrip(ctx, req.ownerId, req.params.id);
        const expected = ifMatchVersion(req);
        if (expected !== null && expected !== t.version) throw Errors.versionConflict(tripSummary(ctx, t));
        let start = t.start_date;
        let end = t.end_date;
        if (req.body.mergeWith) {
          const other = getTrip(ctx, req.ownerId, req.body.mergeWith);
          if (other.id === t.id) throw invalid('不能和自己合并');
          start = other.start_date < start ? other.start_date : start;
          end = other.end_date > end ? other.end_date : end;
          ctx.db.run('UPDATE footprint_trip_legs SET trip_id = ? WHERE trip_id = ?', [t.id, other.id]);
          // Keep a derived trip's key as hidden so it isn't re-created.
          if (other.auto_key) ctx.db.run('UPDATE footprint_trips SET hidden = 1, version = version + 1 WHERE id = ?', [other.id]);
          else ctx.db.run('DELETE FROM footprint_trips WHERE id = ?', [other.id]);
        }
        ctx.db.run(
          `UPDATE footprint_trips SET title = ?, title_from_owner = ?, hidden = ?, start_date = ?, end_date = ?, version = version + 1, updated_at = ? WHERE id = ?`,
          [req.body.title ?? t.title, req.body.title || req.body.mergeWith ? 1 : t.title_from_owner, req.body.hidden === undefined ? t.hidden : Number(req.body.hidden), start, end, Date.now(), t.id],
        );
        syncCelebrations(ctx, req.ownerId);
        ctx.events.record(req.ownerId, 'footprint.trip.updated', 'trip', t.id);
        return tripSummary(ctx, getTrip(ctx, req.ownerId, t.id));
      });
      setEtag(reply, v.version);
      return v;
    },
  });

  r.get('/v1/life/places/search', {
    schema: {
      tags: ['life'],
      summary: '城市搜索（补录旅程用）。本地地名表，不调用外部服务',
      querystring: z.object({ q: z.string().max(40) }),
      response: { 200: z.object({ items: z.array(z.object({ id: z.string(), name: z.string(), regionLabel: z.string() })) }), ...errorResponses },
    },
    handler: async (req) => ({
      items: searchCities(req.query.q).map((c) => ({ id: c.id, name: c.name, regionLabel: c.country === 'CN' ? provinceName(c.province) ?? '中国' : countryName(c.country) })),
    }),
  });

  // ---------------- my places ----------------
  r.get('/v1/life/footprints/places', {
    schema: { tags: ['life'], summary: '我的地点（家、宿舍与自己命名的地点）', response: { 200: z.object({ items: z.array(PlaceSchema) }), ...errorResponses } },
    handler: async (req) => ({ items: placesOf(ctx, req.ownerId).map(placeView) }),
  });

  r.post('/v1/life/footprints/places', {
    schema: {
      tags: ['life'],
      summary: '把一个停留点命名为「我的地点」。家和宿舍默认在界面上模糊',
      body: z.object({ name: z.string().trim().min(1).max(40), center: z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]), kind: PlaceKind.default('custom'), blur: z.boolean().optional() }),
      response: { 201: PlaceSchema, ...errorResponses },
    },
    handler: async (req, reply) => {
      const v = ctx.db.tx(() => {
        const id = newId('plc');
        const now = Date.now();
        const blur = req.body.blur ?? req.body.kind !== 'custom';
        ctx.db.run(
          `INSERT INTO footprint_places (id, owner_id, name, lat, lng, kind, blur, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [id, req.ownerId, req.body.name, req.body.center[1], req.body.center[0], req.body.kind, blur ? 1 : 0, now, now],
        );
        if (req.body.kind !== 'custom') refreshFootprints(ctx, req.ownerId);
        ctx.events.record(req.ownerId, 'footprint.place.created', 'place', id);
        return placeView(getPlace(ctx, req.ownerId, id));
      });
      return reply.status(201).send(v);
    },
  });

  r.patch('/v1/life/footprints/places/:id', {
    schema: {
      tags: ['life'],
      summary: '改名 / 改类型 / 开关模糊。If-Match',
      params: IdParams,
      body: z.object({ name: z.string().trim().min(1).max(40).optional(), kind: PlaceKind.optional(), blur: z.boolean().optional() }),
      response: { 200: PlaceSchema, ...errorResponses },
    },
    handler: async (req, reply) => {
      const v = ctx.db.tx(() => {
        const p = getPlace(ctx, req.ownerId, req.params.id);
        const expected = ifMatchVersion(req);
        if (expected !== null && expected !== p.version) throw Errors.versionConflict(placeView(p));
        ctx.db.run('UPDATE footprint_places SET name = ?, kind = ?, blur = ?, version = version + 1, updated_at = ? WHERE id = ?', [
          req.body.name ?? p.name, req.body.kind ?? p.kind, req.body.blur === undefined ? p.blur : Number(req.body.blur), Date.now(), p.id,
        ]);
        if (req.body.kind && req.body.kind !== p.kind) refreshFootprints(ctx, req.ownerId);
        ctx.events.record(req.ownerId, 'footprint.place.updated', 'place', p.id);
        return placeView(getPlace(ctx, req.ownerId, p.id));
      });
      setEtag(reply, v.version);
      return v;
    },
  });

  r.delete('/v1/life/footprints/places/:id', {
    schema: { tags: ['life'], params: IdParams, response: { 200: z.object({ ok: z.literal(true) }), ...errorResponses } },
    handler: async (req) =>
      ctx.db.tx(() => {
        const p = getPlace(ctx, req.ownerId, req.params.id);
        ctx.db.run('DELETE FROM footprint_places WHERE id = ?', [p.id]);
        if (p.kind !== 'custom') refreshFootprints(ctx, req.ownerId);
        return { ok: true as const };
      }),
  });

  r.post('/v1/life/footprints/celebrations/ack', {
    schema: {
      tags: ['life'],
      summary: '首次点亮 / 里程碑动画播完后标记，下次不再播放',
      body: z.object({ keys: z.array(z.string().min(1).max(80)).min(1).max(50) }),
      response: { 200: z.object({ ok: z.literal(true), acked: z.number().int() }), ...errorResponses },
    },
    handler: async (req) => {
      const now = Date.now();
      const acked = ctx.db.tx(() =>
        req.body.keys.reduce((n, key) => n + ctx.db.run('UPDATE footprint_celebrations SET acked_at = ? WHERE owner_id = ? AND key = ? AND acked_at IS NULL', [now, req.ownerId, key]).changes, 0),
      );
      return { ok: true as const, acked };
    },
  });
}
