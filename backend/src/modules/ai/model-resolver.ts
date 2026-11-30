import type { AppContext } from '../../context.js';
import { DeepSeekModelClient, type ModelClient } from '../../connectors/ai/model.js';
import { DEFAULT_DEEPSEEK_BASE_URL, DEFAULT_DEEPSEEK_MODEL } from '../../connectors/ai/pricing.js';
import { ownerBudgetHasRoom } from './model-budget.js';
export { estimateOwnerMonthlySpentCents } from './model-budget.js';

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

export function resolveDeepSeekConnection(ctx: AppContext, row: AiPrefsRow) {
  let apiKey = ctx.config.ai.deepseekApiKey?.trim();
  let source:'owner'|'env' = 'env';
  if (row.api_key_enc && ctx.secrets.available) {
    try {
      const ownerKey=ctx.secrets.open(row.api_key_enc).trim();
      if (ownerKey) { apiKey=ownerKey; source='owner'; }
    } catch {
      ctx.log.warn({ownerId:row.owner_id},'failed to decrypt owner deepseek api key');
    }
  }
  if (!apiKey) return null;
  const model=row.model?.trim() || DEFAULT_DEEPSEEK_MODEL;
  const baseUrl=row.base_url?.trim() || ctx.config.ai.deepseekBaseUrl || DEFAULT_DEEPSEEK_BASE_URL;
  return {apiKey,model,baseUrl,source};
}

export function resolveAiEngine(ctx: AppContext, row: AiPrefsRow): ResolvedEngine {
  const connection=resolveDeepSeekConnection(ctx,row);
  if (connection) return {
    engine:'deepseek',engineLabel:`DeepSeek V4.1 Flash (${connection.model})`,modelName:connection.model,
    client:new DeepSeekModelClient({...connection,fetch:ctx.deepseekFetch}),apiKeySource:connection.source,
    apiKeyPreview:maskApiKey(connection.apiKey),
  };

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
  const overBudget = !ownerBudgetHasRoom(ctx, ownerId, row.monthly_budget_cents);
  return {
    enabled: true,
    overBudget,
    client: overBudget ? null : resolved.client,
    modelName: resolved.modelName,
  };
}
