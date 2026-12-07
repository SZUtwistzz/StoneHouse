import { applySkillPreview, previewSkill, promotionTool } from '../personal-agent/skill-proposals.js';
import { indexSkillPreview } from '../personal-agent/skills.js';
import { renewCrossSource } from '../personal-agent/cross-source.js';
import { commitWatchResult, refreshEffectProposal } from '../personal-agent/effects.js';
import { commitSuggestion, refreshSuggestion } from '../personal-agent/suggestions.js';
import { createHash } from 'node:crypto';
import { protectedAssistantText } from './assistant-privacy.js';
import { redactSecrets, redactValues } from './redact-secrets.js';
import { sourceStatus,type SourceRef } from './source-access.js';
import { runFailure } from '../personal-agent/run-audit.js';
import { memoryQueryVector, recallMemory } from '../personal-agent/memory.js';
import { preferences } from '../personal-agent/store.js';
import type { AssignmentCommand } from './chat-tools.js';
import { ownerClause } from './chat-intent.js';
import { commitAssignmentCommands, applyAssignmentCommands, focusedAssignment } from './assignment-commands.js';
import { z } from 'zod';
import { AssistantActivitySchema, ChatUpdateSchema, type ChatUpdate } from './chat-events.js';
import {
  ReviewNoteSchema,
  StreamAnchorSchema,
  StreamSegmentSchema,
  StreamTurnOriginSchema,
  type StreamSegment,
  type TimelineEventItem,
} from './stream-schema.js';
import { ActivityAudit, TurnActivity } from './chat-activity.js';
import type { AppContext } from '../../context.js';
import { ModelUnavailableError } from '../../connectors/ai/model.js';
import { configuredResearchUrls, PublicSources } from './public-sources.js';
import { loadAiPrefsRow as loadPrefsRow, resolveAiEngine as resolveEngine } from './model-resolver.js';
import { estimateOwnerMonthlySpentCents as estimateMonthlySpentCents } from './model-budget.js';
import { DEFAULT_DEEPSEEK_BASE_URL, DEFAULT_DEEPSEEK_MODEL } from '../../connectors/ai/pricing.js';
import { AppError, Errors } from '../../platform/errors.js';
import { newId } from '../../platform/ids.js';
import { RateLimiter } from '../../platform/ratelimit.js';
import { toBjIso } from '../../platform/time.js';
import { parseJson } from '../shared.js';
import { yuanLabel } from '../ledger/routes.js';
import {
  AUTO_EXECUTE_MODULES,
  MODULE_LABELS,
  WRITE_TOOL_META,
  checkHardBlockedIntent,
  commitWriteTool,
  dryRunWriteTool,
  runReadTool,
  undoWriteAction,
  type AssistantModule,
  type AutoExecuteModule,
  type Citation,
  type DryRunResult,
} from './tools.js';

const PROPOSAL_TTL_MS = { chat: 5 * 60_000, background: 7 * 24 * 60 * 60_000 };
type ProposalOrigin = keyof typeof PROPOSAL_TTL_MS;
const assistantLimiter = new RateLimiter(30, 60_000);

// ============================================================================
// Schemas
// ============================================================================

export const AutoExecuteModuleSchema = z.enum(AUTO_EXECUTE_MODULES);

export const DiffFieldSchema = z.object({
  label: z.string(),
  before: z.string().nullable(),
  after: z.string().nullable(),
});

export const CitationSchema = z.object({
  label: z.string(),
  href: z.string(),
  meta: z.string().nullable().optional(),
});

export const ProposalViewSchema = z.object({
  id: z.string(),
  tier: z.enum(['L1', 'L2']),
  module: z.string(),
  moduleLabel: z.string(),
  toolName: z.string(),
  summary: z.string(),
  diff: z.array(DiffFieldSchema),
  status: z.enum(['pending', 'committed', 'cancelled', 'expired']),
  entityHref: z.string().nullable(),
  actionAuditId: z.string().nullable(),
  expiresAt: z.string(),
  createdAt: z.string(),
});
export type ProposalView = z.infer<typeof ProposalViewSchema>;

export const ActionAuditSchema = z.object({
  id: z.string(),
  proposalId: z.string().nullable(),
  tier: z.enum(['L1', 'L2']),
  module: z.string(),
  moduleLabel: z.string(),
  toolName: z.string(),
  summary: z.string(),
  entityType: z.string(),
  entityId: z.string(),
  entityHref: z.string().nullable(),
  undoneAt: z.string().nullable(),
  canUndo: z.boolean(),
  createdAt: z.string(),
});
export type ActionAuditView = z.infer<typeof ActionAuditSchema>;

export const AssistantPrefsSchema = z.object({
  publicSources: PublicSources,
  enabled: z.boolean(),
  provider: z.enum(['deepseek', 'anthropic']),
  model: z.string(),
  baseUrl: z.string(),
  engine: z.enum(['deepseek', 'anthropic', 'scripted', 'local']),
  engineLabel: z.string(),
  hasApiKey: z.boolean(),
  apiKeySource: z.enum(['owner', 'env', 'none']),
  apiKeyPreview: z.string().nullable(),
  canStoreApiKey: z.boolean(),
  autoExecuteModules: z.array(AutoExecuteModuleSchema),
  monthlyBudgetCents: z.number().int().min(0),
  monthSpentCents: z.number().int().min(0),
  monthSpentLabel: z.string(),
  historyRetentionDays: z.number().int().min(1).max(365),
});
export type AssistantPrefsView = z.infer<typeof AssistantPrefsSchema>;

export const AssistantPrefsPatchSchema = z.object({
  publicSources: PublicSources.optional(),
  enabled: z.boolean().optional(),
  model: z.string().trim().min(1).max(80).optional(),
  baseUrl: z.string().trim().min(1).max(300).optional(),
  apiKey: z.string().trim().max(300).optional(),
  clearApiKey: z.boolean().optional(),
  autoExecuteModules: z.array(z.string()).max(20).optional(),
  monthlyBudgetCents: z.number().int().min(0).max(1_000_000).optional(),
  historyRetentionDays: z.number().int().min(1).max(365).optional(),
});

const ConversationId = z.string().min(1).max(100);
export const AssistantTurnInputSchema = z.strictObject({
  message: z.string().trim().min(1).max(2000),
  route: z.string().max(120).optional(),
  conversationId: ConversationId.nullish(),
  focusTaskId: z.string().min(1).max(100).optional(),
  replyToTurnId: z.string().min(1).max(100).optional(),
  history: z
    .array(
      z.strictObject({
        role: z.enum(['user', 'assistant']),
        text: z.string().max(1200),
      }),
    )
    .max(12)
    .default([]),
});

export const AssistantTurnResponseSchema = z.object({
  conversationId: ConversationId.optional(),
  turnId: z.string().min(1).max(100).optional(),
  reply: z.string(),
  segments: z.array(StreamSegmentSchema).optional(),
  engine: z.enum(['deepseek', 'anthropic', 'scripted', 'local']),
  model: z.string().nullable(),
  tierUsed: z.enum(['L0', 'L1', 'L2', 'L3']),
  citations: z.array(CitationSchema),
  proposals: z.array(ProposalViewSchema),
  executedActions: z.array(ActionAuditSchema),
  blocked: z
    .object({
      code: z.string(),
      reason: z.string(),
      guidance: z.string(),
    })
    .nullable(),
  usage: z.object({
    inputTokens: z.number().int().nullable(),
    outputTokens: z.number().int().nullable(),
    latencyMs: z.number().int(),
  }),
  /** Optional, redacted process trace: thinking time, model reasoning and Chinese step titles. Older turns omit it. */
  activity: AssistantActivitySchema.optional(),
});
export type AssistantTurnResponse = z.infer<typeof AssistantTurnResponseSchema>;
export const AssistantTurnEventSchema = z.discriminatedUnion('type', [
  ...ChatUpdateSchema.options,
  z.strictObject({ type: z.literal('final'), response: AssistantTurnResponseSchema }),
  z.strictObject({ type: z.literal('error'), code: z.string(), message: z.string(), status: z.number().int(), retryable: z.boolean() }),
]);
export const AssistantConversationParams = z.strictObject({ id: ConversationId });
export const AssistantConversationListQuery = z.object({
  kind: z.enum(['all', 'archived']).optional(),
});
export const AssistantConversationSummary = z.strictObject({
  id: ConversationId,
  title: z.string(),
  updatedAt: z.string(),
});
export const AssistantConversationList = z.strictObject({ items: z.array(AssistantConversationSummary) });
export const AssistantConversationDetail = AssistantConversationSummary.extend({
  turns: z.array(z.strictObject({
    id: z.string(),
    role: z.enum(['user', 'assistant']),
    text: z.string(),
    response: AssistantTurnResponseSchema.optional(),
  })),
});
export const AssistantConversationDeleted = z.strictObject({ ok: z.literal(true) });

