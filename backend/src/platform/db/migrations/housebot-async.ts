import type { Migration } from '../db.js';

export const housebotAsyncMigration: Migration = {
  id: 'housebot_async_proposal_and_delivery',
  sql: `
    ALTER TABLE ai_proposals ADD COLUMN origin TEXT NOT NULL DEFAULT 'chat'
      CHECK (origin IN ('chat','background'));
    UPDATE ai_proposals SET origin='background'
      WHERE id IN (SELECT proposal_id FROM personal_agent_suggestions
                   UNION ALL SELECT proposal_id FROM personal_agent_effects WHERE proposal_id IS NOT NULL);
    UPDATE ai_proposals SET expires_at=created_at+7*24*60*60*1000
      WHERE origin='background' AND status='pending' AND expires_at=created_at+5*60*1000;

    ALTER TABLE personal_agent_candidates ADD COLUMN prepared_task_version INTEGER;
    UPDATE personal_agent_candidates SET prepared_task_version=task_version;
    ALTER TABLE personal_agent_candidates ADD COLUMN outcome_handled INTEGER NOT NULL DEFAULT 0;
    CREATE INDEX personal_agent_candidate_outcomes ON personal_agent_candidates(owner_id,review_retry_at)
      WHERE outcome_handled=0 AND status IN ('ready','unreviewed','needs_repair');
  `,
};
