import type { Migration } from '../db.js';

export const mailAuthorizationMigration: Migration = {
  id: 'mail_account_authorization',
  sql: `
    ALTER TABLE connections ADD COLUMN mail_auth_epoch INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE connections ADD COLUMN mail_revoke_until INTEGER NOT NULL DEFAULT 0;
    CREATE TABLE mail_oauth_states (
      state_hash TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      connection_id TEXT REFERENCES connections(id) ON DELETE CASCADE,
      verifier_enc TEXT NOT NULL,
      initial_epoch INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX mail_oauth_expiry ON mail_oauth_states(expires_at);
  `,
};
