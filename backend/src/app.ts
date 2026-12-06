import type { SavedSources } from './connectors/saved/types.js';
import { savedCollectionsMigration } from './modules/collections/saved-store.js';
import { registerSavedJobs, maintainSavedCollections } from './modules/collections/saved-sync.js';
import { registerSavedAccountRoutes, savedOAuthMigration } from './modules/collections/saved-accounts.js';
import cookie from '@fastify/cookie';
import swagger from '@fastify/swagger';
import Fastify, { LogController, type FastifyInstance } from 'fastify';
import { jsonSchemaTransform, jsonSchemaTransformObject, serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { WORKBENCH_DOMAIN, WORKBENCH_HTTPS_ORIGIN, type AppConfig } from './config.js';
import type { AppContext } from './context.js';
import { registerFeishuResources } from './modules/feishu/resources.js';
import { FeishuClient, type FeishuAppConfig } from './connectors/feishu/client.js';
import {
  createFeishuAdapter,
  feishuAccountMigration,
  feishuOauthCallbackMigration,
  registerFeishuAccounts,
  setupFeishuAccountStore,
} from './modules/feishu/accounts.js';
import { expireFeishuChat, registerFeishuSyncJobs, setupFeishuChatStore, startFeishuSync } from './modules/feishu/sync.js';
import { validInterval, type ChangkeConfig } from './connectors/changke/browser.js';
import { changkeMigration, maintainChangke, registerChangkeJobs, registerChangkeRoutes } from './modules/campus/changke.js';
import { MockChatAdapter } from './connectors/mock/chat.js';
import { MockLmsAdapter } from './connectors/mock/lms.js';
import { MockGithubAdapter } from './connectors/mock/github.js';
import { PublicGithubAdapter } from './connectors/github/public.js';
import { AdapterRegistry, type CodeHostAdapter } from './connectors/types.js';
import { HttpContentFetcher, type ContentFetcher } from './connectors/web/fetcher.js';
import { ClaudeModelClient, DeepSeekModelClient, NullModelClient, type ModelClient } from './connectors/ai/model.js';
import { DEFAULT_DEEPSEEK_MODEL } from './connectors/ai/pricing.js';
import { SwitchableClock, FixedClock, SystemClock } from './platform/clock.js';
import { SecretBox } from './platform/crypto.js';
import { GOOGLE_CALLBACK, GOOGLE_CALLBACK_PATH, MAIL_COOKIE, MAIL_ORIGIN, PUBLIC_WORKBENCH, type GoogleClient, type MailGateway } from './connectors/mail/types.js';
import { mailAuthorizationMigration } from './platform/db/migrations/mail-authorization.js';
import { AppError } from './platform/errors.js';
import { ChatStorageUnavailableError, Db, migrate } from './platform/db/db.js';
import { migrations } from './platform/db/migrations/index.js';
import { EventLog } from './platform/events.js';
import { cloudChatDatabase } from './platform/feishu-cloud.js';
import { genRequestId, installAuth, installErrorHandling, installIdempotency, purgeExpiredIdempotencyKeys } from './platform/http.js';
import { JobQueue } from './platform/jobs.js';
import { SearchIndex } from './platform/search.js';
import { createEmbeddingProvider, type EmbeddingProvider } from './platform/embeddings.js';
import { VectorIndex } from './platform/vector-index.js';
import { HybridSearch } from './platform/hybrid-search.js';
import { registerAuthRoutes } from './modules/auth/routes.js';
import { registerCampusRoutes } from './modules/campus/routes.js';
import { calendarMigration } from './modules/calendar/service.js';
import { registerCalendarRoutes } from './modules/calendar/routes.js';
import { registerConnectionJobs, registerConnectionRoutes, registerSyncer } from './modules/connections/routes.js';
import { registerDevChatRoutes, registerDevRoutes, registerScenarioReset } from './modules/dev/routes.js';
import { registerSearchRoutes } from './modules/search/routes.js';
import { registerSystemRoutes } from './modules/system/routes.js';
import { registerTodayRoutes } from './modules/today/routes.js';
import { registerMessagingRoutes } from './modules/messaging/routes.js';
import { registerMessagingJobs } from './modules/messaging/service.js';
import { installMaterialsIngress, materialsMigration, materialsPrivacyMigration, materialsMetadataMigration, registerMaterialsRoutes } from './modules/personal-agent/materials.js';
import { housebotConsent } from './platform/db/migrations/housebot-consent.js';
import { housebotDreamingMigration } from './platform/db/migrations/housebot-dreaming.js';
import { housebotMemoryV2Migration } from './platform/db/migrations/housebot-memory-v2.js';
import { housebotWatchdogMigration } from './platform/db/migrations/housebot-watchdog.js';
import { housebotQuietMigration } from './platform/db/migrations/housebot-quiet.js';
import { housebotDayMigration } from './platform/db/migrations/housebot-day.js';
import { housebotAsyncMigration } from './platform/db/migrations/housebot-async.js';
import { housebotReadGrantsMigration } from './platform/db/migrations/housebot-read-grants.js';
import { housebotDeliveryMigration } from './platform/db/migrations/housebot-delivery.js';
import { housebotSkillsMigration } from './platform/db/migrations/housebot-skills.js';
import { housebotDeliverablesMigration } from './platform/db/migrations/housebot-deliverables.js';
import { housebotRuntimeMigration } from './platform/db/migrations/housebot-runtime.js';
import { taskReminderMigration } from './platform/db/migrations/task-reminders.js';
import { cleanSourceDerivatives } from './modules/ai/source-cleanup.js';
import { assistantConversationMigration, assistantChatMigration, assistantSingleStreamMigration } from './modules/ai/conversations.js';
import { assistantClarificationMigration, housebotMigration, personalAgentMigration } from './modules/personal-agent/schema.js';
import { registerAssistantDay } from './modules/personal-agent/day-routes.js';
import { registerPersonalAgentRoutes } from './modules/personal-agent/routes.js';
import { registerTaskRoutes } from './modules/tasks/routes.js';
import { taskModelAccess, taskModelPrivacyMigration } from './modules/tasks/model-privacy.js';
import { registerInboxRoutes } from './modules/inbox/routes.js';
import { registerMailRoutes } from './modules/mail/routes.js';
import { registerMailAccountRoutes } from './modules/mail/accounts.js';
import { ActiveMailReads } from './modules/mail/active-reads.js';
import { maintainMail, syncMailConnection } from './modules/mail/sync.js';
import { registerCollectionRoutes } from './modules/collections/routes.js';
import { registerCollectionOverviewRoute } from './modules/collections/overview.js';
import { registerCollectionJobs } from './modules/collections/service.js';
import { collectionEnrichmentMigration, registerCollectionEnrichmentJobs, sweepUnseenCollectionItems } from './modules/collections/enrichment.js';
import { maintainGithub, registerPortfolioRoutes } from './modules/portfolio/routes.js';
import { registerSettingsRoutes } from './modules/settings/routes.js';
import { registerLifeRoutes } from './modules/life/routes.js';
import { registerFootprintRoutes } from './modules/footprints/routes.js';
import { registerAmapRoutes } from './modules/footprints/amap.js';
import { registerGeocodeJobs } from './modules/footprints/geocode.js';
import { footprintsMigration, footprintsV3Migration } from './modules/footprints/schema.js';
import { maintainFootprints } from './modules/footprints/retention.js';
import { bookingMailMigration, queueBookingMail, registerBookingJobs } from './modules/footprints/bookings.js';
import { refreshStaleOwners } from './modules/footprints/locations.js';
import { registerLedgerRoutes } from './modules/ledger/routes.js';
import { registerSubscriptionRoutes } from './modules/ledger/subscriptions.js';
import { maintainCalends, syncCalendsConnection } from './modules/ledger/calends.js';
import { CalendsMcpClient } from './connectors/calends/client.js';
import { registerHomelabRoutes } from './modules/homelab/routes.js';
import { proxyMigration, proxyQualityMigration, registerProxyRoutes, sweepProxy } from './modules/homelab/proxy.js';
import { sweepHomelab } from './modules/homelab/service.js';
import { registerIngestRoutes } from './modules/ingest/routes.js';
import { registerAiRoutes } from './modules/ai/routes.js';
import { EdgeChatAdapter } from './connectors/edge/adapter.js';
import { registerBridgeRoutes } from './modules/bridge/routes.js';
import { sweepEdges } from './modules/bridge/service.js';
import { setupQqUnreadStore } from './modules/messaging/qq-unread.js';
import { edgeMigration, setupEdgeChatStore } from './modules/bridge/store.js';

import { modelBudgetMigration } from './modules/ai/model-budget.js';
import { registerPushRoutes, pushMigration, assistantPushMigration, type PushConfig } from './modules/ops/push.js';

export interface BuiltApp {
  app: FastifyInstance;
  ctx: AppContext;
  /** Starts background workers (job queue, maintenance). Tests usually drive jobs manually. */
  startWorkers(): void;
  close(): Promise<void>;
}

/** Paths whose values must never reach logs. Message/email bodies are logged by length only. */
const REDACT = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  '*.password',
  '*.otp',
  '*.token',
  '*.apiKey',
  '*.api_key',
  '*.credentials',
  '*.content',
  '*.text',
  '*.body',
];