export const StreamTurnSchema = z.object({
  id: z.string(),
  role: z.enum(['user', 'assistant']),
  origin: StreamTurnOriginSchema,
  at: z.string(),
  headline: z.string().optional(),
  segments: z.array(StreamSegmentSchema).optional(),
  text: z.string(),
  proposals: z.array(ProposalViewSchema).optional(),
  citations: z.array(CitationSchema).optional(),
  executedActions: z.array(ActionAuditSchema).optional(),
  blocked: AssistantTurnResponseSchema.shape.blocked.optional(),
  activity: AssistantActivitySchema.optional(),
  reviewNote: ReviewNoteSchema.optional(),
  replyTo: StreamAnchorSchema.optional(),
  taskId: z.string().optional(),
  revisionId: z.string().optional(),
});
export type StreamTurn = z.infer<typeof StreamTurnSchema>;

export const AssistantStreamQuerySchema = z.object({
  before: z.string().min(1).max(100).optional(),
  limit: z.coerce.number().int().min(1).max(80).default(40),
});

export const AssistantStreamResponseSchema = z.object({
  conversationId: ConversationId,
  today: z.string(),
  unreadCount: z.number().int().nonnegative(),
  archivedCount: z.number().int().nonnegative(),
  hasMore: z.boolean(),
  nextCursor: z.string().nullable(),
  turns: z.array(StreamTurnSchema),
});
export type AssistantStreamResponse = z.infer<typeof AssistantStreamResponseSchema>;

export const AssistantStreamReadInputSchema = z.strictObject({
  throughTurnId: z.string().min(1).max(100).optional(),
});

export const AssistantStreamReadResponseSchema = z.strictObject({
  ok: z.literal(true),
  unreadCount: z.number().int().nonnegative(),
});

// ============================================================================
// Database Row Types & Prefs
// ============================================================================

interface ProposalRow {
  origin: ProposalOrigin;
  id: string;
  owner_id: string;
  tier: 'L1' | 'L2';
  module: string;
  tool_name: string;
  summary: string;
  diff_json: string;
  payload_json: string;
  base_versions_json: string;
  status: 'pending' | 'committed' | 'cancelled' | 'expired';
  action_audit_id: string | null;
  expires_at: number;
  created_at: number;
  updated_at: number;
}

interface AuditRow {
  id: string;
  owner_id: string;
  proposal_id: string | null;
  tier: 'L1' | 'L2';
  module: string;
  tool_name: string;
  summary: string;
  entity_type: string;
  entity_id: string;
  entity_href: string | null;
  state_hash: string | null;
  before_json: string | null;
  after_json: string | null;
  undone_at: number | null;
  created_at: number;
}

function parseAutoExecuteModules(raw: string): AutoExecuteModule[] {
  const arr = parseJson<unknown[]>(raw, []);
  const allowed = new Set<string>(AUTO_EXECUTE_MODULES);
  return [...new Set(arr.filter((x): x is AutoExecuteModule => typeof x === 'string' && allowed.has(x)))];
}

function validateBaseUrl(ctx: AppContext, rawUrl: string): string {
  let u: URL;
  try {
    u = new URL(rawUrl.trim());
  } catch {
    throw new AppError(400, 'INVALID_BASE_URL', 'API 地址格式不正确，请输入完整的 HTTPS 地址（如 https://api.deepseek.com）');
  }
  const allowHttpInTest = ctx.config.env === 'test' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost');
  if (u.protocol !== 'https:' && !allowHttpInTest) {
    throw new AppError(400, 'INVALID_BASE_URL', 'DeepSeek API 地址必须使用 HTTPS 协议');
  }
  if (!allowHttpInTest) {
    const h = u.hostname.toLowerCase();
    if (
      h === 'localhost'
      || h === '0.0.0.0'
      || h.startsWith('127.')
      || h.startsWith('10.')
      || h.startsWith('192.168.')
      || /^172\.(1[6-9]|2\d|3[01])\./.test(h)
      || h.startsWith('169.254.')
      || h === '[::1]'
      || h.endsWith('.local')
      || h.endsWith('.internal')
    ) {
      throw new AppError(400, 'FORBIDDEN_BASE_URL', '出于安全限制，不允许将 AI API 地址指向本机或内网地址');
    }
  }
  return u.origin + u.pathname.replace(/\/+$/, '');
}

export function getAssistantPrefs(ctx: AppContext, ownerId: string): AssistantPrefsView {
  const row = loadPrefsRow(ctx, ownerId);
  const resolved = resolveEngine(ctx, row);
  const spent = estimateMonthlySpentCents(ctx, ownerId);
  return {
    enabled: row.enabled === 1,
    provider: row.provider === 'anthropic' ? 'anthropic' : 'deepseek',
    model: row.model || DEFAULT_DEEPSEEK_MODEL,
    baseUrl: row.base_url || DEFAULT_DEEPSEEK_BASE_URL,
    engine: resolved.engine,
    engineLabel: resolved.engineLabel,
    hasApiKey: resolved.apiKeySource !== 'none',
    apiKeySource: resolved.apiKeySource,
    apiKeyPreview: resolved.apiKeyPreview,
    canStoreApiKey: ctx.secrets.available,
    autoExecuteModules: parseAutoExecuteModules(row.auto_execute_modules),
    publicSources:configuredResearchUrls(ctx,ownerId),
    monthlyBudgetCents: row.monthly_budget_cents,
    monthSpentCents: spent,
    monthSpentLabel: yuanLabel(spent),
    historyRetentionDays: row.history_retention_days,
  };
}

export function saveAssistantPrefs(
  ctx: AppContext,
  ownerId: string,
  patch: z.infer<typeof AssistantPrefsPatchSchema>,
): AssistantPrefsView {
  const cur = loadPrefsRow(ctx, ownerId);
  let nextKeyEnc = cur.api_key_enc;
  if (patch.clearApiKey) {
    nextKeyEnc = null;
  } else if (patch.apiKey && patch.apiKey.trim()) {
    if (!ctx.secrets.available) {
      throw new AppError(503, 'CREDENTIALS_KEY_REQUIRED', '当前工作台未配置加密主密钥（CREDENTIALS_KEY），请改用环境变量 DEEPSEEK_API_KEY。');
    }
    nextKeyEnc = ctx.secrets.seal(patch.apiKey.trim());
  }

  const nextEnabled = patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : cur.enabled;
  const nextModel = patch.model?.trim() || cur.model || DEFAULT_DEEPSEEK_MODEL;
  const nextBaseUrl = patch.baseUrl ? validateBaseUrl(ctx, patch.baseUrl) : (cur.base_url || DEFAULT_DEEPSEEK_BASE_URL);
  const nextAutoModules = patch.autoExecuteModules !== undefined
    ? parseAutoExecuteModules(JSON.stringify(patch.autoExecuteModules))
    : parseAutoExecuteModules(cur.auto_execute_modules);
  const nextBudget = patch.monthlyBudgetCents !== undefined ? patch.monthlyBudgetCents : cur.monthly_budget_cents;
  const nextRetention = patch.historyRetentionDays !== undefined ? patch.historyRetentionDays : cur.history_retention_days;

  ctx.db.run(
    `INSERT INTO ai_assistant_prefs (owner_id, enabled, provider, model, base_url, api_key_enc, auto_execute_modules, monthly_budget_cents, history_retention_days, updated_at, public_sources)
     VALUES (?, ?, 'deepseek', ?, ?, ?, ?, ?, ?, ?, COALESCE(?, '[]'))
     ON CONFLICT(owner_id) DO UPDATE SET
       enabled = excluded.enabled,
       model = excluded.model,
       base_url = excluded.base_url,
       api_key_enc = excluded.api_key_enc,
       auto_execute_modules = excluded.auto_execute_modules,
       monthly_budget_cents = excluded.monthly_budget_cents,
       history_retention_days = excluded.history_retention_days,
       public_sources = CASE WHEN ? THEN excluded.public_sources ELSE ai_assistant_prefs.public_sources END,
       updated_at = excluded.updated_at`,
    [ownerId, nextEnabled, nextModel, nextBaseUrl, nextKeyEnc, JSON.stringify(nextAutoModules), nextBudget, nextRetention, Date.now(),patch.publicSources && JSON.stringify([...new Set(patch.publicSources.map(u=>new URL(u).href))]),patch.publicSources!==undefined],
  );
  if (nextEnabled !== cur.enabled) {
    ctx.events.record(ownerId, 'settings.updated', 'settings', 'ai_assistant', { fields: ['assistantEnabled'] });
  }
  return getAssistantPrefs(ctx, ownerId);
}

