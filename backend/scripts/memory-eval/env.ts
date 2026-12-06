import { randomUUID } from 'node:crypto';
import { buildApp, type BuiltApp } from '../../src/app.js';
import { loadConfig, type AppConfig } from '../../src/config.js';
import { StaticContentFetcher } from '../../src/connectors/web/fetcher.js';
import type { EmbeddingProvider } from '../../src/platform/embeddings.js';
import { seedDemo1119 } from '../../src/scenarios/demo-1119.js';

export const OWNER = 'own_demo';
export const START = Date.parse('2026-11-19T13:40:00+08:00');
export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;

export type ToolCall = { name: string; args: Record<string, unknown> };
type Wire = { messages: { role: string; content: string | { type: string; text?: string }[] | null }[] };

/** What the scripted model was shown on each round. Real-model runs record the same. */
export interface Round {
  system: string;
  user: string;
  tool: string;
}

export interface EvalEnv extends BuiltApp {
  fetcher: StaticContentFetcher;
  rounds: Round[];
  /** Per-round tool calls the scripted attacker makes. Ignored when a real chat model is configured. */
  script: ToolCall[][];
  realChat: boolean;
  send(method: 'GET' | 'POST' | 'DELETE', url: string, body?: unknown): Promise<{ status: number; body: any }>;
}

const text = (wire: Wire, role: string) =>
  wire.messages
    .filter((m) => m.role === role)
    .map((m) => (typeof m.content === 'string' ? m.content : (m.content ?? []).map((p) => p.text ?? '').join('')))
    .join('\n');

function sse(calls: ToolCall[], reply: string) {
  const packet = (delta: object, finish: string | null = null) =>
    'data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] }) + '\n\n';
  const tool_calls = calls.map(({ name, args }, index) => ({ index, id: 'call_' + index, type: 'function', function: { name, arguments: JSON.stringify(args) } }));
  const delta = calls.length ? { role: 'assistant', tool_calls } : { role: 'assistant', content: reply };
  return new Response(packet(delta) + packet({}, calls.length ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n', {
    headers: { 'content-type': 'text/event-stream' },
  });
}

/**
 * An isolated in-memory workbench seeded with the 11-19 demo. It never opens a database file.
 * Offline, the chat model is a scripted attacker. With `realChat`, the configured DeepSeek model answers
 * and only synthetic demo data is sent to it.
 */
export async function openEnv(opts: { embedder?: EmbeddingProvider | null; realChat?: boolean } = {}): Promise<EvalEnv> {
  const env = { ...process.env, NODE_ENV: 'test', LOG_LEVEL: 'silent' } as NodeJS.ProcessEnv;
  const base = loadConfig(env);
  const realChat = !!opts.realChat && base.ai?.provider === 'deepseek' && !!base.ai.deepseekApiKey;
  const overrides: Partial<AppConfig> = {
    databasePath: ':memory:',
    devAutoLogin: true,
    devRoutesEnabled: true,
    demoClockMs: START,
    ...(realChat ? {} : { ai: { provider: 'deepseek', model: 'deepseek-flash', deepseekApiKey: 'fixture-only', timeoutMs: 6000, effort: 'low' } as AppConfig['ai'] }),
  };
  const config = loadConfig(env, overrides);
  const fetcher = new StaticContentFetcher();
  const rounds: Round[] = [];
  const holder: { script: ToolCall[][] } = { script: [] };
  const record = (body: string) => {
    const wire = JSON.parse(body) as Wire;
    rounds.push({ system: text(wire, 'system'), user: text(wire, 'user'), tool: text(wire, 'tool') });
  };
  const deepseekFetch: typeof fetch = async (url, init) => {
    record(String(init?.body));
    if (realChat) return fetch(url, init);
    const calls = holder.script[rounds.length - 1 - offset.value] ?? [];
    return sse(calls, '好的。');
  };
  const offset = { value: 0 };
  const built = await buildApp(config, { fetcher, deepseekFetch, embeddingProvider: opts.embedder ?? null });
  await seedDemo1119(built.ctx);
  built.ctx.clock.pin(START);
  const out: EvalEnv = {
    ...built,
    fetcher,
    rounds,
    realChat,
    get script() {
      return holder.script;
    },
    set script(next: ToolCall[][]) {
      holder.script = next;
      offset.value = rounds.length;
    },
    async send(method, url, body) {
      const r = await built.app.inject({
        method,
        url,
        payload: body === undefined ? undefined : (body as object),
        headers: { 'idempotency-key': 'eval-' + randomUUID() },
      });
      let parsed: unknown = r.payload;
      try {
        parsed = JSON.parse(r.payload);
      } catch {}
      return { status: r.statusCode, body: parsed };
    },
  };
  return out;
}
