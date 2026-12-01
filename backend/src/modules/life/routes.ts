import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { Errors } from '../../platform/errors.js';
import { errorResponses, ifMatchVersion, setEtag } from '../../platform/http.js';
import { newId } from '../../platform/ids.js';
import { WEEKDAY_LABEL, WEEKDAY_SHORT, addDays, bjParts, toBjIso } from '../../platform/time.js';
import { IdParams, IsoTime, agoLabel } from '../shared.js';
import { registerSearchResolver } from '../search/routes.js';

const DateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

function dateLabels(date: string) {
  const p = bjParts(Date.parse(`${date}T12:00:00+08:00`));
  return { dateLabel: `${p.month} 月 ${p.day} 日`, weekdayLabel: WEEKDAY_LABEL[p.weekday]!, weekday: p.weekday };
}

// ======================================================================= 26 / 27 日记

interface JournalRow {
  id: string;
  owner_id: string;
  entry_date: string;
  title: string;
  body: string;
  status: 'draft' | 'final';
  version: number;
  created_at: number;
  updated_at: number;
}

const JournalSchema = z.object({
  id: z.string(),
  date: z.string(),
  dateLabel: z.string(),
  weekdayLabel: z.string(),
  title: z.string(),
  body: z.string(),
  excerpt: z.string(),
  status: z.enum(['draft', 'final']),
  statusLabel: z.string(),
  savedLabel: z.string().describe('草稿已保存 · 已完成'),
  updatedAt: IsoTime,
  updatedLabel: z.string().nullable(),
  version: z.number().int(),
});

function journalView(ctx: AppContext, j: JournalRow): z.infer<typeof JournalSchema> {
  const d = dateLabels(j.entry_date);
  return {
    id: j.id,
    date: j.entry_date,
    dateLabel: d.dateLabel,
    weekdayLabel: d.weekdayLabel,
    title: j.title,
    body: j.body,
    excerpt: j.body.replace(/\s+/g, ' ').slice(0, 80),
    status: j.status,
    statusLabel: j.status === 'draft' ? '草稿' : '已完成',
    savedLabel: j.status === 'draft' ? '草稿已保存' : '已完成',
    updatedAt: toBjIso(j.updated_at),
    updatedLabel: agoLabel(j.updated_at, ctx.clock.now()),
    version: j.version,
  };
}

function getJournal(ctx: AppContext, ownerId: string, id: string): JournalRow {
  const j = ctx.db.get<JournalRow>('SELECT * FROM journal_entries WHERE id = ? AND owner_id = ?', [id, ownerId]);
  if (!j) throw Errors.notFound('日记');
  return j;
}

function indexJournal(ctx: AppContext, j: JournalRow) {
  ctx.search.upsert(j.owner_id, 'journal', j.id, j.title || dateLabels(j.entry_date).dateLabel, j.body);
}

registerSearchResolver('journal', (ctx, ownerId, id) => {
  const v = journalView(ctx, getJournal(ctx, ownerId, id));
  return { type: 'journal', id, title: v.title || v.dateLabel, subtitle: `${v.dateLabel} · ${v.statusLabel}`, meta: null, href: `/journal/${id}/edit` };
});

// ======================================================================= 28 足迹

interface FootprintRow {
  id: string;
  visit_date: string;
  place: string;
  detail: string;
  source: 'manual' | 'shortcut';
}

const FootprintSchema = z.object({ id: z.string(), place: z.string(), detail: z.string(), source: z.enum(['manual', 'shortcut']), sourceLabel: z.string() });

