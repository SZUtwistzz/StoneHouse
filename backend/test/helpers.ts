import { randomUUID } from 'node:crypto';
import { buildApp, type BuiltApp } from '../src/app.js';
import { StaticContentFetcher } from '../src/connectors/web/fetcher.js';
import type { ModelClient } from '../src/connectors/ai/model.js';
import { loadConfig, type AppConfig } from '../src/config.js';
import { seedDemo1119 } from '../src/scenarios/demo-1119.js';
import type { PiProvider } from '../src/modules/personal-agent/pi-provider.js';
import type { EmbeddingProvider } from '../src/platform/embeddings.js';

export interface TestApp extends BuiltApp {
  fetcher: StaticContentFetcher;
  get<T = any>(url: string, headers?: Record<string, string>): Promise<{ status: number; body: T; headers: Record<string, unknown> }>;
  send<T = any>(
    method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<{ status: number; body: T; headers: Record<string, unknown> }>;
}

export async function makeApp(
  overrides: Partial<AppConfig> = {},
  opts: {
    seed?: boolean;
    dbPath?: string;
    model?: ModelClient & { piProvider?: PiProvider };
    deepseekFetch?: typeof fetch;
    embeddingProvider?: EmbeddingProvider | null;
  } = {},
): Promise<TestApp> {
  const config = loadConfig(
    { NODE_ENV: 'test', LOG_LEVEL: 'silent' } as NodeJS.ProcessEnv,
    { databasePath: opts.dbPath ?? ':memory:', devAutoLogin: true, devRoutesEnabled: true, ...overrides },
  );
  const fetcher = new StaticContentFetcher();
  const built = await buildApp(config, { fetcher, model: opts.model, deepseekFetch: opts.deepseekFetch,
    piProvider: opts.model?.piProvider, embeddingProvider: opts.embeddingProvider });
  if (opts.seed !== false) await seedDemo1119(built.ctx);
  const parse = (payload: string) => {
    try {
      return JSON.parse(payload);
    } catch {
      return payload;
    }
  };
  return {
    ...built,
    fetcher,
    async get(url, headers = {}) {
      const r = await built.app.inject({ method: 'GET', url, headers });
      return { status: r.statusCode, body: parse(r.payload), headers: r.headers };
    },
    async send(method, url, body, headers = {}) {
      const r = await built.app.inject({
        method,
        url,
        payload: body === undefined ? undefined : (body as object),
        headers: { 'idempotency-key': `test-${randomUUID()}`, ...headers },
      });
      return { status: r.statusCode, body: parse(r.payload), headers: r.headers };
    },
  };
}

export const asgIdByTitle = async (t: TestApp, title: string): Promise<string> => {
  const r = await t.get('/v1/campus/assignments');
  const a = r.body.items.find((x: { title: string }) => x.title === title);
  if (!a) throw new Error(`assignment ${title} not found`);
  return a.id;
};
