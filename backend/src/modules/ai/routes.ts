import { promotionTool } from '../personal-agent/skill-proposals.js';
import { refreshSuggestion } from '../personal-agent/suggestions.js';
import { dryRunWriteTool } from './tools.js';
import { SubscriptionCorrection } from '../ledger/subscriptions.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { errorResponses } from '../../platform/http.js';
import { AppError, Errors } from '../../platform/errors.js';
import { DraftSchema } from '../messaging/service.js';
import {
  deleteAssistantConversation,
  getAssistantConversation,
  getAssistantStream,
  listAssistantConversations,
  markAssistantStreamRead,
  refreshRetainedReceipt,
  retainedAssistantTurn,
} from './conversations.js';
import {
  ArticleSummarySchema,
  ReplySuggestionSchema,
  SuggestionEnvelope,
  TaskSuggestionSchema,
  TriageSchema,
  aiStatus,
  applyReplySuggestion,
  summarizeArticle,
  suggestReply,
  suggestTask,
  triageInbox,
} from './service.js';
import {
  ActionAuditSchema,
  AssistantConversationDeleted,
  AssistantConversationDetail,
  AssistantConversationList,
  AssistantConversationListQuery,
  AssistantConversationParams,
  AssistantPrefsPatchSchema,
  AssistantPrefsSchema,
  AssistantStreamQuerySchema,
  AssistantStreamReadInputSchema,
  AssistantStreamReadResponseSchema,
  AssistantStreamResponseSchema,
  AssistantTurnInputSchema,
  AssistantTurnResponseSchema,
  AssistantTurnEventSchema,
  ProposalViewSchema,
  getProposal,
  getCommittedProposal,
  type ProposalView,
  cancelProposal,
  renewProposal,
  commitProposal,
  getAssistantPrefs,
  listAudit,
  saveAssistantPrefs,
  undoAction,
  insertProposal,
  backgroundSuggestions,
} from './assistant.js';

const turnPath = '/v1/ai/assistant/turn';

function openTurnStream(req: FastifyRequest, reply: FastifyReply, replayed = false) {
  reply.hijack();
  reply.raw.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store, no-transform',
    'x-accel-buffering': 'no',
    'x-request-id': req.id,
    ...(replayed && { 'idempotent-replayed': 'true' }),
  });
  return (event: z.infer<typeof AssistantTurnEventSchema>) => {
    reply.raw.write(`event: ${event.type}\ndata: ${JSON.stringify(AssistantTurnEventSchema.parse(event))}\n\n`);
  };
}

