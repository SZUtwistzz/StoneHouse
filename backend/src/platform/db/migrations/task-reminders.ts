import type { Migration } from '../db.js';

// `reminded_for` is the reminder moment HouseBot already announced. A changed due time or offset
// yields a new moment, so the todo is reminded once more at the new time and never again otherwise.
export const taskReminderMigration: Migration = {
  id: 'task_reminder_fires_v1',
  sql: `
    ALTER TABLE tasks ADD COLUMN reminded_for INTEGER;
    ALTER TABLE tasks ADD COLUMN reminded_at INTEGER;
    CREATE INDEX tasks_reminder_due ON tasks(owner_id, completed, due_at) WHERE reminder_offset_minutes IS NOT NULL;
  `,
};