export interface AppDeps {
  /** Secondary process: never switch the main database journal or start source maintenance. */
  assistantWorker?: boolean;
  publicSearchFetch?: typeof fetch;
  /** Private HTTPS origin for a temporary synthetic iPhone acceptance fixture. */
  assistantLabOrigin?: string;
  pushConfig?: () => PushConfig | null;
  allowScenarioReset?: boolean;
  changke?: ChangkeConfig;
  /** The cloud entry point supplies this only after checking the independent encrypted mount. */
  chatDatabasePath?: string;
  feishuFetch?: typeof fetch;
  feishuConfig?: () => FeishuAppConfig | null;
  savedSources?: SavedSources;
  githubFetch?: typeof fetch;
  github?: CodeHostAdapter;
  calendsFetch?: typeof fetch;
  calendsAllowedOrigins?: string[];
  fetcher?: ContentFetcher;
  model?: ModelClient;
  deepseekFetch?: typeof fetch;
  /** Overrides the configured embedding provider (null = FTS5 only). */
  embeddingProvider?: EmbeddingProvider | null;
  embeddingFetch?: typeof fetch;
  piProvider?: AppContext['piProvider'];
  mail?: MailGateway;
  assistantMailReader?: Pick<MailGateway, 'readBody'>;
  googleClient?: () => GoogleClient | null;
}

