/**
 * Official Anthropic Claude Messages API standard token prices (USD per million tokens).
 * Verified on 2026-11-21 against https://platform.claude.com/docs/en/about-claude/pricing.
 */
export const ANTHROPIC_PRICING_VERIFIED_AT = '2026-11-21';

export interface AnthropicPriceTier {
  /** Input USD / MTok (base tier). */
  inputPerMTok: number;
  /** Output USD / MTok (base tier). */
  outputPerMTok: number;
  /** Optional long-context threshold (input tokens) above which high-tier pricing applies. */
  longContextThreshold?: number;
  longInputPerMTok?: number;
  longOutputPerMTok?: number;
}

export const ANTHROPIC_PRICING: Record<string, AnthropicPriceTier> = {
  'claude-fable-5-2': { inputPerMTok: 8, outputPerMTok: 40 },
  'claude-opus-5-5': { inputPerMTok: 4, outputPerMTok: 20 },
  'claude-sonnet-5-5': { inputPerMTok: 2, outputPerMTok: 10 },
  'claude-haiku-5-5': {
    inputPerMTok: 0.1,
    outputPerMTok: 0.5,
    longContextThreshold: 100_000,
    longInputPerMTok: 0.5,
    longOutputPerMTok: 2.5,
  },
};

/** Resolves exact model IDs and dated snapshots (e.g. `claude-sonnet-5-5-20261001`). */
export function lookupAnthropicPricing(model: string): AnthropicPriceTier | null {
  const key = model.trim();
  if (!key) return null;
  if (Object.hasOwn(ANTHROPIC_PRICING, key)) return ANTHROPIC_PRICING[key]!;
  for (const [prefix, tier] of Object.entries(ANTHROPIC_PRICING)) {
    if (key.startsWith(`${prefix}-`)) return tier;
  }
  return null;
}

/**
 * Estimates standard API cost in USD for one request.
 * Returns `null` when the model is not in the verified price table so callers never display a false `$0`.
 */
export function estimateAnthropicCostUsd(model: string, inputTokens: number, outputTokens: number): number | null {
  const tier = lookupAnthropicPricing(model);
  if (!tier) return null;
  const isLong = tier.longContextThreshold !== undefined && inputTokens > tier.longContextThreshold;
  const inRate = isLong ? (tier.longInputPerMTok ?? tier.inputPerMTok) : tier.inputPerMTok;
  const outRate = isLong ? (tier.longOutputPerMTok ?? tier.outputPerMTok) : tier.outputPerMTok;
  return (Math.max(0, inputTokens) * inRate + Math.max(0, outputTokens) * outRate) / 1e6;
}

/**
 * Official DeepSeek API token prices (USD per million tokens).
 * Verified on 2026-11-22:
 * - DeepSeek V4.1 Flash (`deepseek-flash`, snapshot `DeepSeek-V4.1-Flash-1017`):
 *   off-peak $0.15 in / $0.60 out, peak $0.30 in / $1.20 out.
 * - DeepSeek V4 Pro (`deepseek-v4-pro`):
 *   off-peak $0.66 in / $1.98 out, peak $1.32 in / $3.96 out.
 */
export const DEEPSEEK_PRICING_VERIFIED_AT = '2026-11-22';
export const DEFAULT_DEEPSEEK_MODEL = 'deepseek-flash';
export const DEFAULT_DEEPSEEK_BASE_URL = 'https://api.deepseek.com';

export interface DeepSeekPriceTier {
  /** USD per million cached input tokens in the pinned provider catalog. */
  cachedInputPerMTok?: number;
  inputPerMTok: number;
  outputPerMTok: number;
  peakInputPerMTok: number;
  peakOutputPerMTok: number;
}

export const DEEPSEEK_PRICING: Record<string, DeepSeekPriceTier> = {
  'deepseek-flash': {
    cachedInputPerMTok: 0.006,
    inputPerMTok: 0.15,
    outputPerMTok: 0.6,
    peakInputPerMTok: 0.3,
    peakOutputPerMTok: 1.2,
  },
  'deepseek-v4-pro': {
    cachedInputPerMTok: 0.044,
    inputPerMTok: 0.66,
    outputPerMTok: 1.98,
    peakInputPerMTok: 1.32,
    peakOutputPerMTok: 3.96,
  },
  'deepseek-chat': {
    inputPerMTok: 0.28,
    outputPerMTok: 0.42,
    peakInputPerMTok: 0.28,
    peakOutputPerMTok: 0.42,
  },
};

export function lookupDeepSeekPricing(model: string): DeepSeekPriceTier | null {
  const key = model.trim().toLowerCase();
  if (!key) return null;
  if (Object.hasOwn(DEEPSEEK_PRICING, key)) return DEEPSEEK_PRICING[key]!;
  if (key.includes('v4.1-flash') || key.startsWith('deepseek-flash-')) return DEEPSEEK_PRICING['deepseek-flash']!;
  if (key.includes('v4-pro') || key.startsWith('deepseek-v4-pro-')) return DEEPSEEK_PRICING['deepseek-v4-pro']!;
  if (key.startsWith('deepseek-chat-')) return DEEPSEEK_PRICING['deepseek-chat']!;
  return null;
}

function isDeepSeekPeakUtc(nowMs: number): boolean {
  const d = new Date(nowMs);
  const day = d.getUTCDay();
  if (day === 0 || day === 6) return false;
  const h = d.getUTCHours();
  return (h >= 1 && h < 4) || (h >= 6 && h < 10);
}

export function estimateDeepSeekCostUsd(model: string, inputTokens: number, outputTokens: number, nowMs = Date.now()): number | null {
  const tier = lookupDeepSeekPricing(model);
  if (!tier) return null;
  const peak = isDeepSeekPeakUtc(nowMs);
  const inRate = peak ? tier.peakInputPerMTok : tier.inputPerMTok;
  const outRate = peak ? tier.peakOutputPerMTok : tier.outputPerMTok;
  return (Math.max(0, inputTokens) * inRate + Math.max(0, outputTokens) * outRate) / 1e6;
}

/** Unified cost estimator across Anthropic and DeepSeek models (USD). */
export function estimateModelCostUsd(model: string, inputTokens: number, outputTokens: number, nowMs = Date.now()): number | null {
  return estimateAnthropicCostUsd(model, inputTokens, outputTokens) ?? estimateDeepSeekCostUsd(model, inputTokens, outputTokens, nowMs);
}
