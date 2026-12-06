# Stone House · backend

Single-owner, multi-device Fastify 5 + Zod 4 + SQLite/FTS5 backend for Stone House. Desktop Web, iPhone PWA, and future native desktop clients share the `/v1` API contract exported from this package. Live production state and upstream account grants are tracked in [docs/ops/production-status.md](../docs/ops/production-status.md).

## Run locally

For the full workbench browser workflow, run `npm --prefix frontend run dev` from the repository root (default `http://127.0.0.1:5173`). Vite mounts Fastify at `/v1` with cookie login, SSE, background jobs, and a persistent simulation database at `backend/data/integration/workbench.db` (demo clock starts at `2026-11-19 13:40` Beijing time). Restart Vite after editing backend code. [Workbench bootstrap](scripts/local-workbench.ts) · [Vite integration](scripts/vite-workbench.mjs)

The commands below run inside `backend/`. Production Docker images use Node 24; local development supports Node ≥ 22.19.

```bash
npm ci
npm run dev              # http://127.0.0.1:8787 (reads .env.local if present)
npm test                 # Vitest integration suite against real SQLite
npm run typecheck
npm run build && npm start
npm run contracts        # regenerate contracts/openapi.json, api-types.ts & synthetic samples
npm run owner:create     # production: create owner / reset password
npm run ai:eval          # scripted AI regression cases (`-- --yes` calls live provider & costs money)
npm run test:frontend    # build-verified frontend integration check against live Fastify + SQLite
npm run mail:setup       # Mac personal mail workbench password/keychain setup
npm run mail:start       # build frontend & start Mac personal mail workbench on http://127.0.0.1:5174
npm run auth:enroll:web  # local web UI to enroll TOTP authenticator for domain access
```

To verify contract changes without overwriting checked-in fixtures, run `CONTRACTS_OUT_DIR="$(mktemp -d)" npm run contracts`. [API contract guide](../contracts/README.md) · [Export script](scripts/export-contracts.ts)

## Layout

```text
src/
  app.ts / server.ts      assembly, public/private host & origin guards, graceful shutdown
  config.ts               env validation (refuses unsafe production config)
  platform/               db (tx, afterCommit, migrations, chat-volume) · http (auth, idempotency, errors)
                          jobs (durable queue w/ leases) · events (SSE log) · search (FTS5 trigram)
                          hybrid search (opt-in vectors + RRF over FTS5; embeddings · vector-index)
                          crypto (scrypt, AES-GCM secret box) · time (Beijing time) · clock
  connectors/             mock 畅课 / chat / GitHub · github/public (real GitHub API) · calends (stateless MCP)
                          changke (private socket) · Gmail / IMAP · Feishu user OAuth · QQ / WeChat edge adapter
                          public web fetcher (SSRF-guarded) · AI model clients (none, scripted, Claude, DeepSeek + pricing)
  modules/                campus · today · search · messaging · tasks · inbox · mail · connections · auth · settings
                          feishu · bridge · collections · portfolio · life · ledger (+ subscriptions, calends, 0-cent CSV/XLSX/ZIP import)
                          homelab · ingest · ops (Web Push) · ai (suggestions + L0–L3 assistant & tools) · system · dev
  scenarios/              isolated demo「2026-11-19 13:40」(runs the real sync engine)
test/                     Vitest SQLite & boundary integration suites
```

## Invariants worth protecting

- Source facts (deadline, platform status) and personal state (已处理, reminders) live in separate tables; sync never overwrites personal state.
- One `clientMessageId` $\Rightarrow$ one message row; a send with an unknown outcome (`pending_confirmation`) is never re-sent before lookup proves non-delivery.
- Task de-duplication resolves on the server-verified original (`source_key`), never on client-supplied keys.
- Owner actions require an authenticated session. Device uploads use scoped `shi_` tokens; domestic edges authenticate with `she_` tokens; private ingest, bridge, and saved-account management routes return `404` on the public domain. [Session & idempotency](src/platform/http.ts) · [Ingest routes](src/modules/ingest/routes.ts) · [Bridge routes](src/modules/bridge/routes.ts)
- Docked AI Assistant enforces L0–L3 governance in code (L3 external sends, credentials, and OAuth tampering are hard-blocked; L1/L2 writes use optimistic locks and undoable audit logs). Real chat and mail bodies are never sent to external models. [AI assistant](src/modules/ai/assistant.ts) · [AI suggestions](src/modules/ai/service.ts)

## Hybrid search (optional)