// ============================================================================
// Proposal & Audit Helpers
// ============================================================================

export function proposalReadable(ctx: AppContext, ownerId: string, payload: Record<string, unknown>) {
  return !Array.isArray(payload._sourceRefs) || payload._sourceRefs.every(ref => sourceStatus(ctx, ownerId, ref) === 'readable');
}

function toProposalView(ctx: AppContext, row: ProposalRow): ProposalView {
  const now = ctx.clock.now();
  const effectiveStatus = row.status === 'pending' && row.expires_at <= now ? 'expired' : row.status;
  const mod = row.module as AssistantModule;
  const payload = parseJson<Record<string, unknown>>(row.payload_json, {});
  const readable = proposalReadable(ctx, row.owner_id, payload);
  const entityHref = readable && typeof payload._entityHref === 'string' ? payload._entityHref : null;
  return {
    id: row.id,
    tier: row.tier,
    module: row.module,
    moduleLabel: MODULE_LABELS[mod] ?? row.module,
    toolName: row.tool_name,
    summary: readable ? row.summary : '来源当前不可用',
    diff: readable ? parseJson(row.diff_json, []) : [],
    status: effectiveStatus,
    entityHref,
    actionAuditId: row.action_audit_id,
    expiresAt: toBjIso(row.expires_at),
    createdAt: toBjIso(row.created_at),
  };
}

export function getProposal(ctx: AppContext, owner: string, id: string) {
  const row = ctx.db.get<ProposalRow>('SELECT * FROM ai_proposals WHERE owner_id=? AND id=?', [owner, id]);
  if (!row) throw Errors.notFound('变更提案');
  return toProposalView(ctx, row);
}

export function backgroundSuggestions(ctx: AppContext, ownerId: string, taskId?: string) {
  return ctx.db.all<ProposalRow>(`SELECT p.* FROM personal_agent_suggestions s JOIN ai_proposals p ON p.id=s.proposal_id
    WHERE s.owner_id=? AND p.owner_id=? AND p.status IN ('pending','expired')
    AND (? IS NULL OR p.payload_json->>'$.input.body.taskId'=? OR p.payload_json->>'$.input.options.parentId'=?)
    ORDER BY p.created_at DESC, p.id LIMIT 100`, [ownerId, ownerId, taskId, taskId, taskId]).map(row => toProposalView(ctx, row));
}

function toAuditView(ctx: AppContext, row: AuditRow): ActionAuditView {
  const mod = row.module as AssistantModule;
  const original = row.proposal_id ? ctx.db.get<{payload_json: string}>('SELECT payload_json FROM ai_proposals WHERE owner_id=? AND id=?', [row.owner_id, row.proposal_id]) : undefined;
  const readable = proposalReadable(ctx, row.owner_id, JSON.parse(original?.payload_json ?? '{}'));
  return {
    id: row.id,
    proposalId: row.proposal_id,
    tier: row.tier,
    module: row.module,
    moduleLabel: MODULE_LABELS[mod] ?? row.module,
    toolName: row.tool_name,
    summary: readable ? row.summary : '来源当前不可用',
    entityType: row.entity_type,
    entityId: row.entity_id,
    entityHref: readable ? row.entity_href : null,
    undoneAt: row.undone_at ? toBjIso(row.undone_at) : null,
    canUndo: readable && row.undone_at === null && Object.hasOwn(WRITE_TOOL_META, row.tool_name),
    createdAt: toBjIso(row.created_at),
  };
}

export function insertProposal(ctx: AppContext, ownerId: string, dry: DryRunResult, refs: SourceRef[] = [], origin: ProposalOrigin = 'chat'): ProposalView {
  const id = newId('aip');
  const now = ctx.clock.now();
  const boundRefs = Array.isArray(dry.payload._sourceRefs) ? dry.payload._sourceRefs as SourceRef[] : [];
  refs = [...new Map([...boundRefs, ...refs].map(ref => [JSON.stringify(ref), ref])).values()];
  const originRef = refs.find(ref => ref.kind === 'dream_source');
  const original = originRef && sourceStatus(ctx, ownerId, originRef) === 'readable'
    ? ctx.db.get<{href:string}>(`SELECT evidence->0->>'href' AS href FROM personal_agent_dream_discoveries WHERE owner_id=? AND id=?`, [ownerId,originRef.id])?.href
    : undefined;
  const entityHref = dry.entityHref ?? (original && /^\/(?!\/|v1\/)/.test(original) ? original : undefined);
  const payloadWithMeta = { ...dry.payload, ...(refs.length ? { _sourceRefs: refs } : {}), ...(entityHref ? { _entityHref: entityHref } : {}) };
  ctx.db.run(
    `INSERT INTO ai_proposals (id, owner_id, tier, module, tool_name, summary, diff_json, payload_json, base_versions_json, status, expires_at, created_at, updated_at, origin)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
    [
      id,
      ownerId,
      refs.some(ref => ['email', 'conversation', 'message', 'dream_source'].includes(ref.kind)) ? 'L2' : dry.tier,
      dry.module,
      dry.toolName,
      dry.summary,
      JSON.stringify(dry.diff),
      JSON.stringify(payloadWithMeta),
      JSON.stringify(dry.baseVersions),
      now + PROPOSAL_TTL_MS[origin],
      now,
      now,
      origin,
    ],
  );
  if (dry.toolName === promotionTool) indexSkillPreview(ctx, ownerId, id);
  return getProposal(ctx, ownerId, id);
}

// Include every record an inverse operation would touch. Bind both the original receipt and
// its undo preview to the same state so a later edit cannot be silently rolled back.
function undoState(ctx: AppContext, ownerId: string, tool: string, entityType: string, id: string, before: unknown) {
  const tables: Record<string, string> = { task: 'tasks', transaction: 'transactions', journal: 'journal_entries',
    collection: 'collection_items', homelab_event: 'hl_events', footprint: 'footprints', inbox_item: 'inbox_items',
    subscription: 'subscriptions', calendar_event: 'calendar_events', trip: 'footprint_trips' };
  const read = (table: string, key: string) => ctx.db.get('SELECT * FROM ' + table + ' WHERE owner_id=? AND id=?', [ownerId, key]) ?? null;
  let state: unknown;
  if (tool === 'update_subscription_reminder') {
    state = ctx.db.get('SELECT * FROM subscription_reminders WHERE owner_id=? AND subscription_id=?', [ownerId, id]) ?? null;
  } else if (entityType === 'assignment_personal') {
    state = ctx.db.get('SELECT * FROM assignment_personal WHERE owner_id=? AND assignment_id=?', [ownerId, id]) ?? null;
  } else if (entityType === 'draft') {
    state = ctx.db.get('SELECT d.* FROM drafts d JOIN conversations c ON c.id=d.conversation_id WHERE c.owner_id=? AND c.id=?', [ownerId, id]) ?? null;
  } else if (entityType === 'inbox_batch' && Array.isArray(before)) {
    state = before.map(row => read('inbox_items', row.id));
  } else if (tables[entityType]) {
    state = read(tables[entityType]!, id);
    if (entityType === 'inbox_item' && before && typeof before === 'object' && 'createdTaskId' in before && typeof before.createdTaskId === 'string')
      state = [state, read('tasks', before.createdTaskId)];
  } else return null;
  return state;
}

const stateHash = (state: unknown) => createHash('sha256').update(JSON.stringify(state)).digest('hex');

function legacyUndoMatches(row: AuditRow, state: unknown, before: any): boolean {
  const after = parseJson<any>(row.after_json ?? '', null);
  if (!after) return state == null;
  if (row.entity_type === 'inbox_batch' && Array.isArray(state) && Array.isArray(before))
    return state.every((s, i) => s?.version === before[i]?.version + 1);
  if (Array.isArray(state)) return state[0]?.version === after.version && (!state[1] || state[1].version === 1);
  if (!state || typeof state !== 'object') return false;
  const s = state as Record<string, unknown>;
  if (typeof after.version === 'number') return s.version === after.version;
  switch (row.tool_name) {
    case 'create_transaction': return s.version === 1 && s.amount_cents === after.amountCents && s.title === after.title;
    case 'update_or_delete_transaction': return s.version === before?.row?.version + 1;
    case 'create_footprint': return s.place === after.place && s.detail === after.detail && s.visit_date === after.date;
    case 'upsert_journal_draft': return s.title === after.title && s.body === after.body;
    case 'update_subscription_reminder': return s.offset_days === after.offsetDays;
    case 'resolve_homelab_event': return s.status === after.status && s.resolved_at === after.resolvedAt;
    default: return false;
  }
}

function recordAudit(
  ctx: AppContext,
  ownerId: string,
  proposalId: string | null,
  tier: 'L1' | 'L2',
  module: string,
  toolName: string,
  committed: ReturnType<typeof commitWriteTool>,
): ActionAuditView {
  const id = newId('aia');
  const now = ctx.clock.now();
  ctx.db.run(
    `INSERT INTO ai_action_audit (id, owner_id, proposal_id, tier, module, tool_name, summary, entity_type, entity_id, entity_href, before_json, after_json, created_at, state_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      ownerId,
      proposalId,
      tier,
      module,
      toolName,
      committed.summary,
      committed.entityType,
      committed.entityId,
      committed.entityHref,
      committed.before === undefined ? null : JSON.stringify(committed.before),
      committed.after === undefined ? null : JSON.stringify(committed.after),
      now,
      Object.hasOwn(WRITE_TOOL_META, toolName) ? stateHash(undoState(ctx, ownerId, toolName, committed.entityType, committed.entityId, committed.before)) : null,
    ],
  );
  return toAuditView(ctx, ctx.db.get<AuditRow>('SELECT * FROM ai_action_audit WHERE id = ?', [id])!);
}

