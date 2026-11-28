import { describe, expect, it, vi } from 'vitest';
import { Readable } from 'node:stream';
import { createStreamsTransport, ImapFlow, type ImapFlowOptions } from 'imapflow';
import { GOOGLE_CALLBACK, GOOGLE_MAIL_SCOPE, type MailCredentials } from '../src/connectors/mail/types.js';
import { ProviderMailGateway } from '../src/connectors/mail/gateway.js';

const google = () => ({ clientId: 'client', clientSecret: 'test-secret' });
const gmail: MailCredentials = { provider: 'gmail', email: 'owner@example.test', refreshToken: 'refresh' };
const token = { access_token: 'token', refresh_token: 'refresh', scope: GOOGLE_MAIL_SCOPE, token_type: 'Bearer' };
const profile = { emailAddress: gmail.email, historyId: '50' };
const sample = (id: string, labelIds = ['INBOX', 'UNREAD']) => ({
  id,
  threadId: 'thread',
  internalDate: '1900000000000',
  labelIds,
  payload: {
    headers: [
      { name: 'From', value: '"Lee, Pat" <pat@example.test>' },
      { name: 'Subject', value: '=?utf-8?B?5L2g5aW9?=' },
    ],
  },
});
function googleFixture(reply: (url: URL, init: RequestInit) => unknown) {
  const fetcher = vi.fn(async (input: URL | string | Request, init: RequestInit = {}) => {
    const result = reply(new URL(String(input)), init);
    return result instanceof Response ? result : Response.json(result);
  });
  const sleep = vi.fn(async (_ms: number) => undefined);
  return { gateway: new ProviderMailGateway(google, { fetch: fetcher, sleep }), fetcher, sleep };
}

