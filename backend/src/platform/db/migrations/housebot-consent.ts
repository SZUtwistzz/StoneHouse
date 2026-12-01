import type { Migration } from '../db.js';

export const housebotConsent: Migration = {
  id: 'housebot_owner_consent',
  sql: `
CREATE TABLE subscription_overrides (
  subscription_id TEXT PRIMARY KEY REFERENCES subscriptions(id) ON DELETE CASCADE,
  amount_cents INTEGER CHECK (amount_cents BETWEEN 1 AND 10000000),
  next_renewal_date TEXT
);
CREATE TABLE personal_agent_suggestions (
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  logical_key TEXT NOT NULL,
  proposal_id TEXT NOT NULL REFERENCES ai_proposals(id),
  PRIMARY KEY(owner_id, logical_key)
);
ALTER TABLE personal_agent_preferences ADD COLUMN source_refs TEXT NOT NULL DEFAULT '[]';
ALTER TABLE ai_action_audit ADD COLUMN state_hash TEXT;
ALTER TABLE personal_agent_tasks ADD COLUMN instruction_source_refs TEXT NOT NULL DEFAULT '[]';
ALTER TABLE personal_agent_tasks ADD COLUMN owner_public_instruction TEXT;
ALTER TABLE personal_agent_tasks ADD COLUMN source_title TEXT;
ALTER TABLE personal_agent_tasks ADD COLUMN awaiting_effect_id TEXT;
UPDATE personal_agent_tasks SET awaiting_effect_id=(
  SELECT e.id FROM personal_agent_effects e WHERE e.task_id=personal_agent_tasks.task_id ORDER BY e.rowid DESC LIMIT 1
) WHERE state='waiting' AND next_at IS NULL AND question IS NULL AND reason LIKE '工作台操作 %';
`,
};
