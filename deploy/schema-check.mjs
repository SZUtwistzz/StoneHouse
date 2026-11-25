// Executes in an offline container. Only the copy phase sees the read-only source.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { DatabaseSync, backup } from 'node:sqlite';

const databasePath = '/check/mail.db';
if (process.argv[2] === 'copy') {
  const source = new DatabaseSync('/source/mail.db', { readOnly: true });
  try { await backup(source, databasePath); } finally { source.close(); }
} else if (process.argv[2] === 'read') {
  const { buildApp } = await import('./dist/app.js');
  const { loadConfig } = await import('./dist/config.js');
  const { ProviderMailGateway } = await import('./dist/connectors/mail/gateway.js');
  const { createSession } = await import('./dist/modules/auth/routes.js');
  const config = loadConfig({
    NODE_ENV: 'production', DATABASE_PATH: databasePath, LOG_LEVEL: 'silent',
    CREDENTIALS_KEY: randomBytes(32).toString('base64'),
  }, { cookieSecure: false });
  const service = await buildApp(config, {
    mail: new ProviderMailGateway(() => null),
    chatDatabasePath: '/check/rehearsal-chat.db',
  });
  try {
    const { db } = service.ctx;
    assert.ok(db.chatStorageReady, 'synthetic chat storage unavailable');
    assert.equal(Object.values(db.get('PRAGMA main.quick_check'))[0], 'ok');
    assert.equal(Object.values(db.get('PRAGMA chat_data.quick_check'))[0], 'ok');
    const owner = db.get('SELECT id FROM owners ORDER BY created_at LIMIT 1');
    assert.ok(owner, 'source copy is missing the workbench owner');
    const counts = ['owners', 'tasks', 'connections'].map(table =>
      db.get('SELECT count(*) AS n FROM ' + table).n);
    const baseline = '/check/counts.json';
    if (existsSync(baseline)) assert.deepEqual(counts, JSON.parse(readFileSync(baseline, 'utf8')));
    else writeFileSync(baseline, JSON.stringify(counts));
    const session = createSession(service.ctx, owner.id, 'device', '隔离发布核验');
    for (const url of ['/v1/auth/session', '/v1/today', '/v1/tasks', '/v1/mail', '/v1/conversations']) {
      const response = await service.app.inject({
        method: 'GET', url, headers: { host: 'localhost:5175', authorization: 'Bearer ' + session.token },
      });
      assert.equal(response.statusCode, 200, url);
    }
  } finally {
    await service.close();
  }
} else throw new Error('Unknown release check');
