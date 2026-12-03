import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { errorResponses } from '../../platform/http.js';
import { IdParams } from '../shared.js';
import {
  AssignmentAction,
  AssignmentView,
  ChecklistChange,
  ChecklistChanged,
  ChecklistParams,
  Delegation,
  HousebotBoard,
  Opened,
  RevisionReceipt,
  Status,
  taskId,
} from './protocol.js';
import { setChecklistItem } from './checklist.js';
import { resolveCandidate } from './candidates.js';
import { housebotBoard, openDiscovery, receiveRevision } from './housebot-store.js';
import {
  assignmentDetail,
  changeAssignment,
  clarifyAssignment,
  delegate,
  deleteAssignment,
  listSuggestions,
  ownerState,
  preferences,
} from './store.js';
import { registerSkillRoutes } from './skill-routes.js';
import { resolveEffect } from './effects.js';

const result = z.object({ taskId, href: z.string() });
const pointer = (id: string) => ({ taskId: id, href: '/tasks/' + encodeURIComponent(id) + '/edit' });
const area = z.enum([
  'today',
  'tasks',
  'calendar',
  'inbox',
  'search',
  'messages',
  'email',
  'campus',
  'collections',
  'portfolio',
  'journal',
  'footprints',
  'health',
  'ledger',
  'subscriptions',
  'homelab',
  'settings',
]);

async function status(ctx: AppContext, ownerId: string): Promise<z.infer<typeof Status>> {
  const { piModelStatus } = await import('./pi-provider.js');
  const s = ownerState(ctx, ownerId);
  const modelState = piModelStatus(ctx, ownerId);
  return {
    enabled: !!s.enabled,
    nextReviewAt: s.needs_attention ? null : s.next_review_at,
    lastReviewAt: s.last_review_at,
    lastWorkerAt: s.last_worker_at,
    preferences: preferences(ctx, ownerId),
    suggestions: listSuggestions(ctx, ownerId),
    state: !s.enabled ? 'paused' : s.needs_attention ? 'needs_attention' : modelState !== 'ready' ? modelState : s.failures ? 'retrying' : 'ready',
  };
}