export function getCommittedProposal(ctx: AppContext, owner: string, id: string) {
  const proposal = getProposal(ctx, owner, id);
  const audit = ctx.db.get<AuditRow>('SELECT * FROM ai_action_audit WHERE owner_id=? AND proposal_id=?', [owner, id]);
  if (!audit || proposal.status !== 'committed') throw Errors.notFound('确认记录');
  return { proposal, action: toAuditView(ctx, audit) };
}

export function commitProposal(ctx: AppContext, ownerId: string, proposalId: string): { proposal: ProposalView; action: ActionAuditView } {
  return ctx.db.tx(() => {
    const row = ctx.db.get<ProposalRow>('SELECT * FROM ai_proposals WHERE id = ? AND owner_id = ?', [proposalId, ownerId]);
    if (!row) throw Errors.notFound('变更提案');
    if (row.status === 'committed' && row.action_audit_id) {
      const existing = ctx.db.get<AuditRow>('SELECT * FROM ai_action_audit WHERE id = ? AND owner_id = ?', [row.action_audit_id, ownerId]);
      if (existing) return { proposal: toProposalView(ctx, row), action: toAuditView(ctx, existing) };
    }
    if (row.status === 'cancelled') throw new AppError(409, 'PROPOSAL_CANCELLED', '该变更提案已取消，如需操作请重新发起。');
    const now = ctx.clock.now();
    if (row.status === 'expired' || row.expires_at <= now) {
      ctx.db.run(`UPDATE ai_proposals SET status = 'expired', updated_at = ? WHERE id = ?`, [now, row.id]);
      throw new AppError(409, 'PROPOSAL_EXPIRED', '这份预览已过期，请重新查看当前改动。');
    }
    const payload = parseJson<Record<string, unknown>>(row.payload_json, {});
    if (!proposalReadable(ctx, ownerId, payload)) throw Errors.conflict('SOURCE_UNAVAILABLE', '原件当前不可用，请重新预览。');
    const baseVersions = parseJson<Record<string, number>>(row.base_versions_json, {});
    const committed = row.tool_name === 'undo_action'
      ? commitUndo(ctx, ownerId, String(payload.auditId), String(payload.stateHash))
      : row.tool_name === promotionTool ? applySkillPreview(ctx, ownerId, payload)
      : row.tool_name === 'watch_result' ? commitWatchResult(ctx,ownerId,payload,baseVersions)
      : row.tool_name === 'background_suggestion' ? commitSuggestion(ctx, ownerId, payload, baseVersions)
      : row.tool_name === 'assignment_commands' ? commitAssignmentCommands(ctx, ownerId, payload, baseVersions)
      : commitWriteTool(ctx, ownerId, row.tool_name, Object.fromEntries(Object.entries(payload).filter(([key]) => !key.startsWith('_'))), baseVersions);
    const audit = recordAudit(ctx, ownerId, row.id, row.tier, row.module, row.tool_name, committed);
    ctx.db.run(`UPDATE ai_proposals SET status = 'committed', action_audit_id = ?, updated_at = ? WHERE id = ?`, [audit.id, now, row.id]);
    ctx.events.record(ownerId, 'assistant.conversation.updated', 'proposal', row.id);
    const fresh = ctx.db.get<ProposalRow>('SELECT * FROM ai_proposals WHERE id = ?', [row.id])!;
    return { proposal: toProposalView(ctx, fresh), action: audit };
  });
}

export function renewProposal(ctx: AppContext, ownerId: string, id: string): ProposalView {
  return ctx.db.tx(() => {
    const row = ctx.db.get<ProposalRow>('SELECT * FROM ai_proposals WHERE owner_id=? AND id=?', [ownerId, id]);
    if (!row) throw Errors.notFound('提案');
    if (!['pending','expired'].includes(row.status)) throw Errors.conflict('PROPOSAL_CHANGED', '提案已处理。');
    const payload = JSON.parse(row.payload_json);
    if (!proposalReadable(ctx, ownerId, payload)) throw Errors.conflict('SOURCE_UNAVAILABLE', '原件当前不可用。');
    let next: ProposalView;
    if (row.origin === 'background') {
      if (row.tool_name === 'background_suggestion') return refreshSuggestion(ctx, ownerId, id);
      const effect = ctx.db.get<{ id: string; task_id: string }>(
        'SELECT e.id,e.task_id FROM personal_agent_effects e JOIN personal_agent_tasks a ON a.task_id=e.task_id WHERE a.owner_id=? AND e.proposal_id=?',
        [ownerId, id]);
      if (!effect) throw Errors.conflict('PROPOSAL_CHANGED', '这项后台操作已更新。');
      return refreshEffectProposal(ctx, ownerId, effect.task_id, effect.id);
    }
    if (row.tool_name === 'undo_action') next = undoAction(ctx, ownerId, payload.auditId);
    else {
      let dry: DryRunResult | undefined;
      if (row.tool_name === 'assignment_commands') {
        if (payload.brief) dry = { tier: row.tier, module: 'tasks', toolName: row.tool_name, summary: row.summary,
          diff: JSON.parse(row.diff_json), payload, baseVersions: {}, itemCount: 1 };
        else if (payload.commands) dry = applyAssignmentCommands(ctx, ownerId, payload.commands, [], payload.focus).preview;
      } else if (row.tool_name === promotionTool) {
        dry = previewSkill(ctx, ownerId, payload.taskId, payload._requestedArgs, payload._sourceRefs);
      } else if (payload._requestedArgs && Object.hasOwn(WRITE_TOOL_META, row.tool_name)) {
        dry = renewCrossSource(ctx,ownerId,dryRunWriteTool(ctx,ownerId,row.tool_name,payload._requestedArgs),payload,row.tier,row.diff_json);
      }
      if (!dry) throw Errors.conflict('NEW_REQUEST_REQUIRED', '请重新说明当前要修改的记录。');
      next = insertProposal(ctx, ownerId, dry, payload._sourceRefs);
    }
    if (next.id === id) return next;
    cancelProposal(ctx, ownerId, id);
    // The saved conversation follows the new preview across devices.
    ctx.db.run(`UPDATE assistant_conversation_turns SET response_json=json_set(response_json,
      (SELECT '$.proposals['||key||'].id' FROM json_each(response_json,'$.proposals') WHERE value->>'id'=? LIMIT 1),?)
      WHERE owner_id=? AND response_json IS NOT NULL AND EXISTS
      (SELECT 1 FROM json_each(response_json,'$.proposals') WHERE value->>'id'=?)`, [id,next.id,ownerId,id]);
    return next;
  });
}

