import type { Migration } from '../db.js';

/**
 * Append-only. Never edit a migration that has shipped; add a new one.
 * Conventions: timestamps are UTC epoch ms (INTEGER); money is integer cents;
 * booleans are 0/1; every owned row carries owner_id for server-side data boundaries.
 */
export const migrations: Migration[] = [
  {
    id: '001_platform',
    sql: `
CREATE TABLE owners (
  id            TEXT PRIMARY KEY,
  display_name  TEXT NOT NULL,
  password_hash TEXT,
  created_at    INTEGER NOT NULL
);

CREATE TABLE sessions (
  id           TEXT PRIMARY KEY,
  owner_id     TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  token_hash   TEXT NOT NULL UNIQUE,
  kind         TEXT NOT NULL CHECK (kind IN ('cookie','device')),
  device_name  TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at   INTEGER,
  revoked_at   INTEGER
);
CREATE INDEX sessions_owner ON sessions(owner_id);

CREATE TABLE idempotency_keys (
  owner_id      TEXT NOT NULL,
  key           TEXT NOT NULL,
  method        TEXT NOT NULL,
  route         TEXT NOT NULL,
  request_hash  TEXT NOT NULL,
  status_code   INTEGER,
  response_body TEXT,
  created_at    INTEGER NOT NULL,
  completed_at  INTEGER,
  PRIMARY KEY (owner_id, key)
);

CREATE TABLE jobs (
  id           TEXT PRIMARY KEY,
  owner_id     TEXT,
  kind         TEXT NOT NULL,
  payload      TEXT NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('queued','running','done','dead')),
  run_at       INTEGER NOT NULL,
  attempts     INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  lease_until  INTEGER,
  last_error   TEXT,
  dedupe_key   TEXT UNIQUE,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);
CREATE INDEX jobs_due ON jobs(status, run_at);

CREATE TABLE domain_events (
  seq         INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id    TEXT NOT NULL,
  type        TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id   TEXT NOT NULL,
  payload     TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX domain_events_owner ON domain_events(owner_id, seq);

CREATE VIRTUAL TABLE search_index USING fts5(
  owner_id UNINDEXED,
  entity_type UNINDEXED,
  entity_id UNINDEXED,
  title,
  body,
  tokenize = 'trigram'
);
`,
  },
  {
    id: '002_connections',
    sql: `
CREATE TABLE connections (
  id                  TEXT PRIMARY KEY,
  owner_id            TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  provider            TEXT NOT NULL,
  category            TEXT NOT NULL CHECK (category IN ('chat','email','campus','code','life','homelab')),
  display_name        TEXT NOT NULL,
  account_label       TEXT,
  external_account_id TEXT NOT NULL,
  adapter             TEXT NOT NULL,
  status              TEXT NOT NULL CHECK (status IN ('ok','needs_reauth','unverified','disconnected','error')),
  can_read            INTEGER NOT NULL,
  can_send_as_self    INTEGER NOT NULL,
  read_scope          TEXT NOT NULL DEFAULT '',
  reply_scope         TEXT NOT NULL DEFAULT '',
  note                TEXT NOT NULL DEFAULT '',
  last_success_at     INTEGER,
  last_verified_at    INTEGER,
  last_error_code     TEXT,
  credentials_enc     TEXT,
  config              TEXT NOT NULL DEFAULT '{}',
  is_demo             INTEGER NOT NULL DEFAULT 0,
  version             INTEGER NOT NULL DEFAULT 1,
  created_at          INTEGER NOT NULL,
  updated_at          INTEGER NOT NULL,
  UNIQUE (owner_id, provider, external_account_id)
);

CREATE TABLE sync_scopes (
  connection_id   TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  scope_key       TEXT NOT NULL,
  owner_id        TEXT NOT NULL,
  scope_label     TEXT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('ok','failed','pending')),
  last_success_at INTEGER,
  last_attempt_at INTEGER,
  last_error_code TEXT,
  cursor          TEXT,
  PRIMARY KEY (connection_id, scope_key)
);

CREATE TABLE sync_runs (
  id            TEXT PRIMARY KEY,
  owner_id      TEXT NOT NULL,
  connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  trigger       TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('running','ok','partial','failed')),
  started_at    INTEGER NOT NULL,
  finished_at   INTEGER,
  scopes_total  INTEGER NOT NULL DEFAULT 0,
  scopes_ok     INTEGER NOT NULL DEFAULT 0,
  changes       INTEGER NOT NULL DEFAULT 0,
  error_code    TEXT
);
CREATE INDEX sync_runs_conn ON sync_runs(connection_id, started_at);
`,
  },
  {
    id: '003_campus',
    sql: `
CREATE TABLE terms (
  id          TEXT PRIMARY KEY,
  owner_id    TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  week1_monday TEXT NOT NULL,          -- YYYY-MM-DD (Beijing)
  weeks_count INTEGER NOT NULL,
  is_current  INTEGER NOT NULL DEFAULT 0,
  UNIQUE (owner_id, name)
);

CREATE TABLE courses (
  id            TEXT PRIMARY KEY,
  owner_id      TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  term_id       TEXT NOT NULL REFERENCES terms(id),
  name          TEXT NOT NULL,
  name_key      TEXT NOT NULL,         -- normalised name for de-duplication
  short_name    TEXT NOT NULL,
  teacher       TEXT NOT NULL DEFAULT '',
  origin        TEXT NOT NULL CHECK (origin IN ('ics_snapshot','manual','demo','lms')),
  origin_ref    TEXT,                  -- import id / external ref
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  UNIQUE (owner_id, term_id, name_key)
);

CREATE TABLE course_meetings (
  id            TEXT PRIMARY KEY,
  owner_id      TEXT NOT NULL,
  course_id     TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  weekday       INTEGER NOT NULL CHECK (weekday BETWEEN 1 AND 7),
  start_min     INTEGER NOT NULL,
  end_min       INTEGER NOT NULL,
  room          TEXT NOT NULL DEFAULT '',
  week_from     INTEGER NOT NULL,
  week_to       INTEGER NOT NULL,
  parity        TEXT NOT NULL DEFAULT 'every' CHECK (parity IN ('every','odd','even')),
  section_label TEXT NOT NULL DEFAULT '',
  origin_ref    TEXT,
  UNIQUE (course_id, weekday, start_min, end_min, parity)
);
CREATE INDEX course_meetings_day ON course_meetings(owner_id, weekday);

-- Personal settings live apart from source facts so imports/syncs never overwrite them.
CREATE TABLE course_personal (
  course_id        TEXT PRIMARY KEY REFERENCES courses(id) ON DELETE CASCADE,
  owner_id         TEXT NOT NULL,
  reminder_minutes INTEGER,
  version          INTEGER NOT NULL DEFAULT 1,
  updated_at       INTEGER NOT NULL
);

-- Maps an LMS (畅课) course to a timetable course.
CREATE TABLE course_links (
  connection_id      TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  external_course_id TEXT NOT NULL,
  owner_id           TEXT NOT NULL,
  course_id          TEXT REFERENCES courses(id) ON DELETE SET NULL,
  external_name      TEXT NOT NULL,
  PRIMARY KEY (connection_id, external_course_id)
);

CREATE TABLE assignments (
  id                 TEXT PRIMARY KEY,
  owner_id           TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  connection_id      TEXT NOT NULL REFERENCES connections(id),
  external_id        TEXT NOT NULL,
  external_course_id TEXT NOT NULL,
  course_id          TEXT REFERENCES courses(id) ON DELETE SET NULL,
  course_name        TEXT NOT NULL,
  title              TEXT NOT NULL,
  description        TEXT NOT NULL DEFAULT '',
  deadline_at        INTEGER,
  deadline_precision TEXT NOT NULL CHECK (deadline_precision IN ('datetime','date','none')),
  platform_status    TEXT NOT NULL CHECK (platform_status IN ('pending','submitted','unknown')),
  attachments        TEXT NOT NULL DEFAULT '[]',
  source_url         TEXT NOT NULL DEFAULT '',
  source_hash        TEXT NOT NULL,
  source_version     INTEGER NOT NULL DEFAULT 1,
  synced_at          INTEGER NOT NULL,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL,
  UNIQUE (connection_id, external_id)
);
CREATE INDEX assignments_deadline ON assignments(owner_id, deadline_at);

CREATE TABLE assignment_deadline_history (
  id                   TEXT PRIMARY KEY,
  owner_id             TEXT NOT NULL,
  assignment_id        TEXT NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
  previous_deadline_at INTEGER,
  previous_precision   TEXT NOT NULL,
  new_deadline_at      INTEGER,
  new_precision        TEXT NOT NULL,
  detected_at          INTEGER NOT NULL,
  sync_run_id          TEXT
);
CREATE INDEX deadline_history_asg ON assignment_deadline_history(assignment_id, detected_at);

CREATE TABLE assignment_personal (
  assignment_id            TEXT PRIMARY KEY REFERENCES assignments(id) ON DELETE CASCADE,
  owner_id                 TEXT NOT NULL,
  handled                  INTEGER NOT NULL DEFAULT 0,
  handled_at               INTEGER,
  reminder_offset_minutes  INTEGER,   -- NULL = 不提醒
  version                  INTEGER NOT NULL DEFAULT 1,
  updated_at               INTEGER NOT NULL
);

CREATE TABLE timetable_imports (
  id            TEXT PRIMARY KEY,
  owner_id      TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  term_id       TEXT NOT NULL REFERENCES terms(id),
  file_name     TEXT NOT NULL,
  content_hash  TEXT NOT NULL,
  parsed        TEXT NOT NULL,         -- normalised courses from the file
  preview_diff  TEXT NOT NULL,
  applied_diff  TEXT,
  status        TEXT NOT NULL CHECK (status IN ('previewed','confirmed','discarded')),
  created_at    INTEGER NOT NULL,
  confirmed_at  INTEGER
);

-- Remote state for the mock LMS adapter (stands in for 畅课 until real access is verified).
CREATE TABLE mock_lms_assignments (
  connection_id      TEXT NOT NULL,
  external_id        TEXT NOT NULL,
  owner_id           TEXT NOT NULL,
  external_course_id TEXT NOT NULL,
  course_name        TEXT NOT NULL,
  title              TEXT NOT NULL,
  description        TEXT NOT NULL,
  deadline_at        INTEGER,
  deadline_precision TEXT NOT NULL,
  platform_status    TEXT NOT NULL,
  attachments        TEXT NOT NULL DEFAULT '[]',
  source_url         TEXT NOT NULL,
  PRIMARY KEY (connection_id, external_id)
);
`,
  },
  {
    id: '004_messaging_tasks_inbox_mail',
    sql: `
CREATE TABLE conversations (
  id              TEXT PRIMARY KEY,
  owner_id        TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  connection_id   TEXT NOT NULL REFERENCES connections(id),
  external_id     TEXT NOT NULL,
  title           TEXT NOT NULL,
  chat_type       TEXT NOT NULL CHECK (chat_type IN ('direct','group','bot')),
  avatar_char     TEXT NOT NULL,
  avatar_color    TEXT NOT NULL,
  mentions_me     INTEGER NOT NULL DEFAULT 0,
  needs_attention INTEGER NOT NULL DEFAULT 0,
  unread_count    INTEGER NOT NULL DEFAULT 0,
  last_message_at INTEGER,
  linked_event_id TEXT,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  UNIQUE (connection_id, external_id)
);
CREATE INDEX conversations_owner ON conversations(owner_id, last_message_at);

-- Inbound and outbound messages. source_key = provider:connection:conversation:message identifies
-- an external message across accounts; outbound rows get one once the platform assigns an id.
CREATE TABLE messages (
  id                TEXT PRIMARY KEY,
  owner_id          TEXT NOT NULL,
  conversation_id   TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  connection_id     TEXT NOT NULL,
  direction         TEXT NOT NULL CHECK (direction IN ('in','out')),
  author_name       TEXT NOT NULL,
  text              TEXT NOT NULL,
  sent_at           INTEGER NOT NULL,
  external_id       TEXT,
  source_key        TEXT UNIQUE,
  status            TEXT CHECK (status IN ('sending','sent','pending_confirmation','failed')),
  client_message_id TEXT,
  draft_version     INTEGER,
  failure_code      TEXT,
  attempts          INTEGER NOT NULL DEFAULT 0,
  confirmed_at      INTEGER,
  linked_event_id   TEXT,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL,
  UNIQUE (conversation_id, client_message_id)
);
CREATE INDEX messages_conv ON messages(conversation_id, sent_at);

CREATE TABLE drafts (
  conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
  owner_id        TEXT NOT NULL,
  text            TEXT NOT NULL,
  version         INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

-- One row per call to the channel. Lets a restarted worker see that a send may already be in flight.
CREATE TABLE send_attempts (
  id          TEXT PRIMARY KEY,
  owner_id    TEXT NOT NULL,
  message_id  TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('send','lookup')),
  started_at  INTEGER NOT NULL,
  finished_at INTEGER,
  outcome     TEXT,
  detail      TEXT
);
CREATE INDEX send_attempts_msg ON send_attempts(message_id, started_at);

-- What the mock platform actually received (asserted by tests: one logical send = one delivery).
CREATE TABLE mock_chat_deliveries (
  id                       TEXT PRIMARY KEY,
  connection_id            TEXT NOT NULL,
  external_conversation_id TEXT NOT NULL,
  client_message_id        TEXT NOT NULL,
  text                     TEXT NOT NULL,
  delivered_at             INTEGER NOT NULL
);

CREATE TABLE mail_messages (
  id                   TEXT PRIMARY KEY,
  owner_id             TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  connection_id        TEXT NOT NULL REFERENCES connections(id),
  external_id          TEXT NOT NULL,
  thread_external_id   TEXT NOT NULL,
  source_key           TEXT NOT NULL UNIQUE,
  from_name            TEXT NOT NULL,
  from_email           TEXT NOT NULL,
  subject              TEXT NOT NULL,
  preview              TEXT NOT NULL,
  body                 TEXT NOT NULL,
  received_at          INTEGER NOT NULL,
  unread               INTEGER NOT NULL DEFAULT 1,
  attachments          TEXT NOT NULL DEFAULT '[]',
  linked_assignment_id TEXT,
  UNIQUE (connection_id, external_id)
);
CREATE INDEX mail_owner ON mail_messages(owner_id, received_at);

CREATE TABLE tasks (
  id                      TEXT PRIMARY KEY,
  owner_id                TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  title                   TEXT NOT NULL,
  notes                   TEXT NOT NULL DEFAULT '',
  due_at                  INTEGER,
  reminder_offset_minutes INTEGER,
  completed               INTEGER NOT NULL DEFAULT 0,
  completed_at            INTEGER,
  source_key              TEXT,
  source                  TEXT,          -- JSON SourceRef
  version                 INTEGER NOT NULL DEFAULT 1,
  created_at              INTEGER NOT NULL,
  updated_at              INTEGER NOT NULL,
  UNIQUE (owner_id, source_key)
);

CREATE TABLE inbox_items (
  id               TEXT PRIMARY KEY,
  owner_id         TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  source_key       TEXT NOT NULL,
  source           TEXT NOT NULL,        -- JSON SourceRef
  title            TEXT NOT NULL,
  subtitle         TEXT NOT NULL,
  body_preview     TEXT NOT NULL,
  attachment_label TEXT,
  received_at      INTEGER NOT NULL,
  status           TEXT NOT NULL CHECK (status IN ('pending','snoozed','done')),
  snoozed_until    INTEGER,
  task_id          TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  version          INTEGER NOT NULL DEFAULT 1,
  UNIQUE (owner_id, source_key)
);
`,
  },
  {
    id: '005_collections_portfolio_life_ledger',
    sql: `
CREATE TABLE owner_settings (
  owner_id   TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  key        TEXT NOT NULL,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (owner_id, key)
);

-- Scoped tokens for agents / iOS Shortcuts that only push data (cannot read anything).
CREATE TABLE ingest_tokens (
  id           TEXT PRIMARY KEY,
  owner_id     TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,
  scopes       TEXT NOT NULL,          -- JSON array: homelab | health | footprints
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at   INTEGER
);

CREATE TABLE collection_categories (
  id         TEXT PRIMARY KEY,
  owner_id   TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  sort_order INTEGER NOT NULL,
  is_system  INTEGER NOT NULL DEFAULT 0,  -- 未分类 cannot be renamed or deleted
  UNIQUE (owner_id, name)
);

CREATE TABLE collection_items (
  id                TEXT PRIMARY KEY,
  owner_id          TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  url               TEXT NOT NULL,
  canonical_url     TEXT NOT NULL,
  title             TEXT NOT NULL,
  title_from_owner  INTEGER NOT NULL DEFAULT 0,   -- owner typed it: extraction never overwrites
  format_from_owner INTEGER NOT NULL DEFAULT 0,
  source_name       TEXT NOT NULL,
  platform          TEXT NOT NULL,       -- bilibili | douyin | xiaohongshu | x | wechat_mp | youtube | web
  format            TEXT NOT NULL CHECK (format IN ('article','blog','video','link')),
  extraction_status TEXT NOT NULL CHECK (extraction_status IN ('pending','ok','restricted','failed','not_applicable')),
  extraction_error  TEXT,
  author            TEXT,
  site_summary      TEXT NOT NULL DEFAULT '',
  personal_note     TEXT NOT NULL DEFAULT '',
  description       TEXT NOT NULL DEFAULT '',   -- owner's own one-liner (videos)
  duration_sec      INTEGER,
  read_minutes      INTEGER,
  content           TEXT,                       -- JSON blocks for the native reader
  extracted_at      INTEGER,
  saved_at          INTEGER NOT NULL,
  version           INTEGER NOT NULL DEFAULT 1,
  updated_at        INTEGER NOT NULL,
  UNIQUE (owner_id, canonical_url)
);

CREATE TABLE collection_item_categories (
  item_id     TEXT NOT NULL REFERENCES collection_items(id) ON DELETE CASCADE,
  category_id TEXT NOT NULL REFERENCES collection_categories(id) ON DELETE CASCADE,
  PRIMARY KEY (item_id, category_id)
);

CREATE TABLE reading_positions (
  item_id     TEXT PRIMARY KEY REFERENCES collection_items(id) ON DELETE CASCADE,
  owner_id    TEXT NOT NULL,
  block_index INTEGER NOT NULL,
  block_offset REAL NOT NULL DEFAULT 0,  -- 0..1 inside the block
  progress    REAL NOT NULL,             -- 0..1 of the whole article
  device_name TEXT,
  updated_at  INTEGER NOT NULL
);

CREATE TABLE github_repos (
  id            TEXT PRIMARY KEY,
  owner_id      TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  external_id   TEXT NOT NULL,
  full_name     TEXT NOT NULL,
  name          TEXT NOT NULL,
  description   TEXT NOT NULL DEFAULT '',
  html_url      TEXT NOT NULL,
  language      TEXT,
  stars         INTEGER NOT NULL DEFAULT 0,
  pushed_at     INTEGER,
  is_public     INTEGER NOT NULL,
  is_fork       INTEGER NOT NULL DEFAULT 0,
  archived      INTEGER NOT NULL DEFAULT 0,
  removed_at    INTEGER,               -- no longer returned by the source
  synced_at     INTEGER NOT NULL,
  UNIQUE (connection_id, external_id)
);

CREATE TABLE portfolio_items (
  id            TEXT PRIMARY KEY,
  owner_id      TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  link          TEXT NOT NULL DEFAULT '',
  repo_id       TEXT REFERENCES github_repos(id) ON DELETE SET NULL,
  role          TEXT NOT NULL DEFAULT '',
  summary       TEXT NOT NULL DEFAULT '',
  problem       TEXT NOT NULL DEFAULT '',
  contribution  TEXT NOT NULL DEFAULT '',
  outcome       TEXT NOT NULL DEFAULT '',
  group_kind    TEXT NOT NULL DEFAULT 'personal' CHECK (group_kind IN ('research','course','personal','other')),
  media         TEXT NOT NULL DEFAULT '[]',
  sort_order    INTEGER NOT NULL,
  pinned        INTEGER NOT NULL DEFAULT 0,
  hidden        INTEGER NOT NULL DEFAULT 0,
  needs_review  TEXT,                  -- reason, e.g. REPO_PRIVATE / REPO_REMOVED
  version       INTEGER NOT NULL DEFAULT 1,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

CREATE TABLE journal_entries (
  id         TEXT PRIMARY KEY,
  owner_id   TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  entry_date TEXT NOT NULL,            -- YYYY-MM-DD Beijing
  title      TEXT NOT NULL DEFAULT '',
  body       TEXT NOT NULL DEFAULT '',
  status     TEXT NOT NULL CHECK (status IN ('draft','final')),
  version    INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX journal_date ON journal_entries(owner_id, entry_date);

CREATE TABLE footprints (
  id         TEXT PRIMARY KEY,
  owner_id   TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  visit_date TEXT NOT NULL,
  place      TEXT NOT NULL,
  detail     TEXT NOT NULL DEFAULT '',
  source     TEXT NOT NULL CHECK (source IN ('manual','shortcut')),
  external_ref TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (owner_id, source, external_ref)
);

CREATE TABLE health_daily (
  owner_id       TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  day            TEXT NOT NULL,
  source         TEXT NOT NULL CHECK (source IN ('manual','apple_health')),
  steps          INTEGER,
  active_minutes INTEGER,
  updated_at     INTEGER NOT NULL,
  PRIMARY KEY (owner_id, day, source)
);

CREATE TABLE transactions (
  id           TEXT PRIMARY KEY,
  owner_id     TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  type         TEXT NOT NULL CHECK (type IN ('expense','income')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  category     TEXT NOT NULL,
  title        TEXT NOT NULL,
  occurred_at  INTEGER NOT NULL,
  account      TEXT NOT NULL DEFAULT '',
  note         TEXT NOT NULL DEFAULT '',
  source       TEXT NOT NULL CHECK (source IN ('manual','alipay','wechatpay')),
  external_ref TEXT,
  import_id    TEXT,
  version      INTEGER NOT NULL DEFAULT 1,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  UNIQUE (owner_id, source, external_ref)
);
CREATE INDEX transactions_time ON transactions(owner_id, occurred_at);

CREATE TABLE ledger_imports (
  id         TEXT PRIMARY KEY,
  owner_id   TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  source     TEXT NOT NULL,
  file_name  TEXT NOT NULL,
  rows       TEXT NOT NULL,             -- parsed rows (JSON)
  status     TEXT NOT NULL CHECK (status IN ('previewed','confirmed','discarded')),
  applied    TEXT,
  created_at INTEGER NOT NULL,
  confirmed_at INTEGER
);

CREATE TABLE subscriptions (
  id                TEXT PRIMARY KEY,
  owner_id          TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  name              TEXT NOT NULL,
  amount_cents      INTEGER NOT NULL CHECK (amount_cents > 0),
  cycle             TEXT NOT NULL CHECK (cycle IN ('monthly','yearly')),
  next_renewal_date TEXT NOT NULL,
  category          TEXT NOT NULL DEFAULT '',
  note              TEXT NOT NULL DEFAULT '',
  active            INTEGER NOT NULL DEFAULT 1,
  version           INTEGER NOT NULL DEFAULT 1,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);

-- Reminder is its own record: editing it never touches the subscription or the ledger.
CREATE TABLE subscription_reminders (
  subscription_id TEXT PRIMARY KEY REFERENCES subscriptions(id) ON DELETE CASCADE,
  owner_id        TEXT NOT NULL,
  offset_days     INTEGER,             -- NULL = 不提醒
  version         INTEGER NOT NULL DEFAULT 1,
  updated_at      INTEGER NOT NULL
);
`,
  },
  {
    id: '006_homelab',
    sql: `
CREATE TABLE hl_devices (
  id            TEXT PRIMARY KEY,
  owner_id      TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_key     TEXT NOT NULL,           -- stable key the agent reports as
  name          TEXT NOT NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('desktop','laptop','phone','server','other')),
  last_seen_at  INTEGER,
  cpu_percent   REAL,
  mem_used_gb   REAL,
  mem_total_gb  REAL,
  disk_used_gb  REAL,
  disk_total_gb REAL,
  source_note   TEXT NOT NULL DEFAULT '',
  is_demo       INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  UNIQUE (owner_id, agent_key)
);

CREATE TABLE hl_samples (
  owner_id  TEXT NOT NULL,
  series    TEXT NOT NULL,               -- device:<id>:cpu · app:<id>:latency_s · path:<key>:latency_ms …
  ts        INTEGER NOT NULL,
  value     REAL NOT NULL,
  PRIMARY KEY (owner_id, series, ts)
);

CREATE TABLE hl_apps (
  id             TEXT PRIMARY KEY,
  owner_id       TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_key      TEXT NOT NULL,
  name           TEXT NOT NULL,
  host_device_id TEXT REFERENCES hl_devices(id) ON DELETE SET NULL,
  status         TEXT NOT NULL CHECK (status IN ('up','degraded','down','unknown')),
  port_label     TEXT NOT NULL DEFAULT '',  -- descriptive only; real addresses are never stored
  description    TEXT NOT NULL DEFAULT '',
  latency_ms     REAL,
  up_since       INTEGER,
  last_check_at  INTEGER,
  is_demo        INTEGER NOT NULL DEFAULT 0,
  UNIQUE (owner_id, agent_key)
);

CREATE TABLE hl_events (
  id            TEXT PRIMARY KEY,
  owner_id      TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  fingerprint   TEXT NOT NULL,           -- source-stable key; repeats aggregate into one event
  source        TEXT NOT NULL,           -- generic | alertmanager | uptime_kuma | sweeper | demo
  title         TEXT NOT NULL,
  service       TEXT NOT NULL DEFAULT '',
  metric        TEXT NOT NULL DEFAULT '',
  unit          TEXT NOT NULL DEFAULT '',
  series        TEXT,                    -- hl_samples series for the trend chart (NULL = no chart)
  device_id     TEXT REFERENCES hl_devices(id) ON DELETE SET NULL,
  app_id        TEXT REFERENCES hl_apps(id) ON DELETE SET NULL,
  status        TEXT NOT NULL CHECK (status IN ('firing','resolved')),
  summary       TEXT NOT NULL DEFAULT '',
  peak_label    TEXT,
  current_label TEXT,
  started_at    INTEGER NOT NULL,
  resolved_at   INTEGER,
  updated_at    INTEGER NOT NULL
);
-- At most one open event per fingerprint; a new firing after resolution opens a new event.
CREATE UNIQUE INDEX hl_events_open ON hl_events(owner_id, fingerprint) WHERE status = 'firing';
CREATE INDEX hl_events_time ON hl_events(owner_id, started_at);

CREATE TABLE hl_event_transitions (
  id        TEXT PRIMARY KEY,
  event_id  TEXT NOT NULL REFERENCES hl_events(id) ON DELETE CASCADE,
  at        INTEGER NOT NULL,
  kind      TEXT NOT NULL CHECK (kind IN ('triggered','updated','resolved','resolved_manually')),
  detail    TEXT NOT NULL DEFAULT ''
);
CREATE INDEX hl_transitions_event ON hl_event_transitions(event_id, at);

CREATE TABLE hl_network_paths (
  owner_id   TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  path_key   TEXT NOT NULL,
  name       TEXT NOT NULL,
  role       TEXT NOT NULL DEFAULT '',
  is_exit    INTEGER NOT NULL DEFAULT 0,  -- the path shown as「出口状态」
  status     TEXT NOT NULL CHECK (status IN ('ok','degraded','down')),
  latency_ms REAL,
  updated_at INTEGER NOT NULL,
  is_demo    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (owner_id, path_key)
);

CREATE TABLE hl_tailnet_nodes (
  owner_id          TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  node_key          TEXT NOT NULL,
  name              TEXT NOT NULL,
  device_id         TEXT REFERENCES hl_devices(id) ON DELETE SET NULL,
  connection        TEXT NOT NULL CHECK (connection IN ('direct','relay','offline')),
  relay_region      TEXT,
  path_label        TEXT NOT NULL DEFAULT '',
  last_handshake_at INTEGER,
  latency_ms        REAL,
  updated_at        INTEGER NOT NULL,
  is_demo           INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (owner_id, node_key)
);
`,
  },
  {
    id: '007_ai',
    sql: `
-- Every model call, for evaluation (task, latency, tokens) and for replaying a suggestion by id.
-- Only ids and the structured output are stored; prompts with message text are not.
CREATE TABLE ai_runs (
  id            TEXT PRIMARY KEY,
  owner_id      TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  task          TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('ok','unavailable')),
  error_code    TEXT,
  model         TEXT,
  latency_ms    INTEGER NOT NULL,
  input_tokens  INTEGER,
  output_tokens INTEGER,
  subject_type  TEXT NOT NULL,
  subject_id    TEXT NOT NULL,
  result        TEXT,
  applied_at    INTEGER,
  created_at    INTEGER NOT NULL
);
CREATE INDEX ai_runs_owner ON ai_runs(owner_id, created_at);
`,
  },
  {
    id: '008_discrete_course_slots',
    sql: `
ALTER TABLE course_meetings RENAME TO previous_meetings;
CREATE TABLE course_meetings (
  id            TEXT PRIMARY KEY,
  owner_id      TEXT NOT NULL,
  course_id     TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  weekday       INTEGER NOT NULL CHECK (weekday BETWEEN 1 AND 7),
  start_min     INTEGER NOT NULL,
  end_min       INTEGER NOT NULL,
  room          TEXT NOT NULL DEFAULT '',
  week_from     INTEGER NOT NULL,
  week_to       INTEGER NOT NULL,
  parity        TEXT NOT NULL DEFAULT 'every' CHECK (parity IN ('every','odd','even')),
  section_label TEXT NOT NULL DEFAULT '',
  origin_ref    TEXT,
  UNIQUE (course_id, weekday, start_min, end_min, parity, week_from, week_to)
);
INSERT INTO course_meetings (id, owner_id, course_id, weekday, start_min, end_min, room, week_from, week_to, parity, section_label, origin_ref)
SELECT id, owner_id, course_id, weekday, start_min, end_min, room, week_from, week_to, parity, section_label, origin_ref FROM previous_meetings;
DROP TABLE previous_meetings;
CREATE INDEX course_meetings_day ON course_meetings(owner_id, weekday);
`,
  },
  {
    id: '009_ingest_token_creation_key',
    sql: `
ALTER TABLE ingest_tokens ADD COLUMN creation_key TEXT;
CREATE UNIQUE INDEX ingest_token_action ON ingest_tokens(owner_id, creation_key);
UPDATE ingest_tokens AS t SET creation_key = (
  SELECT k.key FROM idempotency_keys k WHERE k.owner_id = t.owner_id AND k.route = '/v1/ingest-tokens'
    AND k.method = 'POST' AND k.status_code = 201 AND json_extract(k.response_body, '$.id') = t.id LIMIT 1
);
UPDATE idempotency_keys SET status_code = 200, response_body = json_remove(response_body, '$.token')
  WHERE route = '/v1/ingest-tokens' AND method = 'POST' AND status_code = 201;
`,
  },
  {
    id: '010_mail_cache',
    sql: `
ALTER TABLE mail_messages ADD COLUMN body_state TEXT NOT NULL DEFAULT 'cached'
  CHECK (body_state IN ('unopened', 'cached', 'removed'));
ALTER TABLE mail_messages ADD COLUMN local_read INTEGER NOT NULL DEFAULT 0;
ALTER TABLE mail_messages ADD COLUMN membership_rev INTEGER NOT NULL DEFAULT 0;
CREATE INDEX mail_window ON mail_messages(connection_id, received_at) WHERE body_state <> 'removed';
CREATE TRIGGER discard_unreferenced_mail AFTER DELETE ON tasks WHEN OLD.source_key IS NOT NULL
BEGIN
  DELETE FROM mail_messages WHERE owner_id = OLD.owner_id AND source_key = OLD.source_key AND body_state = 'removed';
END;
-- A request that was already serializing when its inbox item disappeared must not
-- put the discarded snippet back into the generic action replay cache.
CREATE TRIGGER discard_removed_inbox_receipt AFTER UPDATE OF response_body ON idempotency_keys
WHEN NEW.route IN ('/v1/inbox/:id/snooze','/v1/inbox/:id/done') AND NEW.status_code = 200
  AND json_valid(NEW.response_body) AND json_extract(NEW.response_body, '$.source.type') = 'email'
  AND NOT EXISTS (SELECT 1 FROM inbox_items i WHERE i.id = json_extract(NEW.response_body, '$.id')
    AND i.owner_id = NEW.owner_id)
BEGIN
  DELETE FROM idempotency_keys WHERE owner_id = NEW.owner_id AND key = NEW.key;
END;
CREATE TABLE removed_mail_keys (
  source_hash TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  mail_id TEXT NOT NULL,
  local_read INTEGER NOT NULL,
  membership_rev INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX removed_mail_expiry ON removed_mail_keys(expires_at);
CREATE TABLE mail_sync_state (
  connection_id TEXT PRIMARY KEY REFERENCES connections(id) ON DELETE CASCADE,
  cursor TEXT,
  revision INTEGER NOT NULL,
  last_attempt_at INTEGER NOT NULL
);
`,
  },
  {
    id: '011_parallel_job_resources',
    sql: `
ALTER TABLE jobs ADD COLUMN serial_key TEXT;
CREATE INDEX jobs_running_resource ON jobs(serial_key) WHERE status = 'running' AND serial_key IS NOT NULL;
UPDATE jobs SET kind = 'mail.sync', serial_key = 'sync:' || json_extract(payload, '$.connectionId')
WHERE kind = 'connection.sync' AND status IN ('queued','running') AND EXISTS (
  SELECT 1 FROM connections c WHERE c.id = json_extract(jobs.payload, '$.connectionId')
    AND c.owner_id = jobs.owner_id AND c.category = 'email' AND c.is_demo = 0
);
`,
  },
  {
    id: '012_campus_teaching_week_start',
    sql: `
ALTER TABLE terms ADD COLUMN week_starts_on TEXT NOT NULL DEFAULT 'monday' CHECK (week_starts_on IN ('monday','sunday'));
-- Older workbenches retained the calendar name and file name of the portable SZU export.
UPDATE timetable_imports AS i SET parsed=json_set(parsed,'$.source','szu')
WHERE i.file_name GLOB '深圳大学教务课表-*.ics' AND json_extract(i.parsed,'$.source') IS NULL
  AND EXISTS (SELECT 1 FROM terms t WHERE t.id=i.term_id AND t.owner_id=i.owner_id
    AND json_extract(i.parsed,'$.calendarName')='深圳大学教务 · ' || t.name);
-- Moving the week boundary is date-preserving only if there are no existing Sunday meetings.
UPDATE terms AS t SET week_starts_on='sunday'
WHERE EXISTS (SELECT 1 FROM timetable_imports i WHERE i.term_id=t.id AND i.owner_id=t.owner_id
    AND i.status='confirmed' AND json_extract(i.parsed,'$.source')='szu')
  AND NOT EXISTS (SELECT 1 FROM course_meetings m JOIN courses c ON c.id=m.course_id
    WHERE c.term_id=t.id AND m.weekday=7)
  AND NOT EXISTS (SELECT 1 FROM timetable_imports i WHERE i.term_id=t.id AND i.status='previewed');
`,
  },
  {
    id: '013_calends_subscriptions',
    sql: `
ALTER TABLE subscriptions ADD COLUMN source TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE subscriptions ADD COLUMN connection_id TEXT REFERENCES connections(id) ON DELETE SET NULL;
ALTER TABLE subscriptions ADD COLUMN external_id TEXT;
ALTER TABLE subscriptions ADD COLUMN monthly_equivalent_cents INTEGER;
ALTER TABLE subscriptions ADD COLUMN cycle_label TEXT;
ALTER TABLE subscriptions ADD COLUMN original_price_label TEXT;
ALTER TABLE subscriptions ADD COLUMN external_url TEXT;
ALTER TABLE subscriptions ADD COLUMN synced_at INTEGER;
CREATE UNIQUE INDEX subscriptions_external_unique ON subscriptions(owner_id, connection_id, external_id) WHERE external_id IS NOT NULL;
`,
  },
  {
    id: '014_ai_assistant',
    sql: `
CREATE TABLE ai_assistant_prefs (
  owner_id               TEXT PRIMARY KEY REFERENCES owners(id) ON DELETE CASCADE,
  enabled                INTEGER NOT NULL DEFAULT 1,
  provider               TEXT NOT NULL DEFAULT 'deepseek',
  model                  TEXT NOT NULL DEFAULT 'deepseek-flash',
  base_url               TEXT NOT NULL DEFAULT 'https://api.deepseek.com',
  api_key_enc            TEXT,
  auto_execute_modules   TEXT NOT NULL DEFAULT '[]',
  monthly_budget_cents   INTEGER NOT NULL DEFAULT 2000,
  history_retention_days INTEGER NOT NULL DEFAULT 7,
  updated_at             INTEGER NOT NULL
);

CREATE TABLE ai_proposals (
  id                 TEXT PRIMARY KEY,
  owner_id           TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  tier               TEXT NOT NULL CHECK (tier IN ('L1','L2')),
  module             TEXT NOT NULL,
  tool_name          TEXT NOT NULL,
  summary            TEXT NOT NULL,
  diff_json          TEXT NOT NULL,
  payload_json       TEXT NOT NULL,
  base_versions_json TEXT NOT NULL DEFAULT '{}',
  status             TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','committed','cancelled','expired')),
  action_audit_id    TEXT,
  expires_at         INTEGER NOT NULL,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL
);
CREATE INDEX ai_proposals_owner ON ai_proposals(owner_id, created_at DESC);

CREATE TABLE ai_action_audit (
  id           TEXT PRIMARY KEY,
  owner_id     TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  proposal_id  TEXT,
  tier         TEXT NOT NULL CHECK (tier IN ('L1','L2')),
  module       TEXT NOT NULL,
  tool_name    TEXT NOT NULL,
  summary      TEXT NOT NULL,
  entity_type  TEXT NOT NULL,
  entity_id    TEXT NOT NULL,
  entity_href  TEXT NOT NULL,
  before_json  TEXT,
  after_json   TEXT,
  undone_at    INTEGER,
  created_at   INTEGER NOT NULL
);
CREATE INDEX ai_action_audit_owner ON ai_action_audit(owner_id, created_at DESC);
`,
  },
  {
    id: '015_priority_inbox',
    sql: `
ALTER TABLE inbox_items ADD COLUMN priority_eligible INTEGER CHECK (priority_eligible IN (0, 1));

-- NULL is a pre-upgrade projection. Only match the bridge's generated mention
-- titles, never user-authored message text. Manual triage always wins.
UPDATE inbox_items SET priority_eligible = 1
 WHERE owner_id = 'own_demo' AND json_extract(source, '$.conversationId') = 'conv_design'
   AND title = '设计评审 · 新版首页稿看一下';
CREATE VIEW priority_inbox_items AS
SELECT * FROM inbox_items
WHERE status IN ('snoozed', 'done')
   OR priority_eligible = 1
   OR (priority_eligible IS NULL AND (
        json_extract(source, '$.type') = 'email'
        OR (json_extract(source, '$.type') = 'message' AND
            title IN ('QQ群聊 · @我 新消息', 'QQ私聊 · @我 新消息',
                      '微信群聊 · @我 新消息', '微信私聊 · @我 新消息'))
   ));
`,
  },
  {
    id: '016_ledger_category_memory',
    sql: `
ALTER TABLE transactions ADD COLUMN counterparty TEXT NOT NULL DEFAULT '';
ALTER TABLE transactions ADD COLUMN raw_category TEXT NOT NULL DEFAULT '';
ALTER TABLE transactions ADD COLUMN category_origin TEXT NOT NULL DEFAULT 'rule'
  CHECK (category_origin IN ('rule','bill','learned','user'));

UPDATE transactions SET category_origin = 'user' WHERE source = 'manual';

UPDATE transactions SET counterparty = COALESCE((
  SELECT d.value->>'counterparty' FROM ledger_imports i, json_each(i.rows, '$.rows') d
  WHERE i.id = transactions.import_id AND d.value->>'externalRef' = transactions.external_ref
  LIMIT 1), '')
WHERE import_id IS NOT NULL;
UPDATE transactions SET counterparty = '' WHERE counterparty = '/';
UPDATE transactions SET counterparty = substr(note, 1, instr(note, ' · ') - 1)
WHERE source <> 'manual' AND counterparty = '' AND instr(note, ' · ') > 1;
UPDATE transactions SET counterparty = substr(note, 1, 80)
WHERE source <> 'manual' AND counterparty = '' AND instr(note, ' · ') = 0 AND note <> '';

CREATE TABLE ledger_category_rules (
  owner_id   TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  match_key  TEXT NOT NULL,
  type       TEXT NOT NULL CHECK (type IN ('expense','income')),
  category   TEXT NOT NULL,
  label      TEXT NOT NULL,
  hits       INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (owner_id, match_key, type)
);
`,
  },
  {
    id: 'homelab_device_hardware',
    sql: `
ALTER TABLE hl_devices ADD COLUMN cpu_model TEXT;
ALTER TABLE hl_devices ADD COLUMN gpu_model TEXT;
`,
  },
  {
    id: 'homelab_device_disks',
    sql: `
ALTER TABLE hl_devices ADD COLUMN disks_json TEXT;
`,
  },
  {
    // Semantic side of hybrid search. Derived data only: rebuilt from main.search_index,
    // so older releases that never touch it keep working. Chat messages live on the
    // separate chat volume and are refused here by constraint. dims = 0 marks a row that
    // was deliberately not sent to an external provider (privacy gate), so it is not retried.
    id: 'search_vectors',
    sql: `
CREATE TABLE search_vectors (
  owner_id       TEXT NOT NULL,
  entity_type    TEXT NOT NULL CHECK (entity_type <> 'message'),
  entity_id      TEXT NOT NULL,
  model          TEXT NOT NULL,
  dims           INTEGER NOT NULL CHECK (dims >= 0),
  content_sha256 TEXT NOT NULL,
  source_rowid   INTEGER NOT NULL,
  vector         BLOB NOT NULL,
  updated_at     INTEGER NOT NULL,
  PRIMARY KEY (owner_id, entity_type, entity_id, model)
) WITHOUT ROWID;
CREATE INDEX search_vectors_owner_model ON search_vectors(owner_id, model, updated_at);
`,
  },
  {
    // owner_id/entity_type/entity_id are UNINDEXED in the FTS table, so deleting by them
    // scans every row. This ordinary table maps them to the FTS rowid so upsert/remove can
    // delete by rowid. Derived data only: an older release that writes the FTS table without
    // it leaves it stale, and SearchIndex reconciles it before its first write per process.
    // The chat volume keeps its own copy beside chat_data.search_index (store_version 3).
    id: 'search_rowid_map',
    sql: `
CREATE TABLE search_rowid_map (
  fts_rowid   INTEGER PRIMARY KEY,
  owner_id    TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id   TEXT NOT NULL
);
CREATE INDEX search_rowid_map_entity ON search_rowid_map(owner_id, entity_type, entity_id);
INSERT INTO search_rowid_map (fts_rowid, owner_id, entity_type, entity_id)
  SELECT rowid, owner_id, entity_type, entity_id FROM search_index;
`,
  },
];
