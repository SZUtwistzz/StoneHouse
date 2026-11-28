import { randomBytes } from 'node:crypto';
import { Secret, TOTP } from 'otpauth';
import { expect, it, vi } from 'vitest';

it('keeps the SSH workbench and requires a separately verified session on the public domain', async () => {
  vi.stubEnv('STONE_HOUSE_CLOUD', '1');
  vi.stubEnv('STONE_HOUSE_PUBLIC', '0');
  vi.resetModules();
  const { buildApp } = await import('../src/app.js');
  const { loadConfig } = await import('../src/config.js');
  const { ProviderMailGateway } = await import('../src/connectors/mail/gateway.js');
  const { hashPassword } = await import('../src/platform/crypto.js');
  const totp = new TOTP({ secret: new Secret({ size: 20 }) });
  const config = loadConfig({
    NODE_ENV: 'production', DATABASE_PATH: ':memory:', LOG_LEVEL: 'silent',
    CREDENTIALS_KEY: randomBytes(32).toString('base64'),
  }, { cookieSecure: false });
  const service = await buildApp({ ...config, domainTotp: totp.secret.base32 }, { mail: new ProviderMailGateway(() => null) });
  const privateHost = 'localhost:5175';
  const domain = 'stonehousedesk.cn';
  const password = randomBytes(24).toString('hex');
  const login = (host: string, otp?: string) => service.app.inject({
    method: 'POST', url: '/v1/auth/login', headers: { host },
    payload: { password, otp, deviceName: 'Browser', mode: 'cookie' },
  });
  const session = (host: string, cookie?: string) => service.app.inject({
    method: 'GET', url: '/v1/auth/session', headers: cookie ? { host, cookie } : { host },
  });
  try {
    service.ctx.db.run('INSERT INTO owners(id,display_name,password_hash,created_at) VALUES(?,?,?,?)',
      ['owner', 'Test', await hashPassword(password), Date.now()]);
    const privateLogin = await login(privateHost);
    expect(privateLogin.statusCode).toBe(200);
    const privateCookie = String(privateLogin.headers['set-cookie']).split(';')[0]!;
    expect((await session(privateHost, privateCookie)).statusCode).toBe(200);
    expect((await session(domain)).statusCode).toBe(401);
    expect((await session(domain, privateCookie)).statusCode).toBe(401);
    expect((await login(domain)).json().error.code).toBe('SECOND_FACTOR_REQUIRED');
    const otp = totp.generate();
    const publicLogin = await login(domain, otp);
    expect(publicLogin.statusCode).toBe(200);
    expect(publicLogin.headers['set-cookie']).toMatch(/; Secure/i);
    expect(publicLogin.headers['set-cookie']).toMatch(/; HttpOnly/i);
    const publicCookie = String(publicLogin.headers['set-cookie']).split(';')[0]!;
    expect((await session(domain, publicCookie)).json().owner.id).toBe('owner');
    expect((await login(domain, otp)).statusCode).toBe(401);
    expect((await service.app.inject({ method: 'GET', url: '/v1/auth/session',
      headers: { host: domain, cookie: publicCookie, origin: 'http://localhost:5175' } })).statusCode).toBe(403);
    const anonCallback = await service.app.inject({ method: 'GET', url: '/v1/mail/oauth/google/callback',
      headers: { host: domain } });
    expect(anonCallback.statusCode).toBe(303);
    expect(anonCallback.headers.location).toBe('/connections?mail=expired');
    const anonFeishuCallback = await service.app.inject({ method: 'GET', url: '/v1/chat/oauth/feishu/callback',
      headers: { host: domain } });
    expect(anonFeishuCallback.statusCode).toBe(303);
    expect(anonFeishuCallback.headers.location).toBe('/connections?feishu=expired');
    expect((await service.app.inject({ method: 'GET', url: '/v1/collections/saved-accounts/youtube/callback',
      headers: { host: domain } })).statusCode).toBe(404);
    expect((await service.app.inject({ method: 'POST', url: '/v1/auth/logout',
      headers: { host: domain, cookie: publicCookie } })).statusCode).toBe(200);
    expect((await session(domain, publicCookie)).statusCode).toBe(401);
    expect((await session(privateHost, privateCookie)).statusCode).toBe(200);
  } finally {
    await service.close();
    vi.unstubAllEnvs();
  }
});

