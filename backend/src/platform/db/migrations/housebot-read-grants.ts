import type { Migration } from '../db.js';

// Existing sources start at generation zero. Retain only opaque local keys and a
// counter when a grant is withdrawn, even if the account or mail is recreated.
export const housebotReadGrantsMigration: Migration = {
  id: 'housebot_read_grants_v1',
  sql: `CREATE TABLE housebot_read_generations (
    owner_id TEXT NOT NULL,kind TEXT NOT NULL,source_id TEXT NOT NULL,generation INTEGER NOT NULL,
    PRIMARY KEY(owner_id,kind,source_id)
  );
  CREATE TABLE housebot_expired_mail (
    owner_id TEXT NOT NULL, source_id TEXT NOT NULL, account_id TEXT NOT NULL, provider_id_hash TEXT NOT NULL,
    generation TEXT NOT NULL, account_generation TEXT NOT NULL,
    PRIMARY KEY(owner_id,source_id)
  );
  CREATE INDEX housebot_expired_mail_remote ON housebot_expired_mail(owner_id,account_id,provider_id_hash);
  CREATE TRIGGER housebot_expired_mail_deleted AFTER DELETE ON mail_messages BEGIN
    DELETE FROM housebot_expired_mail WHERE owner_id=OLD.owner_id AND source_id=OLD.id;
  END;
  CREATE TRIGGER housebot_expired_mail_restored AFTER INSERT ON mail_messages BEGIN
    DELETE FROM housebot_expired_mail WHERE owner_id=NEW.owner_id AND source_id=NEW.id;
  END;
  ${[
    ['connections', 'account', 'DELETE', ''],
    [
      'connections',
      'account',
      'UPDATE OF can_read,status',
      "WHEN OLD.can_read=1 AND (NEW.can_read=0 OR (OLD.status NOT IN ('disconnected','needs_reauth','unverified') AND NEW.status IN ('disconnected','needs_reauth','unverified')))",
    ],
    ['mail_messages', 'email', 'DELETE', ''],
    [
      'mail_messages',
      'email',
      'UPDATE OF body_state',
      "WHEN OLD.body_state<>'removed' AND NEW.body_state='removed'",
    ],
    ['collection_items', 'collection', 'DELETE', ''],
    ['health_daily', 'health', 'DELETE', '', "OLD.day||'/'||OLD.source"],
    ['health_hourly', 'hour', 'DELETE', '', "OLD.day||'/'||OLD.source||'/'||OLD.hour"],
    [
      'footprint_points',
      'track',
      'DELETE',
      `WHEN NOT EXISTS (SELECT 1 FROM footprint_points WHERE owner_id=OLD.owner_id
      AND ts >= ((OLD.ts+28800000)/86400000)*86400000-28800000 AND ts < ((OLD.ts+28800000)/86400000+1)*86400000-28800000)`,
      "date(OLD.ts/1000,'unixepoch','+8 hours')",
    ],
    ['footprint_trips', 'trip', 'UPDATE OF hidden', 'WHEN OLD.hidden=0 AND NEW.hidden=1'],
    ['journal_entries', 'journal', 'DELETE', ''],
    ['footprint_places', 'place', 'DELETE', ''],
    ['footprint_trips', 'trip', 'DELETE', ''],
  ]
    .map(
      ([
        table,
        kind,
        op,
        when,
        sourceId = 'OLD.id',
      ]) => `CREATE TRIGGER housebot_${table}_${op!.split(' ')[0]} AFTER ${op} ON ${table} ${when} BEGIN
    INSERT INTO housebot_read_generations VALUES(OLD.owner_id,'${kind}',${sourceId},1)
    ON CONFLICT(owner_id,kind,source_id) DO UPDATE SET generation=generation+1;
    END;`,
    )
    .join('\n')}`,
};