`/v1/search` and HouseBot `read_workspace({ domain: 'search' })` use FTS5 alone unless an embedding provider is configured. With one, FTS5 BM25 ranks and in-process cosine ranks over `search_vectors` (main volume, never `message`) are fused by Reciprocal Rank Fusion; every hit is still re-read through its live resolver. Writes stay synchronous on FTS5; vectors are back-filled in the background, keyed by `content_sha256`, and a provider failure falls back to FTS5 for that request.

| Variable | Meaning |
| --- | --- |
| `EMBEDDING_BASE_URL` · `EMBEDDING_MODEL` · `EMBEDDING_API_KEY` | OpenAI-compatible `/embeddings` endpoint (HTTPS, or loopback HTTP such as a local Ollama). Base URL + model is enough to opt in. |
| `EMBEDDING_PROVIDER` | `none` (default) · `openai-compatible` · `local` (offline hash vectors, development only) |
| `EMBEDDING_DIMENSIONS` · `EMBEDDING_QUERY_PREFIX` | Optional model knobs |
| `EMBEDDING_TIMEOUT_MS` · `EMBEDDING_QUERY_TIMEOUT_MS` | Back-fill batch timeout (8000) · per-search query timeout (1500) |
| `EMBEDDING_MIN_SIMILARITY` · `SEARCH_RRF_K` · `SEARCH_VECTOR_WEIGHT` | Vector candidate floor (0.3) · RRF k (60) · vector list weight (1) |

Text sent to an external provider is `redactSecrets`-filtered at the HTTP boundary; mail contributes its subject only, and tasks the model-privacy rule marks private are withheld. Calibrate the floor for a new model with `npm run search:eval -- --real` (synthetic corpus only).

## Connect an external source

| Source or workflow | Implemented boundary and runbooks |
| --- | --- |
| Personal email | Mac workbench runs on `5174` with Keychain-backed key; Singapore uses `/data/mail.db`. Both inject read-only Gmail/IMAP gateways. [Mac setup](../docs/integrations/campus-and-mail/personal-mail.md) · [Singapore runbook](../docs/ops/cloud-mail.md) |
| Feishu | Cloud entry enables OAuth and sync when the independent chat volume and enterprise app are ready (`GET /v1/chat/setup`). [Cloud entry](src/cli/cloud-mail.ts) · [Feishu runbook](../docs/integrations/messaging/feishu-chat.md) |
| QQ and WeChat | Singapore receives inbound messages (`recallOf` supported), media, and command results from Guangzhou edges over SSH tunnel (`deploy/edge/agent.mjs` & `wechat-agent.mjs`). [Bridge routes](src/modules/bridge/routes.ts) · [QQ edge](../docs/ops/edge-bridge.md) · [WeChat edge](../docs/integrations/messaging/wechat-edge.md) |
| Campus, Collections & GitHub | ICS / SZU PNG snapshots + private-socket `szu-changke` (≥ 180 min interval); private saved-account sync for YouTube/X/Zhihu + `PublicGithubAdapter`. [Adapter registration](src/app.ts) · [Changke](../docs/integrations/campus-and-mail/szu-changke.md) · [Saved connections](../docs/integrations/life-and-collections/saved-connections.md) |
| Calends subscriptions | Stateless read-only MCP sync (`CalendsMcpClient`) against loopback `http://127.0.0.1:8787/mcp`, keeping personal renewal reminders independent. [Calends sync](src/modules/ledger/calends.ts) |
| Bills, Health & Homelab | Alipay/WeChat Pay CSV/XLSX/GBK/encrypted ZIP 0-cent reconciliation + `deploy/bills-agent`; scoped `shi_` push for Health, Footprints, Homelab, Alertmanager & Uptime Kuma. [Bills](../docs/integrations/life-and-collections/bills-automation.md) · [Homelab](../docs/ops/homelab/homelab-heartbeat.md) |
| AI Assistant & Suggestions | DeepSeek V4.1 Flash (default) and Anthropic Claude with encrypted owner key, monthly budget, and L0–L3 enforcement. [AI routes](src/modules/ai/routes.ts) |

## Deployment

Production deployment in Singapore uses the combined image ([deploy/Dockerfile](../deploy/Dockerfile)) managed via `deploy/workbench-release.py` (with forward/backward SQLite compatibility verification). If the independent chat volume fails validation ([chat-volume.ts](src/platform/db/chat-volume.ts)), chat degrades gracefully (`storageReady: false`) while all other workbench modules remain operational. See [server-ops.md](../docs/ops/server-ops.md), [cloud-mail.md](../docs/ops/cloud-mail.md), and [production-status.md](../docs/ops/production-status.md).