export function cancelProposal(ctx: AppContext, ownerId: string, proposalId: string, byOwner = false): ProposalView {
  return ctx.db.tx(() => {
    const row = ctx.db.get<ProposalRow>('SELECT * FROM ai_proposals WHERE id = ? AND owner_id = ?', [proposalId, ownerId]);
    if (!row) throw Errors.notFound('变更提案');
    if (row.status === 'committed') throw new AppError(409, 'PROPOSAL_ALREADY_COMMITTED', '该提案已执行，如需回退请点「撤销」。');
    if (row.status === 'pending') {
      const now = ctx.clock.now();
      ctx.db.run(`UPDATE ai_proposals SET status='cancelled',updated_at=?,housebot_owner_cancelled_at=? WHERE id=?`, [now,byOwner ? now : null,row.id]);
      if (byOwner) ctx.events.record(ownerId, 'assistant.conversation.updated', 'proposal', row.id);
    }
    return toProposalView(ctx, ctx.db.get<ProposalRow>('SELECT * FROM ai_proposals WHERE id = ?', [row.id])!);
  });
}

function undoTarget(ctx: AppContext, ownerId: string, auditId: string) {
  const row = ctx.db.get<AuditRow>('SELECT * FROM ai_action_audit WHERE id=? AND owner_id=?', [auditId, ownerId]);
  if (!row) throw Errors.notFound('操作记录');
  if (row.undone_at !== null) throw Errors.conflict('ACTION_ALREADY_UNDONE', '这条操作已经撤销。');
  const before = parseJson<unknown>(row.before_json ?? '', null);
  if (!Object.hasOwn(WRITE_TOOL_META, row.tool_name)) throw Errors.conflict('NO_INVERSE', '此操作没有可恢复的记录。');
  const state = undoState(ctx, ownerId, row.tool_name, row.entity_type, row.entity_id, before);
  const hash = stateHash(state);
  if (row.state_hash ? hash !== row.state_hash : !legacyUndoMatches(row, state, before)) throw Errors.versionConflict({ message: '记录已变化，请重新查看当前值。' });
  return { row, before, hash };
}

export function undoAction(ctx: AppContext, ownerId: string, auditId: string, origin: ProposalOrigin = 'chat'): ProposalView {
  return ctx.db.tx(() => {
    const { row, hash } = undoTarget(ctx, ownerId, auditId);
    const pending = ctx.db.get<ProposalRow>(`SELECT * FROM ai_proposals WHERE owner_id=? AND tool_name='undo_action'
      AND status='pending' AND expires_at>? AND payload_json->>'auditId'=? AND payload_json->>'stateHash'=? AND origin=? ORDER BY rowid DESC LIMIT 1`,
      [ownerId, ctx.clock.now(), auditId, hash, origin]);
    if (pending) return toProposalView(ctx, pending);
    const original = ctx.db.get<ProposalRow>('SELECT * FROM ai_proposals WHERE id=? AND owner_id=?', [row.proposal_id, ownerId]);
    const forward = parseJson<DryRunResult['diff']>(original?.diff_json ?? '', []);
    const diff = forward.length ? forward.map(d => ({ label: d.label, before: d.after, after: d.before })) :
      [{ label: row.summary, before: row.after_json ? redactSecrets(row.after_json) : null, after: row.before_json ? redactSecrets(row.before_json) : null }];
    const refs = parseJson<Record<string, unknown>>(original?.payload_json ?? '{}', {})._sourceRefs as SourceRef[] | undefined;
    return insertProposal(ctx, ownerId, { tier: row.tier, module: row.module as AssistantModule,
      toolName: 'undo_action', summary: '撤销「' + row.summary + '」', diff,
      payload: { auditId, stateHash: hash }, baseVersions: {}, itemCount: 1, entityHref: row.entity_href,
    }, refs, origin);
  });
}

function commitUndo(ctx: AppContext, ownerId: string, auditId: string, expected: string) {
  const { row, before, hash } = undoTarget(ctx, ownerId, auditId);
  if (hash !== expected) throw Errors.versionConflict({});
  undoWriteAction(ctx, ownerId, row.tool_name, row.entity_id, before);
  ctx.db.run('UPDATE ai_action_audit SET undone_at=? WHERE id=?', [ctx.clock.now(), row.id]);
  return { summary: '已撤销「' + row.summary + '」', entityType: 'undo', entityId: row.id,
    entityHref: row.entity_href, before: null, after: null };
}

export function listAudit(ctx: AppContext, ownerId: string, limit = 30): ActionAuditView[] {
  const safeLimit = Math.max(1, Math.min(100, limit));
  const rows = ctx.db.all<AuditRow>('SELECT * FROM ai_action_audit WHERE owner_id = ? ORDER BY created_at DESC LIMIT ?', [ownerId, safeLimit]);
  return rows.map(row => toAuditView(ctx, row));
}

// ============================================================================
// Structured LLM Turn Planning + Zero-Cost Local Fallback
// ============================================================================