it('blocks homelab heartbeat on the public domain and enforces homelab-only token auth on the private host', async () => {
  vi.stubEnv('STONE_HOUSE_CLOUD', '1');
  vi.stubEnv('STONE_HOUSE_PUBLIC', '0');
  vi.resetModules();
  const { buildApp } = await import('../src/app.js');
  const { loadConfig } = await import('../src/config.js');
  const { ProviderMailGateway } = await import('../src/connectors/mail/gateway.js');
  const { hashPassword } = await import('../src/platform/crypto.js');
  const totp = new TOTP({ secret: new Secret({ size: 20 }) });
  const config = loadConfig({
    NODE_ENV: 'production', DATABASE_PATH: ':memory:', LOG_LEVEL: 'silent',
    CREDENTIALS_KEY: randomBytes(32).toString('base64'),
  }, { cookieSecure: false });
  const service = await buildApp({ ...config, domainTotp: totp.secret.base32 }, { mail: new ProviderMailGateway(() => null) });
  const privateHost = 'localhost:5175';
  const domain = 'stonehousedesk.cn';
  const password = randomBytes(24).toString('hex');
  const payload = {
    device: { key: 'sg-node', name: '新加坡测试节点', kind: 'server' },
    cpuPercent: 14.5,
    memUsedGb: 1.2,
    memTotalGb: 4,
    apps: [{ key: 'probe-app', name: '测试探针应用', status: 'up', latencyMs: 6, portLabel: '本机健康接口' }],
  };
  try {
    service.ctx.db.run('INSERT INTO owners(id,display_name,password_hash,created_at) VALUES(?,?,?,?)',
      ['owner', 'Test', await hashPassword(password), Date.now()]);
    const privateLogin = await service.app.inject({
      method: 'POST', url: '/v1/auth/login', headers: { host: privateHost },
      payload: { password, deviceName: 'Private CLI', mode: 'cookie' },
    });
    expect(privateLogin.statusCode).toBe(200);
    const privateCookie = String(privateLogin.headers['set-cookie']).split(';')[0]!;

    const createToken = (name: string, scopes: string[], key: string) => service.app.inject({
      method: 'POST', url: '/v1/ingest-tokens',
      headers: { host: privateHost, cookie: privateCookie, 'idempotency-key': key },
      payload: { name, scopes },
    });
    const homelabRes = await createToken('homelab-only', ['homelab'], 'itk-homelab-domain-test');
    expect(homelabRes.statusCode).toBe(201);
    const homelabToken = homelabRes.json() as { id: string; token: string };

    const healthRes = await createToken('health-only', ['health'], 'itk-health-domain-test');
    expect(healthRes.statusCode).toBe(201);
    const healthToken = healthRes.json() as { id: string; token: string };

    // Public domain blocks machine ingest even with a valid homelab token.
    const pubNoAuth = await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/heartbeat', headers: { host: domain }, payload,
    });
    expect(pubNoAuth.statusCode).toBe(404);
    const pubWithAuth = await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/heartbeat',
      headers: { host: domain, authorization: `Bearer ${homelabToken.token}` }, payload,
    });
    expect(pubWithAuth.statusCode).toBe(404);
    const pubProxy = await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/proxy',
      headers: { host: domain, authorization: `Bearer ${homelabToken.token}` }, payload: { routes: [] },
    });
    expect(pubProxy.statusCode).toBe(404);
    const pubPending = await service.app.inject({
      method: 'GET', url: '/v1/ingest/homelab/proxy/pending',
      headers: { host: domain, authorization: `Bearer ${homelabToken.token}` },
    });
    expect(pubPending.statusCode).toBe(404);

    // Private host requires a valid homelab-scoped token.
    expect((await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/heartbeat', headers: { host: privateHost }, payload,
    })).statusCode).toBe(401);
    const wrongScope = await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/heartbeat',
      headers: { host: privateHost, authorization: `Bearer ${healthToken.token}` }, payload,
    });
    expect(wrongScope.statusCode).toBe(403);
    expect(wrongScope.json().error.code).toBe('TOKEN_SCOPE');

    // Valid homelab-only token succeeds on private host and populates /devices and /apps.
    const accepted = await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/heartbeat',
      headers: { host: privateHost, authorization: `Bearer ${homelabToken.token}` }, payload,
    });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json()).toEqual({ ok: true, accepted: 2 });

    const devices = await service.app.inject({
      method: 'GET', url: '/v1/homelab/devices', headers: { host: privateHost, cookie: privateCookie },
    });
    expect(devices.statusCode).toBe(200);
    expect(devices.json().items).toHaveLength(1);
    expect(devices.json().items[0]).toMatchObject({ name: '新加坡测试节点', status: 'online', demo: false });

    const apps = await service.app.inject({
      method: 'GET', url: '/v1/homelab/apps', headers: { host: privateHost, cookie: privateCookie },
    });
    expect(apps.statusCode).toBe(200);
    expect(apps.json().items).toHaveLength(1);
    expect(apps.json().items[0]).toMatchObject({ name: '测试探针应用', status: 'up', demo: false });

    // Revoking the token immediately blocks subsequent heartbeats on the private host.
    expect((await service.app.inject({
      method: 'DELETE', url: `/v1/ingest-tokens/${homelabToken.id}`,
      headers: { host: privateHost, cookie: privateCookie },
    })).statusCode).toBe(200);
    expect((await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/heartbeat',
      headers: { host: privateHost, authorization: `Bearer ${homelabToken.token}` }, payload,
    })).statusCode).toBe(401);
  } finally {
    await service.close();
    vi.unstubAllEnvs();
  }
});

