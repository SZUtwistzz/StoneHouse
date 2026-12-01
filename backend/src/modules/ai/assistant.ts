import { runPiChat } from './pi-chat.js';
import { readableSources, storedSources } from './record-context.js';
import { mentionsPrivateCollection } from './collection-privacy.js';
import { protectedAssistantText } from './assistant-privacy.js';
import { canComparePrivateCommunications } from '../personal-agent/pi-guard.js';
import { applyAssignmentCommands, directCommands, focusedAssignment, modelCommands, requestsWorkbenchWrite } from './assignment-commands.js';
import { privateCollectionReason } from '../collections/saved-store.js';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import type { ModelErrorCode } from '../../connectors/ai/model.js';
import { loadAiPrefsRow as loadPrefsRow, resolveAiEngine as resolveEngine, resolveDeepSeekConnection } from './model-resolver.js';
import { estimateOwnerMonthlySpentCents as estimateMonthlySpentCents } from './model-budget.js';
import { DEFAULT_DEEPSEEK_BASE_URL, DEFAULT_DEEPSEEK_MODEL } from '../../connectors/ai/pricing.js';
import { AppError, Errors } from '../../platform/errors.js';
import { newId } from '../../platform/ids.js';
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

const PROPOSAL_TTL_MS = 5 * 60_000;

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
const RecordRefSchema = z.strictObject({
  type: z.enum(['task', 'assignment', 'course', 'collection', 'portfolio', 'transaction', 'subscription', 'event', 'device', 'journal', 'email', 'message']),
  id: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/),
});
export type RecordRef = z.infer<typeof RecordRefSchema>;

export const AssistantTurnInputSchema = z.strictObject({
  message: z.string().trim().min(1).max(2000),
  route: z.string().max(120).optional(),
  conversationId: ConversationId.nullish(),
  focusTaskId: z.string().min(1).max(100).optional(),
  contextRef: RecordRefSchema.optional(),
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
  reply: z.string(),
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
});
export type AssistantTurnResponse = z.infer<typeof AssistantTurnResponseSchema>;
export const AssistantConversationParams = z.strictObject({ id: ConversationId });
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

// ============================================================================
// Database Row Types & Prefs
// ============================================================================

interface ProposalRow {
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
    `INSERT INTO ai_assistant_prefs (owner_id, enabled, provider, model, base_url, api_key_enc, auto_execute_modules, monthly_budget_cents, history_retention_days, updated_at)
     VALUES (?, ?, 'deepseek', ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(owner_id) DO UPDATE SET
       enabled = excluded.enabled,
       model = excluded.model,
       base_url = excluded.base_url,
       api_key_enc = excluded.api_key_enc,
       auto_execute_modules = excluded.auto_execute_modules,
       monthly_budget_cents = excluded.monthly_budget_cents,
       history_retention_days = excluded.history_retention_days,
       updated_at = excluded.updated_at`,
    [ownerId, nextEnabled, nextModel, nextBaseUrl, nextKeyEnc, JSON.stringify(nextAutoModules), nextBudget, nextRetention, Date.now()],
  );
  if (nextEnabled !== cur.enabled) {
    ctx.events.record(ownerId, 'settings.updated', 'settings', 'ai_assistant', { fields: ['assistantEnabled'] });
  }
  return getAssistantPrefs(ctx, ownerId);
}

// ============================================================================
// Proposal & Audit Helpers
// ============================================================================

function toProposalView(ctx: AppContext, row: ProposalRow): ProposalView {
  const now = ctx.clock.now();
  const effectiveStatus = row.status === 'pending' && row.expires_at <= now ? 'expired' : row.status;
  const mod = row.module as AssistantModule;
  const payload = parseJson<Record<string, unknown>>(row.payload_json, {});
  const entityHref = typeof payload._entityHref === 'string' ? payload._entityHref : null;
  return {
    id: row.id,
    tier: row.tier,
    module: row.module,
    moduleLabel: MODULE_LABELS[mod] ?? row.module,
    toolName: row.tool_name,
    summary: row.summary,
    diff: parseJson(row.diff_json, []),
    status: effectiveStatus,
    entityHref,
    actionAuditId: row.action_audit_id,
    expiresAt: toBjIso(row.expires_at),
    createdAt: toBjIso(row.created_at),
  };
}

