import type { SavedSources } from './connectors/saved/types.js';
import type { FastifyBaseLogger } from 'fastify';
import type { ChangkeConfig } from './connectors/changke/browser.js';
import type { AppConfig } from './config.js';
import type { AdapterRegistry } from './connectors/types.js';
import type { FeishuClient, FeishuAppConfig } from './connectors/feishu/client.js';
import type { GoogleClient, MailGateway } from './connectors/mail/types.js';
import type { ActiveMailReads } from './modules/mail/active-reads.js';
import type { ContentFetcher } from './connectors/web/fetcher.js';
import type { CalendsMcpClient } from './connectors/calends/client.js';
import type { ModelClient } from './connectors/ai/model.js';
import type { SwitchableClock } from './platform/clock.js';
import type { SecretBox } from './platform/crypto.js';
import type { Db } from './platform/db/db.js';
import type { EventLog } from './platform/events.js';
import type { JobQueue } from './platform/jobs.js';
import type { SearchIndex } from './platform/search.js';
import type { HybridSearch } from './platform/hybrid-search.js';

/** Everything a module needs, passed explicitly (no globals) so tests can build isolated apps. */
export interface AppContext {
  config: AppConfig;
  savedSources: SavedSources;
  db: Db;
  /** A worker opens this attested volume through a separate SQLite read-only connection. */
  readonlyChatPath?: string | null;
  publicSearchFetch?: typeof fetch;
  clock: SwitchableClock;
  events: EventLog;
  search: SearchIndex;
  /** FTS5 + vector RRF; identical to `search` when no embedding provider is configured. */
  hybrid: HybridSearch;
  jobs: JobQueue;
  secrets: SecretBox;
  adapters: AdapterRegistry;
  feishu: FeishuClient;
  feishuConfig: () => FeishuAppConfig | null;
  feishuCallbackUrl: string;
  mail: MailGateway | null;
  assistantMailReader?: Pick<MailGateway, 'readBody'>;
  changke: ChangkeConfig | null;
  mailReads: ActiveMailReads;
  googleClient: () => GoogleClient | null;
  /** Reads public web pages for the native reader (SSRF-guarded in production). */
  fetcher: ContentFetcher;
  /** Read-only stateless MCP client for self-hosted Calends subscription ledgers. */
  calends: CalendsMcpClient;
  /** Replaceable model boundary; NullModelClient when AI is off. */
  ai: ModelClient;
  /** Optional custom fetch for DeepSeek API calls (used by tests). */
  deepseekFetch?: typeof fetch;
  piProvider?: import('./modules/personal-agent/pi-provider.js').PiProvider;
  log: FastifyBaseLogger;
}
