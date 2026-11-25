# Stone House · backend

Single-owner, multi-device API for Stone House. The V1 desktop and iPhone interfaces use the same Fastify 5 routes, Zod schemas and SQLite records. Account grants and upstream verification are tracked per source in the [project context](../docs/project-context.md).

## Run locally

For the normal browser workflow, run `npm --prefix frontend run dev` from the project root and open the printed address (normally port 5173). Vite mounts Fastify at `/v1` with cookie login, SSE, background jobs and a persistent simulation database at `backend/data/integration/workbench.db`. The business clock starts at 13:40 Beijing time on 2026-11-19. Public article extraction uses an offline fixture in this mode. Restart Vite after editing backend code. [Workbench bootstrap](scripts/local-workbench.ts) · [Vite integration](scripts/vite-workbench.mjs)

The commands below run in `backend/`. The Docker builds use Node 24. The standalone API on port 8787 has its own database and reads `.env.local`.

```bash
npm ci
npm run dev            # http://127.0.0.1:8787  (copy .env.example → .env.local first if you want DEMO_CLOCK)
npm test               # integration tests on real SQLite (34 files, 469 tests as of 2026-11-24)
npm run typecheck
npm run build && npm start  # compiles the standalone server and production CLI
npm run contracts      # regenerate OpenAPI (147 paths / 175 ops), TypeScript and synthetic samples
npm run owner:create   # production: create the owner / reset password
npm run ai:eval        # AI regression cases (scripted); `-- --yes` runs the real model and costs money
npm run test:frontend  # build-verified frontend integration check against live Fastify + SQLite
npm run mail:setup     # Mac personal mail workbench password/keychain setup
npm run mail:start     # build frontend & start Mac personal mail workbench on http://127.0.0.1:5174
npm run auth:enroll:web  # local web UI to enroll TOTP authenticator for domain access
```

To check a contract change without writing over the checked-in fixtures, run `CONTRACTS_OUT_DIR="$(mktemp -d)" npm run contracts`. The generator uses in-memory databases and substitute providers. [API contract and page mapping](../contracts/README.md) · [Export script](scripts/export-contracts.ts)

## Layout

```
src/
  app.ts / server.ts      assembly, host/origin guards, graceful shutdown
  config.ts               env validation (refuses unsafe production config)
  platform/               db (tx, afterCommit, migrations, chat-volume) · http (auth, idempotency, errors)
                          jobs (durable queue w/ leases) · events (SSE log) · search (FTS5 trigram)
                          crypto (scrypt, AES-GCM secret box) · time (Beijing time) · clock
  connectors/             mock 畅课 / chat / GitHub · github/public (real GitHub API) · calends (stateless MCP)
                          changke (private socket) · Gmail / IMAP · Feishu user OAuth · QQ / WeChat edge adapter
                          public web fetcher (SSRF-guarded) · AI model clients (none, scripted, Claude, DeepSeek + pricing)
  modules/                campus · today · search · messaging · tasks · inbox · mail · connections · auth · settings
                          feishu · bridge · collections · portfolio · life · ledger (+ subscriptions, calends, 0-cent CSV/XLSX/ZIP import)
                          homelab · ingest · ops (Web Push) · ai (suggestions + L0–L3 assistant & tools) · system · dev
  scenarios/              isolated demo「2026-11-19 13:40」(runs the real sync engine)
test/                     vitest (34 files, 469 tests)
```

## Invariants worth protecting

- Source facts (deadline, platform status) and personal state (已处理, reminders) live in separate tables; sync never writes personal state.
- One `clientMessageId` ⇒ one message row; a send with an unknown outcome is never re-sent before a lookup proves it was not delivered.
- Task de-duplication is on the server-resolved original (`source_key`), never on client-supplied keys.
- Owner actions use the authenticated session. Device uploads use a scoped `shi_` token. A domestic edge authenticates with its own `she_` token. Replaying a token issuance returns its ID and omits the usable secret. [Session and idempotency handling](src/platform/http.ts) · [Ingest routes](src/modules/ingest/routes.ts) · [Bridge routes](src/modules/bridge/routes.ts)
- AI suggestions become editable drafts or prefills; the docked AI Assistant enforces L0–L3 governance in code (L3 external sends, credentials and OAuth tampering are hard-blocked; L1/L2 writes use optimistic locks and undoable audit logs). Real chat and mail content is excluded from external model input. [AI assistant](src/modules/ai/assistant.ts) · [AI suggestions](src/modules/ai/service.ts)

