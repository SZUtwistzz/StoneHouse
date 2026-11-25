import type { Migration } from '../../platform/db/db.js';

// Queries using this predicate alias the owner-scoped collection_items row as i.
export const privateSavedItem = `(EXISTS (SELECT 1 FROM saved_managed_items m WHERE m.item_id=i.id)
  OR EXISTS (SELECT 1 FROM saved_members s WHERE s.item_id=i.id AND s.owner_id=i.owner_id))`;
export const privateCollectionReason = '此收藏仅供本人在工作台查看，可打开原文并手动处理';
const privateReceipt = JSON.stringify({ id: null, status: 'unavailable', reason: privateCollectionReason,
  errorCode: 'COLLECTION_PRIVATE', model: null, latencyMs: 0, result: null });
const summaryRoute = '/v1/ai/article-summaries';
const retireSummary = `
  UPDATE ai_runs SET status='unavailable', error_code='COLLECTION_PRIVATE', result=NULL
    WHERE subject_type='collection' AND subject_id=NEW.item_id AND result IS NOT NULL;
  UPDATE idempotency_keys SET response_body='${privateReceipt}'
    WHERE route='${summaryRoute}' AND json_valid(response_body)
      AND json_extract(response_body,'$.result.itemId')=NEW.item_id;`;

export const savedCollectionsMigration: Migration = {
  id: 'official_saved_collections_v1',
  sql: `
CREATE TABLE saved_accounts (
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  external_id TEXT NOT NULL,
  account_name TEXT NOT NULL,
  credentials_enc TEXT NOT NULL,
  targets_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'connected' CHECK(status IN ('connected','needs_reauth','error')),
  granted_at INTEGER NOT NULL DEFAULT (unixepoch()*1000),
  catalog_verified_at INTEGER NOT NULL DEFAULT (unixepoch()*1000),
  last_success_at INTEGER,
  next_sync_at INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 1,
  last_error TEXT,
  PRIMARY KEY(owner_id,provider)
);
CREATE TABLE saved_managed_items (
  item_id TEXT PRIMARY KEY REFERENCES collection_items(id) ON DELETE CASCADE,
  keep_local INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE saved_members (
  owner_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  target_id TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  item_id TEXT NOT NULL REFERENCES collection_items(id) ON DELETE CASCADE,
  PRIMARY KEY(owner_id,provider,target_id,entry_id),
  FOREIGN KEY(owner_id,provider) REFERENCES saved_accounts(owner_id,provider) ON DELETE CASCADE
);
CREATE INDEX saved_members_item ON saved_members(item_id);
CREATE TABLE saved_scans (
  owner_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  revision INTEGER NOT NULL,
  target_id TEXT NOT NULL,
  cursor TEXT,
  done INTEGER NOT NULL DEFAULT 0,
  started_at INTEGER NOT NULL,
  PRIMARY KEY(owner_id,provider,target_id),
  FOREIGN KEY(owner_id,provider) REFERENCES saved_accounts(owner_id,provider) ON DELETE CASCADE
);
CREATE TABLE saved_seen_cursors (
  owner_id TEXT NOT NULL, provider TEXT NOT NULL, target_id TEXT NOT NULL, cursor TEXT NOT NULL,
  PRIMARY KEY(owner_id,provider,target_id,cursor),
  FOREIGN KEY(owner_id,provider,target_id) REFERENCES saved_scans(owner_id,provider,target_id) ON DELETE CASCADE
);
CREATE TABLE saved_snapshot (
  owner_id TEXT NOT NULL, provider TEXT NOT NULL, target_id TEXT NOT NULL, entry_id TEXT NOT NULL,
  canonical_url TEXT NOT NULL, title TEXT NOT NULL,
  PRIMARY KEY(owner_id,provider,target_id,entry_id),
  FOREIGN KEY(owner_id,provider,target_id) REFERENCES saved_scans(owner_id,provider,target_id) ON DELETE CASCADE
);
CREATE TABLE saved_hidden_items (
  owner_id TEXT NOT NULL, provider TEXT NOT NULL, canonical_url TEXT NOT NULL,
  PRIMARY KEY(owner_id,provider,canonical_url),
  FOREIGN KEY(owner_id,provider) REFERENCES saved_accounts(owner_id,provider) ON DELETE CASCADE
);
CREATE INDEX saved_ai_summary_subject ON ai_runs(subject_id) WHERE subject_type='collection' AND result IS NOT NULL;
CREATE INDEX saved_ai_summary_receipt ON idempotency_keys(json_extract(response_body,'$.result.itemId'))
  WHERE route='${summaryRoute}' AND json_valid(response_body);
${['saved_members','saved_managed_items'].map(table => `
  CREATE TRIGGER ${table}_claim_ai AFTER INSERT ON ${table} BEGIN ${retireSummary} END;
  CREATE TRIGGER ${table}_move_ai AFTER UPDATE OF item_id ON ${table} WHEN NEW.item_id<>OLD.item_id
    BEGIN ${retireSummary} END;
`).join('')}
CREATE TRIGGER saved_ai_summary_late_receipt AFTER UPDATE OF response_body ON idempotency_keys
WHEN NEW.route='${summaryRoute}' AND json_valid(NEW.response_body)
  AND EXISTS (SELECT 1 FROM collection_items i WHERE i.id=json_extract(NEW.response_body,'$.result.itemId')
    AND i.owner_id=NEW.owner_id AND ${privateSavedItem})
BEGIN
  UPDATE idempotency_keys SET response_body='${privateReceipt}' WHERE owner_id=NEW.owner_id AND key=NEW.key;
END;
`,
};