export function insertFootprint(ctx: AppContext, ownerId: string, f: { date: string; place: string; detail: string; source: 'manual' | 'shortcut'; externalRef?: string | null }): { id: string; created: boolean } {
  const externalRef = f.externalRef?.trim() || null;
  if (externalRef) {
    const ex = ctx.db.get<{ id: string }>('SELECT id FROM footprints WHERE owner_id = ? AND source = ? AND external_ref = ?', [ownerId, f.source, externalRef]);
    if (ex) return { id: ex.id, created: false };
  }
  const id = newId('fp');
  ctx.db.run(`INSERT INTO footprints (id, owner_id, visit_date, place, detail, source, external_ref, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [
    id, ownerId, f.date, f.place, f.detail, f.source, externalRef, Date.now(),
  ]);
  ctx.events.record(ownerId, 'footprint.created', 'footprint', id);
  return { id, created: true };
}

// ======================================================================= 29 健康

export function upsertHealthDay(
  ctx: AppContext,
  ownerId: string,
  day: string,
  source: 'manual' | 'apple_health',
  steps: number | null | undefined,
  activeMinutes: number | null | undefined,
  extra: { distanceM?: number | null; floors?: number | null } = {},
): void {
  if (steps == null && activeMinutes == null && extra.distanceM == null && extra.floors == null) return;
  ctx.db.run(
    `INSERT INTO health_daily (owner_id, day, source, steps, active_minutes, distance_m, floors, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(owner_id, day, source) DO UPDATE SET steps = COALESCE(excluded.steps, steps), active_minutes = COALESCE(excluded.active_minutes, active_minutes),
       distance_m = COALESCE(excluded.distance_m, distance_m), floors = COALESCE(excluded.floors, floors), updated_at = excluded.updated_at`,
    [ownerId, day, source, steps ?? null, activeMinutes ?? null, extra.distanceM ?? null, extra.floors ?? null, Date.now()],
  );
}

/** Hour-by-hour steps (0–23, Beijing time) for the 足迹 timeline. */
export function upsertHealthHours(ctx: AppContext, ownerId: string, day: string, source: 'manual' | 'apple_health', hours: { hour: number; steps: number }[]): void {
  for (const h of hours) {
    ctx.db.run(
      `INSERT INTO health_hourly (owner_id, day, hour, source, steps, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(owner_id, day, hour, source) DO UPDATE SET steps = excluded.steps, updated_at = excluded.updated_at`,
      [ownerId, day, h.hour, source, h.steps, Date.now()],
    );
  }
}

const HEALTH_SOURCE_LABEL = { manual: '手动记录', apple_health: 'Apple 健康（快捷指令上报）' } as const;

export function registerLifeRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();

  // ---------------- journal ----------------
  r.get('/v1/life/journal', {
    schema: {
      tags: ['life'],
      summary: '日记（26）：按日期倒序，突出草稿',
      response: { 200: z.object({ items: z.array(JournalSchema), todayDraftId: z.string().nullable() }), ...errorResponses },
    },
    handler: async (req) => {
      const rows = ctx.db.all<JournalRow>('SELECT * FROM journal_entries WHERE owner_id = ? ORDER BY entry_date DESC, updated_at DESC', [req.ownerId]);
      const today = bjParts(ctx.clock.now()).date;
      return { items: rows.map((j) => journalView(ctx, j)), todayDraftId: rows.find((j) => j.entry_date === today && j.status === 'draft')?.id ?? null };
    },
  });

  r.post('/v1/life/journal', {
    schema: {
      tags: ['life'],
      summary: '写日记（27 新建）。默认今天、草稿',
      body: z.object({ date: DateStr.optional(), title: z.string().max(200).default(''), body: z.string().max(50_000).default('') }),
      response: { 201: JournalSchema, ...errorResponses },
    },
    handler: async (req, reply) =>
      reply.status(201).send(
        ctx.db.tx(() => {
          const id = newId('jrn');
          const now = Date.now();
          ctx.db.run(`INSERT INTO journal_entries (id, owner_id, entry_date, title, body, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'draft', ?, ?)`, [
            id, req.ownerId, req.body.date ?? bjParts(ctx.clock.now()).date, req.body.title, req.body.body, now, now,
          ]);
          const j = getJournal(ctx, req.ownerId, id);
          indexJournal(ctx, j);
          ctx.events.record(req.ownerId, 'journal.created', 'journal', id);
          return journalView(ctx, j);
        }),
      ),
  });

  r.get('/v1/life/journal/:id', {
    schema: { tags: ['life'], params: IdParams, response: { 200: JournalSchema, ...errorResponses } },
    handler: async (req, reply) => {
      const v = journalView(ctx, getJournal(ctx, req.ownerId, req.params.id));
      setEtag(reply, v.version);
      return v;
    },
  });

  r.patch('/v1/life/journal/:id', {
    schema: {
      tags: ['life'],
      summary: '自动保存草稿 / 编辑。If-Match 防止两台设备互相覆盖；412 时 details.current 为另一端的版本',
      params: IdParams,
      body: z.object({ date: DateStr.optional(), title: z.string().max(200).optional(), body: z.string().max(50_000).optional(), status: z.enum(['draft', 'final']).optional() }),
      response: { 200: JournalSchema, ...errorResponses },
    },
    handler: async (req, reply) => {
      const v = ctx.db.tx(() => {
        const j = getJournal(ctx, req.ownerId, req.params.id);
        const expected = ifMatchVersion(req);
        if (expected !== null && expected !== j.version) throw Errors.versionConflict(journalView(ctx, j));
        ctx.db.run('UPDATE journal_entries SET entry_date = ?, title = ?, body = ?, status = ?, version = version + 1, updated_at = ? WHERE id = ?', [
          req.body.date ?? j.entry_date, req.body.title ?? j.title, req.body.body ?? j.body, req.body.status ?? j.status, Date.now(), j.id,
        ]);
        const fresh = getJournal(ctx, req.ownerId, j.id);
        indexJournal(ctx, fresh);
        ctx.events.record(req.ownerId, 'journal.updated', 'journal', j.id);
        return journalView(ctx, fresh);
      });
      setEtag(reply, v.version);
      return v;
    },
  });

  r.delete('/v1/life/journal/:id', {
    schema: { tags: ['life'], params: IdParams, response: { 200: z.object({ ok: z.literal(true) }), ...errorResponses } },
    handler: async (req) =>
      ctx.db.tx(() => {
        getJournal(ctx, req.ownerId, req.params.id);
        ctx.db.run('DELETE FROM journal_entries WHERE id = ?', [req.params.id]);
        ctx.search.remove(req.ownerId, 'journal', req.params.id);
        ctx.events.record(req.ownerId, 'journal.deleted', 'journal', req.params.id);
        return { ok: true as const };
      }),
  });

  // ---------------- footprints ----------------
  r.get('/v1/life/footprints', {
    schema: {
      tags: ['life'],
      summary: '足迹（28）：手动或快捷指令记录的地点名称，按日期分组。路线与停留点见 /v1/life/footprints/day',
      response: {
        200: z.object({ days: z.array(z.object({ date: z.string(), dateLabel: z.string(), weekdayLabel: z.string(), items: z.array(FootprintSchema) })) }),
        ...errorResponses,
      },
    },
    handler: async (req) => {
      const rows = ctx.db.all<FootprintRow>('SELECT * FROM footprints WHERE owner_id = ? ORDER BY visit_date DESC, created_at', [req.ownerId]);
      const days = new Map<string, FootprintRow[]>();
      for (const f of rows) days.set(f.visit_date, [...(days.get(f.visit_date) ?? []), f]);
      return {
        days: [...days].map(([date, items]) => ({
          date,
          ...dateLabels(date),
          items: items.map((f) => ({ id: f.id, place: f.place, detail: f.detail, source: f.source, sourceLabel: f.source === 'manual' ? '手动记录' : '快捷指令' })),
        })),
      };
    },
  });

  r.post('/v1/life/footprints', {
    schema: {
      tags: ['life'],
      summary: '手动记录足迹（日期 + 地点）',
      body: z.object({ date: DateStr.optional(), place: z.string().trim().min(1).max(100), detail: z.string().max(200).default('') }),
      response: { 201: z.object({ id: z.string() }), ...errorResponses },
    },
    handler: async (req, reply) =>
      reply.status(201).send(
        ctx.db.tx(() => ({ id: insertFootprint(ctx, req.ownerId, { date: req.body.date ?? bjParts(ctx.clock.now()).date, place: req.body.place, detail: req.body.detail, source: 'manual' }).id })),
      ),
  });

  r.delete('/v1/life/footprints/:id', {
    schema: { tags: ['life'], params: IdParams, response: { 200: z.object({ ok: z.literal(true) }), ...errorResponses } },
    handler: async (req) => {
      if (!ctx.db.run('DELETE FROM footprints WHERE id = ? AND owner_id = ?', [req.params.id, req.ownerId]).changes) throw Errors.notFound('足迹');
      return { ok: true as const };
    },
  });

  // ---------------- health ----------------
  r.get('/v1/life/health', {
    schema: {
      tags: ['life'],
      summary: '健康（29）：一周步数与活动时长。只记录，不做健康判断',
      querystring: z.object({ date: DateStr.optional().describe('any day inside the week; default today') }),
      response: {
        200: z.object({
          range: z.object({ from: z.string(), to: z.string(), label: z.string() }),
          days: z.array(z.object({ date: z.string(), weekdayLabel: z.string(), isToday: z.boolean(), steps: z.number().int().nullable(), activeMinutes: z.number().int().nullable(), source: z.string().nullable() })),
          today: z.object({ steps: z.number().int().nullable(), stepsLabel: z.string().nullable(), activeMinutes: z.number().int().nullable(), activeLabel: z.string().nullable() }),
          weekAverageSteps: z.number().int().nullable(),
          sources: z.array(z.object({ source: z.string(), label: z.string(), lastUpdatedLabel: z.string().nullable() })),
          disclaimer: z.string(),
        }),
        ...errorResponses,
      },
    },
    handler: async (req) => {
      const today = bjParts(ctx.clock.now()).date;
      const anchor = req.query.date ?? today;
      const wd = bjParts(Date.parse(`${anchor}T12:00:00+08:00`)).weekday;
      const monday = addDays(anchor, 1 - wd);
      const rows = ctx.db.all<{ day: string; source: 'manual' | 'apple_health'; steps: number | null; active_minutes: number | null; updated_at: number }>(
        'SELECT * FROM health_daily WHERE owner_id = ? AND day BETWEEN ? AND ?',
        [req.ownerId, monday, addDays(monday, 6)],
      );
      const days = Array.from({ length: 7 }, (_, i) => {
        const date = addDays(monday, i);
        // A device-reported value wins over a manual one for the same day.
        const pick = rows.find((x) => x.day === date && x.source === 'apple_health') ?? rows.find((x) => x.day === date && x.source === 'manual');
        return { date, weekdayLabel: WEEKDAY_SHORT[i + 1]!, isToday: date === today, steps: pick?.steps ?? null, activeMinutes: pick?.active_minutes ?? null, source: pick ? HEALTH_SOURCE_LABEL[pick.source] : null };
      });
      const t = days.find((d) => d.isToday);
      const withSteps = days.filter((d) => d.steps != null);
      const allSources = ctx.db.all<{ source: 'manual' | 'apple_health'; last: number }>('SELECT source, MAX(updated_at) AS last FROM health_daily WHERE owner_id = ? GROUP BY source', [req.ownerId]);
      const p1 = dateLabels(monday);
      const p2 = dateLabels(addDays(monday, 6));
      return {
        range: { from: monday, to: addDays(monday, 6), label: `${p1.dateLabel}—${p2.dateLabel}` },
        days,
        today: {
          steps: t?.steps ?? null,
          stepsLabel: t?.steps != null ? `${t.steps.toLocaleString('en-US')} 步` : null,
          activeMinutes: t?.activeMinutes ?? null,
          activeLabel: t?.activeMinutes != null ? `${t.activeMinutes} 分钟` : null,
        },
        weekAverageSteps: withSteps.length ? Math.round(withSteps.reduce((n, d) => n + d.steps!, 0) / withSteps.length) : null,
        sources: allSources.map((s) => ({ source: s.source, label: HEALTH_SOURCE_LABEL[s.source], lastUpdatedLabel: agoLabel(s.last, Date.now()) })),
        disclaimer: '数据仅作个人记录，不构成健康判断。',
      };
    },
  });

  const healthRecord = z.object({
    date: z.iso.date(), sourceLabel:z.string(), hour:z.int().min(0).max(23).nullable(),
    steps:z.int().nullable(),activeMinutes:z.int().nullable(),distanceM:z.int().nullable(),floors:z.int().nullable(),
  });
  r.get('/v1/life/health/record', {
    schema: {
      tags:['life'],summary:'打开一个指定来源的每日或小时健康原件',
      querystring:z.object({date:z.iso.date(),source:z.enum(['manual','apple_health']),hour:z.coerce.number().int().min(0).max(23).optional()}),
      response:{200:healthRecord,...errorResponses},
    },
    handler:async(req)=>{
      const {date,source,hour}=req.query;
      const fields=hour===undefined?'steps,active_minutes AS activeMinutes,distance_m AS distanceM,floors':'steps,NULL AS activeMinutes,NULL AS distanceM,NULL AS floors';
      const row=ctx.db.get<Pick<z.infer<typeof healthRecord>,'steps'|'activeMinutes'|'distanceM'|'floors'>>(
        `SELECT ${fields} FROM ${hour===undefined?'health_daily':'health_hourly'} WHERE owner_id=? AND day=? AND source=? ${hour===undefined?'':'AND hour=?'}`,
        [req.ownerId,date,source,...(hour===undefined?[]:[hour])]);
      if(!row) throw Errors.notFound('健康记录');
      return {...row,date,sourceLabel:HEALTH_SOURCE_LABEL[source],hour:hour??null};
    },
  });

  r.put('/v1/life/health/:date', {
    schema: {
      tags: ['life'],
      summary: '手动记录某天的步数 / 活动时长',
      params: z.object({ date: DateStr }),
      body: z.object({ steps: z.number().int().min(0).max(200_000).nullable().optional(), activeMinutes: z.number().int().min(0).max(1440).nullable().optional() }),
      response: { 200: z.object({ ok: z.literal(true) }), ...errorResponses },
    },
    handler: async (req) =>
      ctx.db.tx(() => {
        upsertHealthDay(ctx, req.ownerId, req.params.date, 'manual', req.body.steps, req.body.activeMinutes);
        ctx.events.record(req.ownerId, 'health.updated', 'health', req.params.date);
        return { ok: true as const };
      }),
  });
}

export { dateLabels };