function toAuditView(row: AuditRow): ActionAuditView {
  const mod = row.module as AssistantModule;
  return {
    id: row.id,
    proposalId: row.proposal_id,
    tier: row.tier,
    module: row.module,
    moduleLabel: MODULE_LABELS[mod] ?? row.module,
    toolName: row.tool_name,
    summary: row.summary,
    entityType: row.entity_type,
    entityId: row.entity_id,
    entityHref: row.entity_href,
    undoneAt: row.undone_at ? toBjIso(row.undone_at) : null,
    canUndo: row.undone_at === null,
    createdAt: toBjIso(row.created_at),
  };
}

function insertProposal(ctx: AppContext, ownerId: string, dry: DryRunResult): ProposalView {
  const id = newId('aip');
  const now = ctx.clock.now();
  const payloadWithMeta = { ...dry.payload, ...(dry.entityHref ? { _entityHref: dry.entityHref } : {}) };
  ctx.db.run(
    `INSERT INTO ai_proposals (id, owner_id, tier, module, tool_name, summary, diff_json, payload_json, base_versions_json, status, expires_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
    [
      id,
      ownerId,
      dry.tier,
      dry.module,
      dry.toolName,
      dry.summary,
      JSON.stringify(dry.diff),
      JSON.stringify(payloadWithMeta),
      JSON.stringify(dry.baseVersions),
      now + PROPOSAL_TTL_MS,
      now,
      now,
    ],
  );
  return toProposalView(ctx, ctx.db.get<ProposalRow>('SELECT * FROM ai_proposals WHERE id = ?', [id])!);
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
    `INSERT INTO ai_action_audit (id, owner_id, proposal_id, tier, module, tool_name, summary, entity_type, entity_id, entity_href, before_json, after_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
    ],
  );
  return toAuditView(ctx.db.get<AuditRow>('SELECT * FROM ai_action_audit WHERE id = ?', [id])!);
}

export function executeOrPropose(
  ctx: AppContext,
  ownerId: string,
  dry: DryRunResult,
  autoModules: AutoExecuteModule[],
): { proposal?: ProposalView; executed?: ActionAuditView } {
  const canAuto =
    dry.tier === 'L1'
    && dry.itemCount <= 2
    && (AUTO_EXECUTE_MODULES as readonly string[]).includes(dry.module)
    && autoModules.includes(dry.module as AutoExecuteModule);

  if (canAuto) {
    const committed = commitWriteTool(ctx, ownerId, dry.toolName, dry.payload, dry.baseVersions);
    const audit = recordAudit(ctx, ownerId, null, 'L1', dry.module, dry.toolName, committed);
    return { executed: audit };
  }
  return { proposal: insertProposal(ctx, ownerId, dry) };
}

export function commitProposal(ctx: AppContext, ownerId: string, proposalId: string): { proposal: ProposalView; action: ActionAuditView } {
  return ctx.db.tx(() => {
    const row = ctx.db.get<ProposalRow>('SELECT * FROM ai_proposals WHERE id = ? AND owner_id = ?', [proposalId, ownerId]);
    if (!row) throw Errors.notFound('变更提案');
    if (row.status === 'committed' && row.action_audit_id) {
      const existing = ctx.db.get<AuditRow>('SELECT * FROM ai_action_audit WHERE id = ? AND owner_id = ?', [row.action_audit_id, ownerId]);
      if (existing) return { proposal: toProposalView(ctx, row), action: toAuditView(existing) };
    }
    if (row.status === 'cancelled') throw new AppError(409, 'PROPOSAL_CANCELLED', '该变更提案已取消，如需操作请重新发起。');
    const now = ctx.clock.now();
    if (row.status === 'expired' || row.expires_at <= now) {
      ctx.db.run(`UPDATE ai_proposals SET status = 'expired', updated_at = ? WHERE id = ?`, [now, row.id]);
      throw new AppError(409, 'PROPOSAL_EXPIRED', '该变更预览已超过 5 分钟有效期，为避免覆盖最新数据，请重新提问生成预览。');
    }
    const payload = parseJson<Record<string, unknown>>(row.payload_json, {});
    const baseVersions = parseJson<Record<string, number>>(row.base_versions_json, {});
    const committed = commitWriteTool(ctx, ownerId, row.tool_name, payload, baseVersions);
    const audit = recordAudit(ctx, ownerId, row.id, row.tier, row.module, row.tool_name, committed);
    ctx.db.run(`UPDATE ai_proposals SET status = 'committed', action_audit_id = ?, updated_at = ? WHERE id = ?`, [audit.id, now, row.id]);
    const fresh = ctx.db.get<ProposalRow>('SELECT * FROM ai_proposals WHERE id = ?', [row.id])!;
    return { proposal: toProposalView(ctx, fresh), action: audit };
  });
}