it('blocks homelab samples and events ingest on the public domain and enforces homelab-only token auth on the private host', async () => {
  vi.stubEnv('STONE_HOUSE_CLOUD', '1');
  vi.stubEnv('STONE_HOUSE_PUBLIC', '0');
  vi.resetModules();
  const { buildApp } = await import('../src/app.js');
  const { loadConfig } = await import('../src/config.js');
  const { ProviderMailGateway } = await import('../src/connectors/mail/gateway.js');
  const { hashPassword } = await import('../src/platform/crypto.js');
  const totp = new TOTP({ secret: new Secret({ size: 20 }) });
  const config = loadConfig({
    NODE_ENV: 'production', DATABASE_PATH: ':memory:', LOG_LEVEL: 'silent',
    CREDENTIALS_KEY: randomBytes(32).toString('base64'),
  }, { cookieSecure: false });
  const service = await buildApp({ ...config, domainTotp: totp.secret.base32 }, { mail: new ProviderMailGateway(() => null) });
  const privateHost = 'localhost:5175';
  const domain = 'stonehousedesk.cn';
  const password = randomBytes(24).toString('hex');
  const samplePayload = {
    series: [{
      key: 'custom:edge-gw.p99_s',
      points: [
        { at: '2026-11-21T14:08:00+08:00', value: 1.42 },
        { at: '2026-11-21T06:11:00Z', value: 1.85 },
        { at: '2026-11-21T14:20:00+08:00', value: 0.16 },
      ],
    }],
  };
  const eventPayload = {
    events: [
      {
        fingerprint: 'domain-samples-linked',
        status: 'firing',
        title: '网关延迟异常',
        service: 'edge-gw',
        metric: 'p99 延迟',
        unit: 's',
        series: 'custom:edge-gw.p99_s',
        at: '2026-11-21T14:08:00+08:00',
      },
      {
        fingerprint: 'domain-samples-linked',
        status: 'resolved',
        title: '网关延迟异常',
        at: '2026-11-21T14:20:00+08:00',
      },
      {
        fingerprint: 'domain-samples-unlinked',
        status: 'firing',
        title: '无曲线事件',
        service: 'edge-gw',
        at: '2026-11-21T14:08:00+08:00',
      },
    ],
  };
  try {
    service.ctx.db.run('INSERT INTO owners(id,display_name,password_hash,created_at) VALUES(?,?,?,?)',
      ['owner', 'Test', await hashPassword(password), Date.now()]);
    const privateLogin = await service.app.inject({
      method: 'POST', url: '/v1/auth/login', headers: { host: privateHost },
      payload: { password, deviceName: 'Private CLI', mode: 'cookie' },
    });
    expect(privateLogin.statusCode).toBe(200);
    const privateCookie = String(privateLogin.headers['set-cookie']).split(';')[0]!;

    const createToken = (name: string, scopes: string[], key: string) => service.app.inject({
      method: 'POST', url: '/v1/ingest-tokens',
      headers: { host: privateHost, cookie: privateCookie, 'idempotency-key': key },
      payload: { name, scopes },
    });
    const homelabRes = await createToken('homelab-samples-only', ['homelab'], 'itk-samples-homelab-test');
    expect(homelabRes.statusCode).toBe(201);
    const homelabToken = homelabRes.json() as { id: string; token: string };

    const healthRes = await createToken('health-only', ['health'], 'itk-samples-health-test');
    expect(healthRes.statusCode).toBe(201);
    const healthToken = healthRes.json() as { id: string; token: string };

    // Public domain returns 404 for /samples and /events even with a valid homelab token.
    expect((await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/samples', headers: { host: domain }, payload: samplePayload,
    })).statusCode).toBe(404);
    expect((await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/samples',
      headers: { host: domain, authorization: `Bearer ${homelabToken.token}` }, payload: samplePayload,
    })).statusCode).toBe(404);
    expect((await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/events', headers: { host: domain }, payload: eventPayload,
    })).statusCode).toBe(404);
    expect((await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/events',
      headers: { host: domain, authorization: `Bearer ${homelabToken.token}` }, payload: eventPayload,
    })).statusCode).toBe(404);

    // Private host requires valid homelab scope for both /samples and /events.
    expect((await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/samples', headers: { host: privateHost }, payload: samplePayload,
    })).statusCode).toBe(401);
    expect((await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/events', headers: { host: privateHost }, payload: eventPayload,
    })).statusCode).toBe(401);
    const wrongScope = await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/samples',
      headers: { host: privateHost, authorization: `Bearer ${healthToken.token}` }, payload: samplePayload,
    });
    expect(wrongScope.statusCode).toBe(403);
    expect(wrongScope.json().error.code).toBe('TOKEN_SCOPE');
    const wrongEventsScope = await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/events',
      headers: { host: privateHost, authorization: `Bearer ${healthToken.token}` }, payload: eventPayload,
    });
    expect(wrongEventsScope.statusCode).toBe(403);
    expect(wrongEventsScope.json().error.code).toBe('TOKEN_SCOPE');

    // Valid homelab token ingests samples + events on private host; linked event gets trend, unlinked stays null.
    const samplesRes = await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/samples',
      headers: { host: privateHost, authorization: `Bearer ${homelabToken.token}` }, payload: samplePayload,
    });
    expect(samplesRes.statusCode).toBe(200);
    expect(samplesRes.json()).toEqual({ ok: true, accepted: 3 });

    const eventsRes = await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/events',
      headers: { host: privateHost, authorization: `Bearer ${homelabToken.token}` }, payload: eventPayload,
    });
    expect(eventsRes.statusCode).toBe(200);

    const eventsList = await service.app.inject({
      method: 'GET', url: '/v1/homelab/events?hours=720', headers: { host: privateHost, cookie: privateCookie },
    });
    expect(eventsList.statusCode).toBe(200);
    const items = eventsList.json().items as Array<{ id: string; title: string }>;
    const linked = items.find((e) => e.title === '网关延迟异常')!;
    const unlinked = items.find((e) => e.title === '无曲线事件')!;

    const linkedDetail = (await service.app.inject({
      method: 'GET', url: `/v1/homelab/events/${linked.id}`, headers: { host: privateHost, cookie: privateCookie },
    })).json();
    expect(linkedDetail.trend.points.map((p: any) => [p.time, p.value])).toEqual([
      ['14:08', 1.42],
      ['14:11', 1.85],
      ['14:20', 0.16],
    ]);
    const unlinkedDetail = (await service.app.inject({
      method: 'GET', url: `/v1/homelab/events/${unlinked.id}`, headers: { host: privateHost, cookie: privateCookie },
    })).json();
    expect(unlinkedDetail.trend).toBeNull();

    // Revoking immediately rejects further sample and event uploads on private host.
    expect((await service.app.inject({
      method: 'DELETE', url: `/v1/ingest-tokens/${homelabToken.id}`,
      headers: { host: privateHost, cookie: privateCookie },
    })).statusCode).toBe(200);
    expect((await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/samples',
      headers: { host: privateHost, authorization: `Bearer ${homelabToken.token}` }, payload: samplePayload,
    })).statusCode).toBe(401);
    expect((await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/events',
      headers: { host: privateHost, authorization: `Bearer ${homelabToken.token}` }, payload: eventPayload,
    })).statusCode).toBe(401);
  } finally {
    await service.close();
    vi.unstubAllEnvs();
  }
});

