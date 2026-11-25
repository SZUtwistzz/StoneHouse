/**
 * Creates the single owner account (production / fresh databases), or resets its password.
 *   OWNER_NAME="Russell" npm run owner:create      # prompts for the password (not echoed)
 */
import { askHidden } from './prompt.js';
import { Db, migrate } from '../platform/db/db.js';
import { migrations } from '../platform/db/migrations/index.js';
import { hashPassword } from '../platform/crypto.js';
import { newId } from '../platform/ids.js';
import { loadConfig } from '../config.js';

const config = loadConfig();
const db = new Db(config.databasePath);
migrate(db, migrations);
const pw = await askHidden('Owner password (min 12 chars): ');
if (pw.length < 12) {
  console.error('Password too short.');
  process.exit(1);
}
if ((await askHidden('Repeat password: ')) !== pw) {
  console.error('Passwords do not match.');
  process.exit(1);
}
const hash = await hashPassword(pw);
const message = db.tx(() => {
  const existing = db.get<{ id: string }>('SELECT id FROM owners ORDER BY created_at LIMIT 1');
  if (existing) {
    db.run('UPDATE owners SET password_hash = ? WHERE id = ?', [hash, existing.id]);
    db.run('UPDATE sessions SET revoked_at = ? WHERE owner_id = ? AND revoked_at IS NULL', [Date.now(), existing.id]);
    return 'Password updated; all existing sessions were signed out.';
  }
  db.run('INSERT INTO owners (id, display_name, password_hash, created_at) VALUES (?, ?, ?, ?)', [newId('own'), process.env.OWNER_NAME ?? '我', hash, Date.now()]);
  return 'Owner created.';
});
console.log(message);
db.close();