export function cancelProposal(ctx: AppContext, ownerId: string, proposalId: string): ProposalView {
  return ctx.db.tx(() => {
    const row = ctx.db.get<ProposalRow>('SELECT * FROM ai_proposals WHERE id = ? AND owner_id = ?', [proposalId, ownerId]);
    if (!row) throw Errors.notFound('变更提案');
    if (row.status === 'committed') throw new AppError(409, 'PROPOSAL_ALREADY_COMMITTED', '该提案已执行，如需回退请点「撤销」。');
    if (row.status === 'pending') {
      ctx.db.run(`UPDATE ai_proposals SET status = 'cancelled', updated_at = ? WHERE id = ?`, [ctx.clock.now(), row.id]);
    }
    return toProposalView(ctx, ctx.db.get<ProposalRow>('SELECT * FROM ai_proposals WHERE id = ?', [row.id])!);
  });
}

export function undoAction(ctx: AppContext, ownerId: string, auditId: string): ActionAuditView {
  return ctx.db.tx(() => {
    const row = ctx.db.get<AuditRow>('SELECT * FROM ai_action_audit WHERE id = ? AND owner_id = ?', [auditId, ownerId]);
    if (!row) throw Errors.notFound('AI 操作记录');
    if (row.undone_at !== null) throw new AppError(409, 'ACTION_ALREADY_UNDONE', '这条操作已经撤销过了。');
    const before = row.before_json ? parseJson<unknown>(row.before_json, null) : null;
    undoWriteAction(ctx, ownerId, row.tool_name, row.entity_id, before);
    ctx.db.run('UPDATE ai_action_audit SET undone_at = ? WHERE id = ?', [ctx.clock.now(), row.id]);
    return toAuditView(ctx.db.get<AuditRow>('SELECT * FROM ai_action_audit WHERE id = ?', [row.id])!);
  });
}

export function listAudit(ctx: AppContext, ownerId: string, limit = 30): ActionAuditView[] {
  const safeLimit = Math.max(1, Math.min(100, limit));
  const rows = ctx.db.all<AuditRow>('SELECT * FROM ai_action_audit WHERE owner_id = ? ORDER BY created_at DESC LIMIT ?', [ownerId, safeLimit]);
  return rows.map(toAuditView);
}

// ============================================================================
// Zero-cost local shortcuts and workspace responses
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

/**
 * Local zero-cost rule parser when no DeepSeek API Key is configured yet.
 * Covers everyday Stone House queries & writes cleanly while guiding user to add DeepSeek V4.1 Flash key.
 */