it('blocks homelab network ingest on the public domain, enforces homelab-only token auth on the private host, and preserves tailnet rows on paths-only writes', async () => {
  vi.stubEnv('STONE_HOUSE_CLOUD', '1');
  vi.stubEnv('STONE_HOUSE_PUBLIC', '0');
  vi.resetModules();
  const { buildApp } = await import('../src/app.js');
  const { loadConfig } = await import('../src/config.js');
  const { ProviderMailGateway } = await import('../src/connectors/mail/gateway.js');
  const { hashPassword } = await import('../src/platform/crypto.js');
  const totp = new TOTP({ secret: new Secret({ size: 20 }) });
  const config = loadConfig({
    NODE_ENV: 'production', DATABASE_PATH: ':memory:', LOG_LEVEL: 'silent',
    CREDENTIALS_KEY: randomBytes(32).toString('base64'),
  }, { cookieSecure: false });
  const service = await buildApp({ ...config, domainTotp: totp.secret.base32 }, { mail: new ProviderMailGateway(() => null) });
  const privateHost = 'localhost:5175';
  const domain = 'stonehousedesk.cn';
  const password = randomBytes(24).toString('hex');
  const tailnetPayload = {
    at: '2026-11-21T15:00:00+08:00',
    tailnet: [{
      key: 'ts-sg',
      name: '新加坡节点',
      connection: 'direct',
      pathLabel: '直连点对点',
      lastHandshakeAt: '2026-11-21T14:59:50+08:00',
      latencyMs: 9,
    }],
  };
  const pathsPayload = {
    at: '2026-11-21T15:05:00+08:00',
    paths: [
      { key: 'main', name: '主路由', role: '家庭出口网关', isExit: false, status: 'ok', latencyMs: 11 },
      { key: 'proxy', name: '代理服务', role: '分流策略通道（只读）', isExit: true, status: 'ok', latencyMs: 37 },
    ],
  };
  try {
    service.ctx.db.run('INSERT INTO owners(id,display_name,password_hash,created_at) VALUES(?,?,?,?)',
      ['owner', 'Test', await hashPassword(password), Date.now()]);
    const privateLogin = await service.app.inject({
      method: 'POST', url: '/v1/auth/login', headers: { host: privateHost },
      payload: { password, deviceName: 'Private CLI', mode: 'cookie' },
    });
    expect(privateLogin.statusCode).toBe(200);
    const privateCookie = String(privateLogin.headers['set-cookie']).split(';')[0]!;

    const createToken = (name: string, scopes: string[], key: string) => service.app.inject({
      method: 'POST', url: '/v1/ingest-tokens',
      headers: { host: privateHost, cookie: privateCookie, 'idempotency-key': key },
      payload: { name, scopes },
    });
    const homelabRes = await createToken('homelab-network-only', ['homelab'], 'itk-network-homelab-test');
    expect(homelabRes.statusCode).toBe(201);
    const homelabToken = homelabRes.json() as { id: string; token: string };

    const healthRes = await createToken('health-only', ['health'], 'itk-network-health-test');
    expect(healthRes.statusCode).toBe(201);
    const healthToken = healthRes.json() as { id: string; token: string };

    // Public domain blocks network ingest even with a valid homelab token.
    expect((await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/network', headers: { host: domain }, payload: pathsPayload,
    })).statusCode).toBe(404);
    expect((await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/network',
      headers: { host: domain, authorization: `Bearer ${homelabToken.token}` }, payload: pathsPayload,
    })).statusCode).toBe(404);

    // Private host requires a valid homelab-scoped token.
    expect((await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/network', headers: { host: privateHost }, payload: pathsPayload,
    })).statusCode).toBe(401);
    const wrongScope = await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/network',
      headers: { host: privateHost, authorization: `Bearer ${healthToken.token}` }, payload: pathsPayload,
    });
    expect(wrongScope.statusCode).toBe(403);
    expect(wrongScope.json().error.code).toBe('TOKEN_SCOPE');

    // Ingest tailnet first, then paths-only update: tailnet must remain intact.
    expect((await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/network',
      headers: { host: privateHost, authorization: `Bearer ${homelabToken.token}` }, payload: tailnetPayload,
    })).statusCode).toBe(200);
    const accepted = await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/network',
      headers: { host: privateHost, authorization: `Bearer ${homelabToken.token}` }, payload: pathsPayload,
    });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json()).toEqual({ ok: true, accepted: 2 });

    const netView = await service.app.inject({
      method: 'GET', url: '/v1/homelab/network', headers: { host: privateHost, cookie: privateCookie },
    });
    expect(netView.statusCode).toBe(200);
    expect(netView.json().demo).toBe(false);
    expect(netView.json().exit).toMatchObject({ pathName: '代理服务', status: 'ok', latencyLabel: '37 ms' });
    expect(netView.json().paths.map((p: any) => p.key)).toEqual(['main', 'proxy']);

    const tsView = await service.app.inject({
      method: 'GET', url: '/v1/homelab/tailnet', headers: { host: privateHost, cookie: privateCookie },
    });
    expect(tsView.statusCode).toBe(200);
    expect(tsView.json().nodes).toHaveLength(1);
    expect(tsView.json().nodes[0]).toMatchObject({ key: 'ts-sg', name: '新加坡节点', connection: 'direct' });

    // Revoking immediately rejects subsequent network uploads.
    expect((await service.app.inject({
      method: 'DELETE', url: `/v1/ingest-tokens/${homelabToken.id}`,
      headers: { host: privateHost, cookie: privateCookie },
    })).statusCode).toBe(200);
    expect((await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/network',
      headers: { host: privateHost, authorization: `Bearer ${homelabToken.token}` }, payload: pathsPayload,
    })).statusCode).toBe(401);
  } finally {
    await service.close();
    vi.unstubAllEnvs();
  }
});

it('blocks tailnet-only ingest on the public domain, enforces homelab-only token auth on the private host, and preserves paths on tailnet-only writes', async () => {
  vi.stubEnv('STONE_HOUSE_CLOUD', '1');
  vi.stubEnv('STONE_HOUSE_PUBLIC', '0');
  vi.resetModules();
  const { buildApp } = await import('../src/app.js');
  const { loadConfig } = await import('../src/config.js');
  const { ProviderMailGateway } = await import('../src/connectors/mail/gateway.js');
  const { hashPassword } = await import('../src/platform/crypto.js');
  const totp = new TOTP({ secret: new Secret({ size: 20 }) });
  const config = loadConfig({
    NODE_ENV: 'production', DATABASE_PATH: ':memory:', LOG_LEVEL: 'silent',
    CREDENTIALS_KEY: randomBytes(32).toString('base64'),
  }, { cookieSecure: false });
  const service = await buildApp({ ...config, domainTotp: totp.secret.base32 }, { mail: new ProviderMailGateway(() => null) });
  const privateHost = 'localhost:5175';
  const domain = 'stonehousedesk.cn';
  const password = randomBytes(24).toString('hex');
  const pathsPayload = {
    at: '2026-11-21T15:00:00+08:00',
    paths: [
      { key: 'main', name: '主路由', role: '家庭出口网关', isExit: false, status: 'ok', latencyMs: 11 },
      { key: 'proxy', name: '代理服务', role: '分流策略通道（只读）', isExit: true, status: 'ok', latencyMs: 36 },
    ],
  };
  const tailnetPayload = {
    at: '2026-11-21T15:05:00+08:00',
    tailnet: [
      { key: 'ts-mac', name: 'MacBook Air', connection: 'direct', pathLabel: '直连点对点', lastHandshakeAt: '2026-11-21T15:04:40+08:00' },
      { key: 'ts-iphone', name: 'iPhone', connection: 'relay', relayRegion: '香港', pathLabel: 'DERP 香港' },
      { key: 'ts-nas', name: '存储服务器', connection: 'offline', pathLabel: '离线' },
    ],
  };
  try {
    service.ctx.db.run('INSERT INTO owners(id,display_name,password_hash,created_at) VALUES(?,?,?,?)',
      ['owner', 'Test', await hashPassword(password), Date.now()]);
    const privateLogin = await service.app.inject({
      method: 'POST', url: '/v1/auth/login', headers: { host: privateHost },
      payload: { password, deviceName: 'Private CLI', mode: 'cookie' },
    });
    expect(privateLogin.statusCode).toBe(200);
    const privateCookie = String(privateLogin.headers['set-cookie']).split(';')[0]!;

    const createToken = (name: string, scopes: string[], key: string) => service.app.inject({
      method: 'POST', url: '/v1/ingest-tokens',
      headers: { host: privateHost, cookie: privateCookie, 'idempotency-key': key },
      payload: { name, scopes },
    });
    const homelabRes = await createToken('homelab-tailnet-only', ['homelab'], 'itk-tailnet-homelab-test');
    expect(homelabRes.statusCode).toBe(201);
    const homelabToken = homelabRes.json() as { id: string; token: string };

    const fpRes = await createToken('footprints-only', ['footprints'], 'itk-tailnet-fp-test');
    expect(fpRes.statusCode).toBe(201);
    const fpToken = fpRes.json() as { id: string; token: string };

    // Public domain blocks tailnet ingest even with a valid homelab token.
    expect((await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/network', headers: { host: domain }, payload: tailnetPayload,
    })).statusCode).toBe(404);
    expect((await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/network',
      headers: { host: domain, authorization: `Bearer ${homelabToken.token}` }, payload: tailnetPayload,
    })).statusCode).toBe(404);

    // Private host requires a valid homelab-scoped token.
    expect((await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/network', headers: { host: privateHost }, payload: tailnetPayload,
    })).statusCode).toBe(401);
    const wrongScope = await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/network',
      headers: { host: privateHost, authorization: `Bearer ${fpToken.token}` }, payload: tailnetPayload,
    });
    expect(wrongScope.statusCode).toBe(403);
    expect(wrongScope.json().error.code).toBe('TOKEN_SCOPE');

    // Ingest paths first, then tailnet-only update: paths must remain completely intact.
    expect((await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/network',
      headers: { host: privateHost, authorization: `Bearer ${homelabToken.token}` }, payload: pathsPayload,
    })).statusCode).toBe(200);
    const accepted = await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/network',
      headers: { host: privateHost, authorization: `Bearer ${homelabToken.token}` }, payload: tailnetPayload,
    });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json()).toEqual({ ok: true, accepted: 3 });

    const tsView = await service.app.inject({
      method: 'GET', url: '/v1/homelab/tailnet', headers: { host: privateHost, cookie: privateCookie },
    });
    expect(tsView.statusCode).toBe(200);
    expect(tsView.json().demo).toBe(false);
    expect(tsView.json().counts).toEqual({ direct: 1, relay: 1, offline: 1 });
    expect(tsView.json().nodes.map((n: any) => `${n.key}:${n.connection}:${n.pathLabel}`)).toEqual([
      'ts-mac:direct:直连点对点',
      'ts-iphone:relay:DERP 香港',
      'ts-nas:offline:离线',
    ]);

    const netView = await service.app.inject({
      method: 'GET', url: '/v1/homelab/network', headers: { host: privateHost, cookie: privateCookie },
    });
    expect(netView.statusCode).toBe(200);
    expect(netView.json().paths.map((p: any) => p.key)).toEqual(['main', 'proxy']);
    expect(netView.json().exit).toMatchObject({ pathName: '代理服务', status: 'ok', latencyLabel: '36 ms' });

    // Revoking immediately rejects subsequent tailnet uploads.
    expect((await service.app.inject({
      method: 'DELETE', url: `/v1/ingest-tokens/${homelabToken.id}`,
      headers: { host: privateHost, cookie: privateCookie },
    })).statusCode).toBe(200);
    expect((await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/network',
      headers: { host: privateHost, authorization: `Bearer ${homelabToken.token}` }, payload: tailnetPayload,
    })).statusCode).toBe(401);
  } finally {
    await service.close();
    vi.unstubAllEnvs();
  }
});

