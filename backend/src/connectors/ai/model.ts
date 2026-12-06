import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { Agent, fetch as undiciFetch } from 'undici';
import { z } from 'zod';
import { DEFAULT_DEEPSEEK_BASE_URL, DEFAULT_DEEPSEEK_MODEL } from './pricing.js';

/**
 * The replaceable model boundary. Business code asks for a *typed* result for a named task and
 * gets either a validated object or a `ModelUnavailableError` — never free text to parse, and
 * never an exception the UI has to understand. Swapping providers means writing one class.
 */
export interface ModelRequest<T> {
  /** Stable task name, used for logs, evaluation and scripted test responses. */
  task: string;
  system: string;
  user: string;
  schema: z.ZodType<T>;
  maxTokens?: number;
  allowFallback?: boolean;
}

export interface ModelResult<T> {
  cache?: { cacheRead: number; cacheWrite: number };
  output: T;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
  latencyMs: number;
}

export type ModelErrorCode = 'NOT_CONFIGURED' | 'AUTH' | 'TIMEOUT' | 'RATE_LIMITED' | 'REFUSED' | 'INVALID_OUTPUT' | 'UPSTREAM' | 'MONTHLY_BUDGET_EXCEEDED' | 'UNPRICED_MODEL' | 'CANDIDATE_BUDGET_EXCEEDED' | 'REVIEW_STAGE_CLOSED';

export interface ModelErrorUsage {
  cache?: { cacheRead: number; cacheWrite: number };
  model?: string | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
}

export class ModelUnavailableError extends Error {
  constructor(
    readonly code: ModelErrorCode,
    message: string,
    readonly latencyMs = 0,
    readonly usage?: ModelErrorUsage,
  ) {
    super(message);
  }
}

export interface ModelClient {
  readonly name: string;
  readonly available: boolean;
  generate<T>(req: ModelRequest<T>, opts: { timeoutMs: number }): Promise<ModelResult<T>>;
}

/** Used when AI_PROVIDER=none: every feature degrades to its manual path. */
export class NullModelClient implements ModelClient {
  readonly name = 'none';
  readonly available = false;
  async generate<T>(): Promise<ModelResult<T>> {
    throw new ModelUnavailableError('NOT_CONFIGURED', 'AI is not configured');
  }
}

/** Deterministic client for tests and offline demos. Outputs are validated like a real model's. */
export class ScriptedModelClient implements ModelClient {
  readonly name = 'scripted';
  readonly available = true;
  readonly calls: Array<{ task: string; system: string; user: string }> = [];
  private readonly handlers = new Map<string, (req: { system: string; user: string }) => unknown | Promise<unknown>>();
  delayMs = 0;

  on(task: string, handler: (req: { system: string; user: string }) => unknown | Promise<unknown>): this {
    this.handlers.set(task, handler);
    return this;
  }

  async generate<T>(req: ModelRequest<T>, opts: { timeoutMs: number }): Promise<ModelResult<T>> {
    this.calls.push({ task: req.task, system: req.system, user: req.user });
    const started = Date.now();
    const handler = this.handlers.get(req.task);
    if (!handler) throw new ModelUnavailableError('UPSTREAM', `no scripted response for ${req.task}`);
    const work = (async () => {
      if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
      return handler({ system: req.system, user: req.user });
    })();
    const raw = await Promise.race([
      work,
      new Promise((_, reject) => setTimeout(() => reject(new ModelUnavailableError('TIMEOUT', 'scripted timeout', opts.timeoutMs)), opts.timeoutMs)),
    ]);
    if (raw instanceof Error) throw raw;
    const parsed = req.schema.safeParse(raw);
    if (!parsed.success) throw new ModelUnavailableError('INVALID_OUTPUT', 'scripted output failed schema', Date.now() - started);
    return { output: parsed.data, model: 'scripted', inputTokens: null, outputTokens: null, latencyMs: Date.now() - started };
  }
}

/**
 * Claude via the official Anthropic SDK (beta endpoint, for server-side refusal fallback).
 * Structured outputs guarantee schema-shaped JSON; we still treat refusal / truncation / a null
 * parse as "unavailable" so the caller falls back to the manual path.
 * Credentials come from the environment (ANTHROPIC_API_KEY or an `ant auth login` profile).
 */
export interface ClaudeModelOptions {
  model: string;
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  apiKey?: string;
  fetch?: typeof fetch;
  maxRetries?: number;
  client?: Anthropic;
}

export class ClaudeModelClient implements ModelClient {
  readonly name = 'anthropic';
  readonly available = true;
  private readonly client: Anthropic;