export function registerAiRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get('/v1/ai/status', {
    schema: {
      tags: ['ai'],
      summary: '智能建议是否开启（关闭时各页面隐藏建议入口，其余功能不受影响）',
      response: { 200: z.object({ enabled: z.boolean(), provider: z.string(), model: z.string().nullable() }) },
    },
    handler: async () => aiStatus(ctx),
  });

  r.post('/v1/ai/reply-suggestions', {
    schema: {
      tags: ['ai'],
      summary: '回复草稿建议（07）。不会发送；采纳后写入草稿，仍由本人点「发送」',
      body: z.object({ conversationId: z.string() }),
      response: { 200: SuggestionEnvelope(ReplySuggestionSchema), ...errorResponses },
    },
    handler: async (req) => suggestReply(ctx, req.ownerId, req.body.conversationId),
  });

  r.post('/v1/ai/reply-suggestions/:id/apply', {
    schema: {
      tags: ['ai'],
      summary: '把建议放进草稿：与手动输入相同的版本校验（baseVersion 不一致返回 412）',
      params: z.object({ id: z.string() }),
      body: z.object({ baseVersion: z.number().int().min(0) }),
      response: { 200: DraftSchema, ...errorResponses },
    },
    handler: async (req) => applyReplySuggestion(ctx, req.ownerId, req.params.id, req.body.baseVersion),
  });

  r.post('/v1/ai/inbox-triage', {
    schema: {
      tags: ['ai'],
      summary: '收件箱分拣建议（02）。截止时间取自业务数据；采纳「转待办」时调用 POST /v1/tasks/from-source {source:{type:"inbox",id}, title}',
      response: { 200: SuggestionEnvelope(TriageSchema), ...errorResponses },
    },
    handler: async (req) => triageInbox(ctx, req.ownerId),
  });

  r.post('/v1/ai/task-suggestions', {
    schema: {
      tags: ['ai'],
      summary: '从消息/邮件预填待办（05）。dueSource=model 的时间需本人确认；保存仍走 POST /v1/tasks/from-source（同一原文只有一条待办）',
      body: z.object({ source: z.object({ type: z.enum(['message', 'email']), id: z.string() }) }),
      response: { 200: SuggestionEnvelope(TaskSuggestionSchema), ...errorResponses },
    },
    handler: async (req) => suggestTask(ctx, req.ownerId, req.body.source),
  });

  r.post('/v1/ai/article-summaries', {
    schema: {
      tags: ['ai'],
      summary: '文章要点（21）。仅对已读取正文的收藏生成；受限链接直接返回 unavailable，不调用模型',
      body: z.object({ itemId: z.string() }),
      response: { 200: SuggestionEnvelope(ArticleSummarySchema), ...errorResponses },
    },
    handler: async (req) => summarizeArticle(ctx, req.ownerId, req.body.itemId),
  });

  // =================================================================== AI 助手（DeepSeek V4.1 Flash + L0/L1/L2/L3 权限分层）

  r.get('/v1/ai/assistant/prefs', {
    schema: {
      tags: ['ai'],
      summary: '获取 AI 助手配置与模型状态（DeepSeek V4.1 Flash），永不返回明文 API Key',
      response: { 200: AssistantPrefsSchema, ...errorResponses },
    },
    handler: async (req) => getAssistantPrefs(ctx, req.ownerId),
  });

  r.put('/v1/ai/assistant/prefs', {
    schema: {
      tags: ['ai'],
      summary: '更新 AI 助手设置（加密保存 DeepSeek API Key、模型名、旧版模块偏好、月度预算）',
      body: AssistantPrefsPatchSchema,
      response: { 200: AssistantPrefsSchema, ...errorResponses },
    },
    handler: async (req) => saveAssistantPrefs(ctx, req.ownerId, req.body),
  });

  const refreshTurn = async (req: FastifyRequest) => {
    const key = req.headers['idempotency-key'];
    if (typeof key === 'string') refreshRetainedReceipt(ctx, req.ownerId, key);
  };
  function assertSession(req: FastifyRequest) {
    if (req.sessionId && !ctx.db.get(`SELECT 1 FROM sessions WHERE id=? AND owner_id=? AND revoked_at IS NULL
      AND (expires_at IS NULL OR expires_at>=?)`, [req.sessionId, req.ownerId, Date.now()])) throw Errors.unauthenticated();
  }
  r.post(turnPath, {
    preValidation: refreshTurn,
    schema: {
      tags: ['ai'],
      summary: 'AI 助手对话轮次：L0 只读自动查询，L1 和 L2 均须所有者确认，L3 后端硬阻断',
      body: AssistantTurnInputSchema,
      response: { 200: AssistantTurnResponseSchema, ...errorResponses },
    },
    handler: async (req) => retainedAssistantTurn(ctx, req.ownerId, req.body, req.idem!.key, { assertSession: () => assertSession(req) }),
  });

  r.post(turnPath + '/stream', {
    preValidation: refreshTurn,
    config: { idempotencyAlias: turnPath, replaySuccess(req, reply, body) {
      assertSession(req);
      const response = AssistantTurnResponseSchema.parse(JSON.parse(body));
      openTurnStream(req, reply, true)({ type: 'final', response });
      reply.raw.end();
    } },
    schema: {
      tags: ['ai'],
      summary: '流式助手对话，共用单轮回执与幂等键',
      description: '每个 SSE 帧的 event 与 data.type 对应。progress 表示安全的查询进度，delta 追加临时正文。'
        + 'thinking 在读完工具结果后的整理阶段发出 compose 标记，模型真实输出推理时以 text 追加脱敏片段；首轮规划随流开始，不另发标记。'
        + 'tool_start 与 tool_end 以 stepId 描述一个中文步骤（不含工具名、参数或原文），同一 stepId 的 tool_end 可再次发送以补充结果摘要。'
        + '只有 final 保存完整回复及可选的 activity；断开后用相同幂等键重试整个轮次，中断的轮次不保存任何过程。',
      body: AssistantTurnInputSchema,
      response: { 200: { content: { 'text/event-stream': { schema: AssistantTurnEventSchema } } }, ...errorResponses },
    },
    handler: async (req, reply) => {
      const receipt = req.idem!;
      if (receipt.replayed) return;
      const controller = new AbortController();
      const disconnect = () => controller.abort();
      reply.raw.once('close', disconnect);
      if (reply.raw.destroyed) disconnect();
      let stream: ReturnType<typeof openTurnStream> | undefined;
      const emit: NonNullable<typeof stream> = event => {
        controller.signal.throwIfAborted();
        (stream ??= openTurnStream(req, reply))(event);
      };
      try {
        const response = AssistantTurnResponseSchema.parse(await retainedAssistantTurn(ctx, req.ownerId, req.body, receipt.key,
          { signal: controller.signal, emit, assertSession: () => assertSession(req) }));
        receipt.settle(200, JSON.stringify(response));
        emit({ type: 'final', response });
      } catch (error) {
        if (!stream && !controller.signal.aborted) throw error;
        receipt.settle(500);
        if (controller.signal.aborted) {
          if (!stream) reply.hijack();
        } else {
          const appError = error instanceof AppError ? error : new AppError(500, 'INTERNAL', '这次回复未完成，请重试。', { retryable: true });
          emit({ type: 'error', code: appError.code, message: appError.message, status: appError.status, retryable: appError.retryable });
        }
      } finally {
        reply.raw.off('close', disconnect);
        if (stream && !reply.raw.destroyed) reply.raw.end();
      }
    },
  });

  r.get('/v1/ai/assistant/stream', {
    schema: {
      tags: ['ai'],
      summary: '获取 HouseBot 单一永续对话流（支持 before 游标分页、未读主动消息计数与归档统计）',
      querystring: AssistantStreamQuerySchema,
      response: { 200: AssistantStreamResponseSchema, ...errorResponses },
    },
    handler: async req => getAssistantStream(ctx, req.ownerId, req.query),
  });

  r.post('/v1/ai/assistant/stream/read', {
    schema: {
      tags: ['ai'],
      summary: '标记 HouseBot 单一对话流已读至指定消息或最新消息',
      body: AssistantStreamReadInputSchema,
      response: { 200: AssistantStreamReadResponseSchema, ...errorResponses },
    },
    handler: async req => markAssistantStreamRead(ctx, req.ownerId, req.body.throughTurnId),
  });

  r.get('/v1/ai/assistant/conversations', {
    schema: {
      tags: ['ai'],
      summary: '列出本人保留的 HouseBot 对话（支持 ?kind=archived 查看历史归档对话）',
      querystring: AssistantConversationListQuery,
      response: { 200: AssistantConversationList, ...errorResponses },
    },
    handler: async req => listAssistantConversations(ctx, req.ownerId, req.query.kind ?? 'all'),
  });

  r.get('/v1/ai/assistant/conversations/:id', {
    schema: { tags: ['ai'], summary: '打开 HouseBot 对话及原问答、引用与操作', params: AssistantConversationParams,
      response: { 200: AssistantConversationDetail, ...errorResponses } },
    handler: async req => getAssistantConversation(ctx, req.ownerId, req.params.id),
  });

  r.delete('/v1/ai/assistant/conversations/:id', {
    schema: { tags: ['ai'], summary: '删除本人选定的 HouseBot 对话', params: AssistantConversationParams,
      response: { 200: AssistantConversationDeleted, ...errorResponses } },
    handler: async req => deleteAssistantConversation(ctx, req.ownerId, req.params.id),
  });

  // Skill previews contain complete source. Keep only their identity in retry receipts and
  // recheck the source authorization on replay, including after a temporary storage outage.
  function retainSkillReceipt<T extends ProposalView | ReturnType<typeof commitProposal>>(req: FastifyRequest, response: T): T {
    const preview: ProposalView = 'toolName' in response ? response : response.proposal;
    if (preview.toolName === promotionTool && req.idem && !req.idem.replayed) {
      req.idem.settle(200, JSON.stringify({skillProposalId: preview.id, committed: 'proposal' in response}));
    }
    return response;
  }
  const proposalReplay = {replaySuccess(req: FastifyRequest, reply: FastifyReply, raw: string) {
    reply.header('idempotent-replayed', 'true');
    const saved = JSON.parse(raw);
    if (typeof saved.skillProposalId === 'string') {
      return reply.send(saved.committed ? getCommittedProposal(ctx, req.ownerId, saved.skillProposalId)
        : getProposal(ctx, req.ownerId, saved.skillProposalId));
    }
    return reply.type('application/json; charset=utf-8').serializer((body: unknown) => body as string).send(raw);
  }};

  r.post('/v1/ai/assistant/proposals/:id/commit', {
    config: proposalReplay,
    schema: {
      tags: ['ai'],
      summary: '确认执行变更提案（带版本乐观锁检查，冲突返回 412，执行后写入可撤销审计记录）',
      params: z.object({ id: z.string() }),
      response: { 200: z.object({ proposal: ProposalViewSchema, action: ActionAuditSchema }), ...errorResponses },
    },
    handler: async (req) => retainSkillReceipt(req, commitProposal(ctx, req.ownerId, req.params.id)),
  });

  r.post('/v1/ai/assistant/proposals/:id/preview', {
    config: proposalReplay,
    schema: { tags: ['ai'], summary: '基于当前值重新预览，替换原提案', params: z.object({ id: z.string() }),
      response: { 200: ProposalViewSchema, ...errorResponses } },
    handler: async req => retainSkillReceipt(req, renewProposal(ctx, req.ownerId, req.params.id)),
  });

  r.post('/v1/ai/assistant/proposals/:id/cancel', {
    config: proposalReplay,
    schema: {
      tags: ['ai'],
      summary: '取消待确认的变更提案',
      params: z.object({ id: z.string() }),
      response: { 200: ProposalViewSchema, ...errorResponses },
    },
    handler: async (req) => retainSkillReceipt(req, cancelProposal(ctx, req.ownerId, req.params.id, true)),
  });

  r.get('/v1/assistant/suggestions', {
    schema: { tags: ['assistant'], querystring: z.object({ taskId: z.string().max(100).optional() }), response: { 200: z.object({ items: z.array(ProposalViewSchema) }), ...errorResponses } },
    handler: async req => ({ items: backgroundSuggestions(ctx, req.ownerId, req.query.taskId) }),
  });
  r.post('/v1/assistant/suggestions/:id/preview', {
    schema: { tags: ['assistant'], params: z.object({ id: z.string() }), response: { 200: ProposalViewSchema, ...errorResponses } },
    handler: async req => refreshSuggestion(ctx, req.ownerId, req.params.id),
  });
  r.post('/v1/subscriptions/:id/correction-preview', {
    schema: { tags: ['subscriptions'], summary: '预览更正或恢复订阅金额与日期', params: z.object({ id: z.string() }),
      body: SubscriptionCorrection, response: { 200: ProposalViewSchema, ...errorResponses } },
    handler: async req => ctx.db.tx(() => insertProposal(ctx, req.ownerId,
      dryRunWriteTool(ctx, req.ownerId, 'correct_subscription', { subscriptionId: req.params.id, ...req.body }))),
  });

  r.post('/v1/ai/assistant/actions/:id/undo', {
    schema: {
      tags: ['ai'],
      summary: '预览撤销操作并核对当前值及拟恢复值',
      params: z.object({ id: z.string() }),
      response: { 200: ProposalViewSchema, ...errorResponses },
    },
    handler: async (req) => undoAction(ctx, req.ownerId, req.params.id),
  });

  r.get('/v1/ai/assistant/audit', {
    schema: {
      tags: ['ai'],
      summary: '查看 AI 助手写操作审计日志（支持一键撤销）',
      querystring: z.object({ limit: z.coerce.number().int().min(1).max(100).default(30) }),
      response: { 200: z.object({ items: z.array(ActionAuditSchema) }), ...errorResponses },
    },
    handler: async (req) => ({ items: listAudit(ctx, req.ownerId, req.query.limit) }),
  });
}