it('blocks Alertmanager webhook on the public domain and enforces homelab-only token auth, partial group recovery, and revocation on the private host', async () => {
  vi.stubEnv('STONE_HOUSE_CLOUD', '1');
  vi.stubEnv('STONE_HOUSE_PUBLIC', '0');
  vi.resetModules();
  const { buildApp } = await import('../src/app.js');
  const { loadConfig } = await import('../src/config.js');
  const { ProviderMailGateway } = await import('../src/connectors/mail/gateway.js');
  const { hashPassword } = await import('../src/platform/crypto.js');
  const totp = new TOTP({ secret: new Secret({ size: 20 }) });
  const config = loadConfig({
    NODE_ENV: 'production', DATABASE_PATH: ':memory:', LOG_LEVEL: 'silent',
    CREDENTIALS_KEY: randomBytes(32).toString('base64'),
  }, { cookieSecure: false });
  const service = await buildApp({ ...config, domainTotp: totp.secret.base32 }, { mail: new ProviderMailGateway(() => null) });
  const privateHost = 'localhost:5175';
  const domain = 'stonehousedesk.cn';
  const password = randomBytes(24).toString('hex');
  const fireGroupPayload = {
    version: '4',
    groupKey: '{}:{alertname="HomelabTestAlert"}',
    status: 'firing',
    receiver: 'stonehouse-homelab',
    alerts: [
      {
        status: 'firing',
        labels: { alertname: 'HomelabTestAlert', service: 'node-a' },
        annotations: { summary: '节点 A 告警', description: '节点 A 负载偏高' },
        startsAt: '2026-11-21T06:00:00Z',
        endsAt: '0001-01-01T00:00:00Z',
        fingerprint: 'am-domain-a',
      },
      {
        status: 'firing',
        labels: { alertname: 'HomelabTestAlert', service: 'node-b' },
        annotations: { summary: '节点 B 告警', description: '节点 B 负载偏高' },
        startsAt: '2026-11-21T06:00:00Z',
        endsAt: '0001-01-01T00:00:00Z',
        fingerprint: 'am-domain-b',
      },
    ],
  };
  const partialResolvePayload = {
    version: '4',
    groupKey: '{}:{alertname="HomelabTestAlert"}',
    status: 'firing',
    receiver: 'stonehouse-homelab',
    alerts: [
      {
        status: 'resolved',
        labels: { alertname: 'HomelabTestAlert', service: 'node-a' },
        annotations: { summary: '节点 A 告警', description: '节点 A 已恢复' },
        startsAt: '2026-11-21T06:00:00Z',
        endsAt: '2026-11-21T06:12:00Z',
        fingerprint: 'am-domain-a',
      },
      {
        status: 'firing',
        labels: { alertname: 'HomelabTestAlert', service: 'node-b' },
        annotations: { summary: '节点 B 告警', description: '节点 B 负载偏高' },
        startsAt: '2026-11-21T06:00:00Z',
        endsAt: '0001-01-01T00:00:00Z',
        fingerprint: 'am-domain-b',
      },
    ],
  };
  try {
    service.ctx.db.run('INSERT INTO owners(id,display_name,password_hash,created_at) VALUES(?,?,?,?)',
      ['owner', 'Test', await hashPassword(password), Date.now()]);
    const privateLogin = await service.app.inject({
      method: 'POST', url: '/v1/auth/login', headers: { host: privateHost },
      payload: { password, deviceName: 'Private CLI', mode: 'cookie' },
    });
    expect(privateLogin.statusCode).toBe(200);
    const privateCookie = String(privateLogin.headers['set-cookie']).split(';')[0]!;

    const createToken = (name: string, scopes: string[], key: string) => service.app.inject({
      method: 'POST', url: '/v1/ingest-tokens',
      headers: { host: privateHost, cookie: privateCookie, 'idempotency-key': key },
      payload: { name, scopes },
    });
    const homelabRes = await createToken('alertmanager-homelab-only', ['homelab'], 'itk-am-homelab-test');
    expect(homelabRes.statusCode).toBe(201);
    const homelabToken = homelabRes.json() as { id: string; token: string };

    const healthRes = await createToken('alertmanager-health-only', ['health'], 'itk-am-health-test');
    expect(healthRes.statusCode).toBe(201);
    const healthToken = healthRes.json() as { id: string; token: string };

    // Public domain blocks Alertmanager webhook with 404 even with a valid homelab token.
    expect((await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/alertmanager', headers: { host: domain }, payload: fireGroupPayload,
    })).statusCode).toBe(404);
    expect((await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/alertmanager',
      headers: { host: domain, authorization: `Bearer ${homelabToken.token}` }, payload: fireGroupPayload,
    })).statusCode).toBe(404);

    // Private host requires a valid homelab-scoped token.
    expect((await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/alertmanager', headers: { host: privateHost }, payload: fireGroupPayload,
    })).statusCode).toBe(401);
    const wrongScope = await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/alertmanager',
      headers: { host: privateHost, authorization: `Bearer ${healthToken.token}` }, payload: fireGroupPayload,
    });
    expect(wrongScope.statusCode).toBe(403);
    expect(wrongScope.json().error.code).toBe('TOKEN_SCOPE');

    // Valid homelab token ingests group firing and partial group recovery on private host.
    const fireRes = await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/alertmanager',
      headers: { host: privateHost, authorization: `Bearer ${homelabToken.token}` }, payload: fireGroupPayload,
    });
    expect(fireRes.statusCode).toBe(200);
    expect(fireRes.json()).toEqual({ ok: true, accepted: 2 });

    const partialRes = await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/alertmanager',
      headers: { host: privateHost, authorization: `Bearer ${homelabToken.token}` }, payload: partialResolvePayload,
    });
    expect(partialRes.statusCode).toBe(200);
    expect(partialRes.json()).toEqual({ ok: true, accepted: 1 });

    const eventsRes = await service.app.inject({
      method: 'GET', url: '/v1/homelab/events?hours=720', headers: { host: privateHost, cookie: privateCookie },
    });
    expect(eventsRes.statusCode).toBe(200);
    expect(eventsRes.json().counts).toEqual({ pending: 1, recovered: 1, total: 2 });
    const nodeA = eventsRes.json().items.find((e: any) => e.title === '节点 A 告警')!;
    const nodeB = eventsRes.json().items.find((e: any) => e.title === '节点 B 告警')!;
    expect(nodeA).toMatchObject({ status: 'recovered', source: 'alertmanager', durationLabel: '持续 12 分钟' });
    expect(nodeB).toMatchObject({ status: 'pending', source: 'alertmanager', recoveredAt: null });

    // Revoking immediately rejects subsequent Alertmanager webhooks.
    expect((await service.app.inject({
      method: 'DELETE', url: `/v1/ingest-tokens/${homelabToken.id}`,
      headers: { host: privateHost, cookie: privateCookie },
    })).statusCode).toBe(200);
    expect((await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/alertmanager',
      headers: { host: privateHost, authorization: `Bearer ${homelabToken.token}` }, payload: fireGroupPayload,
    })).statusCode).toBe(401);
  } finally {
    await service.close();
    vi.unstubAllEnvs();
  }
});

