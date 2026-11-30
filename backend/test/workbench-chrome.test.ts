import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { seedDemo1119 } from '../src/scenarios/demo-1119.js';

describe('GET /v1/workbench/chrome', () => {
  it('returns counts matching inbox, conversations, and homelab events plus appearance and assistant toggle', async () => {
    const built = await buildApp(
      loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' } as NodeJS.ProcessEnv, {
        databasePath: ':memory:',
        devAutoLogin: true,
        devRoutesEnabled: true,
      }),
    );
    try {
      await seedDemo1119(built.ctx);
      const [chromeRes, inboxRes, convRes, eventsRes] = await Promise.all([
        built.app.inject({ method: 'GET', url: '/v1/workbench/chrome' }),
        built.app.inject({ method: 'GET', url: '/v1/inbox' }),
        built.app.inject({ method: 'GET', url: '/v1/conversations' }),
        built.app.inject({ method: 'GET', url: '/v1/homelab/events' }),
      ]);
      expect(chromeRes.statusCode).toBe(200);
      const chrome = chromeRes.json();
      expect(chrome.badges).toEqual({
        pendingInbox: inboxRes.json().counts.pending,
        unreadConversations: convRes.json().counts.unread,
        pendingAlerts: eventsRes.json().counts.pending,
        pendingAssistantDecisions: 0,
      });
      expect(chrome.appearance).toBe('light');
      expect(chrome.assistantEnabled).toBe(true);

      const patchSettings = await built.app.inject({
        method: 'PATCH',
        url: '/v1/settings',
        headers: { 'idempotency-key': 'chrome-test-appearance' },
        payload: { appearance: 'dark', housebot: { color: 'moss', expression: 'sleepy', accessories: ['sprout', 'pin'] } },
      });
      expect(patchSettings.statusCode).toBe(200);

      const patchAi = await built.app.inject({
        method: 'PUT',
        url: '/v1/ai/assistant/prefs',
        headers: { 'idempotency-key': 'chrome-test-ai' },
        payload: { enabled: false },
      });
      expect(patchAi.statusCode).toBe(200);

      const updated = (await built.app.inject({ method: 'GET', url: '/v1/workbench/chrome' })).json();
      expect(updated.appearance).toBe('dark');
      expect((await built.app.inject({ method: 'GET', url: '/v1/settings' })).json().housebot)
        .toEqual({ color: 'moss', expression: 'sleepy', accessories: ['sprout', 'pin'] });
      expect(updated.assistantEnabled).toBe(false);
    } finally {
      await built.close();
    }
  });

  it('requires authentication', async () => {
    const built = await buildApp(
      loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' } as NodeJS.ProcessEnv, {
        databasePath: ':memory:',
        devAutoLogin: false,
      }),
    );
    try {
      const res = await built.app.inject({ method: 'GET', url: '/v1/workbench/chrome' });
      expect(res.statusCode).toBe(401);
    } finally {
      await built.close();
    }
  });
});
