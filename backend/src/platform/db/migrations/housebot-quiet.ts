import type { Migration } from '../db.js';

export const housebotQuietMigration: Migration = {
  id: 'housebot_quiet_digest_v1',
  sql: `
    -- Board notifications have no task. Rebuild the two related tables together so
    -- historical device IDs, in-flight leases, Apple receipts and opens survive.
    DROP TRIGGER ops_assistant_fanout;
    DROP TRIGGER ops_assistant_finish;
    DROP TRIGGER ops_assistant_revoke;
    CREATE TABLE housebot_next_outbox (
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
      task_id TEXT REFERENCES personal_agent_tasks(task_id) ON DELETE CASCADE, message TEXT NOT NULL,
      created_at INTEGER NOT NULL, delivered_at INTEGER,
      kind TEXT NOT NULL DEFAULT 'task' CHECK(kind IN ('task','discovery','suggestion','digest')),
      quiet_until INTEGER, watch_event_seq INTEGER, urgent_at INTEGER, suggestion_key TEXT,
      CHECK(watch_event_seq IS NULL OR kind='task'),
      CHECK((kind='task')=(task_id IS NOT NULL))
    );
    INSERT INTO housebot_next_outbox(id,owner_id,task_id,message,created_at,delivered_at)
      SELECT id,owner_id,task_id,message,created_at,delivered_at FROM personal_agent_outbox;
    CREATE TABLE housebot_next_deliveries (
      id TEXT PRIMARY KEY, outbox_id TEXT NOT NULL REFERENCES housebot_next_outbox(id) ON DELETE CASCADE,
      device_id TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
      due_at INTEGER NOT NULL DEFAULT 0, lease TEXT, lease_until INTEGER NOT NULL DEFAULT 0,
      accepted_at INTEGER, opened_at INTEGER, digest_id TEXT, digest_joined_in_flight_at INTEGER, UNIQUE(outbox_id,device_id)
    );
    INSERT INTO housebot_next_deliveries(id,outbox_id,device_id,state,attempts,due_at,lease,lease_until,accepted_at,opened_at)
      SELECT id,outbox_id,device_id,state,attempts,due_at,lease,lease_until,accepted_at,opened_at FROM ops_assistant_deliveries;
    DROP TABLE ops_assistant_deliveries;
    DROP TABLE personal_agent_outbox;
    ALTER TABLE housebot_next_outbox RENAME TO personal_agent_outbox;
    ALTER TABLE housebot_next_deliveries RENAME TO ops_assistant_deliveries;
    CREATE INDEX personal_agent_outbox_due ON personal_agent_outbox(delivered_at,created_at);
    CREATE INDEX housebot_notice_window ON personal_agent_outbox(owner_id,created_at);
    CREATE UNIQUE INDEX housebot_notice_watch ON personal_agent_outbox(owner_id,task_id,watch_event_seq) WHERE watch_event_seq IS NOT NULL;
    CREATE INDEX ops_assistant_pending ON ops_assistant_deliveries(state,due_at,lease_until);
    CREATE INDEX ops_assistant_digest_members ON ops_assistant_deliveries(digest_id) WHERE digest_id IS NOT NULL;
    CREATE TRIGGER ops_assistant_fanout AFTER INSERT ON personal_agent_outbox WHEN NEW.kind!='digest' BEGIN
      INSERT INTO ops_assistant_deliveries(id,outbox_id,device_id,state)
        SELECT lower(hex(randomblob(16))), NEW.id, id,
          CASE WHEN NEW.kind='task' AND NEW.quiet_until IS NULL THEN 'pending' ELSE 'scheduled' END
        FROM ops_assistant_devices WHERE owner_id=NEW.owner_id AND sealed IS NOT NULL;
    END;
    CREATE TRIGGER ops_assistant_revoke AFTER UPDATE ON ops_assistant_devices
      WHEN OLD.sealed IS NOT NULL AND (NEW.sealed IS NULL OR NEW.id!=OLD.id) BEGIN
      UPDATE ops_assistant_deliveries SET state='revoked',lease_until=0
        WHERE device_id=OLD.id AND state IN ('pending','scheduled');
    END;
    CREATE TRIGGER ops_assistant_finish AFTER UPDATE OF state ON ops_assistant_deliveries
      WHEN NEW.state IN ('revoked','accepted','withdrawn') BEGIN
      UPDATE personal_agent_outbox SET delivered_at=(SELECT MAX(accepted_at) FROM ops_assistant_deliveries WHERE outbox_id=NEW.outbox_id)
        WHERE id=NEW.outbox_id AND NOT EXISTS (SELECT 1 FROM ops_assistant_deliveries
          WHERE outbox_id=NEW.outbox_id AND state IN ('pending','scheduled'));
    END;
  `,
};