it('blocks Uptime Kuma webhook on the public domain and enforces homelab-only token auth, zero-event test/pending/maintenance, and down->up recovery on the private host', async () => {
  vi.stubEnv('STONE_HOUSE_CLOUD', '1');
  vi.stubEnv('STONE_HOUSE_PUBLIC', '0');
  vi.resetModules();
  const { buildApp } = await import('../src/app.js');
  const { loadConfig } = await import('../src/config.js');
  const { ProviderMailGateway } = await import('../src/connectors/mail/gateway.js');
  const { hashPassword } = await import('../src/platform/crypto.js');
  const totp = new TOTP({ secret: new Secret({ size: 20 }) });
  const config = loadConfig({
    NODE_ENV: 'production', DATABASE_PATH: ':memory:', LOG_LEVEL: 'silent',
    CREDENTIALS_KEY: randomBytes(32).toString('base64'),
  }, { cookieSecure: false });
  const service = await buildApp({ ...config, domainTotp: totp.secret.base32 }, { mail: new ProviderMailGateway(() => null) });
  const privateHost = 'localhost:5175';
  const domain = 'stonehousedesk.cn';
  const password = randomBytes(24).toString('hex');
  const downPayload = {
    heartbeat: {
      monitorID: 501,
      status: 0,
      time: '2026-11-21 06:00:00.000',
      localDateTime: '2026-11-21 14:00:00',
      timezone: 'Asia/Shanghai',
      timezoneOffset: '+08:00',
      msg: 'connect ECONNREFUSED',
      ping: null,
    },
    monitor: { id: 501, name: '隔离测试监测项' },
    msg: '[隔离测试监测项] [🔴 Down] connect ECONNREFUSED',
  };
  const upPayload = {
    heartbeat: {
      monitorID: 501,
      status: 1,
      time: '2026-11-21 06:06:00.000',
      localDateTime: '2026-11-21 14:06:00',
      timezone: 'Asia/Shanghai',
      timezoneOffset: '+08:00',
      msg: '200 - OK',
      ping: 24,
    },
    monitor: { id: 501, name: '隔离测试监测项' },
    msg: '[隔离测试监测项] [✅ Up] 200 - OK',
  };
  try {
    service.ctx.db.run('INSERT INTO owners(id,display_name,password_hash,created_at) VALUES(?,?,?,?)',
      ['owner', 'Test', await hashPassword(password), Date.now()]);
    const privateLogin = await service.app.inject({
      method: 'POST', url: '/v1/auth/login', headers: { host: privateHost },
      payload: { password, deviceName: 'Private CLI', mode: 'cookie' },
    });
    expect(privateLogin.statusCode).toBe(200);
    const privateCookie = String(privateLogin.headers['set-cookie']).split(';')[0]!;

    const createToken = (name: string, scopes: string[], key: string) => service.app.inject({
      method: 'POST', url: '/v1/ingest-tokens',
      headers: { host: privateHost, cookie: privateCookie, 'idempotency-key': key },
      payload: { name, scopes },
    });
    const homelabRes = await createToken('uptime-kuma-homelab-only', ['homelab'], 'itk-uk-homelab-test');
    expect(homelabRes.statusCode).toBe(201);
    const homelabToken = homelabRes.json() as { id: string; token: string };

    const healthRes = await createToken('uptime-kuma-health-only', ['health'], 'itk-uk-health-test');
    expect(healthRes.statusCode).toBe(201);
    const healthToken = healthRes.json() as { id: string; token: string };

    // Public domain blocks Uptime Kuma webhook with 404 even with a valid homelab token.
    expect((await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/uptime-kuma', headers: { host: domain }, payload: downPayload,
    })).statusCode).toBe(404);
    expect((await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/uptime-kuma',
      headers: { host: domain, authorization: `Bearer ${homelabToken.token}` }, payload: downPayload,
    })).statusCode).toBe(404);

    // Private host requires a valid homelab-scoped token.
    expect((await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/uptime-kuma', headers: { host: privateHost }, payload: downPayload,
    })).statusCode).toBe(401);
    const wrongScope = await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/uptime-kuma',
      headers: { host: privateHost, authorization: `Bearer ${healthToken.token}` }, payload: downPayload,
    });
    expect(wrongScope.statusCode).toBe(403);
    expect(wrongScope.json().error.code).toBe('TOKEN_SCOPE');

    // Test notification, PENDING (2), and MAINTENANCE (3) return accepted: 0 and create zero events.
    for (const ignorePayload of [
      { heartbeat: null, monitor: null, msg: 'Uptime Kuma Testing' },
      { heartbeat: { monitorID: 501, status: 2, localDateTime: '2026-11-21 13:58:00', timezoneOffset: '+08:00' }, monitor: { id: 501, name: '隔离测试监测项' } },
      { heartbeat: { monitorID: 501, status: 3, localDateTime: '2026-11-21 13:59:00', timezoneOffset: '+08:00' }, monitor: { id: 501, name: '隔离测试监测项' } },
    ]) {
      const res = await service.app.inject({
        method: 'POST', url: '/v1/ingest/homelab/uptime-kuma',
        headers: { host: privateHost, authorization: `Bearer ${homelabToken.token}` }, payload: ignorePayload,
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ ok: true, accepted: 0 });
    }
    const zeroEvents = (await service.app.inject({
      method: 'GET', url: '/v1/homelab/events?hours=720', headers: { host: privateHost, cookie: privateCookie },
    })).json();
    expect(zeroEvents.counts).toEqual({ pending: 0, recovered: 0, total: 0 });

    // Valid homelab token ingests DOWN -> UP on private host and drops pending count back to 0.
    const downRes = await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/uptime-kuma',
      headers: { host: privateHost, authorization: `Bearer ${homelabToken.token}` }, payload: downPayload,
    });
    expect(downRes.statusCode).toBe(200);
    expect(downRes.json()).toEqual({ ok: true, accepted: 1 });

    const duringDown = (await service.app.inject({
      method: 'GET', url: '/v1/homelab/events?hours=720', headers: { host: privateHost, cookie: privateCookie },
    })).json();
    expect(duringDown.counts).toEqual({ pending: 1, recovered: 0, total: 1 });

    const upRes = await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/uptime-kuma',
      headers: { host: privateHost, authorization: `Bearer ${homelabToken.token}` }, payload: upPayload,
    });
    expect(upRes.statusCode).toBe(200);
    expect(upRes.json()).toEqual({ ok: true, accepted: 1 });

    const afterUp = (await service.app.inject({
      method: 'GET', url: '/v1/homelab/events?hours=720', headers: { host: privateHost, cookie: privateCookie },
    })).json();
    expect(afterUp.counts).toEqual({ pending: 0, recovered: 1, total: 1 });
    expect(afterUp.items[0]).toMatchObject({
      source: 'uptime_kuma',
      status: 'recovered',
      durationLabel: '持续 6 分钟',
      currentLabel: '24 ms',
    });

    // Revoking immediately rejects subsequent Uptime Kuma webhooks.
    expect((await service.app.inject({
      method: 'DELETE', url: `/v1/ingest-tokens/${homelabToken.id}`,
      headers: { host: privateHost, cookie: privateCookie },
    })).statusCode).toBe(200);
    expect((await service.app.inject({
      method: 'POST', url: '/v1/ingest/homelab/uptime-kuma',
      headers: { host: privateHost, authorization: `Bearer ${homelabToken.token}` }, payload: downPayload,
    })).statusCode).toBe(401);
  } finally {
    await service.close();
    vi.unstubAllEnvs();
  }
});

