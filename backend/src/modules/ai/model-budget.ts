import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { ModelUnavailableError, type ModelClient, type ModelRequest } from '../../connectors/ai/model.js';
import { estimateModelCostUsd, lookupAnthropicPricing, lookupDeepSeekPricing } from '../../connectors/ai/pricing.js';
import type { Migration } from '../../platform/db/db.js';
import { newId } from '../../platform/ids.js';
import { bjParts } from '../../platform/time.js';

export const modelBudgetMigration: Migration = {
  id: 'owner_model_request_charges_v1',
  sql: `
    ALTER TABLE ai_runs ADD COLUMN metered INTEGER NOT NULL DEFAULT 0;
    CREATE TABLE ai_model_charges (
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
      task TEXT NOT NULL, model TEXT NOT NULL, input_tokens INTEGER, output_tokens INTEGER,
      reserved_microcents INTEGER NOT NULL, charged_microcents INTEGER, created_at INTEGER NOT NULL
    );
    CREATE INDEX ai_model_charges_owner ON ai_model_charges(owner_id,created_at);
  `,
};

// Same conversion as the owner's existing settings and historical receipts. Integer microcents
// keep many very small DeepSeek requests from rounding down to zero at admission time.
const USD_TO_MICROCENTS = 7.2 * 100 * 1_000_000;
const microcents = (usd: number) => Math.ceil(usd * USD_TO_MICROCENTS);

function monthSpend(ctx: AppContext, ownerId: string): number {
  const { year, month } = bjParts(ctx.clock.now());
  const start = Date.UTC(year, month - 1, 1, -8);
  const end = Date.UTC(year, month, 1, -8);
  const current = ctx.db.get<{ n: number }>(
    `SELECT COALESCE(SUM(COALESCE(charged_microcents,reserved_microcents)),0) AS n
    FROM ai_model_charges WHERE owner_id=? AND created_at>=? AND created_at<?`,
    [ownerId, start, end],
  )!.n;
  const old = ctx.db.all<{
    model: string;
    input_tokens: number | null;
    output_tokens: number | null;
    created_at: number;
  }>(
    `SELECT model,input_tokens,output_tokens,created_at
    FROM ai_runs WHERE owner_id=? AND metered=0 AND created_at>=? AND created_at<? AND model IS NOT NULL
    AND (input_tokens IS NOT NULL OR output_tokens IS NOT NULL)`,
    [ownerId, start, end],
  );
  return (
    current +
    microcents(
      old.reduce(
        (sum, row) =>
          sum + (estimateModelCostUsd(row.model, row.input_tokens ?? 0, row.output_tokens ?? 0, row.created_at) ?? 0),
        0,
      ),
    )
  );
}

export function estimateOwnerMonthlySpentCents(ctx: AppContext, ownerId: string): number {
  return Math.round(monthSpend(ctx, ownerId) / 1_000_000);
}

export function ownerBudgetHasRoom(ctx: AppContext, ownerId: string, budgetCents: number): boolean {
  return budgetCents === 0 || monthSpend(ctx, ownerId) < budgetCents * 1_000_000;
}

interface Reservation {
  id: string;
  model: string;
  at: number;
}

export type ReviewStage = 'review' | 'repair' | 'verify_repair';
export type ReservationOptions = { candidateId?: string; stage?: ReviewStage; cacheWriteMultiplier?: number };
export const candidateBudgetMicrocents = 100 * 1_000_000;

export function reserveModelUsage(
  ctx: AppContext,
  ownerId: string,
  task: string,
  model: string,
  inputBound: number,
  outputLimit: number,
  fallback = false,
  options: ReservationOptions = {},
): Reservation {
  const ds = lookupDeepSeekPricing(model);
  const claude = lookupAnthropicPricing(model);
  if (!ds && !claude) throw new ModelUnavailableError('UNPRICED_MODEL', '所选模型尚无可核算的单价');
  const inputRate = ds?.peakInputPerMTok ?? Math.max(claude!.inputPerMTok, claude!.longInputPerMTok ?? 0);
  const outputRate = ds?.peakOutputPerMTok ?? Math.max(claude!.outputPerMTok, claude!.longOutputPerMTok ?? 0);
  // The older Claude structured-output client can route refusals to another model within one call.
  const usd =
    (inputBound * (options.cacheWriteMultiplier ?? 1) * (fallback ? Math.max(inputRate, 8) : inputRate) +
      outputLimit * (fallback ? Math.max(outputRate, 40) : outputRate)) /
    1e6;
  const amount = microcents(usd);
  return ctx.db.tx(() => {
    const prefs = ctx.db.get<{ enabled: number; monthly_budget_cents: number }>(
      'SELECT enabled,monthly_budget_cents FROM ai_assistant_prefs WHERE owner_id=?',
      [ownerId],
    );
    if (prefs?.enabled === 0) throw new ModelUnavailableError('NOT_CONFIGURED', 'AI 助手已关闭');
    const budget = prefs?.monthly_budget_cents ?? 2000;
    if (budget > 0 && monthSpend(ctx, ownerId) + amount > budget * 1_000_000) {
      throw new ModelUnavailableError('MONTHLY_BUDGET_EXCEEDED', '本月预算不足以覆盖这次请求');
    }
    if (options.candidateId) {
      const candidate = ctx.db.get<{ status: string }>('SELECT status FROM personal_agent_candidates WHERE owner_id=? AND id=?',
        [ownerId, options.candidateId]);
      const prior = ctx.db.get<{ spent: number; attempted: number }>(
        `SELECT COALESCE(SUM(COALESCE(charged_microcents,reserved_microcents)),0) AS spent,
          COUNT(CASE WHEN review_stage=? THEN 1 END) AS attempted
         FROM ai_model_charges WHERE owner_id=? AND candidate_id=?`, [options.stage, ownerId, options.candidateId])!;
      if (!candidate || !options.stage || candidate.status !== (options.stage === 'review' ? 'reviewing' : 'repairing') || prior.attempted) {
        throw new ModelUnavailableError('REVIEW_STAGE_CLOSED', '这一阶段已有请求或已结束');
      }
      if (prior.spent + amount > candidateBudgetMicrocents) {
        throw new ModelUnavailableError('CANDIDATE_BUDGET_EXCEEDED', '这份成品的复核与返修余额不足');
      }
    }
    const hold = { id: newId('charge'), model, at: ctx.clock.now() };
    ctx.db.run(
      `INSERT INTO ai_model_charges(id,owner_id,task,model,reserved_microcents,created_at,candidate_id,review_stage,meter_started_at)
      VALUES(?,?,?,?,?,?,?,?,?)`,
      [hold.id, ownerId, task, model, amount, hold.at, options.candidateId, options.stage, Date.now()],
    );
    return hold;
  });
}

