import { afterEach, expect, it, vi } from 'vitest';
import type { AppConfig } from '../src/config.js';

const { build } = vi.hoisted(() => ({ build: vi.fn<(config: AppConfig) => never>() }));
vi.mock('../src/app.js', () => ({ buildApp: build }));
vi.mock('node:fs', async (original) => ({
  ...await original<typeof import('node:fs')>(),
  readFileSync: (path: string) => path === '/data/owner-totp'
    ? 'A'.repeat(32) : Buffer.alloc(32, 1).toString('base64'),
}));
afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); build.mockReset(); });

it.each([{ mode: '0', secure: false }, { mode: '1', secure: true }])(
  'configures browser cookies for cloud mode $mode on a loopback-only listener',
  async ({ mode, secure }) => {
    vi.stubEnv('STONE_HOUSE_CLOUD', '1');
    vi.stubEnv('STONE_HOUSE_PUBLIC', mode);
    build.mockImplementation(() => { throw Error('configuration captured'); });
    await expect(import('../src/cli/cloud-mail.js')).rejects.toThrow('configuration captured');
    expect(build.mock.calls[0]?.[0]).toMatchObject({ host: '127.0.0.1', port: 5175, cookieSecure: secure });
  },
);