it('supports Gmail OAuth start and callback on both the 2FA public domain and private SSH host without cross-host state reuse', async () => {
  vi.stubEnv('STONE_HOUSE_CLOUD', '1');
  vi.stubEnv('STONE_HOUSE_PUBLIC', '0');
  vi.stubEnv('STONE_HOUSE_DOMAIN_ACCESS', '1');
  vi.resetModules();
  const { buildApp } = await import('../src/app.js');
  const { loadConfig } = await import('../src/config.js');
  const { hashPassword } = await import('../src/platform/crypto.js');
  const totp = new TOTP({ secret: new Secret({ size: 20 }) });
  const config = loadConfig({
    NODE_ENV: 'production', DATABASE_PATH: ':memory:', LOG_LEVEL: 'silent',
    CREDENTIALS_KEY: randomBytes(32).toString('base64'),
  }, { cookieSecure: false });
  const gateway = {
    verifyImap: vi.fn(),
    exchangeGoogle: vi.fn(),
    revokeGoogle: vi.fn(),
    sync: vi.fn(),
    readBody: vi.fn(),
  };
  const service = await buildApp(
    { ...config, domainTotp: totp.secret.base32 },
    { mail: gateway, googleClient: () => ({ clientId: 'client.apps.googleusercontent.com', clientSecret: 'synthetic-secret' }) },
  );
  const privateHost = 'localhost:5175';
  const domain = 'stonehousedesk.cn';
  const domainCallback = 'https://stonehousedesk.cn/v1/mail/oauth/google/callback';
  const privateCallback = 'http://localhost:5175/v1/mail/oauth/google/callback';
  const password = randomBytes(24).toString('hex');
  try {
    service.ctx.db.run('INSERT INTO owners(id,display_name,password_hash,created_at) VALUES(?,?,?,?)',
      ['owner', 'Test', await hashPassword(password), Date.now()]);
    const privateLogin = await service.app.inject({
      method: 'POST', url: '/v1/auth/login', headers: { host: privateHost },
      payload: { password, deviceName: 'Private Browser', mode: 'cookie' },
    });
    const privateCookie = String(privateLogin.headers['set-cookie']).split(';')[0]!;
    const publicLogin = await service.app.inject({
      method: 'POST', url: '/v1/auth/login', headers: { host: domain },
      payload: { password, otp: totp.generate(), deviceName: 'Public Browser', mode: 'cookie' },
    });
    const publicCookie = String(publicLogin.headers['set-cookie']).split(';')[0]!;

    // /v1/mail/setup advertises the matching callback URI for each host.
    const pubSetup = await service.app.inject({ method: 'GET', url: '/v1/mail/setup', headers: { host: domain, cookie: publicCookie } });
    expect(pubSetup.statusCode).toBe(200);
    expect(pubSetup.json().callbackUrl).toBe(domainCallback);
    const privSetup = await service.app.inject({ method: 'GET', url: '/v1/mail/setup', headers: { host: privateHost, cookie: privateCookie } });
    expect(privSetup.statusCode).toBe(200);
    expect(privSetup.json().callbackUrl).toBe(privateCallback);

    // Start on public domain uses https://stonehousedesk.cn callback.
    const startDomain = await service.app.inject({
      method: 'POST', url: '/v1/mail/oauth/google/start',
      headers: { host: domain, origin: 'https://stonehousedesk.cn', cookie: publicCookie }, payload: {},
    });
    expect(startDomain.statusCode).toBe(200);
    const domainAuthUrl = new URL(startDomain.json().authorizeUrl);
    expect(domainAuthUrl.searchParams.get('redirect_uri')).toBe(domainCallback);
    const domainState = domainAuthUrl.searchParams.get('state')!;

    // Private non-2FA cookie must never redeem a public-domain callback.
    const non2faCallback = await service.app.inject({
      method: 'GET', url: '/v1/mail/oauth/google/callback?code=c1&state=' + encodeURIComponent(domainState),
      headers: { host: domain, cookie: privateCookie, 'sec-fetch-site': 'cross-site' },
    });
    expect(non2faCallback.statusCode).toBe(303);
    expect(non2faCallback.headers.location).toBe('/connections?mail=expired');
    expect(gateway.exchangeGoogle).not.toHaveBeenCalled();

    // Redeeming a public-domain state on localhost:5175 is rejected even with the same cookie.
    const crossHostStart = new URL((await service.app.inject({
      method: 'POST', url: '/v1/mail/oauth/google/start',
      headers: { host: domain, origin: 'https://stonehousedesk.cn', cookie: publicCookie }, payload: {},
    })).json().authorizeUrl);
    const crossHostCallback = await service.app.inject({
      method: 'GET', url: '/v1/mail/oauth/google/callback?code=c2&state=' + encodeURIComponent(crossHostStart.searchParams.get('state')!),
      headers: { host: privateHost, cookie: publicCookie, 'sec-fetch-site': 'cross-site' },
    });
    expect(crossHostCallback.statusCode).toBe(303);
    expect(crossHostCallback.headers.location).toBe('/connections?mail=expired');
    expect(gateway.exchangeGoogle).not.toHaveBeenCalled();

    // Legitimate callback on stonehousedesk.cn with 2FA cookie binds Gmail using the domain redirect_uri.
    gateway.exchangeGoogle.mockResolvedValueOnce({ email: 'owner@gmail.com', refreshToken: 'domain-refresh-1' });
    const okDomainCallback = await service.app.inject({
      method: 'GET', url: '/v1/mail/oauth/google/callback?code=c3&state=' + encodeURIComponent(domainState),
      headers: { host: domain, cookie: publicCookie, 'sec-fetch-site': 'cross-site' },
    });
    expect(okDomainCallback.statusCode).toBe(303);
    expect(okDomainCallback.headers.location).toBe('/connections?mail=connected');
    expect(gateway.exchangeGoogle).toHaveBeenCalledWith('c3', expect.any(String), expect.any(AbortSignal), domainCallback);

    const conn = service.ctx.db.get<{ id: string; status: string }>('SELECT id, status FROM connections WHERE provider = ?', ['gmail'])!;
    expect(conn.status).toBe('ok');

    // Reauthorizing an expired Gmail connection directly from stonehousedesk.cn restores it to ok.
    service.ctx.db.run("UPDATE connections SET status = 'needs_reauth', last_error_code = 'MAIL_REAUTH_REQUIRED' WHERE id = ?", [conn.id]);
    const reauthStart = new URL((await service.app.inject({
      method: 'POST', url: '/v1/mail/oauth/google/start',
      headers: { host: domain, origin: 'https://stonehousedesk.cn', cookie: publicCookie }, payload: { connectionId: conn.id },
    })).json().authorizeUrl);
    expect(reauthStart.searchParams.get('redirect_uri')).toBe(domainCallback);
    gateway.exchangeGoogle.mockResolvedValueOnce({ email: 'owner@gmail.com', refreshToken: 'domain-refresh-2' });
    const reauthCb = await service.app.inject({
      method: 'GET', url: '/v1/mail/oauth/google/callback?code=c4&state=' + encodeURIComponent(reauthStart.searchParams.get('state')!),
      headers: { host: domain, cookie: publicCookie, 'sec-fetch-site': 'cross-site' },
    });
    expect(reauthCb.statusCode).toBe(303);
    expect(reauthCb.headers.location).toBe('/connections?mail=connected');
    const restored = service.ctx.db.get<{ status: string; last_error_code: string | null }>(
      'SELECT status, last_error_code FROM connections WHERE id = ?', [conn.id],
    )!;
    expect(restored).toEqual({ status: 'ok', last_error_code: null });

    // Private SSH tunnel host continues to work with http://localhost:5175 callback.
    const startPrivate = new URL((await service.app.inject({
      method: 'POST', url: '/v1/mail/oauth/google/start',
      headers: { host: privateHost, origin: 'http://localhost:5175', cookie: privateCookie }, payload: {},
    })).json().authorizeUrl);
    expect(startPrivate.searchParams.get('redirect_uri')).toBe(privateCallback);
    gateway.exchangeGoogle.mockResolvedValueOnce({ email: 'second@gmail.com', refreshToken: 'private-refresh-1' });
    const okPrivateCallback = await service.app.inject({
      method: 'GET', url: '/v1/mail/oauth/google/callback?code=c5&state=' + encodeURIComponent(startPrivate.searchParams.get('state')!),
      headers: { host: privateHost, cookie: privateCookie, 'sec-fetch-site': 'cross-site' },
    });
    expect(okPrivateCallback.statusCode).toBe(303);
    expect(okPrivateCallback.headers.location).toBe('/connections?mail=connected');
    expect(gateway.exchangeGoogle).toHaveBeenLastCalledWith('c5', expect.any(String), expect.any(AbortSignal), privateCallback);
  } finally {
    await service.close();
    vi.unstubAllEnvs();
  }
});