export function registerPersonalAgentRoutes(app: FastifyInstance, ctx: AppContext): void {
  registerSkillRoutes(app, ctx);
  const r = app.withTypeProvider<ZodTypeProvider>(),
    tags = ['assistant'];
  r.get('/v1/assistant/housebot', {
    schema: {
      tags,
      summary: '本人的委托、待接成品、待拍板问题与主动发现',
      response: { 200: HousebotBoard, ...errorResponses },
    },
    handler: async (req) => housebotBoard(ctx, req.ownerId),
  });
  r.get('/v1/assistant/status', {
    schema: { tags, summary: '全天候助手的运行状态、长期偏好与建议', response: { 200: Status, ...errorResponses } },
    handler: async (req) => status(ctx, req.ownerId),
  });
  r.patch('/v1/assistant/status', {
    schema: { tags, body: z.object({ enabled: z.boolean() }), response: { 200: Status, ...errorResponses } },
    handler: async (req) => {
      ctx.db.tx(() => {
        ownerState(ctx, req.ownerId);
        ctx.db.run(
          `UPDATE personal_agent_owners SET enabled=?,next_review_at=?,failures=0,needs_attention=0,retry_at=0,lease_id=NULL,lease_until=NULL WHERE owner_id=?`,
          [req.body.enabled, ctx.clock.now(), req.ownerId],
        );
        ctx.db.run(
          `UPDATE personal_agent_tasks SET state='queued',next_at=?,lease_id=NULL,lease_until=NULL
          WHERE owner_id=? AND (state='running' OR (watch_event_seq IS NOT NULL AND lease_id IS NOT NULL))`,
          [ctx.clock.now(), req.ownerId],
        );
        ctx.events.record(req.ownerId, 'assistant.updated', 'owner', req.ownerId);
      });
      return status(ctx, req.ownerId);
    },
  });
  r.delete('/v1/assistant/preferences/:key', {
    schema: {
      tags,
      params: z.object({ key: z.string().min(1).max(120) }),
      response: { 200: z.object({ ok: z.boolean() }), ...errorResponses },
    },
    handler: async (req) => {
      ctx.db.run('UPDATE personal_agent_preferences SET dismissed=1 WHERE owner_id=? AND key=?', [
        req.ownerId,
        req.params.key,
      ]);
      return { ok: true };
    },
  });
  r.post('/v1/assistant/observations', {
    config: { idempotency: false },
    schema: {
      tags,
      body: z.object({ area }),
      response: { 200: z.object({ recorded: z.boolean() }), ...errorResponses },
    },
    handler: async (req) =>
      ctx.db.tx(() => {
        if (!ownerState(ctx, req.ownerId).enabled) return { recorded: false };
        const last = ctx.db.get<{ created_at: number }>(
          `SELECT created_at FROM domain_events WHERE owner_id=? AND type='workbench.viewed' AND entity_id=? ORDER BY seq DESC LIMIT 1`,
          [req.ownerId, req.body.area],
        );
        if (last && last.created_at > Date.now() - 30 * 60_000) return { recorded: false };
        ctx.events.record(req.ownerId, 'workbench.viewed', 'area', req.body.area);
        return { recorded: true };
      }),
  });
  r.post('/v1/assistant/tasks', {
    schema: {
      tags,
      summary: '立即在工作台待办中委托助手',
      body: Delegation,
      response: { 201: result, ...errorResponses },
    },
    handler: async (req, reply) => reply.status(201).send(pointer(delegate(ctx, req.ownerId, req.body))),
  });
  r.get('/v1/assistant/tasks/:id', {
    schema: {
      tags,
      params: IdParams,
      response: { 200: z.object({ assignment: AssignmentView.nullable() }), ...errorResponses },
    },
    handler: async (req) => ({ assignment: assignmentDetail(ctx, req.ownerId, req.params.id) }),
  });
  r.put('/v1/assistant/tasks/:id/checklist/:itemId', {
    schema: {
      tags,
      summary: '设置已交付核对事项的个人勾选状态',
      params: ChecklistParams,
      body: ChecklistChange,
      response: { 200: ChecklistChanged, ...errorResponses },
    },
    handler: async req => setChecklistItem(ctx, req.ownerId, req.params.id, req.body.revisionId, req.params.itemId, req.body.checked),
  });
  r.post('/v1/assistant/tasks/:id/candidates/:candidateId', {
    schema: { tags, summary: '确认或取消当前草稿所示的改动', params: z.object({id:taskId,candidateId:taskId}),
      body: z.object({action:z.enum(['confirm','cancel']),version:z.int().positive()}), response:{200:z.object({ok:z.boolean()}),...errorResponses} },
    handler: async req => resolveCandidate(ctx,req.ownerId,req.params.id,req.params.candidateId,req.body.version,req.body.action),
  });
  r.post('/v1/assistant/tasks/:id/received', {
    config: { idempotency: false },
    schema: {
      tags,
      summary: '在原待办中接过实际打开的成果版本',
      params: IdParams,
      body: RevisionReceipt,
      response: { 200: Opened, ...errorResponses },
    },
    handler: async (req) => ({ recorded: receiveRevision(ctx, req.ownerId, req.params.id, req.body.revisionId) }),
  });
  r.post('/v1/assistant/tasks/:id/discovery-opened', {
    config: { idempotency: false },
    schema: {
      tags,
      summary: '登记本人已打开这项主动发现的原待办',
      params: IdParams,
      response: { 200: Opened, ...errorResponses },
    },
    handler: async (req) => ({ recorded: openDiscovery(ctx, req.ownerId, req.params.id) }),
  });
  r.post('/v1/assistant/tasks/:id/clarification', {
    schema: {
      tags,
      params: IdParams,
      body: z.object({ answer: z.string().trim().min(1).max(2000) }),
      response: { 200: result, ...errorResponses },
    },
    handler: async (req) => {
      clarifyAssignment(ctx, req.ownerId, req.params.id, req.body.answer);
      return pointer(req.params.id);
    },
  });
  r.post('/v1/assistant/tasks/:id/action', {
    schema: {
      tags,
      params: IdParams,
      body: z.object({ action: AssignmentAction }),
      response: { 200: result, ...errorResponses },
    },
    handler: async (req) => {
      changeAssignment(ctx, req.ownerId, req.params.id, req.body.action);
      return pointer(req.params.id);
    },
  });
  r.delete('/v1/assistant/assignments/:id', {
    schema: {
      tags,
      summary: '删除委托及其未确认草稿，原待办和已保存的改动保持不变',
      params: z.strictObject({ id: taskId }),
      response: { 200: z.object({ ok: z.literal(true) }), ...errorResponses },
    },
    handler: async (req) => {
      deleteAssignment(ctx, req.ownerId, req.params.id);
      return { ok: true as const };
    },
  });
  r.post('/v1/assistant/tasks/:id/effects/:effectId', {
    schema: {
      tags,
      params: z.object({ id: taskId, effectId: taskId }),
      body: z.object({ action: z.enum(['confirm', 'cancel', 'undo', 'refresh']) }),
      response: { 200: result, ...errorResponses },
    },
    handler: async (req) => {
      resolveEffect(ctx, req.ownerId, req.params.id, req.params.effectId, req.body.action);
      return pointer(req.params.id);
    },
  });
}
