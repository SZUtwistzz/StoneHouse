import { z } from 'zod';
import type { EmbeddingConfig } from './platform/embeddings.js';

const boolish = z
  .union([z.boolean(), z.string()])
  .transform((v) => (typeof v === 'boolean' ? v : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase())));

/** `.env.example` ships empty placeholders; an empty value means "not set". */
const unset = <T extends z.ZodType>(schema: T) => z.preprocess((v) => (v === '' ? undefined : v), schema.optional());

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  DATABASE_PATH: z.string().default('./data/stone-house.db'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DEMO_CLOCK: z.string().optional(),
  DEV_AUTO_LOGIN: boolish.optional(),
  CREDENTIALS_KEY: z.string().optional(),
  JOB_POLL_MS: z.coerce.number().int().min(10).default(250),
  FETCH_ALLOW_FAKE_IP: boolish.optional(),
  AI_PROVIDER: z.enum(['none', 'anthropic', 'deepseek']).default('none'),
  AI_MODEL: z.string().default('claude-opus-5-5'),
  AI_EFFORT: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).default('low'),
  AI_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120_000).default(20_000),
  DEEPSEEK_API_KEY: z.string().optional(),
  DEEPSEEK_BASE_URL: z.string().default('https://api.deepseek.com'),
  EMBEDDING_PROVIDER: unset(z.enum(['none', 'openai-compatible', 'local'])),
  EMBEDDING_BASE_URL: unset(z.string().url()),
  EMBEDDING_API_KEY: unset(z.string()),
  EMBEDDING_MODEL: unset(z.string()),
  EMBEDDING_DIMENSIONS: unset(z.coerce.number().int().min(8).max(8192)),
  EMBEDDING_QUERY_PREFIX: unset(z.string()),
  EMBEDDING_TIMEOUT_MS: unset(z.coerce.number().int().min(500).max(120_000)),
  EMBEDDING_QUERY_TIMEOUT_MS: unset(z.coerce.number().int().min(100).max(30_000)),
  EMBEDDING_MIN_SIMILARITY: unset(z.coerce.number().min(-1).max(1)),
  SEARCH_RRF_K: unset(z.coerce.number().min(1).max(1000)),
  SEARCH_VECTOR_WEIGHT: unset(z.coerce.number().min(0).max(10)),
});

export interface AppConfig {
  env: 'development' | 'test' | 'production';
  host: string;
  port: number;
  databasePath: string;
  logLevel: string;
  /** Fixed business clock (epoch ms) for demo/QA; null = system time. */
  demoClockMs: number | null;
  devAutoLogin: boolean;
  devRoutesEnabled: boolean;
  credentialsKey: Buffer | null;
  cookieSecure: boolean;
  ownerTotp?: string;
  /** Enables the public hostname alongside the existing SSH-only workbench. */
  domainTotp?: string;
  jobPollMs: number;
  /** Dev only: allow 198.18.0.0/15 answers from a local proxy in fake-IP mode. */
  fetchAllowFakeIp: boolean;
  ai: {
    provider: 'none' | 'anthropic' | 'deepseek';
    model: string;
    effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
    timeoutMs: number;
    deepseekApiKey?: string;
    deepseekBaseUrl?: string;
  };
  /** Hybrid retrieval. Absent or provider 'none' = FTS5 only, exactly as before. */
  search?: {
    embedding: EmbeddingConfig;
    queryTimeoutMs: number;
    minSimilarity?: number;
    rrfK: number;
    vectorWeight: number;
  };
}

export class ConfigError extends Error {}

export const WORKBENCH_DOMAIN = 'stonehousedesk.cn';
export const WORKBENCH_HTTPS_ORIGIN = 'https://' + WORKBENCH_DOMAIN;

export function ownerTotpForHost(config: AppConfig, host: string | undefined): string | undefined {
  return host === WORKBENCH_DOMAIN ? config.domainTotp ?? config.ownerTotp : config.ownerTotp;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, overrides: Partial<AppConfig> = {}): AppConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((i) => i.path.join('.')).join(', ');
    throw new ConfigError(`Invalid environment variables: ${fields}`);
  }
  const e = parsed.data;
  const isProd = e.NODE_ENV === 'production';

  let demoClockMs: number | null = null;
  if (e.DEMO_CLOCK) {
    const ms = Date.parse(e.DEMO_CLOCK);
    if (Number.isNaN(ms)) throw new ConfigError('DEMO_CLOCK must be an ISO 8601 timestamp with offset');
    demoClockMs = ms;
  }

  let credentialsKey: Buffer | null = null;
  if (e.CREDENTIALS_KEY) {
    credentialsKey = Buffer.from(e.CREDENTIALS_KEY, 'base64');
    if (credentialsKey.length !== 32) throw new ConfigError('CREDENTIALS_KEY must be 32 bytes, base64-encoded');
  }

  const devAutoLogin = e.DEV_AUTO_LOGIN ?? !isProd;
  if (isProd && devAutoLogin) throw new ConfigError('DEV_AUTO_LOGIN cannot be enabled in production');
  if (isProd && !credentialsKey) throw new ConfigError('CREDENTIALS_KEY is required in production');
  if (isProd && e.FETCH_ALLOW_FAKE_IP) throw new ConfigError('FETCH_ALLOW_FAKE_IP cannot be enabled in production');

  return {
    env: e.NODE_ENV,
    host: e.HOST,
    port: e.PORT,
    databasePath: e.DATABASE_PATH,
    logLevel: e.LOG_LEVEL,
    demoClockMs,
    devAutoLogin,
    devRoutesEnabled: !isProd,
    credentialsKey,
    cookieSecure: isProd,
    jobPollMs: e.JOB_POLL_MS,
    fetchAllowFakeIp: e.FETCH_ALLOW_FAKE_IP ?? false,
    ai: {
      provider: e.AI_PROVIDER,
      model: e.AI_MODEL,
      effort: e.AI_EFFORT,
      timeoutMs: e.AI_TIMEOUT_MS,
      deepseekApiKey: e.DEEPSEEK_API_KEY,
      deepseekBaseUrl: e.DEEPSEEK_BASE_URL,
    },
    search: {
      embedding: {
        // A base URL + model is enough to opt in; nothing configured keeps pure FTS5.
        provider: e.EMBEDDING_PROVIDER ?? (e.EMBEDDING_BASE_URL && e.EMBEDDING_MODEL ? 'openai-compatible' : 'none'),
        baseUrl: e.EMBEDDING_BASE_URL,
        apiKey: e.EMBEDDING_API_KEY,
        model: e.EMBEDDING_MODEL,
        dimensions: e.EMBEDDING_DIMENSIONS,
        timeoutMs: e.EMBEDDING_TIMEOUT_MS ?? 8000,
        queryPrefix: e.EMBEDDING_QUERY_PREFIX,
      },
      queryTimeoutMs: e.EMBEDDING_QUERY_TIMEOUT_MS ?? 1500,
      minSimilarity: e.EMBEDDING_MIN_SIMILARITY,
      rrfK: e.SEARCH_RRF_K ?? 60,
      vectorWeight: e.SEARCH_VECTOR_WEIGHT ?? 1,
    },
    ...overrides,
  };
}
