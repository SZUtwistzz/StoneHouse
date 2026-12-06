import { z } from 'zod';
import { redactSecrets } from '../modules/ai/redact-secrets.js';

/**
 * Replaceable text-embedding backend for hybrid search. Vectors are L2-normalised so cosine
 * similarity is a dot product. `id` keys stored vectors: changing model or dimensions never
 * mixes incompatible vectors.
 */
export interface EmbeddingProvider {
  readonly id: string;
  /** True when text leaves this process. External providers get the privacy gate. */
  readonly external: boolean;
  embed(texts: string[], kind: 'document' | 'query', signal?: AbortSignal): Promise<Float32Array[]>;
}

export class EmbeddingUnavailableError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

export function normalize(v: Float32Array): Float32Array {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i]! * v[i]!;
  if (!n) return v;
  const s = 1 / Math.sqrt(n);
  for (let i = 0; i < v.length; i++) v[i]! *= s;
  return v;
}

export const vectorToBlob = (v: Float32Array): Uint8Array => new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength));
export const blobToVector = (b: Uint8Array): Float32Array =>
  new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));

// ---------------------------------------------------------------------------
// Offline provider: deterministic signed feature hashing over CJK uni/bi-grams and
// Latin words/trigrams. No network, no model files. It is a soft *lexical* matcher:
// it recovers partial overlaps the trigram phrase query misses, but it has no notion
// of synonyms. Used for tests, offline regression and the default eval mode.
// ---------------------------------------------------------------------------

function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

const HAN = /\p{Script=Han}/u;

export function hashFeatures(text: string): Map<string, number> {
  const out = new Map<string, number>();
  const add = (f: string, w: number) => out.set(f, (out.get(f) ?? 0) + w);
  const norm = text.normalize('NFKC').toLowerCase();
  for (const run of norm.match(/[\p{Script=Han}]+|[\p{L}\p{N}]+/gu) ?? []) {
    const chars = [...run];
    if (HAN.test(chars[0]!)) {
      chars.forEach((c, i) => {
        add('u:' + c, 0.5);
        if (i + 1 < chars.length) add('b:' + c + chars[i + 1], 1);
      });
    } else {
      add('w:' + run, 1);
      if (chars.length > 3) for (let i = 0; i + 3 <= chars.length; i++) add('t:' + chars.slice(i, i + 3).join(''), 0.3);
    }
  }
  return out;
}

export class LocalHashEmbeddingProvider implements EmbeddingProvider {
  readonly external = false;
  readonly id: string;
  constructor(readonly dims = 384) {
    this.id = `local-hash-v1:${dims}`;
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    return texts.map((t) => this.embedSync(t));
  }

  embedSync(text: string): Float32Array {
    const v = new Float32Array(this.dims);
    for (const [f, tf] of hashFeatures(text)) {
      const h = fnv1a(f);
      v[h % this.dims]! += (h & 0x80000000 ? -1 : 1) * (1 + Math.log(tf));
    }
    return normalize(v);
  }
}

// ---------------------------------------------------------------------------
// OpenAI-compatible HTTP provider (OpenAI, SiliconFlow, DashScope compatible mode,
// local Ollama / vLLM / LM Studio `/v1/embeddings`). Every input is redacted here,
// at the egress boundary, whatever the caller already did.
// ---------------------------------------------------------------------------

const EmbeddingResponse = z.object({
  data: z.array(z.object({ index: z.number().int().min(0), embedding: z.array(z.number()) })),
});

export interface OpenAICompatibleOptions {
  baseUrl: string;
  apiKey?: string;
  model: string;
  dimensions?: number;
  timeoutMs?: number;
  batchSize?: number;
  /** Prepended to queries only, e.g. `query: ` for e5 / bge style models. */
  queryPrefix?: string;
  fetch?: typeof fetch;
}

export class OpenAICompatibleEmbeddingProvider implements EmbeddingProvider {
  readonly external = true;
  readonly id: string;
  private readonly url: URL;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly opts: OpenAICompatibleOptions) {
    const base = opts.baseUrl.endsWith('/') ? opts.baseUrl : opts.baseUrl + '/';
    this.url = new URL('embeddings', base);
    if (this.url.protocol !== 'https:' && !['127.0.0.1', 'localhost', '[::1]'].includes(this.url.hostname))
      throw new EmbeddingUnavailableError('embedding_requires_https');
    this.fetchImpl = opts.fetch ?? fetch;
    this.id = `oa:${opts.model}${opts.dimensions ? ':' + opts.dimensions : ''}`;
  }

  async embed(texts: string[], kind: 'document' | 'query', signal?: AbortSignal): Promise<Float32Array[]> {
    const size = Math.max(1, this.opts.batchSize ?? 32);
    const out: Float32Array[] = [];
    for (let i = 0; i < texts.length; i += size) {
      const input = texts
        .slice(i, i + size)
        .map((t) => redactSecrets((kind === 'query' ? this.opts.queryPrefix ?? '' : '') + t).slice(0, 4000) || ' ');
      out.push(...(await this.request(input, signal)));
    }
    return out;
  }

  private async request(input: string[], outer?: AbortSignal): Promise<Float32Array[]> {
    const timeout = AbortSignal.timeout(this.opts.timeoutMs ?? 8000);
    const signal = outer ? AbortSignal.any([outer, timeout]) : timeout;
    let res: Response;
    try {
      res = await this.fetchImpl(this.url, {
        method: 'POST',
        signal,
        headers: {
          'content-type': 'application/json',
          ...(this.opts.apiKey ? { authorization: `Bearer ${this.opts.apiKey}` } : {}),
        },
        body: JSON.stringify({
          model: this.opts.model,
          input,
          encoding_format: 'float',
          ...(this.opts.dimensions ? { dimensions: this.opts.dimensions } : {}),
        }),
      });
    } catch {
      throw new EmbeddingUnavailableError(timeout.aborted ? 'embedding_timeout' : 'embedding_network');
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new EmbeddingUnavailableError(`embedding_http_${res.status}`);
    }
    const parsed = EmbeddingResponse.safeParse(await res.json().catch(() => null));
    if (!parsed.success || parsed.data.data.length !== input.length) throw new EmbeddingUnavailableError('embedding_bad_response');
    const rows = [...parsed.data.data].sort((a, b) => a.index - b.index);
    const dims = rows[0]!.embedding.length;
    if (!dims || rows.some((r) => r.embedding.length !== dims)) throw new EmbeddingUnavailableError('embedding_bad_response');
    return rows.map((r) => normalize(Float32Array.from(r.embedding)));
  }
}

export interface EmbeddingConfig {
  provider: 'none' | 'openai-compatible' | 'local';
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  dimensions?: number;
  timeoutMs: number;
  queryPrefix?: string;
}

export function createEmbeddingProvider(cfg: EmbeddingConfig | undefined, fetchImpl?: typeof fetch): EmbeddingProvider | null {
  if (!cfg || cfg.provider === 'none') return null;
  if (cfg.provider === 'local') return new LocalHashEmbeddingProvider(cfg.dimensions ?? 384);
  if (!cfg.baseUrl || !cfg.model) return null;
  return new OpenAICompatibleEmbeddingProvider({
    baseUrl: cfg.baseUrl,
    apiKey: cfg.apiKey,
    model: cfg.model,
    dimensions: cfg.dimensions,
    timeoutMs: cfg.timeoutMs,
    queryPrefix: cfg.queryPrefix,
    fetch: fetchImpl,
  });
}