describe('Gmail read-only provider', () => {
  it('binds the PKCE code, client secret and exact callback to a verified Gmail identity', async () => {
    const { gateway, fetcher } = googleFixture((url, init) => {
      if (url.host === 'oauth2.googleapis.com') {
        expect(url.pathname).toBe('/token');
        expect(init.redirect).toBe('error');
        expect(Object.fromEntries(new URLSearchParams(String(init.body)))).toMatchObject({
          grant_type: 'authorization_code',
          code: 'code',
          code_verifier: 'verifier',
          client_secret: 'test-secret',
          client_id: 'client',
          redirect_uri: GOOGLE_CALLBACK,
        });
        return token;
      }
      expect(url.href).toContain('https://gmail.googleapis.com/gmail/v1/users/me/profile');
      expect(new Headers(init.headers).get('authorization')).toBe('Bearer token');
      return profile;
    });
    expect(await gateway.exchangeGoogle('code', 'verifier')).toEqual({ email: gmail.email, refreshToken: 'refresh' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('forwards an explicit redirect_uri when exchanging a domain-origin Google authorization code', async () => {
    const domainCallback = 'https://stonehousedesk.cn/v1/mail/oauth/google/callback';
    const { gateway } = googleFixture((url, init) => {
      if (url.host === 'oauth2.googleapis.com') {
        expect(Object.fromEntries(new URLSearchParams(String(init.body))).redirect_uri).toBe(domainCallback);
        return token;
      }
      return profile;
    });
    expect(await gateway.exchangeGoogle('code', 'verifier', undefined, domainCallback)).toEqual({
      email: gmail.email,
      refreshToken: 'refresh',
    });
  });
  it.each([undefined, GOOGLE_MAIL_SCOPE + ' email'])('rejects missing or additional granted scopes', async (scope) => {
    const { gateway } = googleFixture(() => ({ ...token, scope }));
    await expect(gateway.exchangeGoogle('code', 'verifier')).rejects.toMatchObject({ kind: 'auth' });
  });
  it('captures history before a paginated headers-only snapshot and tolerates messages gone in flight', async () => {
    const path: string[] = [];
    const { gateway } = googleFixture((url, init) => {
      path.push(url.pathname);
      if (url.pathname === '/token') {
        expect(Object.fromEntries(new URLSearchParams(String(init.body)))).toMatchObject({
          refresh_token: 'refresh',
          client_secret: 'test-secret',
        });
        return token;
      }
      if (url.pathname.endsWith('/profile')) return profile;
      if (url.pathname.endsWith('/messages')) {
        expect(url.searchParams.get('labelIds')).toBe('INBOX');
        expect(url.searchParams.get('q')).toContain('after:');
        return url.searchParams.has('pageToken')
          ? { messages: [{ id: 'b' }] }
          : { messages: [{ id: 'a' }], nextPageToken: 'next' };
      }
      expect(url.searchParams.get('format')).toBe('metadata');
      return url.pathname.endsWith('/a') ? sample('a') : new Response(null, { status: 404 });
    });
    const result = await gateway.sync(gmail, null, 1899000000000);
    expect(path.findIndex((p) => p.endsWith('/profile'))).toBeLessThan(path.findIndex((p) => p.endsWith('/messages')));
    expect(result).toMatchObject({
      snapshot: true,
      cursor: '50',
      messages: [
        {
          externalId: 'a',
          threadExternalId: 'thread',
          fromName: 'Lee, Pat',
          fromEmail: 'pat@example.test',
          subject: '你好',
          unread: true,
        },
      ],
    });
  });
  it('reconciles current membership across history pages, including label removal and message deletion', async () => {
    const { gateway } = googleFixture((url) => {
      if (url.pathname === '/token') return token;
      if (url.pathname.endsWith('/history')) {
        expect(url.searchParams.has('labelId')).toBe(false);
        return url.searchParams.has('pageToken')
          ? { historyId: '90', history: [{ id: '83', messagesDeleted: [{ message: { id: 'c' } }] }] }
          : {
              historyId: '89',
              nextPageToken: 'more',
              history: [{ id: '82', labelsRemoved: [{ message: { id: 'a' } }], messagesAdded: [{ message: { id: 'b' } }] }],
            };
      }
      if (url.pathname.endsWith('/a')) {
        expect(url.searchParams.get('fields')).toBe('id,labelIds,internalDate');
        return { id: 'a', labelIds: ['UNREAD'] };
      }
      if (url.pathname.endsWith('/b')) return sample('b', ['INBOX']);
      return new Response(null, { status: 404 });
    });
    const r = await gateway.sync(gmail, '80', 1899000000000);
    expect(r).toMatchObject({ snapshot: false, cursor: '90', messages: [{ externalId: 'b', unread: false }] });
    expect(r.removed.sort()).toEqual(['a', 'c']);
  });
  it('rebuilds an expired history cursor without treating transient errors as an empty inbox', async () => {
    const fixture = (status: number) =>
      googleFixture((url) => {
        if (url.pathname === '/token') return token;
        if (url.pathname.endsWith('/history')) return new Response(null, { status });
        if (url.pathname.endsWith('/profile')) return profile;
        return {};
      }).gateway;
    expect(await fixture(404).sync(gmail, '11', 1899000000000)).toEqual({
      snapshot: true,
      cursor: '50',
      messages: [],
      removed: [],
    });
    await expect(fixture(503).sync(gmail, '11', 1899000000000)).rejects.toMatchObject({ kind: 'temporary' });
  });
  it('stops a repeating nextPageToken without committing a partial cursor', async () => {
    const { gateway } = googleFixture((url) =>
      url.pathname === '/token' ? token : url.pathname.endsWith('/profile') ? profile : { nextPageToken: 'loop' },
    );
    await expect(gateway.sync(gmail, null, 1899000000000)).rejects.toMatchObject({ kind: 'temporary' });
  });
  it('reads HTML-only content as inert text and lists named attachments without retrieving them', async () => {
    const { gateway, fetcher } = googleFixture((url) => {
      if (url.pathname === '/token') return token;
      expect(url.pathname).toMatch(/\/messages\/a$/);
      if (url.searchParams.get('format') === 'minimal') return { id: 'a', labelIds: ['INBOX'] };
      return {
        id: 'a',
        labelIds: ['INBOX'],
        payload: {
          mimeType: 'multipart/mixed',
          parts: [
            {
              mimeType: 'text/html',
              body: {
                data: Buffer.from(
                  '<p>Hello &amp; goodbye</p><img src="https://tracker.invalid/"><script>private()</script>',
                ).toString('base64url'),
              },
            },
            { mimeType: 'text/plain', filename: 'notes.txt', body: { attachmentId: 'a'.repeat(415), size: 600 } },
          ],
        },
      };
    });
    const content = await gateway.readBody(gmail, 'a');
    expect(content.body).toBe('Hello & goodbye');
    expect(content.attachments).toEqual([{ name: 'notes.txt', size: '' }]);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it('checks inbox membership before requesting body bytes', async () => {
    const { gateway, fetcher } = googleFixture((url) => {
      if (url.pathname === '/token') return token;
      expect(url.searchParams.get('format')).toBe('minimal');
      return { id: 'a', labelIds: ['SENT'] };
    });
    await expect(gateway.readBody(gmail, 'a')).rejects.toMatchObject({ kind: 'gone' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('preserves cached mail when Google returns malformed metadata for a listed message', async () => {
    const { gateway } = googleFixture((url) => {
      if (url.pathname === '/token') return token;
      if (url.pathname.endsWith('/profile')) return profile;
      if (url.pathname.endsWith('/messages')) return { messages: [{ id: 'a' }] };
      return null;
    });
    await expect(gateway.sync(gmail, null, 1899000000000)).rejects.toMatchObject({ kind: 'temporary' });
  });
  it('returns to the bounded INBOX snapshot when whole-mailbox history is too large', async () => {
    let reads = 0;
    const history = Array.from({ length: 500 }, (_, i) => ({ id: String(i + 1), messages: [{ id: String(i) }] }));
    const { gateway } = googleFixture((url) => {
      if (url.pathname === '/token') return token;
      if (url.pathname.endsWith('/history')) {
        reads++;
        const changed = history.map((h, i) => ({ ...h, messages: [{ id: 'm' + reads + '_' + i }] }));
        return { historyId: '99', nextPageToken: String(reads), history: changed };
      }
      if (url.pathname.endsWith('/profile')) return profile;
      return {};
    });
    expect(await gateway.sync(gmail, '11', 1899000000000)).toMatchObject({ snapshot: true, cursor: '50', messages: [] });
    expect(reads).toBeLessThan(30);
  });
  it('finishes a valid inbox snapshot larger than 10,000 records and 200 pages', async () => {
    const total = 10_001;
    const { gateway } = googleFixture((url) => {
      if (url.pathname === '/token') return token;
      if (url.pathname.endsWith('/profile')) return profile;
      if (url.pathname.endsWith('/messages')) {
        const start = Number(url.searchParams.get('pageToken') || '0');
        const next = Math.min(start + 50, total);
        return {
          messages: Array.from({ length: next - start }, (_, i) => ({ id: String(start + i) })),
          nextPageToken: next < total ? String(next) : undefined,
        };
      }
      return sample(url.pathname.split('/').at(-1)!);
    });
    const r = await gateway.sync(gmail, null, 1899000000000);
    expect(r.snapshot).toBe(true);
    expect(r.messages).toHaveLength(10001);
    expect(r.messages.at(-1)?.externalId).toBe('10000');
  });
  it('resumes a rate-limited metadata request without restarting a snapshot', async () => {
    let tries = 0,
      lists = 0;
    const { gateway, sleep } = googleFixture((url) => {
      if (url.pathname === '/token') return token;
      if (url.pathname.endsWith('/profile')) return profile;
      if (url.pathname.endsWith('/messages')) {
        lists++;
        return { messages: [{ id: 'a' }] };
      }
      if (!tries++) return new Response(null, { status: 429, headers: { 'Retry-After': '2' } });
      return sample('a');
    });
    expect(await gateway.sync(gmail, null, 1899000000000)).toMatchObject({ messages: [{ externalId: 'a' }] });
    expect(lists).toBe(1);
    expect(sleep).toHaveBeenCalledWith(2000, expect.any(AbortSignal));
  });
  it('refreshes an expired access token within a long scan without replaying its completed pages', async () => {
    let grants = 0,
      lists = 0;
    const { gateway } = googleFixture((url, init) => {
      if (url.pathname === '/token') return { ...token, access_token: 'token' + ++grants };
      if (url.pathname.endsWith('/profile')) return profile;
      if (url.pathname.endsWith('/messages')) {
        lists++;
        return { messages: [{ id: 'a' }] };
      }
      if (new Headers(init.headers).get('authorization') === 'Bearer token1') return new Response(null, { status: 401 });
      return sample('a');
    });
    expect(await gateway.sync(gmail, null, 1899000000000)).toMatchObject({ messages: [{ externalId: 'a' }] });
    expect(grants).toBe(2);
    expect(lists).toBe(1);
  });
  it('reports oversized text with an actionable source-mailbox fallback', async () => {
    const { gateway } = googleFixture((url) => {
      if (url.pathname === '/token') return token;
      if (url.searchParams.get('format') === 'minimal') return { id: 'a', labelIds: ['INBOX'] };
      return {
        id: 'a',
        labelIds: ['INBOX'],
        payload: { mimeType: 'text/plain', body: { size: 2_000_000, attachmentId: 'large' } },
      };
    });
    await expect(gateway.readBody(gmail, 'a')).rejects.toThrow(/原邮箱/);
  });
  it('reads a separate inline text body using its charset and skips the other MIME alternative', async () => {
    const { gateway } = googleFixture((url) => {
      if (url.pathname === '/token') return token;
      if (url.pathname.endsWith('/attachments/plain'))
        return { data: Buffer.from([0xc4, 0xe3, 0xba, 0xc3]).toString('base64url') };
      expect(url.pathname).toMatch(/messages\/a$/);
      if (url.searchParams.get('format') === 'minimal') return { id: 'a', labelIds: ['INBOX'] };
      return {
        id: 'a',
        labelIds: ['INBOX'],
        payload: {
          mimeType: 'multipart/alternative',
          parts: [
            { mimeType: 'text/html', body: { attachmentId: 'skip' } },
            {
              mimeType: 'text/plain',
              headers: [{ name: 'Content-Type', value: 'text/plain; charset=GBK' }],
              body: { attachmentId: 'plain', size: 4 },
            },
          ],
        },
      };
    });
    expect(await gateway.readBody(gmail, 'a')).toEqual({ body: '你好', attachments: [] });
  });
  it('retains the header if an inline text part is unavailable despite confirmed message membership', async () => {
    const { gateway } = googleFixture((url) => {
      if (url.pathname === '/token') return token;
      if (url.pathname.endsWith('/attachments/plain')) return new Response(null, { status: 404 });
      if (url.searchParams.get('format') === 'minimal') return { id: 'a', labelIds: ['INBOX'] };
      return { id: 'a', labelIds: ['INBOX'], payload: { mimeType: 'text/plain', body: { attachmentId: 'plain', size: 4 } } };
    });
    await expect(gateway.readBody(gmail, 'a')).rejects.toMatchObject({ kind: 'temporary' });
  });
  it('does not expose provider response bodies or classify a quota failure as a revoked credential', async () => {
    const { gateway } = googleFixture((url) => {
      if (url.pathname === '/token') return token;
      return Response.json(
        { error: { message: 'private-provider-diagnostics', errors: [{ reason: 'rateLimitExceeded' }] } },
        { status: 403 },
      );
    });
    const failure = await gateway.readBody(gmail, 'a').catch((error) => error);
    expect(failure).toMatchObject({ kind: 'temporary' });
    expect(String(failure)).not.toContain('private-provider-diagnostics');
  });
  it('revokes by POST and returns failure on unsuccessful provider response', async () => {
    for (const status of [200, 503]) {
      const { gateway } = googleFixture((url, init) => {
        expect(url.href).toBe('https://oauth2.googleapis.com/revoke');
        expect(init.method).toBe('POST');
        expect(String(init.body)).toBe('token=refresh');
        return new Response(null, { status });
      });
      expect(await gateway.revokeGoogle('refresh')).toBe(status === 200);
    }
  });
  it('uses GET-only Gmail API calls across snapshot sync, delta history sync, and body reads without modifying UNREAD labels', async () => {
    const gmailCalls: Array<{ method: string; pathname: string }> = [];
    const { gateway } = googleFixture((url, init) => {
      if (url.host === 'oauth2.googleapis.com') return token;
      gmailCalls.push({ method: (init.method ?? 'GET').toUpperCase(), pathname: url.pathname });
      if (url.pathname.endsWith('/profile')) return profile;
      if (url.pathname.endsWith('/messages')) return { messages: [{ id: 'a' }] };
      if (url.pathname.endsWith('/history')) {
        return { historyId: '51', history: [{ id: '51', messagesAdded: [{ message: { id: 'a' } }] }] };
      }
      if (url.searchParams.get('format') === 'minimal') return { id: 'a', labelIds: ['INBOX', 'UNREAD'] };
      if (url.searchParams.get('format') === 'full') {
        return {
          id: 'a',
          labelIds: ['INBOX', 'UNREAD'],
          payload: {
            mimeType: 'text/plain',
            body: { data: Buffer.from('只读验收正文').toString('base64url') },
          },
        };
      }
      return sample('a', ['INBOX', 'UNREAD']);
    });

    const snap = await gateway.sync(gmail, null, 1899000000000);
    expect(snap.messages).toMatchObject([{ externalId: 'a', unread: true }]);
    const delta = await gateway.sync(gmail, snap.cursor, 1899000000000);
    expect(delta.messages).toMatchObject([{ externalId: 'a', unread: true }]);
    const body = await gateway.readBody(gmail, 'a');
    expect(body).toEqual({ body: '只读验收正文', attachments: [] });

    expect(gmailCalls.length).toBeGreaterThanOrEqual(6);
    for (const call of gmailCalls) {
      expect(call.method).toBe('GET');
      expect(call.pathname).not.toMatch(/\/(modify|batchModify|trash|untrash|delete|send)$/);
    }
  });
  it('classifies Google OAuth invalid_grant on token refresh as auth without leaking provider diagnostics', async () => {
    const { gateway } = googleFixture((url) => {
      expect(url.href).toBe('https://oauth2.googleapis.com/token');
      return Response.json(
        { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' },
        { status: 400 },
      );
    });
    for (const run of [
      () => gateway.sync(gmail, '50', 1899000000000),
      () => gateway.readBody(gmail, 'a'),
    ]) {
      const failure = await run().catch((error) => error);
      expect(failure).toMatchObject({ kind: 'auth' });
      expect(String(failure)).not.toContain('invalid_grant');
      expect(String(failure)).not.toContain('expired or revoked');
    }

    const transient = googleFixture(() => new Response('upstream unavailable', { status: 503 }));
    await expect(transient.gateway.sync(gmail, '50', 1899000000000)).rejects.toMatchObject({ kind: 'temporary' });
  });
  it('accepts an omitted unchanged scope on refresh (RFC 6749 §5.1) and rejects an expanded scope on refresh', async () => {
    const omittedScope = googleFixture((url) => {
      if (url.pathname === '/token') return { access_token: 'fresh', token_type: 'Bearer' };
      if (url.searchParams.get('format') === 'minimal') return { id: 'a', labelIds: ['INBOX'] };
      return {
        id: 'a',
        labelIds: ['INBOX'],
        payload: { mimeType: 'text/plain', body: { data: Buffer.from('ok').toString('base64url') } },
      };
    });
    expect(await omittedScope.gateway.readBody(gmail, 'a')).toEqual({ body: 'ok', attachments: [] });

    const expandedScope = googleFixture(() => ({
      access_token: 'fresh',
      token_type: 'Bearer',
      scope: GOOGLE_MAIL_SCOPE + ' https://www.googleapis.com/auth/gmail.modify',
    }));
    await expect(expandedScope.gateway.readBody(gmail, 'a')).rejects.toMatchObject({ kind: 'auth' });
  });
  it('rejects snapshot sync when the refresh token resolves to a different Gmail address', async () => {
    const { gateway, fetcher } = googleFixture((url) => {
      if (url.pathname === '/token') return token;
      if (url.pathname.endsWith('/profile')) return { emailAddress: 'other-account@example.test', historyId: '50' };
      throw new Error('should not list messages for mismatched Gmail profile');
    });
    await expect(gateway.sync(gmail, null, 1899000000000)).rejects.toMatchObject({ kind: 'auth' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});

const imap = { provider: 'netease', email: 'test@163.com', authCode: 'synthetic' } as const;
function imapFixture() {
  const mail = {
    uid: 1,
    flags: new Set<string>(),
    internalDate: new Date(1900000000000),
    headers: Buffer.from('From: Pat <pat@example.test>\r\nSubject: Hello\r\n\r\n'),
  };
  const client = {
    on: vi.fn(),
    connect: vi.fn(async () => undefined),
    close: vi.fn(),
    logout: vi.fn(async () => undefined),
    mailboxOpen: vi.fn(async () => ({ uidValidity: 12n, readOnly: true })),
    search: vi.fn(async (query: { seen?: boolean }) => (query.seen === false && mail.flags.has('\\Seen') ? [] : [1])),
    fetchAll: vi.fn(async () => [mail]),
    fetchOne: vi.fn(async () => ({
      uid: 1,
      flags: new Set(),
      bodyStructure: {
        type: 'multipart/mixed',
        childNodes: [
          {
            type: 'text/plain',
            part: '1',
            disposition: 'attachment',
            dispositionParameters: { filename: 'secret.txt' },
            size: 90,
          },
          { type: 'text/plain', part: '2' },
        ],
      },
    })),
    download: vi.fn(async () => ({ content: Readable.from([Buffer.from('邮件正文')]) })),
  };
  const factory = vi.fn((_options: ImapFlowOptions) => client as unknown as ImapFlow);
  return { gateway: new ProviderMailGateway(google, { imap: factory }), client, mail, factory };
}
describe('QQ and NetEase read-only IMAP', () => {
  it.each([
    ['qqmail', 'imap.qq.com'],
    ['netease', 'imap.163.com'],
    ['szu_exmail', process.env.STONE_HOUSE_CLOUD === '1' ? 'hwimap.exmail.qq.com' : 'imap.exmail.qq.com'],
  ] as const)('opens %s INBOX over validated TLS and identifies the client', async (provider, host) => {
    const { gateway, factory, client } = imapFixture();
    await gateway.verifyImap({ ...imap, provider });
    expect(factory.mock.calls[0]?.[0]).toMatchObject({
      host,
      port: 993,
      secure: true,
      logger: false,
      tls: { rejectUnauthorized: true },
      clientInfo: { name: expect.any(String) },
    });
    expect(client.mailboxOpen).toHaveBeenCalledWith('INBOX', { readOnly: true });
    expect(client.fetchAll).not.toHaveBeenCalled();
  });
  it('tracks UIDVALIDITY, flag changes and disappearance without fetching body bytes', async () => {
    const { gateway, client, mail } = imapFixture();
    const first = await gateway.sync(imap, null, 1899000000000);
    expect(first).toMatchObject({ snapshot: true, messages: [{ externalId: '12:1', unread: true, subject: 'Hello' }] });
    mail.flags.add('\\Seen');
    const second = await gateway.sync(imap, first.cursor, 1899000000000);
    expect(second.messages).toMatchObject([{ externalId: '12:1', unread: false }]);
    const headerReads = client.fetchAll.mock.calls.length;
    const same = await gateway.sync(imap, second.cursor, 1899000000000);
    expect(same).toMatchObject({ snapshot: false, messages: [], removed: [] });
    expect(client.fetchAll).toHaveBeenCalledTimes(headerReads);
    client.search.mockResolvedValue([]);
    const removed = await gateway.sync(imap, same.cursor, 1899000000000);
    expect(removed).toMatchObject({ snapshot: false, removed: ['12:1'] });
    client.mailboxOpen.mockResolvedValue({ uidValidity: 13n, readOnly: true });
    client.search.mockResolvedValue([1]);
    expect(await gateway.sync(imap, removed.cursor, 1899000000000)).toMatchObject({
      snapshot: true,
      messages: [{ externalId: '13:1' }],
    });
    for (const [, query] of client.fetchAll.mock.calls as unknown as [unknown, Record<string, unknown>][]) {
      for (const key of ['source', 'bodyParts', 'bodyStructure', 'envelope']) expect(query).not.toHaveProperty(key);
    }
    expect(client.fetchAll).toHaveBeenCalledWith([1], expect.objectContaining({ headers: ['From', 'Subject'] }), {
      uid: true,
    });
    expect(client.download).not.toHaveBeenCalled();
  });
  it('expires a UID at the exact rolling cutoff without re-reading unchanged headers', async () => {
    const { gateway, client } = imapFixture();
    const first = await gateway.sync(imap, null, 1899000000000);
    const reads = client.fetchAll.mock.calls.length;
    const after = await gateway.sync(imap, first.cursor, 1900000000001);
    expect(after).toMatchObject({ snapshot: false, messages: [], removed: ['12:1'] });
    const again = await gateway.sync(imap, after.cursor, 1900000000002);
    expect(again).toMatchObject({ snapshot: false, messages: [], removed: [] });
    expect(client.fetchAll).toHaveBeenCalledTimes(reads);
  });
  it('keeps the previous snapshot when a UID FETCH response is incomplete', async () => {
    const { gateway, client } = imapFixture();
    client.fetchAll.mockResolvedValue([]);
    await expect(gateway.sync(imap, null, 1899000000000)).rejects.toMatchObject({ kind: 'temporary' });
  });
  it('preserves cached headers if an IMAP body section is missing or the server returns a different UID', async () => {
    const { gateway, client } = imapFixture();
    client.download.mockResolvedValue({} as never);
    await expect(gateway.readBody(imap, '12:1')).rejects.toMatchObject({ kind: 'temporary' });
    client.fetchOne.mockResolvedValue({ uid: 2 } as never);
    await expect(gateway.readBody(imap, '12:1')).rejects.toMatchObject({ kind: 'temporary' });
  });
  it('rejects reused UIDs before body access and downloads only a typed displayable text part', async () => {
    const { gateway, client } = imapFixture();
    await expect(gateway.readBody(imap, '11:1')).rejects.toMatchObject({ kind: 'gone' });
    expect(client.download).not.toHaveBeenCalled();
    const body = await gateway.readBody(imap, '12:1');
    expect(body.body).toBe('邮件正文');
    expect(body.attachments).toEqual([{ name: 'secret.txt', size: '' }]);
    expect(client.download).toHaveBeenCalledWith(
      '1',
      '2',
      expect.objectContaining({ uid: true, maxBytes: expect.any(Number) }),
    );
  });
});

// Exercise ImapFlow's actual EXAMINE and BODY.PEEK commands and transfer decoding with in-memory sockets.
it('reads a base64-encoded UTF-8 IMAP part without setting the Seen flag on the wire', async () => {
  const commands: string[] = [];
  const transport = createStreamsTransport({
    open: () => {
      let controller: ReadableStreamDefaultController<Uint8Array>;
      const send = (line: string) => controller.enqueue(Buffer.from(line + '\r\n'));
      const readable = new ReadableStream<Uint8Array>({
        start(c) {
          controller = c;
          send('* PREAUTH [CAPABILITY IMAP4rev1 ID] fixture');
        },
      });
      const writable = new WritableStream<Uint8Array>({
        write(bytes) {
          const command = Buffer.from(bytes).toString().trim();
          commands.push(command);
          const tag = command.split(' ')[0];
          if (command.includes(' CAPABILITY')) send('* CAPABILITY IMAP4rev1 ID');
          if (command.includes(' ID ')) send('* ID ("name" "fixture")');
          if (command.includes(' LIST ')) send('* LIST () "/" "INBOX"');
          if (command.includes(' EXAMINE ')) {
            send('* FLAGS (\\Seen)');
            send('* 1 EXISTS');
            send('* OK [UIDVALIDITY 12] epoch');
            send(tag + ' OK [READ-ONLY] opened');
            return;
          }
          if (command.includes(' UID FETCH ')) {
            if (command.includes('BODY.PEEK[')) {
              const mime = 'Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n';
              send(
                '* 1 FETCH (UID 1 RFC822.SIZE 300 BODY[2.MIME] {' +
                  Buffer.byteLength(mime) +
                  '}\r\n' +
                  mime +
                  ' BODY[2]<0> {8}\r\n5L2g5aW9)',
              );
            } else {
              send(
                '* 1 FETCH (UID 1 FLAGS () BODYSTRUCTURE (("APPLICATION" "PDF" ("NAME" "skip.pdf") NIL NIL "BASE64" 10)("TEXT" "PLAIN" ("CHARSET" "UTF-8") NIL NIL "BASE64" 8 1) "MIXED"))',
              );
            }
          }
          send(tag + ' OK done');
        },
      });
      return { opened: Promise.resolve({ readable, writable, tls: { authorized: true } }), close() {} };
    },
  });
  const gateway = new ProviderMailGateway(google, { imap: (options) => new ImapFlow({ ...options, transport }) });
  expect(await gateway.readBody(imap, '12:1')).toMatchObject({ body: '你好', attachments: [{ name: 'skip.pdf' }] });
  const wire = commands.join('\n');
  expect(wire).toMatch(/ EXAMINE /);
  expect(wire).toMatch(/BODY\.PEEK\[2\]/);
  expect(wire).not.toMatch(/ SELECT | STORE |BODY\[|BODY\.PEEK\[1[.\]]/);
});

describe('NetEase 163 Coremail wire protocol and error classification', () => {
  function coremailTransport(options: {
    idTiming?: 'preauth' | 'postauth';
    loginReply?: string;
    examineReply?: string;
    commands: string[];
  }) {
    const idTiming = options.idTiming ?? 'preauth';
    return createStreamsTransport({
      open: () => {
        let controller: ReadableStreamDefaultController<Uint8Array>;
        let authenticated = false;
        let identified = false;
        const send = (line: string) => controller.enqueue(Buffer.from(line + '\r\n'));
        const readable = new ReadableStream<Uint8Array>({
          start(c) {
            controller = c;
            send('* OK Coremail System IMap Server Ready(163com[synthetic-fixture])');
          },
        });
        const writable = new WritableStream<Uint8Array>({
          write(bytes) {
            const command = Buffer.from(bytes).toString().trim();
            options.commands.push(command);
            const tag = command.split(' ')[0];
            if (command.includes(' CAPABILITY')) {
              const caps =
                idTiming === 'postauth' && !authenticated
                  ? 'IMAP4rev1 XLIST SPECIAL-USE LITERAL+ UIDPLUS'
                  : 'IMAP4rev1 XLIST SPECIAL-USE ID LITERAL+ UIDPLUS AUTH=XOAUTH2';
              send('* CAPABILITY ' + caps);
              send(tag + ' OK CAPABILITY completed');
              return;
            }
            if (command.includes(' ID ')) {
              identified = true;
              send('* ID ("name" "Coremail Imap" "vendor" "Mailtech" "TransID" "synthetic-tx")');
              send(tag + ' OK ID completed');
              return;
            }
            if (command.includes(' LOGIN ')) {
              if (options.loginReply) {
                send(tag + ' ' + options.loginReply);
                return;
              }
              authenticated = true;
              send(tag + ' OK LOGIN completed');
              return;
            }
            if (command.includes(' LIST ')) {
              send('* LIST () "/" "INBOX"');
              send(tag + ' OK LIST completed');
              return;
            }
            if (command.includes(' EXAMINE ')) {
              if (options.examineReply) {
                send(tag + ' ' + options.examineReply);
                return;
              }
              if (!identified) {
                send(tag + ' NO EXAMINE Unsafe Login. Please contact kefu@188.com for help');
                return;
              }
              send('* 1 EXISTS');
              send('* FLAGS (\\Seen \\Answered \\Flagged \\Deleted \\Draft)');
              send('* OK [UIDVALIDITY 16301] UIDs valid');
              send(tag + ' OK [READ-ONLY] EXAMINE completed');
              return;
            }
            if (command.includes(' UID SEARCH ')) {
              send('* SEARCH 101');
              send(tag + ' OK UID SEARCH completed');
              return;
            }
            if (command.includes(' UID FETCH ')) {
              if (command.includes('BODY.PEEK[HEADER.FIELDS')) {
                const hdr = 'From: =?gbk?B?suLK1A==?= <sender@example.test>\r\nSubject: =?gbk?B?xOO6ww==?=\r\n\r\n';
                send(
                  '* 1 FETCH (UID 101 BODY[HEADER.FIELDS (FROM SUBJECT)] {' +
                    Buffer.byteLength(hdr) +
                    '}\r\n' +
                    hdr +
                    ')',
                );
              } else if (command.includes('BODY.PEEK[1')) {
                const mime = 'Content-Type: text/plain; charset=gbk\r\nContent-Transfer-Encoding: base64\r\n\r\n';
                send(
                  '* 1 FETCH (UID 101 RFC822.SIZE 120 BODY[1.MIME] {' +
                    Buffer.byteLength(mime) +
                    '}\r\n' +
                    mime +
                    ' BODY[1]<0> {8}\r\nxOO6ww==)',
                );
              } else if (command.includes('BODYSTRUCTURE')) {
                send(
                  '* 1 FETCH (UID 101 FLAGS () BODYSTRUCTURE (("TEXT" "PLAIN" ("CHARSET" "GBK") NIL NIL "BASE64" 8 1)("TEXT" "HTML" ("CHARSET" "UTF-8") NIL NIL "BASE64" 16 1) "ALTERNATIVE"))',
                );
              } else {
                send('* 1 FETCH (UID 101 FLAGS () INTERNALDATE "19-Nov-2026 06:00:00 +0800")');
              }
              send(tag + ' OK UID FETCH completed');
              return;
            }
            send(tag + ' OK completed');
          },
        });
        return { opened: Promise.resolve({ readable, writable, tls: { authorized: true } }), close() {} };
      },
    });
  }

  it.each(['preauth', 'postauth'] as const)(
    'sends RFC 2971 ID before EXAMINE INBOX (%s capability), reads GBK metadata via BODY.PEEK, and never mutates Seen',
    async (idTiming) => {
      const commands: string[] = [];
      const transport = coremailTransport({ idTiming, commands });
      const gateway = new ProviderMailGateway(google, { imap: (options) => new ImapFlow({ ...options, transport }) });

      const synced = await gateway.sync(imap, null, Date.UTC(2026, 9, 25));
      expect(synced).toMatchObject({
        snapshot: true,
        messages: [{ externalId: '16301:101', fromName: '测试', fromEmail: 'sender@example.test', subject: '你好', unread: true }],
      });

      const idIndex = commands.findIndex((c) => c.includes(' ID '));
      const loginIndex = commands.findIndex((c) => c.includes(' LOGIN '));
      const examineIndex = commands.findIndex((c) => c.includes(' EXAMINE '));
      expect(idIndex).toBeGreaterThanOrEqual(0);
      expect(examineIndex).toBeGreaterThan(idIndex);
      if (idTiming === 'postauth') expect(idIndex).toBeGreaterThan(loginIndex);
      expect(commands[idIndex]).toContain('"name" "Stone House"');
      expect(commands[idIndex]).toContain('"vendor" "Stone House"');

      const body = await gateway.readBody(imap, '16301:101');
      expect(body).toEqual({ body: '你好', attachments: [] });

      const wire = commands.join('\n');
      expect(wire).toMatch(/BODY\.PEEK\[HEADER\.FIELDS \(From Subject\)\]/i);
      expect(wire).toMatch(/BODY\.PEEK\[1\]/);
      expect(wire).not.toMatch(/ SELECT | STORE |\bBODY\[/);
    },
  );

  it('classifies Coremail Unsafe Login refusal on EXAMINE as temporary without exposing raw server details', async () => {
    const commands: string[] = [];
    const transport = coremailTransport({
      commands,
      examineReply: 'NO EXAMINE Unsafe Login. Please contact kefu@188.com for help',
    });
    const gateway = new ProviderMailGateway(google, { imap: (options) => new ImapFlow({ ...options, transport }) });
    const failure = await gateway.verifyImap(imap).catch((error) => error);
    expect(failure).toMatchObject({ kind: 'temporary' });
    expect(String(failure)).not.toContain('Unsafe Login');
    expect(String(failure)).not.toContain('kefu@188.com');
  });

  it.each([
    'NO [UNAVAILABLE] System busy, try again later',
    'NO [TRYAGAIN] Rate limit exceeded',
    'NO LOGIN Too many connections from this IP',
    'NO LOGIN frequency limit, please try again later',
  ])('classifies transient or rate-limited LOGIN refusal (%s) as temporary rather than needs_reauth', async (loginReply) => {
    const commands: string[] = [];
    const transport = coremailTransport({ commands, loginReply });
    const gateway = new ProviderMailGateway(google, { imap: (options) => new ImapFlow({ ...options, transport }) });
    const failure = await gateway.verifyImap(imap).catch((error) => error);
    expect(failure).toMatchObject({ kind: 'temporary' });
    expect(String(failure)).not.toContain(loginReply);
  });

  it.each([
    'NO LOGIN Login error password error',
    'NO [AUTHENTICATIONFAILED] Invalid credentials',
  ])('classifies credential rejection (%s) as auth without exposing raw server details', async (loginReply) => {
    const commands: string[] = [];
    const transport = coremailTransport({ commands, loginReply });
    const gateway = new ProviderMailGateway(google, { imap: (options) => new ImapFlow({ ...options, transport }) });
    const failure = await gateway.verifyImap(imap).catch((error) => error);
    expect(failure).toMatchObject({ kind: 'auth' });
    expect(String(failure)).not.toContain('password error');
    expect(String(failure)).not.toContain('Invalid credentials');
  });
});

describe('QQ Mail XMIMAP4Server wire protocol, read-only INBOX, and error classification', () => {
  const qqCreds = { provider: 'qqmail', email: 'reader@qq.com', authCode: 'synthetic-qq-auth-code' } as const;

  function qqImapTransport(options: { loginReply?: string; commands: string[] }) {
    return createStreamsTransport({
      open: () => {
        let controller: ReadableStreamDefaultController<Uint8Array>;
        const send = (line: string) => controller.enqueue(Buffer.from(line + '\r\n'));
        const readable = new ReadableStream<Uint8Array>({
          start(c) {
            controller = c;
            send(
              '* OK [CAPABILITY IMAP4 IMAP4rev1 ID AUTH=PLAIN AUTH=LOGIN AUTH=XOAUTH2 NAMESPACE] QQMail XMIMAP4Server ready',
            );
          },
        });
        const writable = new WritableStream<Uint8Array>({
          write(bytes) {
            const command = Buffer.from(bytes).toString().trim();
            options.commands.push(command);
            const tag = command.split(' ')[0];
            if (command.includes(' CAPABILITY')) {
              send(
                '* CAPABILITY IMAP4 IMAP4rev1 XLIST MOVE IDLE XAPPLEPUSHSERVICE SASL-IR AUTH=PLAIN AUTH=LOGIN AUTH=XOAUTH2 NAMESPACE CHILDREN ID UIDPLUS',
              );
              send(tag + ' OK CAPABILITY Completed');
              return;
            }
            if (command.includes(' ID ')) {
              send('* ID ("name" "XMIMAP4Server" "vendor" "Tencent")');
              send(tag + ' OK ID completed');
              return;
            }
            if (command.includes(' LOGIN ') || command.includes(' AUTHENTICATE ')) {
              if (options.loginReply) {
                send(tag + ' ' + options.loginReply);
                return;
              }
              send(tag + ' OK Success login ok');
              return;
            }
            if (command.includes(' LIST ')) {
              send('* LIST (\\NoInferiors) "/" "INBOX"');
              send(tag + ' OK LIST completed');
              return;
            }
            if (command.includes(' EXAMINE ')) {
              send('* 2 EXISTS');
              send('* 1 RECENT');
              send('* FLAGS (\\Seen \\Answered \\Flagged \\Deleted \\Draft)');
              send('* OK [UIDVALIDITY 1700012345] UIDs valid');
              send(tag + ' OK [READ-ONLY] EXAMINE completed');
              return;
            }
            if (command.includes(' UID SEARCH ')) {
              send('* SEARCH 501 502');
              send(tag + ' OK SEARCH completed');
              return;
            }
            if (command.includes(' UID FETCH ')) {
              if (command.includes('BODY.PEEK[HEADER.FIELDS')) {
                const subjectB64 = Buffer.from('QQ邮箱：第1通道验收', 'utf8').toString('base64');
                const hdr =
                  'From: =?UTF-8?B?UVHpgq7nrrHmtYvor5U=?= <notice@qq.com>\r\nSubject: =?UTF-8?B?' +
                  subjectB64 +
                  '?=\r\n\r\n';
                send(
                  '* 2 FETCH (UID 502 BODY[HEADER.FIELDS (FROM SUBJECT)] {' +
                    Buffer.byteLength(hdr) +
                    '}\r\n' +
                    hdr +
                    ')',
                );
              } else if (command.includes('BODY.PEEK[1')) {
                const bodyText = '腾'.repeat(5010) + ' qqmail-tail-keyword-5000';
                const encoded = Buffer.from(bodyText, 'utf8').toString('base64');
                const mime = 'Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n';
                send(
                  '* 2 FETCH (UID 502 RFC822.SIZE 6400 BODY[1.MIME] {' +
                    Buffer.byteLength(mime) +
                    '}\r\n' +
                    mime +
                    ' BODY[1]<0> {' +
                    Buffer.byteLength(encoded) +
                    '}\r\n' +
                    encoded +
                    ')',
                );
              } else if (command.includes('BODYSTRUCTURE')) {
                send(
                  '* 2 FETCH (UID 502 FLAGS () BODYSTRUCTURE (("TEXT" "PLAIN" ("CHARSET" "UTF-8") NIL NIL "BASE64" 5440 80)("APPLICATION" "PDF" ("NAME" "qq-receipt.pdf") NIL NIL "BASE64" 128) "MIXED"))',
                );
              } else {
                // UID 501 is older than the exact 30-day cutoff; UID 502 is inside the 30-day window and unread.
                send('* 1 FETCH (UID 501 FLAGS () INTERNALDATE "20-Oct-2026 05:59:59 +0800")');
                send('* 2 FETCH (UID 502 FLAGS () INTERNALDATE "21-Nov-2026 10:00:00 +0800")');
              }
              send(tag + ' OK FETCH completed');
              return;
            }
            send(tag + ' OK completed');
          },
        });
        return { opened: Promise.resolve({ readable, writable, tls: { authorized: true } }), close() {} };
      },
    });
  }

  it('syncs only the 30-day INBOX window via EXAMINE + BODY.PEEK and reads >5000-char body without mutating QQ Mail Seen flag', async () => {
    const commands: string[] = [];
    const optionsSeen: ImapFlowOptions[] = [];
    const transport = qqImapTransport({ commands });
    const gateway = new ProviderMailGateway(google, {
      imap: (options) => {
        optionsSeen.push(options);
        return new ImapFlow({ ...options, transport });
      },
    });

    const cutoffMs = Date.UTC(2026, 9, 22, 0, 0, 0);
    const synced = await gateway.sync(qqCreds, null, cutoffMs);
    expect(optionsSeen[0]).toMatchObject({
      host: 'imap.qq.com',
      servername: 'imap.qq.com',
      port: 993,
      secure: true,
      tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2' },
    });
    expect(synced).toMatchObject({
      snapshot: true,
      messages: [
        {
          externalId: '1700012345:502',
          fromName: 'QQ邮箱测试',
          fromEmail: 'notice@qq.com',
          subject: 'QQ邮箱：第1通道验收',
          unread: true,
          preview: '',
        },
      ],
    });

    // Repeat sync with the returned cursor and unchanged flags issues no header or body fetch.
    const commandsBeforeRepeat = commands.length;
    const repeat = await gateway.sync(qqCreds, synced.cursor, cutoffMs);
    expect(repeat).toMatchObject({ snapshot: false, messages: [], removed: [] });
    const repeatWire = commands.slice(commandsBeforeRepeat).join('\n');
    expect(repeatWire).not.toMatch(/BODY\.PEEK/);

    // Explicit body read uses EXAMINE and BODY.PEEK[1], leaving attachment bytes unrequested and Seen unset.
    const body = await gateway.readBody(qqCreds, '1700012345:502');
    expect(body.body.length).toBeGreaterThan(5000);
    expect(body.body).toContain('qqmail-tail-keyword-5000');
    expect(body.attachments).toEqual([{ name: 'qq-receipt.pdf', size: '' }]);

    const wire = commands.join('\n');
    expect(wire).toMatch(/ EXAMINE INBOX/);
    expect(wire).toMatch(/UID FETCH 502 \(UID BODY\.PEEK\[HEADER\.FIELDS \(From Subject\)\]\)/i);
    expect(wire).toMatch(/BODY\.PEEK\[1\]/);
    expect(wire).not.toMatch(/ SELECT | STORE |\bBODY\[|BODY\.PEEK\[2/);
  });

  it.each([
    'NO LOGIN [AUTHENTICATIONFAILED] Login fail. Please check your authorization code or IMAP service.',
    'NO LOGIN fail. Account or password error.',
  ])('classifies revoked or invalid QQ Mail authorization code (%s) as auth without leaking server text', async (loginReply) => {
    const commands: string[] = [];
    const transport = qqImapTransport({ commands, loginReply });
    const gateway = new ProviderMailGateway(google, { imap: (options) => new ImapFlow({ ...options, transport }) });
    const failure = await gateway.verifyImap(qqCreds).catch((error) => error);
    expect(failure).toMatchObject({ kind: 'auth' });
    expect(String(failure)).not.toContain('authorization code');
    expect(String(failure)).not.toContain('password error');
  });

  it.each([
    'NO LOGIN Too many login failures, please try again later',
    'NO [UNAVAILABLE] System busy, please try again later',
    'NO LOGIN 登录太频繁，请稍后再试',
  ])('classifies transient or rate-limited QQ Mail login refusal (%s) as temporary rather than needs_reauth', async (loginReply) => {
    const commands: string[] = [];
    const transport = qqImapTransport({ commands, loginReply });
    const gateway = new ProviderMailGateway(google, { imap: (options) => new ImapFlow({ ...options, transport }) });
    const failure = await gateway.verifyImap(qqCreds).catch((error) => error);
    expect(failure).toMatchObject({ kind: 'temporary' });
    expect(String(failure)).not.toContain(loginReply);
  });
});

describe('SZU Student Mail (Tencent Exmail) wire protocol, read-only INBOX, and error classification', () => {
  const szuCreds = {
    provider: 'szu_exmail',
    email: '2024000001@mails.szu.edu.cn',
    authCode: 'synthetic-szu-exmail-dedicated-password',
  } as const;

  function szuExmailTransport(options: { loginReply?: string; commands: string[] }) {
    return createStreamsTransport({
      open: () => {
        let controller: ReadableStreamDefaultController<Uint8Array>;
        const send = (line: string) => controller.enqueue(Buffer.from(line + '\r\n'));
        const readable = new ReadableStream<Uint8Array>({
          start(c) {
            controller = c;
            send(
              '* OK [CAPABILITY IMAP4 IMAP4rev1 ID AUTH=PLAIN AUTH=LOGIN NAMESPACE] QQMail IMAP4Server ready',
            );
          },
        });
        const writable = new WritableStream<Uint8Array>({
          write(bytes) {
            const command = Buffer.from(bytes).toString().trim();
            options.commands.push(command);
            const tag = command.split(' ')[0];
            if (command.includes(' CAPABILITY')) {
              send(
                '* CAPABILITY IMAP4 IMAP4rev1 XLIST MOVE IDLE XAPPLEPUSHSERVICE AUTH=LOGIN AUTH=PLAIN NAMESPACE CHILDREN ID UIDPLUS',
              );
              send(tag + ' OK CAPABILITY Completed');
              return;
            }
            if (command.includes(' ID ')) {
              send('* ID ("name" "QQMail IMAP4Server" "vendor" "Tencent")');
              send(tag + ' OK ID completed');
              return;
            }
            if (command.includes(' LOGIN ') || command.includes(' AUTHENTICATE ')) {
              if (options.loginReply) {
                send(tag + ' ' + options.loginReply);
                return;
              }
              send(tag + ' OK Success login ok');
              return;
            }
            if (command.includes(' LIST ')) {
              send('* LIST (\\NoInferiors) "/" "INBOX"');
              send(tag + ' OK LIST completed');
              return;
            }
            if (command.includes(' EXAMINE ')) {
              send('* 2 EXISTS');
              send('* 1 RECENT');
              send('* FLAGS (\\Seen \\Answered \\Flagged \\Deleted \\Draft)');
              send('* OK [UIDVALIDITY 1732198140] UIDs valid');
              send(tag + ' OK [READ-ONLY] EXAMINE completed');
              return;
            }
            if (command.includes(' UID SEARCH ')) {
              send('* SEARCH 801 802');
              send(tag + ' OK SEARCH completed');
              return;
            }
            if (command.includes(' UID FETCH ')) {
              if (command.includes('BODY.PEEK[HEADER.FIELDS')) {
                const fromB64 = Buffer.from('深大教务与实验通知', 'utf8').toString('base64');
                const subjectB64 = Buffer.from('深大学生邮箱：首次同步后只读验收', 'utf8').toString('base64');
                const hdr =
                  'From: =?UTF-8?B?' +
                  fromB64 +
                  '?= <notice@mails.szu.edu.cn>\r\nSubject: =?UTF-8?B?' +
                  subjectB64 +
                  '?=\r\n\r\n';
                send(
                  '* 2 FETCH (UID 802 BODY[HEADER.FIELDS (FROM SUBJECT)] {' +
                    Buffer.byteLength(hdr) +
                    '}\r\n' +
                    hdr +
                    ')',
                );
              } else if (command.includes('BODY.PEEK[1')) {
                const bodyText = '深'.repeat(5025) + ' szu-exmail-tail-keyword-5000';
                const encoded = Buffer.from(bodyText, 'utf8').toString('base64');
                const mime = 'Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n';
                send(
                  '* 2 FETCH (UID 802 RFC822.SIZE 6800 BODY[1.MIME] {' +
                    Buffer.byteLength(mime) +
                    '}\r\n' +
                    mime +
                    ' BODY[1]<0> {' +
                    Buffer.byteLength(encoded) +
                    '}\r\n' +
                    encoded +
                    ')',
                );
              } else if (command.includes('BODYSTRUCTURE')) {
                send(
                  '* 2 FETCH (UID 802 FLAGS () BODYSTRUCTURE (("TEXT" "PLAIN" ("CHARSET" "UTF-8") NIL NIL "BASE64" 5480 82)("APPLICATION" "PDF" ("NAME" "szu-course-schedule.pdf") NIL NIL "BASE64" 256) "MIXED"))',
                );
              } else {
                // UID 801 is older than the 30-day cutoff; UID 802 is inside the 30-day window and unread.
                send('* 1 FETCH (UID 801 FLAGS () INTERNALDATE "20-Oct-2026 05:59:59 +0800")');
                send('* 2 FETCH (UID 802 FLAGS () INTERNALDATE "21-Nov-2026 22:09:00 +0800")');
              }
              send(tag + ' OK FETCH completed');
              return;
            }
            send(tag + ' OK completed');
          },
        });
        return { opened: Promise.resolve({ readable, writable, tls: { authorized: true } }), close() {} };
      },
    });
  }

  it('syncs only the 30-day INBOX window via EXAMINE + BODY.PEEK and reads >5000-char body without mutating Tencent Exmail Seen flag', async () => {
    const commands: string[] = [];
    const optionsSeen: ImapFlowOptions[] = [];
    const transport = szuExmailTransport({ commands });
    const gateway = new ProviderMailGateway(google, {
      imap: (options) => {
        optionsSeen.push(options);
        return new ImapFlow({ ...options, transport });
      },
    });

    const expectedHost = process.env.STONE_HOUSE_CLOUD === '1' ? 'hwimap.exmail.qq.com' : 'imap.exmail.qq.com';
    const cutoffMs = Date.UTC(2026, 9, 22, 0, 0, 0);
    const synced = await gateway.sync(szuCreds, null, cutoffMs);
    expect(optionsSeen[0]).toMatchObject({
      host: expectedHost,
      servername: expectedHost,
      port: 993,
      secure: true,
      tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2' },
    });
    expect(synced).toMatchObject({
      snapshot: true,
      messages: [
        {
          externalId: '1732198140:802',
          fromName: '深大教务与实验通知',
          fromEmail: 'notice@mails.szu.edu.cn',
          subject: '深大学生邮箱：首次同步后只读验收',
          unread: true,
          preview: '',
        },
      ],
    });

    // Repeat sync with unchanged UID flags performs no header or body fetch.
    const commandsBeforeRepeat = commands.length;
    const repeat = await gateway.sync(szuCreds, synced.cursor, cutoffMs);
    expect(repeat).toMatchObject({ snapshot: false, messages: [], removed: [] });
    const repeatWire = commands.slice(commandsBeforeRepeat).join('\n');
    expect(repeatWire).not.toMatch(/BODY\.PEEK/);

    // Explicit body read uses EXAMINE and BODY.PEEK[1], leaving attachment bytes unrequested and Seen unset.
    const body = await gateway.readBody(szuCreds, '1732198140:802');
    expect(body.body.length).toBeGreaterThan(5000);
    expect(body.body).toContain('szu-exmail-tail-keyword-5000');
    expect(body.attachments).toEqual([{ name: 'szu-course-schedule.pdf', size: '' }]);

    const wire = commands.join('\n');
    expect(wire).toMatch(/ EXAMINE INBOX/);
    expect(wire).toMatch(/UID FETCH 802 \(UID BODY\.PEEK\[HEADER\.FIELDS \(From Subject\)\]\)/i);
    expect(wire).toMatch(/BODY\.PEEK\[1\]/);
    expect(wire).not.toMatch(/ SELECT | STORE |\bBODY\[|BODY\.PEEK\[2/);
  });

  it.each([
    'NO LOGIN [AUTHENTICATIONFAILED] Login fail. Please check your client dedicated password.',
    'NO LOGIN [EXPIRED] Client password expired or revoked.',
  ])('classifies expired or revoked Tencent Exmail dedicated password (%s) as auth without leaking server text', async (loginReply) => {
    const commands: string[] = [];
    const transport = szuExmailTransport({ commands, loginReply });
    const gateway = new ProviderMailGateway(google, { imap: (options) => new ImapFlow({ ...options, transport }) });
    const failure = await gateway.verifyImap(szuCreds).catch((error) => error);
    expect(failure).toMatchObject({ kind: 'auth' });
    expect(String(failure)).not.toContain('dedicated password');
    expect(String(failure)).not.toContain('expired or revoked');
  });

  it.each([
    'NO LOGIN Too many login failures, please try again later',
    'NO [UNAVAILABLE] System busy, please try again later',
    'NO LOGIN 登录频率超限，请稍后再试',
  ])('classifies transient or rate-limited Tencent Exmail login refusal (%s) as temporary rather than needs_reauth', async (loginReply) => {
    const commands: string[] = [];
    const transport = szuExmailTransport({ commands, loginReply });
    const gateway = new ProviderMailGateway(google, { imap: (options) => new ImapFlow({ ...options, transport }) });
    const failure = await gateway.verifyImap(szuCreds).catch((error) => error);
    expect(failure).toMatchObject({ kind: 'temporary' });
    expect(String(failure)).not.toContain(loginReply);
  });
});

it.each([null, '40'])(
  'checks the exact Gmail timestamp before requesting a header for snapshot or history %s',
  async (cursor) => {
    const paths: string[] = [];
    const cutoff = 1_900_000_000_001;
    const { gateway } = googleFixture((url) => {
      if (url.pathname === '/token') return token;
      if (url.pathname.endsWith('/profile')) return profile;
      if (url.pathname.endsWith('/history'))
        return { historyId: '50', history: [{ id: '48', messages: [{ id: 'old' }, { id: 'in' }] }] };
      if (url.pathname.endsWith('/messages')) return { messages: [{ id: 'old' }, { id: 'in' }] };
      const id = url.pathname.split('/').pop()!;
      const date = id === 'old' ? cutoff - 1 : cutoff;
      const fields = url.searchParams.get('fields')!;
      paths.push(id + ' ' + fields);
      if (fields.includes('headers')) return { ...sample(id), internalDate: String(date) };
      expect(fields.split(',').sort()).toEqual(['id', 'internalDate', 'labelIds']);
      expect(url.searchParams.getAll('metadataHeaders')).toEqual([]);
      return { id, labelIds: ['INBOX'], internalDate: String(date) };
    });
    const result = await gateway.sync(gmail, cursor, cutoff);
    expect(result.messages.map((m) => m.externalId)).toEqual(['in']);
    expect(paths.filter((r) => r.startsWith('old '))).toHaveLength(1);
    expect(paths.find((r) => r.startsWith('old '))).not.toMatch(/headers|snippet/);
  },
);

it('fetches no IMAP header until UID and internal date place the message inside the exact cutoff', async () => {
  const { gateway, mail, client } = imapFixture();
  const old = { ...mail, internalDate: new Date(1899999999999) };
  const current = { ...mail, uid: 2 };
  client.search.mockResolvedValue([1, 2]);
  client.fetchAll.mockImplementation(async (...args: unknown[]) => {
    const [ids, query] = args as [number[], { headers?: string[] }];
    if (query.headers) expect(ids).toEqual([2]);
    return [old, current].filter((m) => ids.includes(m.uid));
  });
  const result = await gateway.sync(imap, null, 1900000000000);
  expect(result.messages.map((m) => m.externalId)).toEqual(['12:2']);
});

it('performs no network operation when authorization has already been cancelled', async () => {
  const signal = AbortSignal.abort(new Error('sensitive-reason'));
  const { gateway, fetcher } = googleFixture(() => token);
  const { gateway: imapGateway, factory } = imapFixture();
  for (const task of [
    () => gateway.exchangeGoogle('code', 'verifier', signal),
    () => gateway.sync(gmail, null, 0, signal),
    () => gateway.readBody(gmail, 'a', signal),
    () => imapGateway.verifyImap(imap, signal),
    () => imapGateway.sync(imap, null, 0, signal),
    () => imapGateway.readBody(imap, '12:1', signal),
  ]) {
    await expect(task()).rejects.toMatchObject({ kind: 'temporary' });
  }
  expect(fetcher).not.toHaveBeenCalled();
  expect(factory).not.toHaveBeenCalled();
});

it('propagates cancellation to Google OAuth and never calls profile after abort', async () => {
  const control = new AbortController();
  let transport: AbortSignal | null | undefined;
  const { gateway, fetcher } = googleFixture((_url, init) => {
    transport = init.signal;
    control.abort();
    return token;
  });
  await expect(gateway.exchangeGoogle('code', 'verifier', control.signal)).rejects.toMatchObject({ kind: 'temporary' });
  expect(transport?.aborted).toBe(true);
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('aborts a Gmail quota wait before retry or refresh', async () => {
  const control = new AbortController();
  const fetcher = vi.fn(async (input: URL | string | Request) => {
    if (String(input).endsWith('/token')) return Response.json(token);
    return new Response(null, { status: 429, headers: { 'Retry-After': '60' } });
  });
  const gateway = new ProviderMailGateway(google, { fetch: fetcher });
  const pending = gateway.sync(gmail, '40', 0, control.signal);
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  control.abort();
  await expect(pending).rejects.toMatchObject({ kind: 'temporary' });
  expect(fetcher).toHaveBeenCalledTimes(2);
}, 1000);

it('closes IMAP if authorization is cancelled during UID search and issues no later command', async () => {
  const { gateway, client } = imapFixture();
  const control = new AbortController();
  client.search.mockImplementation(async () => {
    control.abort();
    return [1];
  });
  await expect(gateway.sync(imap, null, 0, control.signal)).rejects.toMatchObject({ kind: 'temporary' });
  expect(client.close).toHaveBeenCalled();
  expect(client.fetchAll).not.toHaveBeenCalled();
  expect(client.logout).not.toHaveBeenCalled();
});

it('never downloads body parts after IMAP or Google metadata reads are cancelled', async () => {
  const { gateway, client } = imapFixture();
  const control = new AbortController();
  const metadata = await client.fetchOne();
  client.fetchOne.mockImplementation(async () => {
    control.abort();
    return metadata;
  });
  await expect(gateway.readBody(imap, '12:1', control.signal)).rejects.toMatchObject({ kind: 'temporary' });
  expect(client.download).not.toHaveBeenCalled();
  const other = new AbortController();
  const gmailApi = googleFixture((url) => {
    if (url.pathname === '/token') return token;
    other.abort();
    return { id: 'a', labelIds: ['INBOX'] };
  });
  await expect(gmailApi.gateway.readBody(gmail, 'a', other.signal)).rejects.toMatchObject({ kind: 'temporary' });
  expect(gmailApi.fetcher).toHaveBeenCalledTimes(2);
});

it('interrupts an in-progress IMAP body stream even when it has produced no bytes yet', async () => {
  const { gateway, client } = imapFixture();
  const control = new AbortController();
  let onRead!: () => void;
  const started = new Promise<void>((resolve) => {
    onRead = resolve;
  });
  const stream = new Readable({
    read() {
      onRead();
    },
  });
  client.download.mockResolvedValueOnce({ content: stream });
  const read = gateway.readBody(imap, '12:1', control.signal);
  await started;
  control.abort();
  await expect(read).rejects.toMatchObject({ kind: 'temporary' });
  expect(stream.destroyed).toBe(true);
}, 1000);