  constructor(private readonly opts: ClaudeModelOptions) {
    this.client =
      opts.client ??
      new Anthropic({
        maxRetries: opts.maxRetries ?? 0,
        ...(opts.apiKey !== undefined ? { apiKey: opts.apiKey } : {}),
        ...(opts.fetch !== undefined ? { fetch: opts.fetch } : {}),
      });
  }

  async generate<T>(req: ModelRequest<T>, o: { timeoutMs: number }): Promise<ModelResult<T>> {
    const started = Date.now();
    try {
      const format = betaZodOutputFormat(req.schema);
      const res = await this.client.beta.messages.create(
        {
          model: this.opts.model,
          max_tokens: req.maxTokens ?? 4000,
          // On a policy decline the API re-runs the request on a fallback model inside the same call.
          betas: req.allowFallback === false ? ['structured-outputs-2025-12-15'] : ['server-side-fallback-2026-07-01', 'structured-outputs-2025-12-15'],
          ...(req.allowFallback === false ? {} : { fallbacks: 'default' as const }),
          system: req.system,
          messages: [{ role: 'user', content: req.user }],
          output_config: { effort: this.opts.effort, format },
        },
        { timeout: o.timeoutMs, signal: AbortSignal.timeout(o.timeoutMs + 1000) },
      );
      const latencyMs = Date.now() - started;
      const usage: ModelErrorUsage = {
        model: res.model,
        inputTokens: res.usage.input_tokens + (res.usage.cache_read_input_tokens ?? 0) + (res.usage.cache_creation_input_tokens ?? 0),
        outputTokens: res.usage.output_tokens,
        cache: { cacheRead: res.usage.cache_read_input_tokens ?? 0, cacheWrite: res.usage.cache_creation_input_tokens ?? 0 },
      };
      if (res.stop_reason === 'refusal') throw new ModelUnavailableError('REFUSED', 'model declined', latencyMs, usage);
      if (res.stop_reason === 'max_tokens') throw new ModelUnavailableError('INVALID_OUTPUT', 'incomplete output', latencyMs, usage);
      const textBlock = res.content.find((b) => b.type === 'text');
      if (!textBlock || textBlock.type !== 'text') throw new ModelUnavailableError('INVALID_OUTPUT', 'missing text output', latencyMs, usage);
      let output: T;
      try {
        output = format.parse(textBlock.text);
      } catch {
        throw new ModelUnavailableError('INVALID_OUTPUT', 'model output could not be parsed', latencyMs, usage);
      }
      return {
        output,
        model: res.model,
        inputTokens: usage.inputTokens ?? null,
        outputTokens: res.usage.output_tokens,
        cache: usage.cache,
        latencyMs,
      };
    } catch (err) {
      const latencyMs = Date.now() - started;
      if (err instanceof ModelUnavailableError) throw err;
      if (err instanceof Anthropic.APIConnectionTimeoutError || (err as Error).name === 'TimeoutError' || (err as Error).name === 'AbortError') {
        throw new ModelUnavailableError('TIMEOUT', 'model timed out', latencyMs);
      }
      if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) throw new ModelUnavailableError('AUTH', 'model credentials rejected', latencyMs);
      if (err instanceof Anthropic.RateLimitError) throw new ModelUnavailableError('RATE_LIMITED', 'model rate limited', latencyMs);
      if (err instanceof Anthropic.APIError) throw new ModelUnavailableError('UPSTREAM', `model API error ${err.status ?? ''}`.trim(), latencyMs);
      // SDK-side JSON / schema parse failures
      throw new ModelUnavailableError('INVALID_OUTPUT', 'model output could not be parsed', latencyMs);
    }
  }
}

// Node's fetch gives up on connecting after 10 s, cutting AI_TIMEOUT_MS short when the TLS handshake
// is slow. Every model call carries its own deadline, so that deadline alone ends the attempt.
const modelDispatcher = new Agent({ connect: { timeout: 0 } });
export const modelFetch = (base: typeof fetch = undiciFetch as unknown as typeof fetch): typeof fetch =>
  (input, init) => base(input, { ...init, dispatcher: modelDispatcher } as RequestInit);

export interface DeepSeekModelOptions {
  apiKey: string;
  model?: string;
  baseUrl?: string;
  fetch?: typeof fetch;
}

function normalizeChatCompletionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (trimmed.endsWith('/chat/completions')) return trimmed;
  return `${trimmed}/chat/completions`;
}

function stripJsonCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced ? fenced[1]!.trim() : trimmed;
}

function parseJsonObjectText(raw: string): unknown {
  const cleaned = stripJsonCodeFences(raw);
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1));
    }
    throw new SyntaxError('No JSON object found');
  }
}

