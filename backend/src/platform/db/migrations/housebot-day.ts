import type { Migration } from '../db.js';

export const housebotDayMigration: Migration = {
  id: 'housebot_beijing_day_settings_v1',
  sql: `
    CREATE TABLE personal_agent_day_settings(
      owner_id TEXT PRIMARY KEY REFERENCES owners(id) ON DELETE CASCADE,
      dreaming_enabled INTEGER NOT NULL DEFAULT 1, dream_at TEXT NOT NULL DEFAULT '04:00',
      quiet_enabled INTEGER NOT NULL DEFAULT 1, quiet_start TEXT NOT NULL DEFAULT '23:00',
      quiet_end TEXT NOT NULL DEFAULT '07:30', version INTEGER NOT NULL DEFAULT 1
    );
    ALTER TABLE ai_model_charges ADD COLUMN meter_started_at INTEGER;
    ALTER TABLE ai_model_charges ADD COLUMN meter_elapsed_ms INTEGER;
  `,
};
