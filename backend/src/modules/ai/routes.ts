import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { errorResponses } from '../../platform/http.js';
import { DraftSchema } from '../messaging/service.js';
import {
  ATTACHMENT_BYTES,
  AssistantAttachmentParams,
  AssistantAttachmentSchema,
  AssistantAttachmentUploadSchema,
  assistantAttachment,
  deleteUnsentAttachment,
  uploadAssistantAttachment,
} from './attachments.js';
import { deleteAssistantConversation, getAssistantConversation, listAssistantConversations, retainedAssistantTurn } from './conversations.js';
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
  AssistantConversationParams,
  AssistantPrefsPatchSchema,
  AssistantPrefsSchema,
  AssistantTurnInputSchema,
  AssistantTurnResponseSchema,
  ProposalViewSchema,
  cancelProposal,
  commitProposal,
  getAssistantPrefs,
  listAudit,
  protectAssistantReplay,
  saveAssistantPrefs,
  undoAction,
} from './assistant.js';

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
      summary: '更新 AI 助手设置（加密保存 DeepSeek API Key、模型名、L1 模块自动执行白名单、月度预算）',
      body: AssistantPrefsPatchSchema,
      response: { 200: AssistantPrefsSchema, ...errorResponses },
    },
    handler: async (req) => saveAssistantPrefs(ctx, req.ownerId, req.body),
  });

  r.post('/v1/ai/assistant/turn', {
    preValidation: async (req) => {
      const key = req.headers['idempotency-key'];
      if (typeof key === 'string') protectAssistantReplay(ctx, req.ownerId, key);
    },
    schema: {
      tags: ['ai'],
      summary: 'AI 助手对话轮次：L0 只读自动查询，L1 默认生成预览卡片（可按模块开启自动执行），L2 强制预览确认，L3 后端硬阻断',
      body: AssistantTurnInputSchema,
      response: { 200: AssistantTurnResponseSchema, ...errorResponses },
    },
    handler: async (req) => retainedAssistantTurn(ctx, req.ownerId, req.body, req.idem!.key),
  });

  r.post('/v1/ai/assistant/attachments', {
    bodyLimit: 4 * Math.ceil(ATTACHMENT_BYTES / 3) + 4096,
    schema: {
      tags: ['ai'],
      summary: '上传 HouseBot 附件（单个 ≤ 8 MB，base64）。随下一轮 attachmentIds 发送后归入该对话，删除对话即删除附件；未发送的附件 24 小时后清理。文本类文件经本地隐私核对后才会提供给模型',
      body: AssistantAttachmentUploadSchema,
      response: { 201: AssistantAttachmentSchema, ...errorResponses },
    },
    handler: async (req, reply) => reply.code(201).send(await uploadAssistantAttachment(ctx, req.ownerId, req.body)),
  });

  r.delete('/v1/ai/assistant/attachments/:id', {
    schema: {
      tags: ['ai'], summary: '移除尚未发送的 HouseBot 附件（已发送的附件随对话删除，返回 409）',
      params: AssistantAttachmentParams, response: { 200: z.object({ ok: z.literal(true) }), ...errorResponses },
    },
    handler: async req => deleteUnsentAttachment(ctx, req.ownerId, req.params.id),
  });

  r.get('/v1/ai/assistant/attachments/:id/download', {
    schema: {
      tags: ['ai'],
      summary: '下载本人上传的 HouseBot 附件原件',
      params: AssistantAttachmentParams,
      produces: ['application/octet-stream'],
      response: { 200: z.any().meta({ type: 'string', format: 'binary' }), ...errorResponses },
    },
    handler: async (req, reply) => {
      const item = assistantAttachment(ctx, req.ownerId, req.params.id);
      const name = encodeURIComponent(item.name).replace(/['()*]/g, ch => '%' + ch.charCodeAt(0).toString(16));
      return reply
        .header('cache-control', 'private, no-store')
        .header('x-content-type-options', 'nosniff')
        .header('content-security-policy', "sandbox; default-src 'none'")
        .header('content-disposition', 'attachment; filename="attachment"; filename*=UTF-8\'\'' + name)
        .type('application/octet-stream')
        .send(item.bytes);
    },
  });

  r.get('/v1/ai/assistant/conversations', {
    schema: { tags: ['ai'], summary: '列出本人保留的 HouseBot 对话', response: { 200: AssistantConversationList, ...errorResponses } },
    handler: async req => listAssistantConversations(ctx, req.ownerId),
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

  r.post('/v1/ai/assistant/proposals/:id/commit', {
    schema: {
      tags: ['ai'],
      summary: '确认执行变更提案（带版本乐观锁检查，冲突返回 412，执行后写入可撤销审计记录）',
      params: z.object({ id: z.string() }),
      response: { 200: z.object({ proposal: ProposalViewSchema, action: ActionAuditSchema }), ...errorResponses },
    },
    handler: async (req) => commitProposal(ctx, req.ownerId, req.params.id),
  });

  r.post('/v1/ai/assistant/proposals/:id/cancel', {
    schema: {
      tags: ['ai'],
      summary: '取消待确认的变更提案',
      params: z.object({ id: z.string() }),
      response: { 200: ProposalViewSchema, ...errorResponses },
    },
    handler: async (req) => cancelProposal(ctx, req.ownerId, req.params.id),
  });

  r.post('/v1/ai/assistant/actions/:id/undo', {
    schema: {
      tags: ['ai'],
      summary: '一键撤销 AI 已执行的写操作（恢复 before_json 快照或删除新建记录）',
      params: z.object({ id: z.string() }),
      response: { 200: ActionAuditSchema, ...errorResponses },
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
