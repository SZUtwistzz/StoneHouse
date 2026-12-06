import type { StreamFn } from '@earendil-works/pi-agent-core';
import { clampThinkingLevel, getCurrentTools, lazyStream, type Api, type Model, type TranscriptContext } from '@earendil-works/pi-ai';
import type { OpenAICompletionsOptions } from '@earendil-works/pi-ai/api/openai-completions';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy';
import { ANTHROPIC_MODELS } from '@earendil-works/pi-ai/providers/anthropic.models';
import { DEEPSEEK_MODELS } from '@earendil-works/pi-ai/providers/deepseek.models';
import type { AppContext } from '../../context.js';
import type { RunAudit } from './run-audit.js';
import { modelFetch, ModelUnavailableError } from '../../connectors/ai/model.js';
import { lookupAnthropicPricing, lookupDeepSeekPricing } from '../../connectors/ai/pricing.js';
import { closeModelObservation, ownerBudgetHasRoom, reserveModelUsage, settleModelUsage } from '../ai/model-budget.js';
import { loadAiPrefsRow, resolveDeepSeekConnection } from '../ai/model-resolver.js';

export interface PiProvider {
  model: Model<Api>;
  streamFn: StreamFn;
  engine?: 'scripted';
}

export function resolvePiProvider(ctx: AppContext, ownerId: string): PiProvider | null {
  const prefs = loadAiPrefsRow(ctx, ownerId);
  if (!prefs.enabled) return null;
  if (ctx.piProvider) return ctx.piProvider;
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
        const options = { ...opts, apiKey: deepseek.apiKey, fetch: modelFetch(ctx.deepseekFetch) };
        const tools = getCurrentTools(context.messages);
        const name = tools.length === 1 ? tools[0]?.name : undefined;
        if (name === 'finish_review' || name === 'finish_work') {
          // DeepSeek can repeat a tool from the transcript after its declaration was removed.
          // A named choice constrains only the tool, leaving the validated decision to the model.
          // The raw stream skips streamSimple's thinking-level mapping, so clamp it here.
          const level = opts?.reasoning && clampThinkingLevel(model, opts.reasoning);
          // In thinking mode DeepSeek has been seen to ignore the named choice and keep calling withdrawn tools.
          // Once that happened, the next closing request is sent without thinking, where the choice binds.
          const ignored = ignoredNamedChoice(context.messages, name);
          const finish: OpenAICompletionsOptions = {
            ...options,
            reasoningEffort: level === 'off' || ignored ? undefined : level,
            toolChoice: { type: 'function', function: { name } },
          };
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
    return { model, streamFn: (_m, context, opts) => api.streamSimple(model, context, { ...opts, apiKey }) };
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

// The Pi context includes the system instructions and full tool declarations. Trim a
// per-request copy; the agent retains the original receipts and can re-read evidence.
/** The previous request already offered only this tool, and the model answered without calling it. */
function ignoredNamedChoice(messages: TranscriptContext['messages'], name: string) {
  const at = messages.findLastIndex((m) => m.role === 'assistant');
  const last = messages[at];
  if (!last || last.role !== 'assistant') return false;
  const offered = getCurrentTools(messages.slice(0, at));
  return offered.length === 1 && offered[0]!.name === name &&
    !last.content.some((block) => block.type === 'toolCall' && block.name === name);
}

const SOFT_RECEIPT_CHARS = 2_000;
const KEEP_RECENT_RECEIPTS = 3;

export function transcriptByteBudget(model: Pick<Model<Api>, 'contextWindow'>, outputLimit: number): number {
  const availableTokens = Math.max(0, model.contextWindow - outputLimit);
  if (model.contextWindow >= 200_000) return Math.min(300_000, availableTokens * 2);
  if (model.contextWindow >= 128_000) return Math.min(260_000, availableTokens * 2);
  return Math.min(80_000, availableTokens);
}

function summarizeReceiptText(text: string): string | null {
  if (text.length <= SOFT_RECEIPT_CHARS) return null;
  const trimmed = text.slice(0, SOFT_RECEIPT_CHARS).replace(/[\uD800-\uDBFF]$/, '');
  return trimmed + '\n…[较早工具回执已节选，保留前 2000 字关键信息]';
}

function receiptText(message: TranscriptContext['messages'][number]): string | null {
  if (message.role !== 'toolResult') return null;
  const parts = message.content.flatMap((block) => (block.type === 'text' ? [block.text] : []));
  return parts.length ? parts.join('\n') : null;
}

const ABSORBED_AFTER_TURNS = 4;
const CLEAR_MIN_CHARS = 1_500;
/** Folds land in batches so the cached prefix changes once per batch, not on every round. */
const CLEAR_BATCH = 4;
const CLEAR_TRIGGER = 0.4;

/**
 * Tool-result clearing: a large read receipt that four or more later model turns have already
 * worked from is folded to a pointer (tool, one-line gist, the hrefs it showed). The agent keeps
 * the original and can re-read it. Applied once the transcript passes 40% of its byte budget,
 * well before the hard limit forces lossy truncation. Returns how many receipts were folded.
 */
export function clearAbsorbedReceipts(context: TranscriptContext): number {
  const messages = context.messages;
  const laterTurns: number[] = [];
  for (let i = messages.length - 1, seen = 0; i >= 0; i--) {
    laterTurns[i] = seen;
    if (messages[i]!.role === 'assistant') seen++;
  }
  const eligible = messages.flatMap((m, i) => {
    if (m.role !== 'toolResult' || m.isError || m.toolName.startsWith('finish_') || laterTurns[i]! < ABSORBED_AFTER_TURNS) return [];
    const text = receiptText(m);
    return text && text.length >= CLEAR_MIN_CHARS ? [{ i, text, tool: m.toolName }] : [];
  });
  const folded = eligible.slice(0, Math.floor(eligible.length / CLEAR_BATCH) * CLEAR_BATCH);
  for (const { i, text, tool } of folded) {
    const hrefs = [...new Set([...text.matchAll(/"href":"([^"]{1,300})"/g)].map((m) => m[1]!))].slice(0, 8);
    const gist = text.replace(/\s+/g, ' ').slice(0, 120).replace(/[\uD800-\uDBFF]$/, '');
    const m = messages[i]!;
    if (m.role !== 'toolResult') continue;
    messages[i] = {
      ...m,
      content: [{ type: 'text', text: `[已折叠较早回执 · ${tool}] ${gist}…${hrefs.length ? ' 链接：' + hrefs.join('、') : ''}。需要原文时重新查询。` }],
      details: undefined,
    };
  }
  return folded.length;
}

export function fitTranscript(original: TranscriptContext, budget: number) {
  const context = { ...original, messages: [...original.messages] };
  const size = () => Buffer.byteLength(JSON.stringify(context)) + 4096;
  if (size() > budget * CLEAR_TRIGGER) clearAbsorbedReceipts(context);
  if (size() <= budget) return context;
  const receipts = context.messages.flatMap((m, i) => (m.role === 'toolResult' ? [i] : []));
  const keepRecent = Math.min(KEEP_RECENT_RECEIPTS, receipts.length);
  const older = receipts.slice(0, receipts.length - keepRecent);
  const recent = receipts.slice(receipts.length - keepRecent, -1);

  // Stage 1: soft-summarize older large receipts first, keeping the most recent 2–3 receipts intact.
  for (const i of older) {
    const m = context.messages[i]!;
    if (m.role !== 'toolResult') continue;
    const raw = receiptText(m);
    const shortened = raw ? summarizeReceiptText(raw) : null;
    if (!shortened) continue;
    context.messages[i] = {
      ...m,
      content: [{ type: 'text', text: shortened }],
      details: undefined,
    };
    if (size() <= budget) return context;
  }

  // Stage 2: fold older receipts completely if still over budget.
  for (const i of older) {
    const m = context.messages[i]!;
    if (m.role !== 'toolResult') continue;
    context.messages[i] = {
      ...m,
      content: [{ type: 'text', text: '较早的工具回执已节选，可重新查证。' }],
      details: undefined,
    };
    if (size() <= budget) return context;
  }

  // Stage 3: only under extreme pressure, compact older entries inside the recent window (still sparing the latest).
  for (const i of recent) {
    const m = context.messages[i]!;
    if (m.role !== 'toolResult') continue;
    const raw = receiptText(m);
    const shortened = raw ? summarizeReceiptText(raw) : null;
    if (shortened) {
      context.messages[i] = {
        ...m,
        content: [{ type: 'text', text: shortened }],
        details: undefined,
      };
      if (size() <= budget) return context;
    }
    context.messages[i] = {
      ...m,
      content: [{ type: 'text', text: '较早的工具回执已节选，可重新查证。' }],
      details: undefined,
    };
    if (size() <= budget) return context;
  }

  for (const [i, m] of context.messages.entries()) {
    if (m.role !== 'user') continue;
    const raw =
      typeof m.content === 'string'
        ? m.content
        : m.content.length === 1 && m.content[0]?.type === 'text'
          ? m.content[0].text
          : undefined;
    if (!raw) continue;
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      continue;
    }
    if (Array.isArray(body?.history)) {
      while (body.history.length) {
        body.history.splice(0, 2);
        context.messages[i] = { ...m, content: JSON.stringify(body) };
        if (size() <= budget) return context;
      }
    }
    if (typeof body?.task?.lastResult !== 'string') continue;
    const chars = [...body.task.lastResult];
    const update = (keep: number) => {
      const head = Math.floor(keep / 3),
        tail = keep - head;
      body.task.lastResult =
        chars.slice(0, head).join('') + '\n［原稿中段已节选，可用 read_previous_result 分段查阅］\n' + (tail ? chars.slice(-tail).join('') : '');
      context.messages[i] = { ...m, content: JSON.stringify(body) };
    };
    let low = 0,
      high = chars.length - 1;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      update(mid);
      if (size() <= budget) low = mid;
      else high = mid - 1;
    }
    update(low);
    if (size() <= budget) return context;
  }
  throw new ModelUnavailableError('INVALID_OUTPUT', '本轮资料超过模型输入限额');
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

export function meteredStream(
  ctx: AppContext,
  ownerId: string,
  task: string,
  provider: PiProvider,
  verify: () => void,
  audit?: RunAudit,
  reportFailure?: (error: unknown) => void,
): StreamFn {
  let rounds = 0;
  return (model, transcript, options) => {
    options?.signal?.throwIfAborted();
    verify();
    // Up to 16 exploration rounds plus recovery and closing rounds.
    if (++rounds > 20) throw new ModelUnavailableError('INVALID_OUTPUT', '本次模型轮次已用完');
    // Reasoning and the answer share this cap.
    const limit = Math.min(12_000, model.maxTokens);
    // Pi 1.x retains the full system prompt and tool JSON schemas in the leading SystemMessage
    // (content/toolsAdded). Scale input byte budget to the model's context window.
    const fitted = fitTranscript(transcript, transcriptByteBudget(model, limit));
    const inputBound = Buffer.byteLength(JSON.stringify(fitted)) + 4096;
    const hold = reserveModelUsage(ctx, ownerId, task, model.id, inputBound, limit, false, {
      cacheWriteMultiplier: model.api === 'anthropic-messages' ? 1.25 : 1,
    });
    let reportedRead = false,
      reportedWrite = false,
      status = 0;
    return lazyStream(
      model,
      async () => {
        audit?.round(inputBound);
        return provider.streamFn(model, fitted, {
          ...options,
          maxTokens: limit,
          cacheRetention: 'short',
          onPayload: async (payload, responseModel) => {
            const actual = (await options?.onPayload?.(payload, responseModel)) ?? payload;
            try {
              options?.signal?.throwIfAborted();
              verify();
            } catch (error) {
              settleModelUsage(ctx, hold, model.id, 0, 0);
              reportFailure?.(error);
              throw error;
            }
            if (Buffer.byteLength(JSON.stringify(actual)) > inputBound) {
              // Nothing was sent. Keep the reservation and the run receipt consistent
              // if a provider adapter expands the frames beyond the admission bound.
              settleModelUsage(ctx, hold, model.id, 0, 0);
              const error = new ModelUnavailableError('INVALID_OUTPUT', '本轮资料超过模型输入限额');
              reportFailure?.(error);
              throw error;
            }
            return actual;
          },
          onProviderStreamEvent: (data, responseModel) => {
            const event = object(data);
            const u = object(event.usage ?? object(event.message).usage);
            reportedRead ||=
              typeof (
                u.cache_read_input_tokens ??
                u.prompt_cache_hit_tokens ??
                u.cached_tokens ??
                object(u.prompt_tokens_details).cached_tokens
              ) === 'number';
            reportedWrite ||= typeof u.cache_creation_input_tokens === 'number';
            return options?.onProviderStreamEvent?.(data, responseModel);
          },
          maxRetries: 0,
          // Preserve explicit short test timeouts (<20s), but give real streaming turns (with thinking)
          // at least 90s so long multi-source responses do not abort mid-stream with unsettled holds.
          timeoutMs: ctx.config.ai.timeoutMs >= 20_000 ? Math.max(ctx.config.ai.timeoutMs, 90_000) : ctx.config.ai.timeoutMs,
          onResponse: (response, responseModel) => {
            status = response.status;
            // With retries disabled this status belongs to the one HTTP request covered by the hold.
            if (response.status === 401 || response.status === 403 || response.status === 429) {
              settleModelUsage(ctx, hold, model.id, 0, 0);
            }
            return options?.onResponse?.(response, responseModel);
          },
        });
      },
      {
        onResult: (message) => {
          closeModelObservation(ctx, hold.id);
          if (!message) return;
          const u = message.usage;
          const known = u.totalTokens > 0;
          const rejected = status === 401 || status === 403 || status === 429;
          const input = known ? u.input + u.cacheRead + u.cacheWrite : rejected ? 0 : null;
          audit?.usage({
            input,
            output: known ? u.output : rejected ? 0 : null,
            cacheRead: reportedRead || u.cacheRead > 0 ? u.cacheRead : null,
            cacheWrite: reportedWrite || u.cacheWrite > 0 ? u.cacheWrite : null,
          });
          if (known)
            settleModelUsage(ctx, hold, message.model, input, u.output, {
              cacheRead: u.cacheRead,
              cacheWrite: u.cacheWrite,
            });
          if (message.stopReason === 'error' || message.stopReason === 'aborted') {
            const code =
              status === 401 || status === 403
                ? 'AUTH'
                : status === 429
                  ? 'RATE_LIMITED'
                  : status === 400 || status === 404 || status === 422
                    ? 'INVALID_OUTPUT'
                    : message.stopReason === 'aborted'
                      ? 'TIMEOUT'
                      : 'UPSTREAM';
            reportFailure?.(new ModelUnavailableError(code, '模型本轮未完成'));
          }
        },
      },
      options?.signal,
    );
  };
}
