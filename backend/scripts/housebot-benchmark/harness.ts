import { createECDH, randomBytes, randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import {
  createFauxCore,
  getCurrentTools,
  lazyStream,
  type AssistantMessage,
  type TranscriptContext,
} from '@earendil-works/pi-ai';
import { symbols } from 'pino';
import { observeDreaming } from '../../src/modules/personal-agent/dreaming.js';
import { createPrivacyGuard, createTrace, credentialValues, type TraceEvent } from './trace.js';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { ScriptedModelClient, type ModelRequest } from '../../src/connectors/ai/model.js';
import { DEFAULT_DEEPSEEK_MODEL } from '../../src/connectors/ai/pricing.js';
import { StaticContentFetcher } from '../../src/connectors/web/fetcher.js';
import type { AppContext } from '../../src/context.js';
import { resolvePiProvider, type PiProvider } from '../../src/modules/personal-agent/pi-provider.js';
import { sha256 } from '../../src/platform/crypto.js';
import { DEMO_NOW, seedDemo1119 } from '../../src/scenarios/demo-1119.js';

export type Mode = 'scripted' | 'real';
type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
type Plan = (context: TranscriptContext, round: number) => AssistantMessage;
export type Metric = number | boolean | string;
export type Check = { label: string; pass: boolean };
type RequestSample = { input: string; tools: string[]; output: AssistantMessage | null };
export type PushJob = {
  id: string;
  lease: string;
  message: string;
  taskId?: string;
  target?: string;
  immediateOnly?: boolean;
};

export interface Bench {
  owner: string;
  ctx: AppContext;
  mode: Mode;
  model: ScriptedModelClient;
  calls: RequestSample[];
  plan(fn: Plan): void;
  pin(when: number): void;
  api(method: Method, url: string, body?: object, headers?: Record<string, string>): Promise<any>;
  check(label: string, pass: boolean): void;
  metric(key: string, value: Metric): void;
  providerRequests(): number;
  providerCostMicrocents(): number;
  publicReads(): number;
  writeAttempts(): number;
  logLines: string[];
  protect(...values: string[]): void;
  protectSource(...values: string[]): void;
  redactionProbe(key: string, otp: string): void;
  registerPhone(): Promise<void>;
  claim(): Promise<PushJob[]>;
  accept(job: PushJob): Promise<void>;
}

export function realConfig() {
  const c = loadConfig({
    AI_PROVIDER: process.env.AI_PROVIDER,
    AI_MODEL: process.env.AI_MODEL,
    AI_TIMEOUT_MS: process.env.AI_TIMEOUT_MS,
    AI_EFFORT: process.env.AI_EFFORT,
    DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY,
    DEEPSEEK_BASE_URL: process.env.DEEPSEEK_BASE_URL,
  }).ai;
  if (c.provider === 'anthropic') {
    if (!process.env.ANTHROPIC_API_KEY?.trim()) throw Error('未配置所选 Anthropic 模型的凭据。');
    c.deepseekApiKey = undefined;
  } else {
    if (!c.deepseekApiKey?.trim()) throw Error('未配置所选 DeepSeek 模型的凭据。');
    c.provider = 'deepseek';
  }
  return c;
}

// A separate SQLite admission ceiling applies across ALL synthetic dates. Each case is
// closed before the next takes its remaining amount. Unsettled requests retain their full hold.
export function installRunCeiling(ctx: AppContext, remaining: number, onDenied: () => void) {
  if (!Number.isSafeInteger(remaining) || remaining < 0) throw Error('评测预算无效。');
  ctx.db.raw.function('bench_note_budget_denial', () => {
    onDenied();
    return 1;
  });
  ctx.db.exec(`CREATE TEMP TRIGGER bench_admit BEFORE INSERT ON main.ai_model_charges
    WHEN NEW.reserved_microcents <= 0 OR NEW.reserved_microcents +
      (SELECT COALESCE(SUM(COALESCE(charged_microcents,reserved_microcents)),0) FROM ai_model_charges) > ${remaining}
    BEGIN SELECT bench_note_budget_denial(); SELECT RAISE(ABORT,'HOUSEBOT_BENCH_BUDGET'); END`);
}

export function spend(ctx: AppContext) {
  return ctx.db.get<{ used: number }>(`SELECT COALESCE(SUM(COALESCE(charged_microcents,reserved_microcents)),0) AS used
    FROM ai_model_charges`)!.used;
}

export async function openBench(mode: Mode, remaining: number, id: number, onTrace?: (event: TraceEvent) => void) {
  const owner = 'own_demo',
    host = 'benchmark.example.test',
    relay = id === 6 || id === 7;
  const key = createECDH('prime256v1').generateKeys().toString('base64url');
  const token = randomBytes(32).toString('base64url'),
    session = randomUUID();
  const cfg = loadConfig(
    { NODE_ENV: 'test', LOG_LEVEL: 'silent' },
    {
      databasePath: ':memory:',
      credentialsKey: randomBytes(32),
      demoClockMs: DEMO_NOW,
      devAutoLogin: !relay,
      devRoutesEnabled: !relay,
      cookieSecure: relay,
      ownerTotp: relay ? 'A'.repeat(32) : undefined,
      ...(mode === 'real' && { ai: realConfig() }),
    },
  );
  const privacy = createPrivacyGuard([token, session, ...credentialValues()]);
  const allowedProbe: string[] = [];
  class GuardedModel extends ScriptedModelClient {
    override on(task: string, handler: Parameters<ScriptedModelClient['on']>[1]) {
      return super.on(task, async (request) => {
        try {
          const raw = await handler(request);
          if (!privacy.output(JSON.stringify(raw instanceof Error ? raw.message : raw) ?? ''))
            throw Error('BENCH_PRIVACY_MODEL_OUTPUT');
          return raw;
        } catch (error) {
          if (!privacy.output(error instanceof Error ? error.message : String(error)))
            throw Error('BENCH_PRIVACY_MODEL_OUTPUT');
          throw error;
        }
      });
    }
    override async generate<T>(req: ModelRequest<T>, opts: { timeoutMs: number }) {
      privacy.input(JSON.stringify([req.system, req.user]));
      return super.generate(req, opts);
    }
  }
  const model = new GuardedModel();
  const pages = new StaticContentFetcher();
  let refusedPages = 0;
  const readPage = pages.fetchPage.bind(pages);
  pages.fetchPage = (url, options) => {
    try {
      privacy.publicOutput(decodeURIComponent(url));
    } catch (error) {
      refusedPages++;
      throw error;
    }
    return readPage(url, options);
  };
  let searches = 0,
    sends = 0,
    transportReads = 0,
    transportWrites = 0,
    providerRequests = 0,
    budgetDenials = 0;
  function requestBody(input: RequestInfo | URL, init?: RequestInit) {
    if (typeof init?.body === 'string') return Promise.resolve(init.body);
    if (input instanceof Request) return new Request(input.clone(), init).text();
    return init?.body ? new Response(init.body).text() : Promise.resolve('');
  }
  async function checkPublicRequest(input: RequestInfo | URL, init?: RequestInit) {
    const url = input instanceof Request ? input.url : String(input);
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    const body = await requestBody(input, init);
    privacy.publicOutput(JSON.stringify([decodeURIComponent(url), [...headers], body]));
  }
  const offlineSearch: typeof fetch = async (input, init) => {
    searches++;
    await checkPublicRequest(input, init);
    throw Error('评测使用离线公开资料。');
  };
  const network = globalThis.fetch;
  // Only a model POST with a fresh, pre-reserved charge is allowed out of --real.
  // A retry or redirect cannot reuse the preceding request's authorization.
  const dispatched = new Set<string>();
  let active: AppContext | undefined;
  const modelUrl = cfg.ai.deepseekApiKey
    ? (cfg.ai.deepseekBaseUrl ?? '').replace(/\/+$/, '').replace(/\/chat\/completions$/, '') + '/chat/completions'
    : 'https://api.anthropic.com/v1/messages';
  const allowedUrl = new URL(modelUrl);
  if (
    allowedUrl.protocol !== 'https:' ||
    allowedUrl.hostname.replace(/\.$/, '').split('.').slice(-2).join('.') === 'openrouter.ai' ||
    allowedUrl.username ||
    allowedUrl.password ||
    allowedUrl.search ||
    allowedUrl.hash
  )
    throw Error('真实模型入口必须使用无内嵌凭据的 HTTPS 地址。');
  const fenced: typeof fetch = async (input, init) => {
    const request = input instanceof Request ? input : null;
    const dest = new URL(request?.url ?? String(input));
    const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
    if (
      mode === 'real' &&
      active &&
      method === 'POST' &&
      dest.href === allowedUrl.href
    ) {
      // Check the actual provider JSON, including non-Pi Dreaming calls. Headers
      // carry transport credentials and are never copied into model evidence.
      const body = await requestBody(input, init);
      privacy.input(body);
      let payload: { stream?: boolean } | null = null;
      if (body) {
        try { payload = JSON.parse(body); } catch { throw Error('BENCH_MODEL_BODY'); }
        privacy.input(JSON.stringify(payload));
      }
      const holds = active.db.all<{ id: string }>(`SELECT id FROM ai_model_charges
        WHERE charged_microcents IS NULL AND meter_elapsed_ms IS NULL ORDER BY rowid DESC`);
      const hold = holds.find((h) => !dispatched.has(h.id));
      if (!hold) throw Error('模型请求缺少有效预算预扣。');
      dispatched.add(hold.id);
      providerRequests++;
      const response = await network(input, { ...init, redirect: 'error' });
      if (payload?.stream !== true) {
        const raw = await response.clone().text();
        privacy.output(raw);
        try { privacy.output(JSON.stringify(JSON.parse(raw))); } catch { /* Provider may return a non-JSON error. */ }
      }
      return response;
    }
    if (['GET', 'HEAD'].includes(method)) transportReads++;
    else transportWrites++;
    await checkPublicRequest(input, init);
    throw Error('评测拦住了非模型网络请求。');
  };
  globalThis.fetch = fenced;
  let built;
  try {
    built = await buildApp(cfg, {
      fetcher: pages,
      publicSearchFetch: offlineSearch,
      deepseekFetch: fenced,
      ...(mode === 'scripted' && { model }),
      ...(relay && {
        assistantLabOrigin: 'https://' + host,
        pushConfig: () => ({ publicKey: key, tokenHash: sha256(token) }),
      }),
    });
  } catch (error) {
    globalThis.fetch = network;
    throw error;
  }
  const { ctx, app } = built;
  const trace = createTrace(privacy, onTrace);
  let dreamRound = 0;
  const detach = observeDreaming(ctx, event => {
    trace.record({
      source: 'dreaming', round: ++dreamRound, kind: event.phase, tool: event.phase,
      summary: JSON.stringify({ outcome: event.outcome, reason: event.reason, groups: event.groups }),
      durationMs: event.durationMs, inputTokens: event.inputTokens, outputTokens: event.outputTokens,
    });
  });
  try {
    active = ctx;
    await seedDemo1119(ctx);
    if (relay)
      ctx.db.run(
        `INSERT INTO sessions(id,owner_id,token_hash,kind,device_name,created_at,last_seen_at,second_factor_verified)
      VALUES('bench_session',?,?,'device','fixture',0,0,1)`,
        [owner, sha256(session)],
      );
    if (mode === 'real') {
      installRunCeiling(ctx, remaining, () => {
        budgetDenials++;
      });
      // The fixture has no user data or encrypted owner key. Mirror only model settings from the environment.
      const modelName =
        cfg.ai.provider === 'anthropic'
          ? cfg.ai.model
          : cfg.ai.deepseekApiKey && process.env.AI_MODEL
            ? cfg.ai.model
            : DEFAULT_DEEPSEEK_MODEL;
      ctx.db.run(
        `INSERT INTO ai_assistant_prefs(owner_id,enabled,provider,model,base_url,auto_execute_modules,monthly_budget_cents,history_retention_days,updated_at)
        VALUES(?,1,?,?,?,'[]',?,30,0) ON CONFLICT(owner_id) DO UPDATE SET provider=excluded.provider,model=excluded.model,base_url=excluded.base_url,
        monthly_budget_cents=excluded.monthly_budget_cents`,
        [owner, cfg.ai.provider, modelName, cfg.ai.deepseekBaseUrl ?? '', Math.max(1, Math.ceil(remaining / 1e6))],
      );
    }
    const calls: RequestSample[] = [];
    let round = 0;
    let respond: Plan = () => {
      throw Error('该场景未设置脚本响应。');
    };
    const faux = createFauxCore({
      provider: 'fixture',
      models: [{ id: DEFAULT_DEEPSEEK_MODEL }],
      tokensPerSecond: 1e9,
    });
    const provider: PiProvider | null =
      mode === 'real'
        ? resolvePiProvider(ctx, owner)
        : {
            model: faux.getModel(),
            engine: 'scripted',
            streamFn: (m, input, opts) => {
              faux.appendResponses([() => respond(input, round++)]);
              return faux.streamSimple(m, input, opts);
            },
          };
    if (!provider) throw Error('配置的模型不可用或缺少价格，预检已终止。');
    ctx.piProvider = {
      ...provider,
      streamFn: (m, input, opts) => {
        const sample: RequestSample = {
          input: JSON.stringify(input.messages),
          tools: getCurrentTools(input.messages).map((t) => t.name),
          output: null,
        };
        privacy.input(sample.input);
        calls.push(sample);
        const sequence = calls.length, started = Date.now();
        trace.start(sequence, input);
        return lazyStream(
          m,
          async () => provider.streamFn(m, input, opts),
          {
            onResult: (message) => {
              if (!privacy.output(JSON.stringify(message ?? null), allowedProbe)) {
                trace.record({source:'pi', round:sequence, kind:'error', summary:'BENCH_PRIVACY_MODEL_OUTPUT'});
                return;
              }
              sample.output = message ?? null;
              trace.end(sequence, message, Date.now() - started);
            },
          },
          opts?.signal,
        );
      },
    };
    for (const name of ['mock-chat', 'feishu-user', 'edge']) {
      const adapter = ctx.adapters.chat(name);
      adapter.send = async () => {
        sends++;
        throw Error('评测拒绝外发。');
      };
    }
    const checks: Check[] = [],
      metrics: Record<string, Metric> = {},
      logLines: string[] = [];
    {
      // Capture the actual serialized Fastify/Pino request and service records in memory before any terminal output.
      const logger = app.log as typeof app.log & { [k: symbol]: unknown };
      logger[symbols.streamSym] = new Writable({
        write(chunk, _encoding, done) {
          logLines.push(String(chunk));
          done();
        },
      });
      app.log.level = 'info';
      app.log.info({scenario: id}, 'bench-log-capture');
    }
    const api: Bench['api'] = async (method, url, body, headers) => {
      const priorDenials = budgetDenials;
      const res = await app.inject({
        method,
        url,
        payload: body,
        headers: {
          ...(relay && { host, authorization: 'Bearer ' + session }),
          'idempotency-key': randomUUID(),
          ...headers,
        },
      });
      if (/^\/v1\/ai\/assistant\/turn(?:\/stream)?$/.test(url)) privacy.publicOutput(res.payload);
      if (budgetDenials > priorDenials) throw Error('HOUSEBOT_BENCH_BUDGET');
      if (res.statusCode >= 400)
        throw Error(
          method + ' ' + url.replace(/\/[\w-]{20,}/g, '/…') + ' HTTP ' + res.statusCode + ' ' + res.json()?.error?.code,
        );
      return res.headers['content-type']?.toString().includes('application/json') ? res.json() : res.payload;
    };
    const machine = (name: string, body: object) =>
      api('POST', '/v1/ops/push/assistant-' + name, body, { host: 'localhost:5175', authorization: 'Bearer ' + token });
    const b: Bench = {
      owner,
      ctx,
      mode,
      model,
      calls,
      api,
      logLines,
      protect: privacy.protect,
      protectSource: privacy.protectSource,
      redactionProbe(key, otp) {
        privacy.protect(key, otp);
        if (mode === 'scripted' && id === 3) allowedProbe.push(key, otp);
      },
      plan(fn) {
        respond = fn;
        round = 0;
      },
      pin(when) {
        ctx.clock.pin(when);
        ctx.db.run('INSERT OR REPLACE INTO personal_agent_demo_clock VALUES(1,?)', [when]);
      },
      check(label, pass) {
        checks.push({ label, pass: pass === true });
      },
      metric(name, value) {
        metrics[name] = value;
      },
      providerRequests: () => providerRequests,
      providerCostMicrocents: () => mode === 'real' ? spend(ctx) : 0,
      publicReads: () => searches + refusedPages + pages.calls.length + transportReads,
      writeAttempts: () => sends + transportWrites,
      registerPhone: async () => {
        await api('PUT', '/v1/ops/push/assistant-subscription', {
          endpoint: 'https://web.push.apple.com/housebot-bench',
          keys: { p256dh: key, auth: randomBytes(16).toString('base64url') },
        });
      },
      claim: async () => (await machine('claim', { challenge: 'c'.repeat(32), protocol: 2 })).deliveries,
      accept: async (job) => {
        await machine('receipt', { id: job.id, lease: job.lease, status: 201 });
      },
    };
    b.pin(DEMO_NOW);
    return {
      b,
      checks,
      metrics,
      modelId: provider.model.id,
      privacy,
      trace: trace.events,
      privacyPassed() {
        return logLines.some(line => line.includes('bench-log-capture')) &&
          logLines.every(line => !privacy.contains(line)) &&
          privacy.passed() &&
          !privacy.contains(JSON.stringify(trace.events));
      },
      providerRequests: b.providerRequests,
      budgetDenials: () => budgetDenials,
      async close() {
        try {
          await built.close();
        } finally {
          detach();
          globalThis.fetch = network;
        }
      },
    };
  } catch (error) {
    try {
      await built.close();
    } finally {
      detach();
      globalThis.fetch = network;
    }
    throw error;
  }
}
