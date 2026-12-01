import type { StreamFn } from '@earendil-works/pi-agent-core';
import { getCurrentTools, lazyStream, type Api, type Model } from '@earendil-works/pi-ai';
import type { OpenAICompletionsOptions } from '@earendil-works/pi-ai/api/openai-completions';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy';
import { ANTHROPIC_MODELS } from '@earendil-works/pi-ai/providers/anthropic.models';
import { DEEPSEEK_MODELS } from '@earendil-works/pi-ai/providers/deepseek.models';
import type { AppContext } from '../../context.js';
import { ModelUnavailableError } from '../../connectors/ai/model.js';
import { lookupAnthropicPricing, lookupDeepSeekPricing } from '../../connectors/ai/pricing.js';
import { ownerBudgetHasRoom, reserveModelUsage, settleModelUsage } from '../ai/model-budget.js';
import { loadAiPrefsRow, resolveDeepSeekConnection } from '../ai/model-resolver.js';

export interface PiProvider {
  model: Model<Api>;
  streamFn: StreamFn;
}

export function resolvePiProvider(ctx: AppContext, ownerId: string, verify?: () => void): PiProvider | null {
  const prefs = loadAiPrefsRow(ctx, ownerId);
  if (!prefs.enabled) return null;
  const checkedFetch =
    (fetcher: typeof fetch): typeof fetch =>
    (url, init) => {
      // The SDK can asynchronously load its transport after Pi starts streaming.
      verify?.();
      return fetcher(url, init);
    };
  const deepseek = resolveDeepSeekConnection(ctx, prefs);
  if (deepseek) {
    if (!lookupDeepSeekPricing(deepseek.model)) return null;
    const known =
      Object.values(DEEPSEEK_MODELS).find((m) => m.id === deepseek.model) ?? DEEPSEEK_MODELS['deepseek-flash'];
    const model = {
      ...known,
      id: deepseek.model,
      baseUrl: deepseek.baseUrl.replace(/\/chat\/completions\/?$/, '').replace(/\/+$/, ''),
    };
    const api = openAICompletionsApi();
    return {
      model,
      streamFn: (_m, context, opts) => {
        const options = { ...opts, apiKey: deepseek.apiKey, fetch: checkedFetch(ctx.deepseekFetch ?? fetch) };
        const tools = getCurrentTools(context.messages);
        const name = tools.length === 1 ? tools[0]?.name : undefined;
        if (name === 'finish_review' || name === 'finish_work') {
          // DeepSeek can repeat a tool from the transcript after its declaration was removed.
          // A named choice constrains only the tool, leaving the validated decision to the model.
          const finish: OpenAICompletionsOptions = { ...options, toolChoice: { type: 'function', function: { name } } };
          return api.stream(model, context, finish);
        }
        return api.streamSimple(model, context, options);
      },
    };
  }
  const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
  if (ctx.config.ai.provider === 'anthropic' && apiKey && lookupAnthropicPricing(ctx.config.ai.model)) {
    const known = Object.values(ANTHROPIC_MODELS)
      .filter((m) => ctx.config.ai.model === m.id || ctx.config.ai.model.startsWith(m.id + '-'))
      .sort((a, b) => b.id.length - a.id.length)[0];
    if (!known) return null;
    const model = { ...known, id: ctx.config.ai.model };
    const api = anthropicMessagesApi();
    return {
      model,
      streamFn: (_m, context, opts) =>
        api.streamSimple(model, context, { ...opts, apiKey, fetch: checkedFetch(fetch) }),
    };
  }
  return null;
}

export function piModelStatus(ctx: AppContext, ownerId: string): 'ready' | 'paused' | 'unconfigured' | 'budget' {
  const prefs = loadAiPrefsRow(ctx, ownerId);
  if (!prefs.enabled) return 'paused';
  if (!ownerBudgetHasRoom(ctx, ownerId, prefs.monthly_budget_cents)) return 'budget';
  return resolvePiProvider(ctx, ownerId) ? 'ready' : 'unconfigured';
}

export function piModelReady(ctx: AppContext, ownerId: string): boolean {
  return piModelStatus(ctx, ownerId) === 'ready';
}

export function meteredStream(
  ctx: AppContext,
  ownerId: string,
  task: string,
  provider: PiProvider,
  verify: () => void,
): StreamFn {
  let rounds = 0;
  return (model, transcript, options) => {
    options?.signal?.throwIfAborted();
    verify();
    if (++rounds > 8) throw new ModelUnavailableError('INVALID_OUTPUT', '本次模型轮次已用完');
    const limit = Math.min(3600, model.maxTokens);
    // Pi 1.x retains the full system prompt and tool JSON schemas in the leading SystemMessage
    // (content/toolsAdded). Include the whole transcript and bounded provider-side framing.
    const inputBound = Buffer.byteLength(JSON.stringify(transcript)) + 4096;
    if (inputBound > 80_000 || inputBound + limit > model.contextWindow)
      throw new ModelUnavailableError('INVALID_OUTPUT', '本轮资料超过模型输入限额');
    const hold = reserveModelUsage(ctx, ownerId, task, model.id, inputBound, limit);
    return lazyStream(
      model,
      async () =>
        provider.streamFn(model, transcript, {
          ...options,
          maxTokens: limit,
          cacheRetention: 'none',
          maxRetries: 0,
          timeoutMs: ctx.config.ai.timeoutMs,
          onResponse: (response, responseModel) => {
            // With retries disabled this status belongs to the one HTTP request covered by the hold.
            if (response.status === 401 || response.status === 403 || response.status === 429) {
              settleModelUsage(ctx, hold, model.id, 0, 0);
            }
            return options?.onResponse?.(response, responseModel);
          },
        }),
      {
        onResult: (message) => {
          if (!message) return;
          const u = message.usage;
          if (u.totalTokens > 0)
            settleModelUsage(ctx, hold, message.model, u.input + u.cacheRead + u.cacheWrite, u.output);
        },
      },
      options?.signal,
    );
  };
}
