import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { Errors } from '../../platform/errors.js';
import { errorResponses, ifMatchVersion, setEtag } from '../../platform/http.js';
import { IdParams, reminderLabel } from '../shared.js';
import { ConnectionViewSchema, findConnectionByProvider, toConnectionView } from '../connections/repo.js';
import {
  AssignmentDetailSchema,
  AssignmentSummarySchema,
  PersonalPatchSchema,
  getAssignmentRow,
  toAssignmentDetail,
  updatePersonal,
} from './assignments.js';
import {
  AssignmentCountsSchema,
  AssignmentCourseSummarySchema,
  CourseDetailSchema,
  TimetableWeekSchema,
  type TermRow,
  buildAssignmentsOverview,
  buildTimetableWeek,
  findCurrentTerm,
  getCourseRow,
  toCourseDetail,
} from './courses.js';
import { CreateImportSchema, ImportViewSchema, confirmImport, createImportPreview, discardImport, getImport } from './import.js';
import { newId } from '../../platform/ids.js';
import { toBjIsoOrNull } from '../../platform/time.js';

export function registerCampusRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();

  const termInput = z.object({
    name: z.string().trim().min(1).max(80),
    week1Monday: z.iso.date().refine((date) => new Date(date).getUTCDay() === 1, '第一周须从周一开始'),
    weeksCount: z.number().int().min(1).max(30),
    weekStartsOn: z.enum(['monday','sunday']).optional(),
  });
  const termView = termInput.extend({ id: z.string() });
  const view = (term: TermRow) => ({ id: term.id, name: term.name, week1Monday: term.week1_monday, weeksCount: term.weeks_count, weekStartsOn: term.week_starts_on });
  r.get('/v1/campus/term', {
    schema: { tags: ['campus'], summary: '当前学期，首次设置前为空', response: { 200: z.object({ term: termView.nullable() }), ...errorResponses } },
    handler: async (req) => {
      const term = findCurrentTerm(ctx, req.ownerId);
      return { term: term ? view(term) : null };
    },
  });
  r.put('/v1/campus/term', {
    schema: { tags: ['campus'], summary: '首次设置学期与第一周周一', body: termInput, response: { 200: z.object({ term: termView }), ...errorResponses } },
    handler: async (req) => ctx.db.tx(() => {
      const { name, week1Monday, weeksCount } = req.body;
      const weekStartsOn = req.body.weekStartsOn ?? 'monday';
      const existing = findCurrentTerm(ctx, req.ownerId);
      if (existing) {
        if (existing.name !== name || existing.week1_monday !== week1Monday || existing.weeks_count !== weeksCount ||
          (req.body.weekStartsOn !== undefined && existing.week_starts_on !== weekStartsOn)) {
          throw Errors.conflict('TERM_ALREADY_CONFIGURED', '已有学期，请刷新查看当前设置');
        }
        return { term: view(existing) };
      }
      const id = newId('term');
      ctx.db.run('INSERT INTO terms (id, owner_id, name, week1_monday, weeks_count, is_current, week_starts_on) VALUES (?, ?, ?, ?, ?, 1, ?)',
        [id, req.ownerId, name, week1Monday, weeksCount, weekStartsOn]);
      ctx.events.record(req.ownerId, 'timetable.term_configured', 'term', id);
      return { term: { id, name, week1Monday, weeksCount, weekStartsOn } };
    }),
  });

  r.get('/v1/campus/timetable', {
    schema: {
      tags: ['campus'],
      summary: '周课表（11）与日课表（12，取 days[] 中对应一天）',
      querystring: z.object({
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('Any day inside the wanted week; default today'),
        week: z.coerce.number().int().min(1).max(30).optional(),
      }),
      response: { 200: TimetableWeekSchema, ...errorResponses },
    },
    handler: async (req) => buildTimetableWeek(ctx, req.ownerId, req.query.date, req.query.week),
  });

  r.get('/v1/campus/courses/:id', {
    schema: { tags: ['campus'], summary: '课程详情（13）', params: IdParams, response: { 200: CourseDetailSchema, ...errorResponses } },
    handler: async (req) => toCourseDetail(ctx, getCourseRow(ctx, req.ownerId, req.params.id)),
  });

  r.put('/v1/campus/courses/:id/personal', {
    schema: {
      tags: ['campus'],
      summary: '本人上课提醒（只改个人设置）',
      params: IdParams,
      body: z.object({ reminderMinutes: z.number().int().min(0).max(24 * 60).nullable() }),
      response: { 200: CourseDetailSchema, ...errorResponses },
    },
    handler: async (req) =>
      ctx.db.tx(() => {
        const course = getCourseRow(ctx, req.ownerId, req.params.id);
        const cur = ctx.db.get<{ version: number }>('SELECT version FROM course_personal WHERE course_id = ?', [course.id]);
        const expected = ifMatchVersion(req);
        if (expected !== null && (cur?.version ?? 0) !== expected) throw Errors.versionConflict(toCourseDetail(ctx, course));
        ctx.db.run(
          `INSERT INTO course_personal (course_id, owner_id, reminder_minutes, version, updated_at) VALUES (?, ?, ?, 1, ?)
           ON CONFLICT(course_id) DO UPDATE SET reminder_minutes = excluded.reminder_minutes, version = version + 1, updated_at = excluded.updated_at`,
          [course.id, req.ownerId, req.body.reminderMinutes, Date.now()],
        );
        ctx.events.record(req.ownerId, 'course.personal_updated', 'course', course.id, { reminderLabel: reminderLabel(req.body.reminderMinutes) });
        return toCourseDetail(ctx, course);
      }),
  });

  r.get('/v1/campus/assignments', {
    schema: {
      tags: ['campus'],
      summary: '畅课作业总览（14），按源截止升序，未设截止在最后，附课程分类与状态概况',
      querystring: z.object({
        status: z.enum(['pending', 'overdue', 'submitted', 'unknown', 'no_deadline']).optional(),
        courseId: z.string().optional(),
        externalCourseId: z.string().optional(),
      }),
      response: {
        200: z.object({
          items: z.array(AssignmentSummarySchema),
          summary: AssignmentCountsSchema.describe('Counts for the active course scope (before status filtering)'),
          courses: z.array(AssignmentCourseSummarySchema).describe('All synced 畅课 courses including zero-assignment courses'),
          source: ConnectionViewSchema.nullable().describe('畅课 connection incl. coverage「5/6 门课已同步」and failed courses'),
        }),
        ...errorResponses,
      },
    },
    handler: async (req) => {
      const conn = findConnectionByProvider(ctx, req.ownerId, 'changke');
      const overview = buildAssignmentsOverview(ctx, req.ownerId, req.query);
      return { ...overview, source: conn ? toConnectionView(ctx, conn) : null };
    },
  });

  r.get('/v1/campus/assignments/:id', {
    schema: { tags: ['campus'], summary: '作业详情（15）', params: IdParams, response: { 200: AssignmentDetailSchema, ...errorResponses } },
    handler: async (req, reply) => {
      const d = toAssignmentDetail(ctx, getAssignmentRow(ctx, req.ownerId, req.params.id));
      setEtag(reply, d.personal.version);
      return d;
    },
  });

  r.put('/v1/campus/assignments/:id/personal', {
    schema: {
      tags: ['campus'],
      summary: '个人「已处理」与提醒。不改变源截止和畅课提交状态。If-Match = personal.version',
      params: IdParams,
      body: PersonalPatchSchema,
      response: { 200: AssignmentDetailSchema, ...errorResponses },
    },
    handler: async (req, reply) => {
      const d = updatePersonal(ctx, req.ownerId, req.params.id, req.body, ifMatchVersion(req));
      setEtag(reply, d.personal.version);
      return d;
    },
  });

  r.get('/v1/campus/sources', {
    schema: {
      tags: ['campus'],
      summary: '校园账号与来源（16）：课表文件快照与畅课持续同步分开展示',
      response: {
        200: z.object({
          timetable: z.object({
            kind: z.literal('snapshot'),
            label: z.string(),
            note: z.string(),
            lastImport: z.object({ id: z.string(), fileName: z.string(), confirmedAt: z.string().nullable(), headline: z.string() }).nullable(),
          }),
          lms: ConnectionViewSchema.nullable(),
        }),
        ...errorResponses,
      },
    },
    handler: async (req) => {
      const last = ctx.db.get<{ id: string; file_name: string; confirmed_at: number; applied_diff: string }>(
        `SELECT id, file_name, confirmed_at, applied_diff FROM timetable_imports WHERE owner_id = ? AND status = 'confirmed' ORDER BY confirmed_at DESC LIMIT 1`,
        [req.ownerId],
      );
      const conn = findConnectionByProvider(ctx, req.ownerId, 'changke');
      return {
        timetable: {
          kind: 'snapshot' as const,
          label: '文件快照',
          note: '课表来自你导入的文件，不会自动跟随学校临时调课。',
          lastImport: last
            ? {
                id: last.id,
                fileName: last.file_name,
                confirmedAt: toBjIsoOrNull(last.confirmed_at),
                headline: (JSON.parse(last.applied_diff) as { summary: { headline: string } }).summary.headline,
              }
            : null,
        },
        lms: conn ? toConnectionView(ctx, conn) : null,
      };
    },
  });

  r.post('/v1/campus/timetable-imports', {
    schema: {
      tags: ['campus'],
      summary: '上传 .ics 并预览（17）。不会写入课表',
      body: CreateImportSchema,
      response: { 201: ImportViewSchema, ...errorResponses },
    },
    handler: async (req, reply) => reply.status(201).send(createImportPreview(ctx, req.ownerId, req.body)),
  });

  r.get('/v1/campus/timetable-imports/:id', {
    schema: { tags: ['campus'], params: IdParams, response: { 200: ImportViewSchema, ...errorResponses } },
    handler: async (req) => getImport(ctx, req.ownerId, req.params.id),
  });

  r.post('/v1/campus/timetable-imports/:id/confirm', {
    schema: {
      tags: ['campus'],
      summary: '确认导入：按当前课表重新计算差量并写入。重复确认返回首次结果',
      params: IdParams,
      response: { 200: ImportViewSchema, ...errorResponses },
    },
    handler: async (req) => confirmImport(ctx, req.ownerId, req.params.id),
  });

  r.post('/v1/campus/timetable-imports/:id/discard', {
    schema: { tags: ['campus'], params: IdParams, response: { 200: ImportViewSchema, ...errorResponses } },
    handler: async (req) => discardImport(ctx, req.ownerId, req.params.id),
  });
}
