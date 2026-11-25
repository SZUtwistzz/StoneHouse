import type { AppContext } from '../../context.js';
import { DeepSeekModelClient, type ModelClient } from '../../connectors/ai/model.js';
import { DEFAULT_DEEPSEEK_BASE_URL, DEFAULT_DEEPSEEK_MODEL, estimateModelCostUsd } from '../../connectors/ai/pricing.js';
import { bjParts } from '../../platform/time.js';

const USD_TO_CNY = 7.2;

export interface AiPrefsRow {
  owner_id: string;
  enabled: number;
  provider: string;
  model: string;
  base_url: string;
  api_key_enc: string | null;
  auto_execute_modules: string;
  monthly_budget_cents: number;
  history_retention_days: number;
  updated_at: number;
}

export interface ResolvedEngine {
  engine: 'deepseek' | 'anthropic' | 'scripted' | 'local';
  engineLabel: string;
  modelName: string | null;
  client: ModelClient | null;
  apiKeySource: 'owner' | 'env' | 'none';
  apiKeyPreview: string | null;
}

export function loadAiPrefsRow(ctx: AppContext, ownerId: string): AiPrefsRow {
  const row = ctx.db.get<AiPrefsRow>('SELECT * FROM ai_assistant_prefs WHERE owner_id = ?', [ownerId]);
  if (row) return row;
  return {
    owner_id: ownerId,
    enabled: 1,
    provider: 'deepseek',
    model: DEFAULT_DEEPSEEK_MODEL,
    base_url: ctx.config.ai.deepseekBaseUrl || DEFAULT_DEEPSEEK_BASE_URL,
    api_key_enc: null,
    auto_execute_modules: '[]',
    monthly_budget_cents: 2000,
    history_retention_days: 30,
    updated_at: 0,
  };
}

function maskApiKey(key: string): string {
  const trimmed = key.trim();
  if (trimmed.length <= 8) return '••••••••';
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

function bjMonthBounds(month: string): [number, number] {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const nextY = m === 12 ? y + 1 : y;
  const nextM = m === 12 ? 1 : m + 1;
  const start = Date.parse(`${y}-${String(m).padStart(2, '0')}-01T00:00:00+08:00`);
  const end = Date.parse(`${nextY}-${String(nextM).padStart(2, '0')}-01T00:00:00+08:00`);
  return [start, end];
}

export function estimateOwnerMonthlySpentCents(ctx: AppContext, ownerId: string): number {
  const month = bjParts(ctx.clock.now()).date.slice(0, 7);
  const [start, end] = bjMonthBounds(month);
  const rows = ctx.db.all<{ model: string | null; input_tokens: number | null; output_tokens: number | null; created_at: number }>(
    `SELECT model, input_tokens, output_tokens, created_at FROM ai_runs
      WHERE owner_id = ? AND created_at >= ? AND created_at < ? AND model IS NOT NULL AND (input_tokens IS NOT NULL OR output_tokens IS NOT NULL)`,
    [ownerId, start, end],
  );
  let usd = 0;
  for (const r of rows) {
    const cost = estimateModelCostUsd(r.model ?? '', r.input_tokens ?? 0, r.output_tokens ?? 0, r.created_at);
    if (cost != null) usd += cost;
  }
  return Math.round(usd * USD_TO_CNY * 100);
}

export function resolveAiEngine(ctx: AppContext, row: AiPrefsRow): ResolvedEngine {
  if (row.api_key_enc && ctx.secrets.available) {
    try {
      const apiKey = ctx.secrets.open(row.api_key_enc);
      if (apiKey.trim()) {
        const model = row.model?.trim() || DEFAULT_DEEPSEEK_MODEL;
        const baseUrl = row.base_url?.trim() || DEFAULT_DEEPSEEK_BASE_URL;
        const client = new DeepSeekModelClient({ apiKey, model, baseUrl, fetch: ctx.deepseekFetch });
        return {
          engine: 'deepseek',
          engineLabel: `DeepSeek V4.1 Flash (${model})`,
          modelName: model,
          client,
          apiKeySource: 'owner',
          apiKeyPreview: maskApiKey(apiKey),
        };
      }
    } catch {
      ctx.log.warn({ ownerId: row.owner_id }, 'failed to decrypt owner deepseek api key');
    }
  }

  if (ctx.config.ai.deepseekApiKey?.trim()) {
    const apiKey = ctx.config.ai.deepseekApiKey.trim();
    const model = row.model?.trim() || DEFAULT_DEEPSEEK_MODEL;
    const baseUrl = row.base_url?.trim() || ctx.config.ai.deepseekBaseUrl || DEFAULT_DEEPSEEK_BASE_URL;
    const client = new DeepSeekModelClient({ apiKey, model, baseUrl, fetch: ctx.deepseekFetch });
    return {
      engine: 'deepseek',
      engineLabel: `DeepSeek V4.1 Flash (${model})`,
      modelName: model,
      client,
      apiKeySource: 'env',
      apiKeyPreview: maskApiKey(apiKey),
    };
  }

  if (ctx.ai.available) {
    const engine = ctx.ai.name === 'deepseek' ? 'deepseek' : ctx.ai.name === 'anthropic' ? 'anthropic' : 'scripted';
    return {
      engine,
      engineLabel: engine === 'deepseek' ? `DeepSeek (${row.model})` : engine === 'anthropic' ? `Claude (${ctx.config.ai.model})` : '测试脚本引擎',
      modelName: engine === 'anthropic' ? ctx.config.ai.model : engine === 'deepseek' ? row.model : 'scripted',
      client: ctx.ai,
      apiKeySource: engine === 'scripted' ? 'none' : 'env',
      apiKeyPreview: engine === 'scripted' ? null : '已由系统配置',
    };
  }

  return {
    engine: 'local',
    engineLabel: '本地快捷模式（配置 DeepSeek Key 解锁完整对话）',
    modelName: null,
    client: null,
    apiKeySource: 'none',
    apiKeyPreview: null,
  };
}

export function resolveOwnerModelClient(ctx: AppContext, ownerId: string): {
  enabled: boolean;
  overBudget: boolean;
  client: ModelClient | null;
  modelName: string | null;
} {
  const row = loadAiPrefsRow(ctx, ownerId);
  if (row.enabled !== 1) return { enabled: false, overBudget: false, client: null, modelName: null };
  const resolved = resolveAiEngine(ctx, row);
  if (!resolved.client) return { enabled: true, overBudget: false, client: null, modelName: null };
  const overBudget = row.monthly_budget_cents > 0 && estimateOwnerMonthlySpentCents(ctx, ownerId) >= row.monthly_budget_cents;
  return {
    enabled: true,
    overBudget,
    client: overBudget ? null : resolved.client,
    modelName: resolved.modelName,
  };
}