function runLocalFallback(
  ctx: AppContext,
  ownerId: string,
  message: string,
  autoModules: AutoExecuteModule[],
): AssistantTurnResponse {
  const m = message.trim();
  const started = Date.now();
  const citations: Citation[] = [];
  const proposals: ProposalView[] = [];
  const executedActions: ActionAuditView[] = [];

  const applyDry = (dry: DryRunResult, replyPrefix: string): AssistantTurnResponse => {
    if (!requestsWorkbenchWrite(m)) return localReply('如需执行这项更改，请直接告诉我要改动的记录。');
    const out = executeOrPropose(ctx, ownerId, dry, autoModules);
    if (out.proposal) proposals.push(out.proposal);
    if (out.executed) executedActions.push(out.executed);
    const reply = out.executed
      ? `${replyPrefix}已按你的模块自动执行权限直接完成：${out.executed.summary}（可随时点下方「撤销」）。`
      : `${replyPrefix}已为你准备好变更预览，请核对下方卡片后点击「确认执行」。`;
    return {
      reply,
      engine: 'local',
      model: null,
      tierUsed: dry.tier,
      citations: dedupeCitations(citations),
      proposals,
      executedActions,
      blocked: null,
      usage: { inputTokens: null, outputTokens: null, latencyMs: Date.now() - started },
    };
  };

  try {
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
        '当前处于「本地快捷模式」（支持快速查询、记一笔、新建/完成/删除待办、改订阅提醒、记足迹）。前往「设置 → HouseBot」填入 **DeepSeek V4.1 Flash** API Key 后即可开启完整多轮自然语言理解与跨模块规划。',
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

function privateCollectionTurn(engine: AssistantTurnResponse['engine']): AssistantTurnResponse {
  return {
    reply: privateCollectionReason, engine, model: null, tierUsed: 'L0',
    citations: [{ label: '打开收藏', href: '/collection' }], proposals: [], executedActions: [],
    blocked: { code: 'COLLECTION_PRIVATE', reason: privateCollectionReason, guidance: '请在收藏页查看。' },
    usage: { inputTokens: null, outputTokens: null, latencyMs: 0 },
  };
}

function localReply(reply: string, citations: Citation[] = [], changed = false): AssistantTurnResponse {
  return {
    reply, engine: 'local', model: null, tierUsed: changed ? 'L1' : 'L0',
    citations, proposals: [], executedActions: [], blocked: null,
    usage: { inputTokens: null, outputTokens: null, latencyMs: 0 },
  };
}

function privateInputTurn(): AssistantTurnResponse {
  const reason = '本轮含有受保护的信息，已在工作台内拦截。';
  const guidance = '请用不含私信、邮件原文、精确位置或凭据的描述继续。';
  return { ...localReply(reason + '\n\n' + guidance), tierUsed: 'L3', blocked: { code: 'ASSISTANT_PRIVATE_INPUT', reason, guidance } };
}

export function unavailableRecordTurn(): AssistantTurnResponse {
  const reason = '这条记录目前无法用于对话。';
  const guidance = '可以取消引用，再描述想了解的问题。';
  return { ...localReply(reason), blocked: { code: 'RECORD_CONTEXT_UNAVAILABLE', reason, guidance } };
}

function privateResponse(ctx: AppContext, ownerId: string, turn: AssistantTurnResponse) {
  const fields = [
    turn.reply,
    ...turn.citations.flatMap(c => [c.label, c.href, c.meta]),
    ...turn.proposals.flatMap(p => [p.summary, p.entityHref, ...p.diff.flatMap(d => [d.before, d.after])]),
    ...turn.executedActions.flatMap(a => [a.summary, a.entityId, a.entityHref]),
  ].filter((field): field is string => !!field);
  const context = fields.join('\n');
  let protectedTurn: AssistantTurnResponse;
  if (mentionsPrivateCollection(ctx, ownerId, context)) protectedTurn = privateCollectionTurn('local');
  else if (protectedAssistantText(ctx, ownerId, context)) protectedTurn = privateInputTurn();
  else return;
  return { ...protectedTurn, conversationId: turn.conversationId };
}

export function refreshAssistantResponse(ctx: AppContext, ownerId: string, turn: AssistantTurnResponse): AssistantTurnResponse {
  if (turn.blocked) return turn;
  const proposals = turn.proposals.flatMap(p => {
    const row = ctx.db.get<ProposalRow>('SELECT * FROM ai_proposals WHERE owner_id=? AND id=?', [ownerId, p.id]);
    return row ? [toProposalView(ctx, row)] : [];
  });
  const actionIds = new Set([...turn.executedActions.map(a => a.id), ...proposals.map(p => p.actionAuditId).filter(Boolean)]);
  const executedActions = [...actionIds].flatMap(id => {
    const row = ctx.db.get<AuditRow>('SELECT * FROM ai_action_audit WHERE owner_id=? AND id=?', [ownerId, id]);
    return row ? [toAuditView(row)] : [];
  });
  const current = { ...turn, proposals, executedActions };
  return privateResponse(ctx, ownerId, current) ?? current;
}

/** The global idempotency hook can replay a turn without invoking its handler. */
export function protectAssistantReplay(ctx: AppContext, ownerId: string, key: string): void {
  const row = ctx.db.get<{ response_body: string }>(`SELECT response_body FROM idempotency_keys
    WHERE owner_id=? AND key=? AND route='/v1/ai/assistant/turn' AND status_code=200`, [ownerId, key]);
  if (!row) return;
  const old = AssistantTurnResponseSchema.safeParse(parseJson(row.response_body, null));
  if (!old.success || old.data.blocked) return;
  const provenance = ctx.db.get<{ context_sources: string | null }>(
    'SELECT context_sources FROM assistant_conversation_turns WHERE owner_id=? AND request_key=?', [ownerId, key]);
  const protectedTurn = readableSources(ctx, ownerId, storedSources(provenance?.context_sources))
    ? privateResponse(ctx, ownerId, old.data) : { ...unavailableRecordTurn(), conversationId: old.data.conversationId };
  if (protectedTurn) {
    ctx.db.run('UPDATE idempotency_keys SET response_body=? WHERE owner_id=? AND key=? AND response_body=?',
      [JSON.stringify(protectedTurn), ownerId, key, row.response_body]);
  }
}

function modelUnavailable(code: ModelErrorCode): AssistantTurnResponse {
  const messages: Partial<Record<ModelErrorCode, string>> = {
    AUTH: '模型鉴权失败，请在「设置 → HouseBot」核对连接。',
    MONTHLY_BUDGET_EXCEEDED: '本月剩余预算不足以覆盖这次请求，可在 AI 设置中调整。',
    NOT_CONFIGURED: '请先在 AI 设置中配置模型连接。',
    UNPRICED_MODEL: '当前模型无法计费，请在 AI 设置中选择受支持的模型。',
    RATE_LIMITED: '模型服务当前较忙，请稍后再试。',
    TIMEOUT: '模型响应超时，请稍后再试。',
    INVALID_OUTPUT: '本轮未取得完整答复，请换一种说法再试。',
  };
  const reply = messages[code] ?? '模型服务暂时不可用，请稍后再试。';
  return {
    ...localReply(reply, [{ label: 'HouseBot 设置', href: '/settings' }]),
    blocked: code === 'MONTHLY_BUDGET_EXCEEDED' ? { code, reason: reply, guidance: '可在设置中调整 AI 月度预算。' } : null,
  };
}

type History = z.infer<typeof AssistantTurnInputSchema>['history'];
type TurnScope = {
  complete: (makeReply: () => AssistantTurnResponse) => AssistantTurnResponse;
  related: (query: string) => History;
  assertCurrent: () => void;
  page?: Record<string, unknown>;
};

export async function runAssistantTurn(
  ctx: AppContext,
  ownerId: string,
  input: z.infer<typeof AssistantTurnInputSchema>,
  scope: TurnScope,
): Promise<AssistantTurnResponse> {
  const { complete } = scope;
  const prefsRow = loadPrefsRow(ctx, ownerId);
  if (prefsRow.enabled !== 1) {
    throw new AppError(403, 'ASSISTANT_DISABLED', 'HouseBot 对话已关闭，可在「设置 → HouseBot」中重新开启。');
  }

  const focus = input.focusTaskId ? focusedAssignment(ctx, ownerId, input.focusTaskId) : undefined;
  const hardBlock = checkHardBlockedIntent(input.message);
  if (hardBlock) {
    return complete(() => ({
      reply: `${hardBlock.reason}\n\n${hardBlock.guidance}`,
      engine: 'local',
      model: null,
      tierUsed: 'L3',
      citations: hardBlock.links,
      proposals: [],
      executedActions: [],
      blocked: {
        code: hardBlock.code,
        reason: hardBlock.reason,
        guidance: hardBlock.guidance,
      },
      usage: { inputTokens: null, outputTokens: null, latencyMs: 0 },
    }));
  }

  if (input.contextRef && !scope.page) return complete(unavailableRecordTurn);
  if (mentionsPrivateCollection(ctx, ownerId, input.message)) return complete(() => privateCollectionTurn('local'));
  if (!canComparePrivateCommunications(ctx, ownerId) || protectedAssistantText(ctx, ownerId, input.message)) {
    return complete(privateInputTurn);
  }

  const direct = directCommands(input.message, input.focusTaskId);
  const commandReply = (commands: NonNullable<typeof direct>) => {
    const outcome = applyAssignmentCommands(ctx, ownerId, commands, input.history, input.focusTaskId);
    return localReply(outcome.reply, outcome.citations, outcome.changed);
  };
  if (direct) return complete(() => commandReply(direct));

  const recalling = /(?:之前|上次|先前|上回|以前|还记得|聊过|讨论过|提过|问过|谈过)/.test(input.message);
  const memories = recalling ? scope.related(input.message) : [];
  const route = input.route?.match(/^\/(today|tasks|inbox|messages|email|campus|courses|assignments|calendar|collection|portfolio|journal|footprints|health|ledger|finance|subscriptions|devices|events|settings|housebot)(?:\/|$)/)?.[1];
  const pi = await runPiChat(ctx, ownerId, {
    message: input.message,
    references: { route: route ? '/' + route : undefined, history: input.history, related: memories, focus, page: scope.page },
    related: scope.related,
    assertCurrent: scope.assertCurrent,
    referencesStillReadable: () => !focus || !input.focusTaskId || !!focusedAssignment(ctx, ownerId, input.focusTaskId),
  });
  if (!pi) {
    const deepseek = resolveDeepSeekConnection(ctx, prefsRow);
    if (deepseek || (ctx.config.ai.provider === 'anthropic' && ctx.ai.available)) {
      const code = deepseek || process.env.ANTHROPIC_API_KEY?.trim() ? 'UNPRICED_MODEL' : 'NOT_CONFIGURED';
      return complete(() => ({
        ...modelUnavailable(code), engine: deepseek ? 'deepseek' : 'anthropic', model: deepseek?.model ?? ctx.config.ai.model,
      }));
    }
    if (recalling && memories.length) return complete(() => localReply('之前聊到过。\n\n' + memories.map(t => (t.role === 'user' ? '你' : '助手') + '：' + t.text).join('\n\n')));
    if (scope.page && !requestsWorkbenchWrite(input.message)) {
      const title = String(scope.page.title || '当前记录');
      return complete(() => localReply('已打开「' + title + '」。当前没有可用模型，暂时无法解答这个问题。'));
    }
    return complete(() => runLocalFallback(ctx, ownerId, input.message, parseAutoExecuteModules(prefsRow.auto_execute_modules)));
  }

  const engine: AssistantTurnResponse['engine'] = pi.model.api === 'anthropic-messages' ? 'anthropic' : 'deepseek';

  return complete(() => {
    const current = loadPrefsRow(ctx, ownerId);
    if (!current.enabled) throw new AppError(403, 'ASSISTANT_DISABLED', 'HouseBot 对话已关闭。');
    const blocked = pi.privacy();
    const decision = pi.decision;
    const error = blocked ?? (decision.kind === 'unavailable' ? decision.code : null);
    const { usage } = pi;
    ctx.db.run(
      "INSERT INTO ai_runs (id,owner_id,task,status,error_code,model,latency_ms,input_tokens,output_tokens,subject_type,subject_id,result,metered,created_at) VALUES (?,?,'assistant_turn',?,?,?,?,?,?,'assistant','turn',NULL,1,?)",
      [newId('ai'), ownerId, error ? 'unavailable' : 'ok', error, pi.model.id, usage.latencyMs, usage.inputTokens, usage.outputTokens, ctx.clock.now()],
    );
    const info = { engine, model: pi.model.id, usage };
    if (blocked) return { ...(blocked === 'COLLECTION_PRIVATE' ? privateCollectionTurn(engine) : privateInputTurn()), ...info };
    if (decision.kind === 'unavailable') return { ...modelUnavailable(decision.code), ...info };
    const citations = dedupeCitations(pi.citations);
    if (decision.kind === 'reply') return { ...localReply(decision.text, citations), ...info };
    if (decision.kind === 'assignments') {
      const commands = modelCommands(input.message, input.focusTaskId, decision.calls);
      return { ...(commands ? commandReply(commands) : localReply('若要调整已有委托，请告诉我它的标题和要做的改动。')), ...info };
    }
    if (!requestsWorkbenchWrite(input.message)) return { ...localReply('如需执行更改，请直接告诉我要改动的记录。'), ...info };
    const proposals: ProposalView[] = [];
    const executedActions: ActionAuditView[] = [];
    const errors: string[] = [];
    const autoModules = parseAutoExecuteModules(current.auto_execute_modules);
    let tierUsed: AssistantTurnResponse['tierUsed'] = 'L0';
    for (const call of decision.calls) {
      if (!Object.hasOwn(WRITE_TOOL_META, call.name)) continue;
      try {
        const dry = dryRunWriteTool(ctx, ownerId, call.name, call.args);
        if (protectedAssistantText(ctx, ownerId, JSON.stringify(dry))) {
          errors.push('这条记录仅可在工作台内手动更改。');
          continue;
        }
        const out = executeOrPropose(ctx, ownerId, dry, autoModules);
        if (out.proposal) proposals.push(out.proposal);
        if (out.executed) executedActions.push(out.executed);
        if (tierUsed !== 'L2') tierUsed = dry.tier;
      } catch (err) {
        if (!(err instanceof AppError || err instanceof z.ZodError)) throw err;
        errors.push(err instanceof AppError ? err.message : '请核对变更的参数。');
      }
    }
    const reply = [
      executedActions.length ? '已执行 ' + executedActions.length + ' 项变更，可以撤销。' : '',
      proposals.length ? '有 ' + proposals.length + ' 项变更待确认，请核对预览。' : '',
      ...errors,
    ].filter(Boolean).join('\n') || '请具体说明要更改的记录。';
    return { ...localReply(reply, citations), ...info, tierUsed, proposals, executedActions };
  });
}