export async function buildApp(config: AppConfig, deps: AppDeps = {}): Promise<BuiltApp> {
  const personalMail = !!deps.mail;
  let labHost: string | undefined;
  if (deps.assistantLabOrigin !== undefined) {
    const url = new URL(deps.assistantLabOrigin);
    if (url.protocol !== 'https:' || url.origin !== deps.assistantLabOrigin || url.hostname === WORKBENCH_DOMAIN ||
        config.env !== 'test' || !config.cookieSecure || !/^[A-Z2-7]{32}$/.test(config.ownerTotp ?? '') ||
        config.devAutoLogin || config.devRoutesEnabled || !config.credentialsKey || config.domainTotp ||
        personalMail || deps.chatDatabasePath || PUBLIC_WORKBENCH) {
      throw new Error('真机验收需要独立 HTTPS 入口、合成数据、密码和手机验证器。');
    }
    labHost = url.host;
  }
  if (Object.keys(deps.savedSources ?? {}).length && config.env !== 'test' && (
    !personalMail || config.env !== 'production' || !config.credentialsKey || config.devAutoLogin ||
    config.devRoutesEnabled || config.demoClockMs !== null || PUBLIC_WORKBENCH
  )) throw new Error('收藏账号需要私有工作台和加密凭据存储');
  if (deps.changke && (PUBLIC_WORKBENCH || !validInterval(deps.changke.intervalMinutes) || !config.credentialsKey ||
    config.devAutoLogin || config.devRoutesEnabled || config.demoClockMs !== null ||
    (config.env !== 'test' && (!personalMail || config.env !== 'production')))) {
    throw new Error('真实畅课需要私有云端工作台、真实登录、系统时间、凭据密钥及至少 180 分钟同步间隔');
  }
  const feishuCallbackUrl = MAIL_ORIGIN + '/v1/chat/oauth/feishu/callback';
  if (deps.chatDatabasePath && config.env !== 'test' && (!personalMail || config.devAutoLogin || config.devRoutesEnabled || config.demoClockMs !== null || !config.credentialsKey)) {
    throw new Error('飞书真实账号需要安全工作台、系统时间和凭据密钥');
  }
  if (PUBLIC_WORKBENCH && (!personalMail || !config.ownerTotp || !config.cookieSecure || config.env !== 'production')) {
    throw new Error('公网工作台需要生产环境、邮箱工作台及已设置的手机验证器。');
  }
  if (config.domainTotp && (!personalMail || config.env !== 'production' || MAIL_ORIGIN !== 'http://localhost:5175' || !/^[A-Z2-7]{32}$/.test(config.domainTotp))) {
    throw new Error('独立域名入口需要新加坡私有工作台和已绑定的手机验证器。');
  }
  if (personalMail && (config.devAutoLogin || config.devRoutesEnabled || config.demoClockMs !== null || !config.credentialsKey)) {
    throw new Error('真实邮箱需要独立工作台、真实登录、系统时间及凭据密钥');
  }
  const app = Fastify({
    logger: { level: config.logLevel, redact: { paths: REDACT, censor: '[redacted]' } },
    // OAuth callback URLs carry ephemeral authorization codes. Keep URLs out of the private access log.
    logController: new LogController({ disableRequestLogging: personalMail }),
    genReqId: genRequestId,
    requestIdHeader: false,
    bodyLimit: 2 * 1024 * 1024,
    trustProxy: config.env === 'production', // behind the TLS reverse proxy on the VPS
  });
  if (labHost) {
    app.addHook('onRequest', async (req, reply) => {
      reply.header('referrer-policy', 'no-referrer').header('x-content-type-options', 'nosniff');
      const path = req.url.split('?')[0];
      const internal = req.headers.host === 'localhost:5175' && req.method === 'POST' &&
        ['/v1/ops/push/assistant-claim', '/v1/ops/push/assistant-receipt'].includes(path!);
      if (internal) return;
      const site = req.headers['sec-fetch-site'];
      if (req.headers.host !== labHost ||
          (req.headers.origin && req.headers.origin !== deps.assistantLabOrigin) ||
          (site && site !== 'same-origin' && site !== 'none') ||
          (req.routeOptions.config?.public && !['/v1/auth/login', '/v1/health'].includes(path!))) {
        throw new AppError(404, 'ROUTE_NOT_FOUND', '找不到该入口。');
      }
    });
  }
  installMaterialsIngress(app, config);
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  if (personalMail) {
    app.addHook('onRequest', async (req, reply) => {
      reply.header('referrer-policy', 'no-referrer').header('x-content-type-options', 'nosniff')
        .header('x-frame-options', 'DENY').header('cache-control', 'private, no-store');
      const isApi = req.url.startsWith('/v1/');
      const path = req.url.split('?')[0]!;
      const savedPath = '/v1/collections/saved-accounts';
      const savedCallback = req.method === 'GET' && (path === savedPath + '/youtube/callback' || path === savedPath + '/x/callback');
      if ((req.headers.host === WORKBENCH_DOMAIN || PUBLIC_WORKBENCH) && (path === savedPath || path.startsWith(savedPath + '/'))) {
        throw new AppError(404, 'ROUTE_NOT_FOUND', '此操作使用私有工作台入口。');
      }
      // X registers an IP-literal loopback callback. Restore the original private
      // session host before validating state. Never forward to a request-supplied host.
      if (savedCallback && path === savedPath + '/x/callback' && MAIL_ORIGIN === 'http://localhost:5175' && req.headers.host === '127.0.0.1:5175') {
        return reply.code(303).redirect(MAIL_ORIGIN + req.url);
      }
      const callback = savedCallback || (req.method === 'GET' && [GOOGLE_CALLBACK, feishuCallbackUrl].some(url => path === new URL(url).pathname));
      const site = req.headers['sec-fetch-site'];
      const domainRequest = !!config.domainTotp && req.headers.host === WORKBENCH_DOMAIN;
      const expectedOrigin = domainRequest ? WORKBENCH_HTTPS_ORIGIN : MAIL_ORIGIN;
      // Machine-to-machine endpoints and other provider callbacks keep their existing private ingress.
      // Gmail and Feishu OAuth callbacks are allowed on the domain ingress and enforce a 2FA-verified browser session + one-time state.
      const domainAllowedPublic = req.routeOptions.url === '/v1/auth/login'
        || req.routeOptions.url === '/v1/health'
        || req.routeOptions.url === GOOGLE_CALLBACK_PATH
        || req.routeOptions.url === '/v1/chat/oauth/feishu/callback';
      if (domainRequest && req.routeOptions.config?.public && !domainAllowedPublic) {
        throw new AppError(404, 'ROUTE_NOT_FOUND', '此操作使用私有工作台入口。');
      }
      if (req.headers.host !== new URL(expectedOrigin).host || (isApi && !callback && (
        (req.headers.origin && req.headers.origin !== expectedOrigin) || (site && site !== 'same-origin' && site !== 'none')
      ))) throw new AppError(403, 'MAIL_ORIGIN_FORBIDDEN', '请从本机工作台打开此操作');
    });
  }

  const cloud = process.env.STONE_HOUSE_CLOUD === '1';
  // A worker verifies the read-only bind for SQLite recovery, before opening its independent read handle.
  const chatJournalsVisible = deps.chatDatabasePath || (cloud && deps.assistantWorker &&
    cloudChatDatabase(process.env.STONE_HOUSE_CHAT_ATTESTATION, undefined, 'read-only'));
  const db = new Db(config.databasePath, {
    preserveJournal: !!deps.assistantWorker || !!deps.chatDatabasePath || cloud,
    unseenChatRecovery: cloud && !chatJournalsVisible ? {} : undefined,
  });
  migrate(db, [...migrations, mailAuthorizationMigration, feishuAccountMigration, {
    id: 'owner_second_factor',
    sql: 'ALTER TABLE owners ADD COLUMN totp_last_step INTEGER NOT NULL DEFAULT -1; ALTER TABLE sessions ADD COLUMN second_factor_verified INTEGER NOT NULL DEFAULT 0;',
  }, edgeMigration, changkeMigration, pushMigration, savedCollectionsMigration, savedOAuthMigration, collectionEnrichmentMigration, proxyMigration, calendarMigration, proxyQualityMigration, feishuOauthCallbackMigration, footprintsMigration, bookingMailMigration, footprintsV3Migration, modelBudgetMigration, personalAgentMigration, assistantClarificationMigration, taskModelPrivacyMigration, materialsMigration, materialsPrivacyMigration, materialsMetadataMigration, assistantPushMigration, housebotMigration, assistantConversationMigration, housebotRuntimeMigration, housebotReadGrantsMigration, housebotDeliveryMigration, housebotConsent, housebotAsyncMigration, housebotDayMigration, housebotDreamingMigration, housebotWatchdogMigration, housebotQuietMigration, assistantChatMigration, housebotDeliverablesMigration, housebotSkillsMigration, assistantSingleStreamMigration, housebotMemoryV2Migration, taskReminderMigration]);

  if (deps.chatDatabasePath && !deps.assistantWorker) {
    try {
      db.attachChatStorage(deps.chatDatabasePath);
    } catch (err) {
      if (!(err instanceof ChatStorageUnavailableError) || config.env !== 'production') throw err;
      app.log.warn({ code: err.code }, '独立聊天卷未启用，其他工作台功能可继续使用');
    }
  }
  if (db.chatStorageReady) {
    setupFeishuChatStore(db);
    setupFeishuAccountStore(db);
    setupEdgeChatStore(db);
  } else if (!deps.assistantWorker) {
    setupQqUnreadStore(db);
  }
  const adapters = new AdapterRegistry();
  adapters.register('mock-lms', new MockLmsAdapter(db));
  adapters.register('mock-chat', new MockChatAdapter(db));
  adapters.register('mock-github', new MockGithubAdapter());
  adapters.register('github-public', deps.github ?? new PublicGithubAdapter({ fetch: deps.githubFetch }));
  const useRealGithub = personalMail || !config.devRoutesEnabled || !!deps.github || !!deps.githubFetch;
  adapters.preferred.set('github', useRealGithub ? 'github-public' : 'mock-github');

  const search = new SearchIndex(db);
  const embedder = deps.embeddingProvider !== undefined
    ? deps.embeddingProvider
    : createEmbeddingProvider(config.search?.embedding, deps.embeddingFetch);
  const vectors = embedder ? new VectorIndex(db, embedder, { log: app.log.child({ component: 'search-vectors' }) }) : null;
  if (vectors) search.observe(vectors);
  const hybrid = new HybridSearch(search, vectors, {
    rrfK: config.search?.rrfK,
    vectorWeight: config.search?.vectorWeight,
    minSimilarity: config.search?.minSimilarity,
    queryTimeoutMs: config.search?.queryTimeoutMs,
    log: app.log,
  });
  const ctx: AppContext = {
    config,
    db,
    get readonlyChatPath() {
      if (!deps.assistantWorker) return undefined;
      return deps.chatDatabasePath || (cloud && cloudChatDatabase(process.env.STONE_HOUSE_CHAT_ATTESTATION, undefined, 'read-only')) || null;
    },
    publicSearchFetch: deps.publicSearchFetch,
    clock: new SwitchableClock(config.demoClockMs !== null ? new FixedClock(config.demoClockMs) : new SystemClock()),
    events: new EventLog(db),
    search,
    hybrid,
    jobs: new JobQueue(db, app.log.child({ component: 'jobs' }), config.jobPollMs),
    secrets: new SecretBox(config.credentialsKey),
    savedSources: deps.savedSources ?? {},
    adapters,
    feishu: new FeishuClient(deps.feishuFetch),
    feishuConfig: deps.feishuConfig ?? (() => null),
    feishuCallbackUrl,
    mail: deps.mail ?? null,
    assistantMailReader: deps.assistantMailReader,
    changke: deps.changke ?? null,
    mailReads: new ActiveMailReads(),
    googleClient: deps.googleClient ?? (() => null),
    fetcher: deps.fetcher ?? new HttpContentFetcher({ allowFakeIp: config.fetchAllowFakeIp }),
    calends: new CalendsMcpClient({ fetchImpl: deps.calendsFetch, allowedOrigins: deps.calendsAllowedOrigins }),
    ai:
      deps.model ??
      (config.ai.provider === 'anthropic'
        ? new ClaudeModelClient({ model: config.ai.model, effort: config.ai.effort })
        : config.ai.provider === 'deepseek' && config.ai.deepseekApiKey
          ? new DeepSeekModelClient({
              apiKey: config.ai.deepseekApiKey,
              model: config.ai.model === 'claude-opus-5-5' ? DEFAULT_DEEPSEEK_MODEL : config.ai.model,
              baseUrl: config.ai.deepseekBaseUrl,
              fetch: deps.deepseekFetch,
            })
          : new NullModelClient()),
    ...(deps.deepseekFetch ? { deepseekFetch: deps.deepseekFetch } : {}),
    ...(deps.piProvider ? { piProvider: deps.piProvider } : {}),
    log: app.log,
  };

  // Tasks drawn from private mail or chat never leave the process for an external embedder.
  vectors?.setPrivacyGate((ownerId, type, id) => type !== 'task' || taskModelAccess(ctx, ownerId, id) === 'public');
  adapters.register('feishu-user', createFeishuAdapter(ctx));
  adapters.register('edge', new EdgeChatAdapter(ctx));

  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('x-request-id', req.id);
    return payload;
  });

  await app.register(cookie);
  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: {
        title: 'Stone House API',
        version: '0.1.0',
        description:
          'Stone House 个人工作台后端。时间均为北京时间（+08:00）；写操作需要 Idempotency-Key；可编辑资源用 If-Match 版本号；错误统一为 {error:{code,message,retryable,nextAction,requestId}}。',
      },
      components: {
        securitySchemes: {
          bearer: { type: 'http', scheme: 'bearer', description: 'Device token from POST /v1/auth/login mode=token' },
          cookie: { type: 'apiKey', in: 'cookie', name: 'sh_session' },
        },
      },
      security: [{ bearer: [] }, { cookie: [] }],
    },
    transform: jsonSchemaTransform,
    transformObject(document) {
      if ('swaggerObject' in document) return document.swaggerObject;
      // fastify-swagger always marks a declared body required. Existing read receipts omit it.
      const receipt = document.openapiObject.paths?.['/v1/conversations/{id}/read']?.post?.requestBody;
      if (receipt && !('$ref' in receipt)) receipt.required = false;
      return jsonSchemaTransformObject(document);
    },
  });

  const stopSourceCleanup = ctx.events.onCommitted(event => cleanSourceDerivatives(ctx,event));
  app.addHook('onClose', async () => { stopSourceCleanup(); });
  installErrorHandling(app);
  const cookieName = personalMail ? MAIL_COOKIE : undefined;
  installAuth(app, db, config, cookieName);
  app.addHook('preHandler', async req => {
    if (db.chatStorageReady && req.url.startsWith('/v1/')) expireFeishuChat(ctx);
  });
  installIdempotency(app, db);

  registerSystemRoutes(app, ctx);
  registerPushRoutes(app, ctx, deps.pushConfig ?? (() => null), labHost);
  registerAuthRoutes(app, ctx, cookieName);
  registerSyncer('email', syncMailConnection);
  registerSyncer('life', (c, ownerId, connectionId, trigger) => syncCalendsConnection(c, ownerId, connectionId, trigger));
  registerConnectionRoutes(app, ctx);
  registerConnectionJobs(ctx);
  registerBookingJobs(ctx);
  registerGeocodeJobs(ctx);
  registerCampusRoutes(app, ctx);
  registerChangkeRoutes(app, ctx);
  registerCalendarRoutes(app, ctx);
  registerChangkeJobs(ctx);
  registerTodayRoutes(app, ctx);
  registerSearchRoutes(app, ctx);
  registerFeishuAccounts(app, ctx);
  registerFeishuResources(app, ctx);
  registerFeishuSyncJobs(ctx);
  registerMessagingRoutes(app, ctx);
  registerMessagingJobs(ctx);
  registerTaskRoutes(app, ctx);
  registerPersonalAgentRoutes(app, ctx);
  registerAssistantDay(app, ctx);
  registerMaterialsRoutes(app, ctx);
  registerInboxRoutes(app, ctx);
  registerMailRoutes(app, ctx);
  registerMailAccountRoutes(app, ctx);
  registerCollectionRoutes(app, ctx);
  registerCollectionOverviewRoute(app, ctx);
  registerSavedAccountRoutes(app, ctx);
  registerSavedJobs(ctx);
  registerCollectionJobs(ctx);
  registerCollectionEnrichmentJobs(ctx);
  registerPortfolioRoutes(app, ctx);
  registerSettingsRoutes(app, ctx);
  registerLifeRoutes(app, ctx);
  registerFootprintRoutes(app, ctx);
  registerAmapRoutes(app, ctx);
  registerLedgerRoutes(app, ctx);
  registerSubscriptionRoutes(app, ctx);
  registerHomelabRoutes(app, ctx);
  registerProxyRoutes(app, ctx);
  registerIngestRoutes(app, ctx);
  registerAiRoutes(app, ctx);
  registerBridgeRoutes(app, ctx);
  if (config.devRoutesEnabled) {
    if (deps.allowScenarioReset !== false) registerScenarioReset(app, ctx);
    registerDevRoutes(app, ctx);
    registerDevChatRoutes(app, ctx);
  }

  let maintenance: NodeJS.Timeout | null = null;
  let stopChat: (() => void) | undefined;
  let minutely: NodeJS.Timeout | null = null;
  return {
    app,
    ctx,
    startWorkers() {
      if (maintenance) return;
      if (personalMail) maintainMail(ctx);
      maintainChangke(ctx);
      maintainGithub(ctx);
      maintainSavedCollections(ctx);
      stopChat = startFeishuSync(ctx);
      ctx.jobs.start();
      vectors?.start();
      maintenance = setInterval(() => purgeExpiredIdempotencyKeys(db), 60 * 60_000);
      maintenance.unref();
      minutely = setInterval(() => {
        try { maintainGithub(ctx); } catch { app.log.error('GitHub maintenance failed'); }
        try { maintainChangke(ctx); } catch { app.log.error('campus maintenance failed'); }
        try { maintainSavedCollections(ctx); } catch { app.log.error('saved collection maintenance failed'); }
        try { sweepUnseenCollectionItems(ctx); } catch { app.log.error('collection enrichment sweep failed'); }
        if (personalMail) {
          try { maintainMail(ctx); } catch { app.log.error('mail maintenance failed'); }
        }
        try {
          sweepEdges(ctx);
        } catch (err) {
          app.log.error({ err }, 'edge sweep failed');
        }
        try {
          sweepHomelab(ctx);
        } catch (err) {
          app.log.error({ err }, 'homelab sweep failed');
        }
        try {
          sweepProxy(ctx);
        } catch (err) {
          app.log.error({ err }, 'proxy sweep failed');
        }
        try {
          maintainFootprints(ctx);
          refreshStaleOwners(ctx);
          if (personalMail) queueBookingMail(ctx);
        } catch (err) {
          app.log.error({ err }, 'footprints maintenance failed');
        }
        try {
          maintainCalends(ctx);
        } catch (err) {
          app.log.error({ err }, 'calends maintenance failed');
        }
      }, 60_000);
      minutely.unref();
    },
    async close() {
      if (maintenance) clearInterval(maintenance);
      if (minutely) clearInterval(minutely);
      stopChat?.();
      ctx.mailReads.close();
      await vectors?.stop();
      await ctx.jobs.stop();
      await app.close();
      db.close();
    },
  };
}