## Connect an external source

| Source or workflow | Implemented boundary and next verification |
| --- | --- |
| Personal email | The Mac workbench runs on 5174 with a separate database and a Keychain-backed key. The Singapore workbench uses `/data/mail.db`. Both inject the read-only Gmail/IMAP gateway. Check `GET /v1/mail/setup` for that environment. [Mac setup](../docs/personal-mail.md) · [Singapore runbook](../docs/cloud-mail.md) |
| Feishu | The cloud entry enables account OAuth and message sync when the independent chat volume and enterprise app are ready. `GET /v1/chat/setup` reports storage, app configuration and grants separately. The send path uses the owner's token and local permission setting. Tenant approval and platform receipts need real-account verification. [Cloud entry](src/cli/cloud-mail.ts) · [Feishu runbook](../docs/feishu-chat.md) |
| QQ and WeChat | The Singapore service accepts inbound messages (including `recallOf` recalls) and command results from Guangzhou edges, which long-poll for send and lookup commands. QQ runs `deploy/edge/agent.mjs` (read-only live in GZ). WeChat runs an independent process `deploy/edge/wechat-agent.mjs` (W1 + mock driver verified 20/20 on Mac Vitest; W2 real driver selection pending). [Bridge routes](src/modules/bridge/routes.ts) · [QQ edge](../docs/edge-bridge.md) · [WeChat edge](../docs/wechat-edge.md) |
| Campus and GitHub | Calendar files (ICS / SZU PNG) are imported as snapshots. Continuous Changke sync uses `szu-changke` via private Unix socket (≥ 180 min interval) in production or `mock-lms` in demo. Personal/production mode registers the real `github-public` adapter (`PublicGithubAdapter`); demo uses `mock-github`. [Adapter registration](src/app.ts) · [Changke verification](../docs/szu-changke.md) |
| Calends subscriptions | Stateless read-only MCP sync (`CalendsMcpClient`) against Singapore loopback `http://127.0.0.1:8787/mcp`, syncing read-only `source='calends'` subscriptions while keeping personal renewal reminders independent. [Calends sync](src/modules/ledger/calends.ts) |
| Personal data, bills and devices | Alipay/WeChat Pay support CSV/XLSX/GBK/encrypted ZIP in-memory parsing with 0-cent reconciliation and local folder watcher `deploy/bills-agent`. Health, footprints and Homelab receive scoped `shi_` push requests (blocked with 404 on the public domain), including Alertmanager and Uptime Kuma webhooks. [Bills automation](../docs/bills-automation.md) · [CSV/XLSX parser](src/modules/ledger/csv.ts) · [Ingest routes](src/modules/ingest/routes.ts) |
| AI Assistant & Suggestions | Supports DeepSeek V4.1 Flash (default for `/v1/ai/assistant/*` with encrypted per-owner key & monthly budget) and Anthropic Claude (`AI_PROVIDER=anthropic`). Pricing & cost estimation live in `connectors/ai/pricing.ts`. [AI routes](src/modules/ai/routes.ts) |

## Deployment

The personal workbench in Singapore uses the combined frontend and backend image. On Linux the image builds the private SQLite journal extension. The cloud entry checks the independent chat volume before attaching it. A rejected chat volume leaves other workbench functions available, with `storageReady: false` on the chat setup endpoint. The runbook gives the SSH entry point and storage recovery procedure. [Combined image](../deploy/Dockerfile) · [Journal checks](src/platform/db/chat-volume.ts) · [Cloud runbook](../docs/cloud-mail.md) · [Last verified deployment](../docs/project-context.md)

For a standalone API deployment, `backend/Dockerfile` builds a production image (`NODE_ENV=production`, SQLite on `/data`). Run behind a TLS reverse proxy that serves the frontend and proxies `/v1` on the same origin. Set `CREDENTIALS_KEY` and create the owner with `npm run owner:create`. Use SQLite's backup API for this standalone database. The Singapore workbench has a separate recovery procedure for the system volume and the private chat disk. [Production owner CLI](src/cli/create-owner.ts) · [Cloud storage and recovery](../docs/cloud-mail.md)