function dedupeCitations(list: Citation[]): Citation[] {
  const seen = new Set<string>();
  const out: Citation[] = [];
  for (const c of list) {
    const key = `${c.href}|${c.label}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
  }
  return out.slice(0, 8);
}

const DIRECT_L1_CREATE_TOOLS = new Set([
  'create_task',
  'create_calendar_event',
  'create_transaction',
  'create_subscription',
  'create_footprint',
  'create_trip',
  'save_collection',
  'update_subscription_reminder',
  'update_assignment_personal',
]);
const THIRD_PARTY_SOURCE_KINDS = new Set(['email', 'message', 'conversation', 'public_web', 'dream_source']);

function canAutoExecuteDirectL1(dry: DryRunResult, sourceRefs: SourceRef[]): boolean {
  if (dry.tier !== 'L1') return false;
  if (!DIRECT_L1_CREATE_TOOLS.has(dry.toolName)) return false;
  const boundRefs = Array.isArray(dry.payload._sourceRefs) ? dry.payload._sourceRefs as SourceRef[] : [];
  if ([...boundRefs, ...sourceRefs].some(ref => THIRD_PARTY_SOURCE_KINDS.has(ref.kind))) return false;
  return true;
}

function directL1TimelineEvent(dry: DryRunResult, action: ActionAuditView, now: number): TimelineEventItem {
  const isReminder = dry.toolName === 'create_task'
    || dry.toolName === 'create_calendar_event'
    || dry.toolName === 'update_subscription_reminder'
    || dry.toolName === 'update_assignment_personal';
  const titleMap: Record<string, string> = {
    create_task: '已记下提醒',
    create_calendar_event: '已添加日程',
    update_subscription_reminder: '已更新续费提醒',
    update_assignment_personal: '已更新作业提醒',
    create_transaction: '已记账',
    create_subscription: '已新增订阅',
    create_footprint: '已记录足迹',
    create_trip: '已记录行程',
    save_collection: '已收入收藏库',
  };
  const cleanDetail = action.summary
    .replace(/^(?:已新建待办|新建待办|已新增日程|已记账|已新增订阅|已记录足迹|已记录行程|已收藏|已更新)[：:\s]*/, '')
    .replace(/^[「『](.+)[」』]$/, '$1')
    .trim() || action.summary;
  return {
    id: newId('tev'),
    kind: isReminder ? 'reminder_set' : 'records_added',
    title: titleMap[dry.toolName] ?? '已记录',
    detail: redactSecrets(cleanDetail).slice(0, 120),
    at: toBjIso(now),
    targetId: action.entityHref ?? undefined,
  };
}

/**
 * Local zero-cost rule parser when no DeepSeek API Key is configured yet.
 * Covers everyday Stone House queries & writes cleanly while guiding user to add DeepSeek V4.1 Flash key.
 */
function runLocalFallback(
  ctx: AppContext,
  ownerId: string,
  message: string,
  sourceRefs: SourceRef[] = [],
  autoExecuteDirectL1 = false,
  emit?: (event: ChatUpdate) => void,
  turnRefs: SourceRef[] = sourceRefs,
): AssistantTurnResponse {
  const m = message.trim();
  const started = Date.now();
  const citations: Citation[] = [];
  const proposals: ProposalView[] = [];
  const executedActions: ActionAuditView[] = [];

  const applyDry = (dry: DryRunResult, replyPrefix: string): AssistantTurnResponse => {
    if (!ownerClause(m, m)) return localReply('如需执行这项更改，请直接告诉我要改动的记录。');
    if (autoExecuteDirectL1 && canAutoExecuteDirectL1(dry, turnRefs)) {
      const prop = insertProposal(ctx, ownerId, dry, turnRefs);
      const { action } = commitProposal(ctx, ownerId, prop.id);
      executedActions.push(action);
      const event = directL1TimelineEvent(dry, action, ctx.clock.now());
      emit?.({ type: 'timeline_event', event });
      const reply = dry.toolName.startsWith('update_') ? '已经帮你改好了。' : '记好了，已经帮你加上。';
      const segments: StreamSegment[] = [
        { id: newId('seg'), type: 'event', event },
        { id: newId('seg'), type: 'text', text: reply },
      ];
      return {
        reply,
        segments,
        engine: 'local',
        model: null,
        tierUsed: 'L1',
        citations: dedupeCitations(citations),
        proposals: [],
        executedActions,
        blocked: null,
        usage: { inputTokens: null, outputTokens: null, latencyMs: Date.now() - started },
      };
    }
    proposals.push(insertProposal(ctx, ownerId, dry, sourceRefs));
    const reply = replyPrefix + '请核对下方预览后确认。';
    return {
      reply,
      engine: 'local',
      model: null,
      tierUsed: proposals[0]!.tier,
      citations: dedupeCitations(citations),
      proposals,
      executedActions,
      blocked: null,
      usage: { inputTokens: null, outputTokens: null, latencyMs: Date.now() - started },
    };
  };

  try {
    const correction = /^(?:把|将|修改|更正|调整)?\s*[「“"]?(.+?)[」”"]?\s*(?:的)?(?:订阅)?(月费|年费|金额|下次续费日(?:期)?|续费日期)(?:改为|改成|调整为|更正为|设为|恢复跟随来源)\s*[¥￥]?\s*(.*?)\s*(?:元)?[。！!]?$/u.exec(m);
    if (correction) {
      const [, name, field, value] = correction;
      const restore = m.includes('恢复跟随来源');
      const patch = /日期|续费日/.test(field!) ? { nextRenewalDate: restore ? null : value } :
        { amountCents: restore ? null : /^\d+(?:\.\d{1,2})?$/.test(value!) ? Math.round(Number(value) * 100) : NaN };
      return applyDry(dryRunWriteTool(ctx, ownerId, 'correct_subscription', { nameQuery: name!.trim(), ...patch }), '');
    }
    // 1. Delete task (L2)
    const delTaskMatch = /^(?:删除|删掉|移除)(?:待办|任务)[：:\s]*[「“"]?(.+?)[」”"]?$/.exec(m);
    if (delTaskMatch?.[1]) {
      const dry = dryRunWriteTool(ctx, ownerId, 'delete_task', { titleQuery: delTaskMatch[1].trim() });
      return applyDry(dry, '该操作属于 L2 删除操作，');
    }

    // 2. Quick expense/income (L1): e.g. "记一笔 午饭 28" / "午饭花了 28.5 元"
    const txMatch = /(?:记一笔|记账|花了|消费|支出|买了)\s*(?:一笔)?\s*([^\d¥￥\s]{1,20})?\s*[¥￥]?\s*(\d+(?:\.\d{1,2})?)\s*(?:元|块|rmb)?\s*([^\d\s]{1,20})?/i.exec(m);
    if (txMatch && Number(txMatch[2]) > 0) {
      const amountYuan = Number(txMatch[2]);
      const title = (txMatch[1] || txMatch[3] || '日常消费').replace(/^(买了|花了|支出|消费)/, '').trim() || '日常消费';
      const dry = dryRunWriteTool(ctx, ownerId, 'create_transaction', { type: 'expense', amountYuan, title });
      return applyDry(dry, '');
    }

    // 3. Create task (L1): e.g. "新建待办 提交实验报告" / "提醒我 明天交作业"
    const createTaskMatch = /^(?:新建待办|添加待办|加个待办|记个待办|提醒我)[：:\s]*(.+)$/.exec(m);
    if (createTaskMatch?.[1]) {
      const title = createTaskMatch[1].trim();
      const dry = dryRunWriteTool(ctx, ownerId, 'create_task', { title });
      return applyDry(dry, '');
    }

    // 4. Complete task (L1)
    const doneTaskMatch = /^(?:完成待办|标记完成|把待办)[：:\s]*[「“"]?(.+?)[」”"]?(?:标记为?完成)?$/.exec(m);
    if (doneTaskMatch?.[1]) {
      const dry = dryRunWriteTool(ctx, ownerId, 'update_task', { titleQuery: doneTaskMatch[1].trim(), completed: true });
      return applyDry(dry, '');
    }

    // 5. Subscription reminder (L1): e.g. "把 Cursor 提醒改成提前 5 天"
    const subRemMatch = /把\s*[「“"]?(.+?)[」”"]?\s*(?:订阅)?(?:的)?(?:续费)?提醒(?:改成|设为|改为|调成)\s*(?:提前\s*(\d+)\s*天|不提醒|关闭)/.exec(m);
    if (subRemMatch?.[1]) {
      const offsetDays = subRemMatch[2] !== undefined ? Number(subRemMatch[2]) : null;
      const dry = dryRunWriteTool(ctx, ownerId, 'update_subscription_reminder', { nameQuery: subRemMatch[1].trim(), offsetDays });
      return applyDry(dry, '');
    }

    // 6. Footprint (L1): e.g. "记录足迹 深圳湾公园"
    const fpMatch = /^(?:记录足迹|打卡足迹|记个足迹)[：:\s]*(.+)$/.exec(m);
    if (fpMatch?.[1]) {
      const dry = dryRunWriteTool(ctx, ownerId, 'create_footprint', { place: fpMatch[1].trim() });
      return applyDry(dry, '');
    }

    // 7. L0 Queries
    if (/(订阅|续费|calends|每月.*固定)/i.test(m)) {
      const res = runReadTool(ctx, ownerId, 'list_subscriptions', {});
      const d = res.data as { activeCount: number; monthlyTotalLabel: string; upcoming14d: Array<{ name: string; nextRenewalDate: string; priceLabel: string }> };
      citations.push(...res.citations);
      const upcomingText = d.upcoming14d.length
        ? `\n\n未来 14 天将续费：\n${d.upcoming14d.map((u) => `- ${u.name}（${u.nextRenewalDate} · ${u.priceLabel}）`).join('\n')}`
        : '\n\n未来 14 天内暂无即将续费的订阅。';
      return {
        reply: `当前共有 **${d.activeCount}** 个生效订阅，折合每月 **${d.monthlyTotalLabel}**。${upcomingText}`,
        engine: 'local',
        model: null,
        tierUsed: 'L0',
        citations: dedupeCitations(citations),
        proposals: [],
        executedActions: [],
        blocked: null,
        usage: { inputTokens: null, outputTokens: null, latencyMs: Date.now() - started },
      };
    }

    if (/(花了多少|账单|支出|记账|财务|消费)/.test(m)) {
      const res = runReadTool(ctx, ownerId, 'get_ledger_summary', {});
      const d = res.data as { month: string; expenseLabel: string; incomeLabel: string; transactionCount: number; categories: Array<{ category: string; label: string }> };
      citations.push(...res.citations);
      const topCats = d.categories.slice(0, 4).map((c) => `${c.category} ${c.label}`).join('、');
      return {
        reply: `${d.month} 共记录 **${d.transactionCount}** 笔账单，累计支出 **${d.expenseLabel}**，收入 **${d.incomeLabel}**。${topCats ? `\n主要支出分类：${topCats}。` : ''}`,
        engine: 'local',
        model: null,
        tierUsed: 'L0',
        citations: dedupeCitations(citations),
        proposals: [],
        executedActions: [],
        blocked: null,
        usage: { inputTokens: null, outputTokens: null, latencyMs: Date.now() - started },
      };
    }

    if (/(设备|homelab|告警|服务器|节点)/i.test(m)) {
      const res = runReadTool(ctx, ownerId, 'get_homelab_status', {});
      const d = res.data as { devices: Array<{ name: string; statusLabel: string }>; firingCount: number };
      citations.push(...res.citations);
      return {
        reply: `Homelab 当前有 **${d.devices.length}** 台设备，活跃告警 **${d.firingCount}** 条。\n${d.devices.slice(0, 5).map((x) => `- ${x.name}：${x.statusLabel}`).join('\n')}`,
        engine: 'local',
        model: null,
        tierUsed: 'L0',
        citations: dedupeCitations(citations),
        proposals: [],
        executedActions: [],
        blocked: null,
        usage: { inputTokens: null, outputTokens: null, latencyMs: Date.now() - started },
      };
    }

    if (/(待办|任务|todo)/i.test(m)) {
      const res = runReadTool(ctx, ownerId, 'list_tasks', { completed: 'open' });
      const d = res.data as { total: number; items: Array<{ title: string; dueLabel: string | null }> };
      citations.push(...res.citations);
      return {
        reply: d.total
          ? `你目前有 **${d.total}** 条未完成待办：\n${d.items.slice(0, 6).map((t) => `- ${t.title}${t.dueLabel ? `（${t.dueLabel}）` : ''}`).join('\n')}`
          : '目前没有未完成的待办事项。',
        engine: 'local',
        model: null,
        tierUsed: 'L0',
        citations: dedupeCitations(citations),
        proposals: [],
        executedActions: [],
        blocked: null,
        usage: { inputTokens: null, outputTokens: null, latencyMs: Date.now() - started },
      };
    }

    // Default: Today overview + tip to configure DeepSeek V4.1 Flash
    const res = runReadTool(ctx, ownerId, 'get_today_overview', {});
    const d = res.data as {
      dateLabel: string;
      totalOpenTasks: number;
      pendingInboxCount: number;
      upcomingSubscriptions7d: Array<{ name: string }>;
      firingHomelabEvents: Array<{ title: string }>;
    };
    citations.push(...res.citations);
    citations.push({ label: '前往设置填入 DeepSeek API Key', href: '/settings' });
    return {
      reply: [
        `今天是 **${d.dateLabel}**，工作台概览：未完成待办 ${d.totalOpenTasks} 条、待分拣收件箱 ${d.pendingInboxCount} 条、7 天内到期订阅 ${d.upcomingSubscriptions7d.length} 个、活跃告警 ${d.firingHomelabEvents.length} 条。`,
        '当前处于「本地快捷模式」（支持快速查询、记一笔、新建/完成/删除待办、改订阅提醒、记足迹）。前往「设置 → AI 助手」填入 **DeepSeek V4.1 Flash** API Key 后即可开启完整多轮自然语言理解与跨模块规划。',
      ].join('\n\n'),
      engine: 'local',
      model: null,
      tierUsed: 'L0',
      citations: dedupeCitations(citations),
      proposals: [],
      executedActions: [],
      blocked: null,
      usage: { inputTokens: null, outputTokens: null, latencyMs: Date.now() - started },
    };
  } catch (err) {
    if (err instanceof AppError) {
      return {
        reply: err.message,
        engine: 'local',
        model: null,
        tierUsed: 'L0',
        citations: dedupeCitations(citations),
        proposals: [],
        executedActions: [],
        blocked: null,
        usage: { inputTokens: null, outputTokens: null, latencyMs: Date.now() - started },
      };
    }
    throw err;
  }
}

function localReply(reply: string, citations: Citation[] = [], changed = false): AssistantTurnResponse {
  return {
    reply, engine: 'local', model: null, tierUsed: changed ? 'L1' : 'L0',
    citations, proposals: [], executedActions: [], blocked: null,
    usage: { inputTokens: null, outputTokens: null, latencyMs: 0 },
  };
}

export function refreshAssistantResponse(ctx: AppContext, ownerId: string, turn: AssistantTurnResponse): AssistantTurnResponse {
  if (turn.blocked) return turn;
  const proposals = turn.proposals.flatMap(p => {
    const row = ctx.db.get<ProposalRow>('SELECT * FROM ai_proposals WHERE owner_id=? AND id=?', [ownerId, p.id]);
    return row ? [toProposalView(ctx, row)] : [];
  });
  const actionIds = new Set([...turn.executedActions.map(a => a.id), ...proposals.map(p => p.actionAuditId).filter(Boolean)]);
  for (const actionId of [...actionIds]) {
    const inverse = ctx.db.get<ProposalRow>(`SELECT * FROM ai_proposals WHERE owner_id=? AND tool_name='undo_action'
      AND payload_json->>'auditId'=? ORDER BY rowid DESC LIMIT 1`, [ownerId, actionId]);
    if (inverse && !proposals.some(p => p.id === inverse.id)) {
      proposals.push(toProposalView(ctx, inverse));
      if (inverse.action_audit_id) actionIds.add(inverse.action_audit_id);
    }
  }
  const executedActions = [...actionIds].flatMap(id => {
    const row = ctx.db.get<AuditRow>('SELECT * FROM ai_action_audit WHERE owner_id=? AND id=?', [ownerId, id]);
    return row ? [toAuditView(ctx, row)] : [];
  });
  const current = { ...turn, proposals, executedActions };
  return redactValues(current);
}

type History = z.infer<typeof AssistantTurnInputSchema>['history'];
type TurnScope = {
  skillScope: string;
  autoExecuteDirectL1?: boolean;
  signal?: AbortSignal;
  emit?: (event: ChatUpdate) => void;
  currentSources: () => SourceRef[];
  /** Sources read or quoted during this turn, without the replayed conversation history. */
  turnSources: () => SourceRef[];
  observeSources: (refs: SourceRef[]) => void;
  retainConclusion: (value: string) => void;
  complete: (makeReply: () => AssistantTurnResponse) => AssistantTurnResponse;
  related: (query: string) => History;
  assertCurrent: () => void;
};

// The no-model shortcuts deliberately support a small set of common Chinese commands.
function localAssignment(message: string, focus?: string): AssignmentCommand[] | undefined {
  if (!ownerClause(message, message)) return;
  const parts = message.replace(/[。！!？?]+$/, '').split(/[，,；;]+/).map(s => s.trim());
  const controls = parts.map(text => {
    const pause = /^(?:暂停|暂缓)(.+)$/.exec(text) ?? /^(.+?)(?:先)?(?:放一放|缓一缓|暂停)$/.exec(text);
    if (pause) return { kind: 'pause' as const, text, target: pause[1]!.trim() };
    const priority = /^(?:优先(?:做|处理|推进)?|先做|先处理)\s*(.+)$/.exec(text);
    if (priority) return { kind: 'prioritize' as const, text, target: priority[1]!.trim() };
  });
  if (controls.every(command => command !== undefined)) return controls;
  if (focus && /^(?:把(?:结果|成品)|(?:再)?(?:补充|改成|重写|精简|附上))/.test(message))
    return [{ kind: 'amend', text: message }];
  const explicit = /^(?:请)?(?:交办|委托)(?:给)?(?:你|助手|HouseBot)?[：:\s]*(.+)$/i.exec(message);
  const contextual = /^(?:(?:把|将)(?:刚才|上面|我们聊)|(?:交给你|整理成|写成)|(?:跟进|跟踪|持续关注|定期检查).+)/.test(message);
  if (explicit || contextual) return [{ kind: 'delegate', text: message, title: explicit?.[1]?.slice(0, 200),
    useHistory: /刚才|上面|我们聊|^交给你|^整理成|^写成/.test(message) }];
}

const modelFailureMessages: Partial<Record<ModelUnavailableError['code'], string>> = {
  AUTH: '模型密钥无效或已过期，请到 AI 设置核对。',
  MONTHLY_BUDGET_EXCEEDED: '本月 AI 费用已达预算上限，可在 AI 设置调整预算。',
  UNPRICED_MODEL: '该模型尚无可核算的单价，请在 AI 设置中选择支持的模型。',
  RATE_LIMITED: '模型当前请求较忙，请稍后重试。',
  TIMEOUT: '这次回复超时，请稍后重试。',
  INVALID_OUTPUT: '这次没有收到完整回复，请换一种说法重试。',
};

export async function runAssistantTurn(
  ctx: AppContext, ownerId: string, input: z.infer<typeof AssistantTurnInputSchema>, scope: TurnScope,
): Promise<AssistantTurnResponse> {
  const wait = assistantLimiter.check(ownerId);
  if (wait) throw Errors.rateLimited(wait);
  if (loadPrefsRow(ctx, ownerId).enabled !== 1)
    throw new AppError(403, 'ASSISTANT_DISABLED', 'AI 助手当前已关闭，可在「设置 → AI 助手」中重新开启。');

  const chatRunId = newId('par');
  const audit = new ActivityAudit(ctx, chatRunId, Date.now, ownerId, null, 'chat');
  ctx.db.run('UPDATE personal_agent_runs SET skill_scope=? WHERE id=? AND owner_id=?', [scope.skillScope, chatRunId, ownerId]);
  const start = Date.now();
  const activity = new TurnActivity(start, Date.now, scope.emit, () => {
    try { scope.assertCurrent(); return true; } catch { return false; }
  });
  audit.observe(name => activity.toolStarted(name));
  activity.guard.trust(input.message);
  const hardBlock = checkHardBlockedIntent(input.message);
  let engine: AssistantTurnResponse['engine'] = 'local';
  let model: string | null = null;
  const usage = () => ({ ...audit.tokenCounts, latencyMs: Date.now() - start });
  const finish = (makeReply: () => AssistantTurnResponse) => {
    const result = scope.complete(makeReply);
    audit.finish('succeeded');
    return result;
  };
  const withProposals = (
    command: ReturnType<typeof applyAssignmentCommands>,
    writes: DryRunResult[] = [],
    citations: Citation[] = [],
    baseSegments?: StreamSegment[],
  ) => {
    scope.observeSources(command.sourceRefs ?? []);
    scope.assertCurrent();
    const sources = scope.currentSources();
    const turnSources = scope.turnSources();
    const directDrys: DryRunResult[] = [];
    const confirmDrys: DryRunResult[] = [];
    for (const dry of writes) {
      if (scope.autoExecuteDirectL1 && canAutoExecuteDirectL1(dry, turnSources)) directDrys.push(dry);
      else confirmDrys.push(dry);
    }
    const executedActions: ActionAuditView[] = [];
    const directEventSegments: StreamSegment[] = [];
    for (const dry of directDrys) {
      const prop = insertProposal(ctx, ownerId, dry, turnSources);
      const { action } = commitProposal(ctx, ownerId, prop.id);
      executedActions.push(action);
      const event = directL1TimelineEvent(dry, action, ctx.clock.now());
      scope.emit?.({ type: 'timeline_event', event });
      directEventSegments.push({ id: newId('seg'), type: 'event', event });
    }
    const proposals = [...(command.preview ? [command.preview] : []), ...confirmDrys]
      .map(dry => insertProposal(ctx, ownerId, dry, sources));
    const tierUsed = proposals.some(p => p.tier === 'L2')
      ? 'L2'
      : (proposals.length || executedActions.length)
        ? 'L1'
        : 'L0';
    const replyText = directDrys.length > 0 && proposals.length === 0 && (!command.reply || command.reply === '请核对变更预览后确认。')
      ? '已经帮你记好了。'
      : command.reply;
    let segments = baseSegments;
    if (directEventSegments.length > 0) {
      if (baseSegments?.length) {
        segments = [...baseSegments, ...directEventSegments];
      } else {
        segments = [
          ...directEventSegments,
          ...(replyText ? [{ id: newId('seg'), type: 'text' as const, text: replyText }] : []),
        ];
      }
    }
    return {
      ...localReply(replyText, dedupeCitations([...command.citations, ...citations])),
      ...(segments?.length ? { segments } : {}),
      tierUsed,
      proposals,
      executedActions,
    } satisfies AssistantTurnResponse;
  };

  try {
    scope.assertCurrent();
    const { resolvePiProvider, runPiChat } = await import('../personal-agent/pi.js');
    const provider = resolvePiProvider(ctx, ownerId);
    if (provider) {
      engine = provider.engine ?? (provider.model.api === 'anthropic-messages' ? 'anthropic' : 'deepseek');
      model = provider.model.id;
    }
    if (hardBlock) return finish(() => ({
      ...localReply(hardBlock.reason + '\n\n' + hardBlock.guidance, hardBlock.links),
      engine, tierUsed: 'L3',
      blocked: { code: hardBlock.code, reason: hardBlock.reason, guidance: hardBlock.guidance },
    }));
    input = redactValues(input);
    const focus = input.focusTaskId ? focusedAssignment(ctx, ownerId, input.focusTaskId) : undefined;
    scope.observeSources(focus?.sourceRefs ?? []);
    const recalling = /之前|上次|先前|上回|以前|还记得|聊过|讨论过|提过|问过|谈过/.test(input.message);
    const related = !recalling ? [] : provider
      ? activity.instant('翻阅以往对话', () => scope.related(input.message), turns => turns.length, n => `找到 ${n} 条相关记录`)
      : scope.related(input.message);
    if (!provider) return finish(() => {
      const commands = localAssignment(input.message, input.focusTaskId);
      if (commands) return withProposals(applyAssignmentCommands(ctx, ownerId, commands, input.history, input.focusTaskId));
      if (related.length) return localReply('之前聊到过。\n\n' + related.map(t => (t.role === 'user' ? '你' : '助手') + '：' + t.text).join('\n\n'));
      return runLocalFallback(ctx, ownerId, input.message, scope.currentSources(), Boolean(scope.autoExecuteDirectL1), scope.emit, scope.turnSources());
    });
    const timeout = AbortSignal.timeout(Math.min(180_000, Math.max(30_000, ctx.config.ai.timeoutMs * 8)));
    const signal = scope.signal ? AbortSignal.any([scope.signal, timeout]) : timeout;
    const route = input.route && /^\/[\w./%-]*(?:\?highlightMessage=[\w-]+)?$/.test(input.route) && !protectedAssistantText(ctx, ownerId, input.route)
      ? input.route : undefined;
    // The owner's own message may reach an embedding endpoint; protected text never does.
    const memoryVector = await memoryQueryVector(ctx, ownerId, input.message, false);
    const decision = await runPiChat(ctx, ownerId, {
      now: ctx.clock.now(), message: input.message, route, skillScope: scope.skillScope,
      history: [...input.history, ...related],
      focus: focus ? { id: focus.id, title: focus.title, state: focus.state, instruction: focus.instruction, result: focus.result } : undefined,
      preferences: [...activity.instant('召回长期记忆', () => recallMemory(ctx, ownerId, input.message, memoryVector), items => items.length,
        n => `已召回 ${n} 条经验`), ...preferences(ctx, ownerId)],
      assertActive: scope.assertCurrent, currentSources: scope.currentSources, observeSources: scope.observeSources,
      observeText: (text, trusted) => trusted ? activity.guard.trust(text) : activity.guard.observe(text),
      related: scope.related, audit, emit: activity.wrapEmit(scope.emit),
      plan: (items, toolNames) => activity.plan(items, toolNames, text => protectedAssistantText(ctx, ownerId, text)),
    }, signal, activity.wrapProvider(provider)).catch(error => {
      if (timeout.aborted && !scope.signal?.aborted) throw new ModelUnavailableError('TIMEOUT', '模型本轮未完成');
      throw error;
    });
    if (decision.conclusion) scope.retainConclusion(decision.conclusion);
    return finish(() => {
      const command = decision.assignmentCommands.length
        ? applyAssignmentCommands(ctx, ownerId, decision.assignmentCommands, input.history, input.focusTaskId)
        : { reply: decision.writes.length ? (decision.reply || '请核对变更预览后确认。') : decision.refused
            ? '请告诉我你想调整的具体记录。' : decision.reply || '已完成处理。', citations: [] };
      const response = withProposals(command, decision.writes, decision.citations, decision.segments);
      return {
        ...response,
        engine,
        model,
        usage: usage(),
        activity: activity.finish(ctx, ownerId, response.proposals.length),
      };
    });
  } catch (error) {
    const interrupted = scope.signal?.aborted;
    audit.finish(interrupted ? 'interrupted' : 'failed', interrupted ? 'CLIENT_DISCONNECTED' : runFailure(error).code);
    if (interrupted || !(error instanceof ModelUnavailableError)) throw error;
    const code = error.code;
    const message = modelFailureMessages[code] ?? '模型暂时不可用，请稍后重试。';
    return scope.complete(() => ({
      ...localReply(message, [{ label: '检查 AI 助手设置', href: '/settings' }]),
      engine, model, usage: usage(), activity: activity.finish(ctx, ownerId, 0),
      blocked: code === 'MONTHLY_BUDGET_EXCEEDED'
        ? { code, reason: '本月剩余预算不足以覆盖这次请求', guidance: '可在设置中调整 AI 月度预算。' } : null,
    }));
  }
}