// A closed transport can still lack billable usage. Keep its reservation, but stop its activity clock.
export function closeModelObservation(ctx: AppContext, id: string): void {
  ctx.db.run('UPDATE ai_model_charges SET meter_elapsed_ms=MAX(0,?-meter_started_at) WHERE id=? AND meter_elapsed_ms IS NULL', [Date.now(),id]);
}

/** Unreported usage (including crashes, timeouts and incomplete streams) retains its durable upper bound. */
export function settleModelUsage(
  ctx: AppContext,
  hold: Reservation,
  reportedModel: string | null | undefined,
  input: number | null | undefined,
  output: number | null | undefined,
  cache?: { cacheRead: number; cacheWrite: number },
): void {
  if (
    input == null ||
    output == null ||
    !Number.isSafeInteger(input) ||
    !Number.isSafeInteger(output) ||
    input < 0 ||
    output < 0
  )
    return;
  const model = reportedModel || hold.model;
  let usd = estimateModelCostUsd(model, input, output, hold.at);
  if (usd == null) return;
  if (cache) {
    const { cacheRead, cacheWrite } = cache;
    if (![cacheRead, cacheWrite].every(n => Number.isSafeInteger(n) && n >= 0) || cacheRead + cacheWrite > input) return;
    if (cacheRead || cacheWrite) {
      const ds = lookupDeepSeekPricing(model);
      if (ds && (ds.cachedInputPerMTok === undefined || cacheWrite > 0)) return;
      const uncachedInputRate = estimateModelCostUsd(model, input, 0, hold.at)! / input;
      // Pi uses the short Anthropic cache. Reads cost 10%, writes 125% of the applicable input tier.
      const hitRate = ds ? ds.cachedInputPerMTok! / 1e6 : uncachedInputRate * 0.1;
      const writeRate = uncachedInputRate * 1.25;
      usd += cacheRead * (hitRate - uncachedInputRate) + cacheWrite * (writeRate - uncachedInputRate);
    }
  }
  ctx.db.run(
    `UPDATE ai_model_charges SET model=?,input_tokens=?,output_tokens=?,charged_microcents=?,cache_read_tokens=?,cache_write_tokens=?,
    meter_elapsed_ms=MAX(0,?-meter_started_at) WHERE id=? AND charged_microcents IS NULL`,
    [model, input, output, microcents(Math.max(0, usd)), cache?.cacheRead, cache?.cacheWrite, Date.now(), hold.id],
  );
}

export async function generateMetered<T>(
  ctx: AppContext,
  ownerId: string,
  client: ModelClient,
  model: string,
  request: ModelRequest<T>,
  timeoutMs: number,
  options: ReservationOptions = {},
) {
  if (client.name === 'scripted') return client.generate(request, { timeoutMs });
  // UTF-8 bytes upper-bound the supported text tokenizers. Allow for the SDK's schema formatting,
  // tool instructions and message framing in addition to the caller's encoded input.
  const serialized = JSON.stringify([request.system, request.user, z.toJSONSchema(request.schema)]);
  const hold = reserveModelUsage(
    ctx,
    ownerId,
    request.task,
    model,
    Buffer.byteLength(serialized) * 2 + 2048,
    request.maxTokens ?? 4000,
    client.name === 'anthropic' && !options.candidateId,
    options,
  );
  try {
    const result = await client.generate(options.candidateId ? { ...request, allowFallback: false } : request, { timeoutMs });
    settleModelUsage(ctx, hold, result.model, result.inputTokens, result.outputTokens, result.cache);
    return result;
  } catch (err) {
    if (err instanceof ModelUnavailableError) {
      if (err.code === 'AUTH' || err.code === 'RATE_LIMITED') settleModelUsage(ctx, hold, model, 0, 0);
      else settleModelUsage(ctx, hold, err.usage?.model, err.usage?.inputTokens, err.usage?.outputTokens, err.usage?.cache);
    }
    throw err;
  } finally {
    closeModelObservation(ctx, hold.id);
  }
}