function schemaPromptHint(schema: z.ZodType): string {
  try {
    const jsonSchema = z.toJSONSchema(schema);
    return `\n\n请严格只输出一个合法 JSON 对象（不要包含 Markdown 代码块或多余文字），并完全满足以下 JSON Schema：\n${JSON.stringify(jsonSchema)}`;
  } catch {
    return '\n\n请严格只输出一个合法 JSON 对象（不要包含 Markdown 代码块或多余文字）。';
  }
}

/**
 * DeepSeek V4.1 Flash (`deepseek-flash`) via DeepSeek's OpenAI-compatible Chat Completions API.
 * Uses `response_format: { type: 'json_object' }` and validates strictly against the caller's Zod schema.
 */
export class DeepSeekModelClient implements ModelClient {
  readonly name = 'deepseek';
  readonly available: boolean;
  readonly model: string;
  readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: DeepSeekModelOptions) {
    this.apiKey = opts.apiKey.trim();
    this.available = this.apiKey.length > 0;
    this.model = opts.model?.trim() || DEFAULT_DEEPSEEK_MODEL;
    this.baseUrl = opts.baseUrl?.trim() || DEFAULT_DEEPSEEK_BASE_URL;
    this.fetchImpl = modelFetch(opts.fetch);
  }

  async generate<T>(req: ModelRequest<T>, o: { timeoutMs: number }): Promise<ModelResult<T>> {
    if (!this.available) throw new ModelUnavailableError('NOT_CONFIGURED', 'DeepSeek API key is not configured');
    const started = Date.now();
    try {
      const endpoint = normalizeChatCompletionsUrl(this.baseUrl);
      const res = await this.fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: this.model,
          temperature: 0.2,
          max_tokens: req.maxTokens ?? 3000,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: `${req.system}${schemaPromptHint(req.schema)}` },
            { role: 'user', content: req.user },
          ],
        }),
        signal: AbortSignal.timeout(o.timeoutMs),
      });
      const latencyMs = Date.now() - started;
      if (res.status === 401 || res.status === 403) {
        throw new ModelUnavailableError('AUTH', 'DeepSeek API key rejected', latencyMs);
      }
      if (res.status === 429) {
        throw new ModelUnavailableError('RATE_LIMITED', 'DeepSeek API rate limited', latencyMs);
      }
      if (!res.ok) {
        throw new ModelUnavailableError('UPSTREAM', `DeepSeek API error ${res.status}`, latencyMs);
      }
      const payload = (await res.json()) as {
        model?: string;
        choices?: Array<{ finish_reason?: string | null; message?: { content?: string | null } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_cache_hit_tokens?: number };
      };
      const usage: ModelErrorUsage = {
        model: payload.model || this.model,
        cache: typeof payload.usage?.prompt_cache_hit_tokens === 'number' ? { cacheRead: payload.usage.prompt_cache_hit_tokens, cacheWrite: 0 } : undefined,
        inputTokens: typeof payload.usage?.prompt_tokens === 'number' ? payload.usage.prompt_tokens : null,
        outputTokens: typeof payload.usage?.completion_tokens === 'number' ? payload.usage.completion_tokens : null,
      };
      const choice = payload.choices?.[0];
      if (choice?.finish_reason === 'content_filter') {
        throw new ModelUnavailableError('REFUSED', 'DeepSeek model declined', latencyMs, usage);
      }
      if (choice?.finish_reason === 'length') {
        throw new ModelUnavailableError('INVALID_OUTPUT', 'DeepSeek output truncated', latencyMs, usage);
      }
      const rawText = choice?.message?.content;
      if (!rawText || typeof rawText !== 'string') {
        throw new ModelUnavailableError('INVALID_OUTPUT', 'DeepSeek returned empty content', latencyMs, usage);
      }
      let jsonValue: unknown;
      try {
        jsonValue = parseJsonObjectText(rawText);
      } catch {
        throw new ModelUnavailableError('INVALID_OUTPUT', 'DeepSeek returned non-JSON output', latencyMs, usage);
      }
      const parsed = req.schema.safeParse(jsonValue);
      if (!parsed.success) {
        throw new ModelUnavailableError('INVALID_OUTPUT', 'DeepSeek JSON failed schema validation', latencyMs, usage);
      }
      return {
        output: parsed.data,
        model: payload.model || this.model,
        inputTokens: usage.inputTokens ?? null,
        outputTokens: usage.outputTokens ?? null,
        cache: usage.cache,
        latencyMs,
      };
    } catch (err) {
      const latencyMs = Date.now() - started;
      if (err instanceof ModelUnavailableError) throw err;
      const name = (err as Error)?.name;
      if (name === 'TimeoutError' || name === 'AbortError') {
        throw new ModelUnavailableError('TIMEOUT', 'DeepSeek request timed out', latencyMs);
      }
      throw new ModelUnavailableError('UPSTREAM', 'DeepSeek request failed', latencyMs);
    }
  }
}
