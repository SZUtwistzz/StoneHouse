import { randomBytes } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { Secret, TOTP } from 'otpauth';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSession } from '../src/modules/auth/routes.js';
import { DEMO_IDS } from '../src/scenarios/ids.js';
import { makeApp, type TestApp } from './helpers.js';

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(entries: Array<{ name: string; data: Buffer; deflate?: boolean; dataDescriptor?: boolean }>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const crc = crc32(e.data);
    const method = e.deflate ? 8 : 0;
    const comp = e.deflate ? deflateRawSync(e.data) : e.data;
    const flags = e.dataDescriptor ? 0x0008 : 0;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(flags, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(e.dataDescriptor ? 0 : crc, 14);
    lh.writeUInt32LE(e.dataDescriptor ? 0 : comp.length, 18);
    lh.writeUInt32LE(e.dataDescriptor ? 0 : e.data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    const dd = e.dataDescriptor ? Buffer.alloc(16) : Buffer.alloc(0);
    if (e.dataDescriptor) {
      dd.writeUInt32LE(0x08074b50, 0);
      dd.writeUInt32LE(crc, 4);
      dd.writeUInt32LE(comp.length, 8);
      dd.writeUInt32LE(e.data.length, 12);
    }
    const localBlock = Buffer.concat([lh, nameBuf, comp, dd]);
    locals.push(localBlock);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(flags, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(comp.length, 20);
    cd.writeUInt32LE(e.data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([cd, nameBuf]));
    offset += localBlock.length;
  }
  const cdBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cdBuf, eocd]);
}

type XlsxCell = string | { kind: 'inline'; value: string } | { kind: 'num'; value: string; style?: number };

function xmlEsc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function colLetters(idx: number): string {
  let n = idx + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function buildTestXlsx(rows: XlsxCell[][], options: { dataDescriptor?: boolean } = {}): Buffer {
  const shared: string[] = [];
  const sharedMap = new Map<string, number>();
  const addShared = (s: string) => {
    const existing = sharedMap.get(s);
    if (existing !== undefined) return existing;
    const idx = shared.length;
    shared.push(s);
    sharedMap.set(s, idx);
    return idx;
  };
  const rowXml = rows
    .map((cells, rIdx) => {
      const rNum = rIdx + 1;
      const cellXml = cells
        .map((cell, cIdx) => {
          const ref = `${colLetters(cIdx)}${rNum}`;
          if (typeof cell === 'string') {
            if (cell === '') return '';
            const idx = addShared(cell);
            return `<c r="${ref}" t="s"><v>${idx}</v></c>`;
          }
          if (cell.kind === 'inline') {
            return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEsc(cell.value)}</t></is></c>`;
          }
          const styleAttr = cell.style !== undefined ? ` s="${cell.style}"` : '';
          return `<c r="${ref}"${styleAttr}><v>${xmlEsc(cell.value)}</v></c>`;
        })
        .join('');
      return `<row r="${rNum}">${cellXml}</row>`;
    })
    .join('');

  const sharedXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${shared.length}" uniqueCount="${shared.length}">` +
    shared.map((s) => `<si><t xml:space="preserve">${xmlEsc(s)}</t></si>`).join('') +
    `</sst>`;
  const stylesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd hh:mm:ss"/></numFmts>` +
    `<cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="164" applyNumberFormat="1"/></cellXfs>` +
    `</styleSheet>`;
  const workbookXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheets><sheet name="微信支付账单流水文件" sheetId="1" r:id="rId1"/></sheets></workbook>`;
  const relsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
    `</Relationships>`;
  const sheetXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowXml}</sheetData></worksheet>`;
  const contentTypesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `</Types>`;

  return buildZip([
    { name: '[Content_Types].xml', data: Buffer.from(contentTypesXml), deflate: true, dataDescriptor: options.dataDescriptor },
    { name: 'xl/workbook.xml', data: Buffer.from(workbookXml), deflate: true, dataDescriptor: options.dataDescriptor },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(relsXml), deflate: true, dataDescriptor: options.dataDescriptor },
    { name: 'xl/sharedStrings.xml', data: Buffer.from(sharedXml), deflate: true, dataDescriptor: options.dataDescriptor },
    { name: 'xl/styles.xml', data: Buffer.from(stylesXml), deflate: true, dataDescriptor: options.dataDescriptor },
    { name: 'xl/worksheets/sheet1.xml', data: Buffer.from(sheetXml), deflate: true, dataDescriptor: options.dataDescriptor },
  ]);
}

let t: TestApp;
beforeEach(async () => {
  t = await makeApp();
});
afterEach(async () => {
  await t.close();
});

describe('日记（26/27）', () => {
  it('lists the draft first, autosaves with versions, rejects a stale save from another device', async () => {
    const list = await t.get('/v1/life/journal');
    expect(list.body.items.map((j: any) => `${j.dateLabel} ${j.title} ${j.statusLabel}`)).toEqual(['11 月 19 日 给实验留下一点记录 草稿', '11 月 18 日 海边散步 已完成']);
    expect(list.body.todayDraftId).toBe('jrn_1119');
    const v = list.body.items[0].version;
    const saved = await t.send('PATCH', '/v1/life/journal/jrn_1119', { body: '更新后的正文' }, { 'if-match': `"${v}"` });
    expect(saved.body).toMatchObject({ savedLabel: '草稿已保存', version: v + 1 });
    const stale = await t.send('PATCH', '/v1/life/journal/jrn_1119', { body: '另一台设备' }, { 'if-match': `"${v}"` });
    expect(stale.status).toBe(412);
    const done = await t.send('PATCH', '/v1/life/journal/jrn_1119', { status: 'final' });
    expect(done.body.savedLabel).toBe('已完成');
  });
});

describe('足迹与健康（28/29）', () => {
  it('footprints grouped by date; shortcut visits deduplicated by externalRef', async () => {
    const tok = await t.send('POST', '/v1/ingest-tokens', { name: 'iPhone 快捷指令', scopes: ['footprints', 'health'] });
    const auth = { authorization: `Bearer ${tok.body.token}` };
    const visit = { visits: [{ date: '2026-11-19', place: '南山书城', externalRef: 'shortcut-1' }] };
    const a = await t.app.inject({ method: 'POST', url: '/v1/ingest/footprints', headers: auth, payload: visit });
    const b = await t.app.inject({ method: 'POST', url: '/v1/ingest/footprints', headers: auth, payload: visit });
    expect([a.json().accepted, b.json().accepted]).toEqual([1, 0]);
    const fp = await t.get('/v1/life/footprints');
    expect(fp.body.days[0]).toMatchObject({ dateLabel: '11 月 19 日' });
    expect(fp.body.days[0].items.map((i: any) => `${i.place} ${i.sourceLabel}`)).toEqual(['深圳大学粤海校区 手动记录', '南山书城 快捷指令']);
  });

  it('health week: 6,240 steps today; Apple Health upload overrides the manual value for that day only', async () => {
    const h = await t.get('/v1/life/health');
    expect(h.body.today).toMatchObject({ steps: 6240, stepsLabel: '6,240 步', activeLabel: '32 分钟' });
    expect(h.body.days.map((d: any) => d.steps)).toEqual([7120, 5480, 8350, 6240, null, null, null]);
    const tok = await t.send('POST', '/v1/ingest-tokens', { name: 'health', scopes: ['health'] });
    await t.app.inject({ method: 'POST', url: '/v1/ingest/health', headers: { authorization: `Bearer ${tok.body.token}` }, payload: { days: [{ date: '2026-11-19', steps: 7000 }] } });
    const after = await t.get('/v1/life/health');
    expect(after.body.days[3]).toMatchObject({ steps: 7000, source: 'Apple 健康（快捷指令上报）' });
    expect(after.body.days[2].steps).toBe(8350);
  });

  it('ingest tokens are scoped, cannot read, and can be revoked', async () => {
    const tok = await t.send('POST', '/v1/ingest-tokens', { name: 'health only', scopes: ['health'] });
    const auth = { authorization: `Bearer ${tok.body.token}` };
    const wrong = await t.app.inject({ method: 'POST', url: '/v1/ingest/footprints', headers: auth, payload: { visits: [{ place: 'x' }] } });
    expect(wrong.statusCode).toBe(403);
    t.ctx.config.devAutoLogin = false;
    expect((await t.app.inject({ method: 'GET', url: '/v1/today', headers: auth })).statusCode).toBe(401);
    t.ctx.config.devAutoLogin = true;
    await t.send('DELETE', `/v1/ingest-tokens/${tok.body.id}`);
    const revoked = await t.app.inject({ method: 'POST', url: '/v1/ingest/health', headers: auth, payload: { days: [{ date: '2026-11-19', steps: 1 }] } });
    expect(revoked.statusCode).toBe(401);
  });

  it('apple_health distinguishes 0 from omitted/unauthorized fields, preserves existing fields on partial re-upload, and ignores empty payloads', async () => {
    const tok = await t.send('POST', '/v1/ingest-tokens', { name: 'iphone-health', scopes: ['health'] });
    const auth = { authorization: `Bearer ${tok.body.token}` };

    // 1. Initial upload with both steps and activeMinutes
    const first = await t.app.inject({
      method: 'POST',
      url: '/v1/ingest/health',
      headers: auth,
      payload: { days: [{ date: '2026-11-19', steps: 7200, activeMinutes: 35 }] },
    });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ ok: true, accepted: 1 });
    let health = await t.get('/v1/life/health');
    expect(health.body.today).toMatchObject({ steps: 7200, stepsLabel: '7,200 步', activeMinutes: 35, activeLabel: '35 分钟' });
    expect(health.body.days[3]).toMatchObject({ date: '2026-11-19', steps: 7200, activeMinutes: 35, source: 'Apple 健康（快捷指令上报）' });

    // 2. Same-day partial re-upload omitting activeMinutes -> overwrites steps, preserves existing activeMinutes (35)
    const partial = await t.app.inject({
      method: 'POST',
      url: '/v1/ingest/health',
      headers: auth,
      payload: { days: [{ date: '2026-11-19', steps: 8100 }] },
    });
    expect(partial.statusCode).toBe(200);
    health = await t.get('/v1/life/health');
    expect(health.body.today).toMatchObject({ steps: 8100, stepsLabel: '8,100 步', activeMinutes: 35, activeLabel: '35 分钟' });

    // 3. Explicit 0 steps with omitted activeMinutes -> sets steps to 0 (included in weekAverageSteps), keeps activeMinutes = 35
    const zeroSteps = await t.app.inject({
      method: 'POST',
      url: '/v1/ingest/health',
      headers: auth,
      payload: { days: [{ date: '2026-11-19', steps: 0 }] },
    });
    expect(zeroSteps.statusCode).toBe(200);
    health = await t.get('/v1/life/health');
    expect(health.body.today).toMatchObject({ steps: 0, stepsLabel: '0 步', activeMinutes: 35, activeLabel: '35 分钟' });
    // Mon-Wed manual: 7120 + 5480 + 8350 = 20950; Thu apple_health: 0 -> avg of 4 days = Math.round(20950 / 4) = 5238
    expect(health.body.weekAverageSteps).toBe(5238);

    // 4. Explicit 0 activeMinutes with omitted steps -> preserves steps = 0, sets activeMinutes to 0
    const zeroActive = await t.app.inject({
      method: 'POST',
      url: '/v1/ingest/health',
      headers: auth,
      payload: { days: [{ date: '2026-11-19', activeMinutes: 0 }] },
    });
    expect(zeroActive.statusCode).toBe(200);
    health = await t.get('/v1/life/health');
    expect(health.body.today).toMatchObject({ steps: 0, stepsLabel: '0 步', activeMinutes: 0, activeLabel: '0 分钟' });

    // 5. Payload with both fields omitted (e.g. unauthorized metrics) must not shadow manual data or clobber existing apple_health data
    const emptyMetrics = await t.app.inject({
      method: 'POST',
      url: '/v1/ingest/health',
      headers: auth,
      payload: { days: [{ date: '2026-11-18' }, { date: '2026-11-19' }] },
    });
    expect(emptyMetrics.statusCode).toBe(200);
    health = await t.get('/v1/life/health');
    expect(health.body.days[2]).toMatchObject({ date: '2026-11-18', steps: 8350, activeMinutes: 45, source: '手动记录' });
    expect(health.body.days[3]).toMatchObject({ date: '2026-11-19', steps: 0, activeMinutes: 0, source: 'Apple 健康（快捷指令上报）' });
  });

  it('apple_health coexists with manual source for traceability and handles Beijing-time next-day re-upload without cross-day duplication', async () => {
    const tok = await t.send('POST', '/v1/ingest-tokens', { name: 'iphone-health', scopes: ['health'] });
    const auth = { authorization: `Bearer ${tok.body.token}` };

    // Upload Day 1 (2026-11-19) where a manual row (6240 / 32) already exists
    await t.app.inject({
      method: 'POST',
      url: '/v1/ingest/health',
      headers: auth,
      payload: { days: [{ date: '2026-11-19', steps: 9000, activeMinutes: 42 }] },
    });

    // Both manual and apple_health rows coexist in storage for 2026-11-19 (manual remains traceable)
    const day1Rows = t.ctx.db.all<{ source: string; steps: number | null; active_minutes: number | null }>(
      'SELECT source, steps, active_minutes FROM health_daily WHERE day = ? ORDER BY source ASC',
      ['2026-11-19'],
    );
    expect(day1Rows).toEqual([
      { source: 'apple_health', steps: 9000, active_minutes: 42 },
      { source: 'manual', steps: 6240, active_minutes: 32 },
    ]);

    // Advance business clock to 2026-11-20 00:30 Beijing time (= 2026-11-19 16:30 UTC)
    t.ctx.clock.pin(Date.parse('2026-11-20T00:30:00+08:00'));

    // Next-day upload + same-day partial re-upload
    await t.app.inject({
      method: 'POST',
      url: '/v1/ingest/health',
      headers: auth,
      payload: { days: [{ date: '2026-11-20', steps: 1234, activeMinutes: 12 }] },
    });
    await t.app.inject({
      method: 'POST',
      url: '/v1/ingest/health',
      headers: auth,
      payload: { days: [{ date: '2026-11-20', steps: 2345 }] },
    });

    const health = await t.get('/v1/life/health');
    expect(health.body.days[3]).toMatchObject({ date: '2026-11-19', isToday: false, steps: 9000, activeMinutes: 42, source: 'Apple 健康（快捷指令上报）' });
    expect(health.body.days[4]).toMatchObject({ date: '2026-11-20', isToday: true, steps: 2345, activeMinutes: 12, source: 'Apple 健康（快捷指令上报）' });
    expect(health.body.today).toMatchObject({ steps: 2345, stepsLabel: '2,345 步', activeMinutes: 12, activeLabel: '12 分钟' });
    expect(health.body.sources.map((s: any) => s.source).sort()).toEqual(['apple_health', 'manual']);

    // Verify no cross-day duplication in health_daily for apple_health
    const appleRows = t.ctx.db.all<{ day: string; steps: number | null; active_minutes: number | null }>(
      'SELECT day, steps, active_minutes FROM health_daily WHERE source = ? ORDER BY day ASC',
      ['apple_health'],
    );
    expect(appleRows).toEqual([
      { day: '2026-11-19', steps: 9000, active_minutes: 42 },
      { day: '2026-11-20', steps: 2345, active_minutes: 12 },
    ]);
  });

  it('apple_health enforces health-only scope (403), revocation (401), and public-domain block (404)', async () => {
    vi.stubEnv('STONE_HOUSE_CLOUD', '1');
    vi.stubEnv('STONE_HOUSE_PUBLIC', '0');
    vi.resetModules();
    const { buildApp } = await import('../src/app.js');
    const { loadConfig } = await import('../src/config.js');
    const { ProviderMailGateway } = await import('../src/connectors/mail/gateway.js');
    const { hashPassword } = await import('../src/platform/crypto.js');
    const totp = new TOTP({ secret: new Secret({ size: 20 }) });
    const config = loadConfig({
      NODE_ENV: 'production',
      DATABASE_PATH: ':memory:',
      LOG_LEVEL: 'silent',
      CREDENTIALS_KEY: randomBytes(32).toString('base64'),
    }, { cookieSecure: false });
    const service = await buildApp({ ...config, domainTotp: totp.secret.base32 }, { mail: new ProviderMailGateway(() => null) });
    const privateHost = 'localhost:5175';
    const domain = 'stonehousedesk.cn';
    const password = randomBytes(24).toString('hex');
    const payload = { days: [{ date: '2026-11-22', steps: 6543, activeMinutes: 28 }] };
    try {
      service.ctx.db.run(
        'INSERT INTO owners(id,display_name,password_hash,created_at) VALUES(?,?,?,?)',
        ['owner', 'Test', await hashPassword(password), Date.now()],
      );
      const login = await service.app.inject({
        method: 'POST',
        url: '/v1/auth/login',
        headers: { host: privateHost },
        payload: { password, deviceName: 'Private CLI', mode: 'cookie' },
      });
      expect(login.statusCode).toBe(200);
      const cookie = String(login.headers['set-cookie']).split(';')[0]!;

      const mint = (name: string, scopes: string[], key: string) =>
        service.app.inject({
          method: 'POST',
          url: '/v1/ingest-tokens',
          headers: { host: privateHost, cookie, 'idempotency-key': key },
          payload: { name, scopes },
        });
      const healthTok = (await mint('iphone-health', ['health'], 'itk-apple-health-only')).json() as { id: string; token: string };
      const wrongTok = (await mint('iphone-footprints', ['footprints'], 'itk-footprints-only')).json() as { id: string; token: string };

      // Public domain blocks /v1/ingest/health with 404 both without and with a valid token
      expect((await service.app.inject({ method: 'POST', url: '/v1/ingest/health', headers: { host: domain }, payload })).statusCode).toBe(404);
      expect((await service.app.inject({
        method: 'POST',
        url: '/v1/ingest/health',
        headers: { host: domain, authorization: `Bearer ${healthTok.token}` },
        payload,
      })).statusCode).toBe(404);

      // Private host: missing token -> 401; wrong scope -> 403 TOKEN_SCOPE
      expect((await service.app.inject({ method: 'POST', url: '/v1/ingest/health', headers: { host: privateHost }, payload })).statusCode).toBe(401);
      const wrongScope = await service.app.inject({
        method: 'POST',
        url: '/v1/ingest/health',
        headers: { host: privateHost, authorization: `Bearer ${wrongTok.token}` },
        payload,
      });
      expect(wrongScope.statusCode).toBe(403);
      expect(wrongScope.json().error.code).toBe('TOKEN_SCOPE');

      // Valid health-only token succeeds on private host
      const ok = await service.app.inject({
        method: 'POST',
        url: '/v1/ingest/health',
        headers: { host: privateHost, authorization: `Bearer ${healthTok.token}` },
        payload,
      });
      expect(ok.statusCode).toBe(200);
      expect(ok.json()).toEqual({ ok: true, accepted: 1 });

      const read = await service.app.inject({
        method: 'GET',
        url: '/v1/life/health?date=2026-11-22',
        headers: { host: privateHost, cookie },
      });
      expect(read.statusCode).toBe(200);
      expect(read.json().days[6]).toMatchObject({ date: '2026-11-22', steps: 6543, activeMinutes: 28, source: 'Apple 健康（快捷指令上报）' });

      // Revoking the token immediately rejects subsequent uploads with 401
      expect((await service.app.inject({
        method: 'DELETE',
        url: `/v1/ingest-tokens/${healthTok.id}`,
        headers: { host: privateHost, cookie },
      })).statusCode).toBe(200);
      expect((await service.app.inject({
        method: 'POST',
        url: '/v1/ingest/health',
        headers: { host: privateHost, authorization: `Bearer ${healthTok.token}` },
        payload,
      })).statusCode).toBe(401);
    } finally {
      await service.close();
      vi.unstubAllEnvs();
    }
  });

  it('footprints: lost-response replay deduplicates by externalRef, same place with different externalRef creates separate rows, blank externalRef never crashes, and coordinates/tracks are never stored', async () => {
    const tok = await t.send('POST', '/v1/ingest-tokens', { name: 'iphone-footprints', scopes: ['footprints'] });
    const auth = { authorization: `Bearer ${tok.body.token}` };

    // 1. First visit (even if caller mistakenly attaches lat/lng/coordinates/track, schema strips them)
    const visit1 = {
      visits: [{
        date: '2026-11-19',
        place: '南山图书馆',
        detail: '三楼自习',
        externalRef: 'visit-uuid-001',
        lat: 22.5329,
        lng: 113.9367,
        coordinates: [113.9367, 22.5329],
        track: [{ lat: 22.53, lng: 113.93 }],
      }],
    };
    const first = await t.app.inject({ method: 'POST', url: '/v1/ingest/footprints', headers: auth, payload: visit1 });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ ok: true, accepted: 1 });

    // 2. Simulate lost response and replay with same externalRef (including whitespace padding) -> accepted: 0, no duplicate
    const replay = await t.app.inject({
      method: 'POST',
      url: '/v1/ingest/footprints',
      headers: auth,
      payload: { visits: [{ date: '2026-11-19', place: '南山图书馆', detail: '三楼自习', externalRef: '  visit-uuid-001  ' }] },
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toEqual({ ok: true, accepted: 0 });

    // 3. Second independent visit to the SAME place on the SAME day with a new externalRef -> creates a separate item
    const second = await t.app.inject({
      method: 'POST',
      url: '/v1/ingest/footprints',
      headers: auth,
      payload: { visits: [{ date: '2026-11-19', place: '南山图书馆', externalRef: 'visit-uuid-002' }] },
    });
    expect(second.statusCode).toBe(200);
    expect(second.json()).toEqual({ ok: true, accepted: 1 });

    // 4. Within-batch duplicate externalRef counts only newly created rows
    const batch = await t.app.inject({
      method: 'POST',
      url: '/v1/ingest/footprints',
      headers: auth,
      payload: {
        visits: [
          { date: '2026-11-19', place: '科技园咖啡', externalRef: 'visit-uuid-003' },
          { date: '2026-11-19', place: '科技园咖啡', externalRef: 'visit-uuid-003' },
          { date: '2026-11-19', place: '后海滨路', externalRef: 'visit-uuid-004' },
        ],
      },
    });
    expect(batch.statusCode).toBe(200);
    expect(batch.json()).toEqual({ ok: true, accepted: 2 });

    // 5. Empty or whitespace-only externalRef is normalized to NULL (no SQLITE_CONSTRAINT_UNIQUE 500 on repeated empty refs)
    const blank1 = await t.app.inject({
      method: 'POST',
      url: '/v1/ingest/footprints',
      headers: auth,
      payload: { visits: [{ date: '2026-11-19', place: '校门便利店', externalRef: '' }] },
    });
    const blank2 = await t.app.inject({
      method: 'POST',
      url: '/v1/ingest/footprints',
      headers: auth,
      payload: { visits: [{ date: '2026-11-19', place: '校门便利店', externalRef: '   ' }] },
    });
    expect([blank1.statusCode, blank1.json().accepted, blank2.statusCode, blank2.json().accepted]).toEqual([200, 1, 200, 1]);

    // 6. Verify privacy boundary: table columns & API response contain no coordinates or tracks
    const cols = t.ctx.db.all<{ name: string }>('PRAGMA table_info(footprints)').map((c) => c.name);
    expect(cols).toEqual(['id', 'owner_id', 'visit_date', 'place', 'detail', 'source', 'external_ref', 'created_at']);

    const list = await t.get('/v1/life/footprints');
    const nov19 = list.body.days.find((d: any) => d.date === '2026-11-19');
    const libVisits = nov19.items.filter((i: any) => i.place === '南山图书馆');
    expect(libVisits).toHaveLength(2);
    expect(libVisits[0].id).not.toBe(libVisits[1].id);
    expect(libVisits[0]).toEqual({
      id: libVisits[0].id,
      place: '南山图书馆',
      detail: '三楼自习',
      source: 'shortcut',
      sourceLabel: '快捷指令',
    });
    expect(libVisits[1]).toEqual({
      id: libVisits[1].id,
      place: '南山图书馆',
      detail: '',
      source: 'shortcut',
      sourceLabel: '快捷指令',
    });
  });

  it('footprints: coexists with manual records and groups omitted dates by Beijing time across UTC midnight', async () => {
    const tok = await t.send('POST', '/v1/ingest-tokens', { name: 'iphone-footprints', scopes: ['footprints'] });
    const auth = { authorization: `Bearer ${tok.body.token}` };

    // Manual record and shortcut record for the same place on the same day coexist cleanly
    const manual = await t.send('POST', '/v1/life/footprints', { date: '2026-11-19', place: '南山书城', detail: '手动补录' });
    expect(manual.status).toBe(201);
    const shortcutSameDay = await t.app.inject({
      method: 'POST',
      url: '/v1/ingest/footprints',
      headers: auth,
      payload: { visits: [{ date: '2026-11-19', place: '南山书城', detail: '快捷指令打卡', externalRef: 'visit-book-1' }] },
    });
    expect(shortcutSameDay.json()).toEqual({ ok: true, accepted: 1 });

    // Pin clock to 2026-11-20 00:30 Beijing time (= 2026-11-19 16:30 UTC)
    t.ctx.clock.pin(Date.parse('2026-11-20T00:30:00+08:00'));

    // Visit with omitted date must be bucketed into 2026-11-20 (Beijing), not 2026-11-19 (UTC)
    const midnightVisit = await t.app.inject({
      method: 'POST',
      url: '/v1/ingest/footprints',
      headers: auth,
      payload: { visits: [{ place: '蛇口海上世界', detail: '夜宵', externalRef: 'visit-bj-midnight' }] },
    });
    expect(midnightVisit.statusCode).toBe(200);
    expect(midnightVisit.json()).toEqual({ ok: true, accepted: 1 });

    const list = await t.get('/v1/life/footprints');
    expect(list.body.days.map((d: any) => d.date)).toEqual(['2026-11-20', '2026-11-19', '2026-11-18']);
    expect(list.body.days[0]).toMatchObject({ date: '2026-11-20', dateLabel: '11 月 20 日', weekdayLabel: '星期五' });
    expect(list.body.days[0].items).toEqual([
      expect.objectContaining({ place: '蛇口海上世界', detail: '夜宵', source: 'shortcut', sourceLabel: '快捷指令' }),
    ]);
    const bookItems = list.body.days[1].items.filter((i: any) => i.place === '南山书城');
    expect(bookItems.map((i: any) => i.sourceLabel)).toEqual(['手动记录', '快捷指令']);
  });

  it('footprints: enforces footprints-only scope (403), no read access (401), revocation (401), and public-domain block (404)', async () => {
    vi.stubEnv('STONE_HOUSE_CLOUD', '1');
    vi.stubEnv('STONE_HOUSE_PUBLIC', '0');
    vi.resetModules();
    const { buildApp } = await import('../src/app.js');
    const { loadConfig } = await import('../src/config.js');
    const { ProviderMailGateway } = await import('../src/connectors/mail/gateway.js');
    const { hashPassword } = await import('../src/platform/crypto.js');
    const totp = new TOTP({ secret: new Secret({ size: 20 }) });
    const config = loadConfig({
      NODE_ENV: 'production',
      DATABASE_PATH: ':memory:',
      LOG_LEVEL: 'silent',
      CREDENTIALS_KEY: randomBytes(32).toString('base64'),
    }, { cookieSecure: false });
    const service = await buildApp({ ...config, domainTotp: totp.secret.base32 }, { mail: new ProviderMailGateway(() => null) });
    const privateHost = 'localhost:5175';
    const domain = 'stonehousedesk.cn';
    const password = randomBytes(24).toString('hex');
    const payload = { visits: [{ date: '2026-11-22', place: '深圳湾公园', detail: '海滨栈道', externalRef: 'fp-prod-001' }] };
    try {
      service.ctx.db.run(
        'INSERT INTO owners(id,display_name,password_hash,created_at) VALUES(?,?,?,?)',
        ['owner', 'Test', await hashPassword(password), Date.now()],
      );
      const login = await service.app.inject({
        method: 'POST',
        url: '/v1/auth/login',
        headers: { host: privateHost },
        payload: { password, deviceName: 'Private CLI', mode: 'cookie' },
      });
      expect(login.statusCode).toBe(200);
      const cookie = String(login.headers['set-cookie']).split(';')[0]!;

      const mint = (name: string, scopes: string[], key: string) =>
        service.app.inject({
          method: 'POST',
          url: '/v1/ingest-tokens',
          headers: { host: privateHost, cookie, 'idempotency-key': key },
          payload: { name, scopes },
        });
      const fpTok = (await mint('iphone-footprints', ['footprints'], 'itk-fp-only')).json() as { id: string; token: string };
      const healthTok = (await mint('iphone-health', ['health'], 'itk-health-only-for-fp')).json() as { id: string; token: string };

      // Public domain blocks /v1/ingest/footprints with 404 both without and with a valid token
      expect((await service.app.inject({ method: 'POST', url: '/v1/ingest/footprints', headers: { host: domain }, payload })).statusCode).toBe(404);
      expect((await service.app.inject({
        method: 'POST',
        url: '/v1/ingest/footprints',
        headers: { host: domain, authorization: `Bearer ${fpTok.token}` },
        payload,
      })).statusCode).toBe(404);

      // Private host: missing token -> 401; wrong scope -> 403 TOKEN_SCOPE
      expect((await service.app.inject({ method: 'POST', url: '/v1/ingest/footprints', headers: { host: privateHost }, payload })).statusCode).toBe(401);
      const wrongScope = await service.app.inject({
        method: 'POST',
        url: '/v1/ingest/footprints',
        headers: { host: privateHost, authorization: `Bearer ${healthTok.token}` },
        payload,
      });
      expect(wrongScope.statusCode).toBe(403);
      expect(wrongScope.json().error.code).toBe('TOKEN_SCOPE');

      // footprints-only token cannot write to /v1/ingest/health (403) and cannot read /v1/life/footprints (401)
      const crossWrite = await service.app.inject({
        method: 'POST',
        url: '/v1/ingest/health',
        headers: { host: privateHost, authorization: `Bearer ${fpTok.token}` },
        payload: { days: [{ date: '2026-11-22', steps: 100 }] },
      });
      expect(crossWrite.statusCode).toBe(403);
      expect(crossWrite.json().error.code).toBe('TOKEN_SCOPE');
      expect((await service.app.inject({
        method: 'GET',
        url: '/v1/life/footprints',
        headers: { host: privateHost, authorization: `Bearer ${fpTok.token}` },
      })).statusCode).toBe(401);

      // Valid footprints-only token succeeds once and deduplicates replay on private host
      const ok = await service.app.inject({
        method: 'POST',
        url: '/v1/ingest/footprints',
        headers: { host: privateHost, authorization: `Bearer ${fpTok.token}` },
        payload,
      });
      expect(ok.statusCode).toBe(200);
      expect(ok.json()).toEqual({ ok: true, accepted: 1 });

      const replay = await service.app.inject({
        method: 'POST',
        url: '/v1/ingest/footprints',
        headers: { host: privateHost, authorization: `Bearer ${fpTok.token}` },
        payload,
      });
      expect(replay.statusCode).toBe(200);
      expect(replay.json()).toEqual({ ok: true, accepted: 0 });

      const read = await service.app.inject({
        method: 'GET',
        url: '/v1/life/footprints',
        headers: { host: privateHost, cookie },
      });
      expect(read.statusCode).toBe(200);
      expect(read.json().days).toEqual([
        {
          date: '2026-11-22',
          dateLabel: '11 月 22 日',
          weekdayLabel: '星期日',
          items: [
            expect.objectContaining({ place: '深圳湾公园', detail: '海滨栈道', source: 'shortcut', sourceLabel: '快捷指令' }),
          ],
        },
      ]);

      // Revoking the token immediately rejects subsequent uploads with 401
      expect((await service.app.inject({
        method: 'DELETE',
        url: `/v1/ingest-tokens/${fpTok.id}`,
        headers: { host: privateHost, cookie },
      })).statusCode).toBe(200);
      expect((await service.app.inject({
        method: 'POST',
        url: '/v1/ingest/footprints',
        headers: { host: privateHost, authorization: `Bearer ${fpTok.token}` },
        payload: { visits: [{ date: '2026-11-22', place: '撤销测试', externalRef: 'fp-prod-002' }] },
      })).statusCode).toBe(401);
    } finally {
      await service.close();
      vi.unstubAllEnvs();
    }
  });
});

describe('账本（30–33）', () => {
  it('November is ¥142.00 = 96 + 24 + 22 and excludes the October ¥10; October shows ¥10.00', async () => {
    const s = await t.get('/v1/ledger/summary?month=2026-11');
    expect(s.body.expense.label).toBe('¥142.00');
    expect(s.body.categories.map((c: any) => c.label)).toEqual(['餐饮 ¥96.00', '交通 ¥24.00', '订阅 ¥22.00']);
    expect(s.body.categories.reduce((n: number, c: any) => n + c.cents, 0)).toBe(s.body.expense.cents);
    expect((await t.get('/v1/ledger/summary?month=2026-10')).body.expense.label).toBe('¥10.00');
    const list = await t.get('/v1/ledger/transactions?month=2026-11');
    expect(list.body.days[0]).toMatchObject({ dateLabel: '11 月 19 日', expenseLabel: '¥22.00' });
    expect(list.body.days[0].items[0]).toMatchObject({ title: '午餐', amountLabel: '−18.00', category: '餐饮', timeLabel: '11 月 19 日 12:10', sourceLabel: '手动记录' });
  });

  it('a transaction at 00:30 Beijing on Dec 1 belongs to December even though it is Nov 30 in UTC', async () => {
    await t.send('POST', '/v1/ledger/transactions', { type: 'expense', amountCents: 500, category: '餐饮', title: '夜宵', occurredAt: '2026-12-01T00:30:00+08:00' });
    expect((await t.get('/v1/ledger/summary?month=2026-11')).body.expense.label).toBe('¥142.00');
    expect((await t.get('/v1/ledger/summary?month=2026-12')).body.expense.label).toBe('¥5.00');
  });

  it('validates category against type and edits with If-Match', async () => {
    const bad = await t.send('POST', '/v1/ledger/transactions', { type: 'income', amountCents: 100, category: '餐饮', title: 'x', occurredAt: '2026-11-19T10:00:00+08:00' });
    expect(bad.status).toBe(400);
    const ok = await t.send('POST', '/v1/ledger/transactions', { type: 'income', amountCents: 150000, category: '生活费', title: '生活费', occurredAt: '2026-11-01T10:00:00+08:00' });
    expect(ok.body.amountLabel).toBe('+1500.00');
    const put = await t.send('PUT', `/v1/ledger/transactions/${ok.body.id}`, { type: 'income', amountCents: 160000, category: '生活费', title: '生活费', occurredAt: '2026-11-01T10:00:00+08:00' }, { 'if-match': '"1"' });
    expect(put.body.version).toBe(2);
    expect((await t.get('/v1/ledger/summary?month=2026-11')).body.income.label).toBe('¥1600.00');
  });

  it('imports a WeChat Pay CSV: preview writes nothing, confirm adds new rows, re-import adds zero', async () => {
    const csv = [
      '微信支付账单明细,,,,,,,,,,',
      '起始时间：[2026-11-01 00:00:00] 终止时间：[2026-11-19 23:59:59],,,,,,,,,,',
      '----------------------微信支付账单明细列表--------------------,,,,,,,,,,',
      '交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号,商户单号,备注',
      '2026-11-18 12:05:00,商户消费,南区食堂,午餐,支出,¥15.50,零钱,支付成功,4200001\t,M1\t,/',
      '2026-11-17 09:00:00,商户消费,深圳地铁,乘车,支出,¥3.00,零钱,支付成功,4200002\t,M2\t,/',
      '2026-11-16 20:00:00,零钱提现,招商银行,/,/,¥100.00,零钱,提现已到账,4200003\t,/,/',
      '2026-11-15 10:00:00,转账,妈妈,/,收入,¥500.00,零钱,已存入零钱,4200004\t,/,/',
    ].join('\n');
    const body = { fileName: '微信支付账单.csv', contentBase64: Buffer.from(csv).toString('base64') };
    const p = await t.send('POST', '/v1/ledger/imports', body);
    expect(p.status).toBe(201);
    expect(p.body).toMatchObject({ source: 'wechatpay', totalRows: 3, newCount: 3, duplicateCount: 0, expenseLabel: '¥18.50' });
    expect(p.body.skipped).toEqual([{ reason: '不计收支（转账、提现等）', count: 1 }]);
    expect((await t.get('/v1/ledger/summary?month=2026-11')).body.expense.label).toBe('¥142.00');
    const c = await t.send('POST', `/v1/ledger/imports/${p.body.id}/confirm`);
    expect(c.body).toMatchObject({ status: 'confirmed', newCount: 3 });
    const s = await t.get('/v1/ledger/summary?month=2026-11');
    expect(s.body.expense.label).toBe('¥160.50');
    const tx = (await t.get('/v1/ledger/transactions?month=2026-11')).body.days.flatMap((d: any) => d.items);
    expect(tx.find((x: any) => x.title === '午餐' && x.source === 'wechatpay')).toMatchObject({ category: '餐饮', sourceLabel: '微信支付账单导入' });
    expect(tx.find((x: any) => x.title === '乘车')).toMatchObject({ category: '交通' });
    const again = await t.send('POST', '/v1/ledger/imports', body);
    expect(again.body).toMatchObject({ newCount: 0, duplicateCount: 3 });
    await t.send('POST', `/v1/ledger/imports/${again.body.id}/confirm`);
    expect((await t.get('/v1/ledger/summary?month=2026-11')).body.expense.label).toBe('¥160.50');
  });

  it('imports a GBK-encoded Alipay CSV', async () => {
    const csv = [
      '支付宝交易明细',
      '交易时间,交易分类,交易对方,对方账号,商品说明,收/支,金额,收/付款方式,交易状态,交易订单号,商家订单号,备注',
      '2026-11-12 18:30:00,餐饮美食,某某餐厅,a***,晚餐,支出,32.00,余额宝,交易成功,2026111200001\t,,',
      '2026-11-11 10:00:00,数码电器,某某旗舰店,b***,耳机,支出,99.00,花呗,交易关闭,2026111100002\t,,',
    ].join('\r\n');
    const gbk = Buffer.from(new TextEncoder().encode(csv)); // placeholder, replaced below
    void gbk;
    const { execFileSync } = await import('node:child_process');
    const encoded = execFileSync('iconv', ['-f', 'UTF-8', '-t', 'GBK'], { input: csv });
    const p = await t.send('POST', '/v1/ledger/imports', { fileName: 'alipay.csv', contentBase64: encoded.toString('base64') });
    expect(p.body).toMatchObject({ source: 'alipay', totalRows: 1, expenseLabel: '¥32.00' });
    expect(p.body.sample[0]).toMatchObject({ title: '晚餐', category: '餐饮' });
    expect(p.body.skipped[0].reason).toContain('交易关闭');
    expect((await t.send('POST', '/v1/ledger/imports', { fileName: 'x.csv', contentBase64: Buffer.from('a,b\n1,2').toString('base64') })).status).toBe(422);
  });

  it('parses realistic Alipay CSV (preamble, GB18030/UTF-8 BOM, quotes, commas, long order IDs, refunds, skip reasons, cents)', async () => {
    const csvLines = [
      '------------------------------------------------------------------------------------',
      '支付宝（中国）网络技术有限公司  电子客户回单',
      '姓名：脱敏测试用户',
      '支付宝账户：138****0000',
      '起始时间：[2026-11-01 00:00:00]    终止时间：[2026-11-19 23:59:59]',
      '共11笔记录',
      '已收入：2笔 525.00元',
      '已支出：4笔 1,286.45元',
      '------------------------支付宝（中国）网络技术有限公司  电子客户回单------------------------',
      '交易时间,交易分类,交易对方,对方账号,商品说明,收/支,金额,收/付款方式,交易状态,交易订单号,商家订单号,备注,',
      '2026-11-18 19:20:05,餐饮美食,"某某小馆(南山店, 含外送)",m***@example.com,"套餐A, 加冰""美式""咖啡",支出,36.45,余额宝,交易成功,2026111822001488776655443322\t,202611180001\t,聚餐,',
      '2026-11-17 14:00:00,数码电器,某数码店,d***@example.com,27"便携显示器,支出,"1,200.00",招商银行信用卡(1234)&红包,交易成功,2026111722001488776655443321   \t,M2026111701\t,,',
      '2026-11-16 09:15:30,交通出行,深圳通,s***@example.com,深圳地铁乘车,支出,5.00,/,交易成功,2026111622001488776655443320\t,M2026111601\t,/,',
      '2026-11-15 11:11:11,服饰装扮,某服饰店,c***@example.com,卫衣,支出,199.00,花呗,交易关闭,2026111522001488776655443319\t,M2026111501\t,,',
      '2026-11-15 11:20:00,退款,某服饰店,c***@example.com,退款-卫衣,不计收支,199.00,花呗,退款成功,2026111522001488776655443319_2026111501\t,M2026111501\t,,',
      '2026-11-14 16:40:00,退款,某书店,b***@example.com,退款-教材差价,收入,25.00,余额,退款成功,2026111422001488776655443318\t,M2026111401_R1\t,,',
      '2026-11-14 08:30:00,教育培训,某书店,b***@example.com,数据结构教材,支出,45.00,余额宝,交易成功,2026111422001488776655443318\t,M2026111401\t,,',
      '2026-11-13 20:00:00,信用借还,花呗,/,花呗主动还款,不计收支,200.00,招商银行储蓄卡(5678),还款成功,2026111322001488776655443317\t,/,/,',
      '2026-11-12 10:00:00,转账红包,家人,f***@example.com,11月生活费,收入,500.00,余额,交易成功,2026111222001488776655443316\t,/,/,',
      '2026-11-11 23:59:59,日用百货,某便利店,k***@example.com,红包全额抵扣商品,支出,0.00,红包,交易成功,2026111122001488776655443315\t,/,/,',
      '2026-11-11 21:00:00,餐饮美食,某餐厅,k***@example.com,未付款订单,支出,28.00,余额宝,等待付款,2026111122001488776655443314\t,/,/,',
      '------------------------------------------------------------------------------------',
      '特别提示：以上明细仅作参考,请以实际对账单为准,如有疑问,请联系客服,联系电话95188,祝您生活愉快。',
    ].join('\r\n');

    // 1. Test GB18030 encoding (including a 4-byte GB18030 sequence in preamble)
    const { execFileSync } = await import('node:child_process');
    const gb18030Body = execFileSync('iconv', ['-f', 'UTF-8', '-t', 'GB18030'], { input: csvLines });
    const gb18030Buf = Buffer.concat([Buffer.from('注释'), Buffer.from([0x82, 0x35, 0x8f, 0x33]), Buffer.from('\r\n'), gb18030Body]);
    const beforeSummary = (await t.get('/v1/ledger/summary?month=2026-11')).body;

    const preview = await t.send('POST', '/v1/ledger/imports', {
      fileName: '支付宝交易明细(20261101-20261119).csv',
      contentBase64: gb18030Buf.toString('base64'),
    });
    expect(preview.status).toBe(201);
    expect(preview.body).toMatchObject({
      source: 'alipay',
      sourceLabel: '支付宝',
      status: 'previewed',
      totalRows: 6,
      newCount: 6,
      duplicateCount: 0,
      expenseCents: 128645,
      expenseLabel: '¥1286.45',
      incomeCents: 52500,
      incomeLabel: '¥525.00',
    });
    expect(preview.body.sample[0]).toMatchObject({
      title: '套餐A, 加冰"美式"咖啡',
      category: '餐饮',
      amountLabel: '−36.45',
      duplicate: false,
    });
    expect(preview.body.sample[1]).toMatchObject({
      title: '27"便携显示器',
      category: '购物',
      amountLabel: '−1200.00',
    });
    expect(preview.body.reconciliation).toMatchObject({ matched: true, official: { expenseCents: 128645 } });
    expect(preview.body.sample[3]).toMatchObject({
      title: '退款-教材差价',
      category: '退款',
      amountLabel: '+25.00',
    });
    expect(preview.body.skipped).toEqual(
      expect.arrayContaining([
        { reason: '状态为「交易关闭」', count: 1 },
        { reason: '不计收支（退款）', count: 1 },
        { reason: '不计收支（转账、提现等）', count: 1 },
        { reason: '金额为 0（无实际收支）', count: 1 },
        { reason: '状态为「等待付款」', count: 1 },
      ]),
    );

    // 2. Discard leaves the ledger untouched and blocks later confirmation
    const discarded = await t.send('POST', `/v1/ledger/imports/${preview.body.id}/discard`);
    expect(discarded.status).toBe(200);
    expect(discarded.body.status).toBe('discarded');
    expect((await t.get('/v1/ledger/summary?month=2026-11')).body).toEqual(beforeSummary);
    expect((await t.send('POST', `/v1/ledger/imports/${preview.body.id}/confirm`)).status).toBe(409);

    // 3. Re-upload UTF-8 with BOM version, confirm, verify repeated confirm idempotency & exact 28-digit ref
    const utf8Bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(csvLines, 'utf8')]);
    const p2 = await t.send('POST', '/v1/ledger/imports', {
      fileName: 'alipay-utf8-bom.csv',
      contentBase64: utf8Bom.toString('base64'),
    });
    expect(p2.body).toMatchObject({ newCount: 6, expenseCents: 128645, incomeCents: 52500 });
    const confirmed1 = await t.send('POST', `/v1/ledger/imports/${p2.body.id}/confirm`);
    expect(confirmed1.body).toMatchObject({
      status: 'confirmed',
      newCount: 6,
      duplicateCount: 0,
      expenseCents: 128645,
      incomeCents: 52500,
    });
    const confirmed2 = await t.send('POST', `/v1/ledger/imports/${p2.body.id}/confirm`);
    expect(confirmed2.body).toEqual(confirmed1.body);
    expect((await t.send('POST', `/v1/ledger/imports/${p2.body.id}/discard`)).status).toBe(409);

    const afterSummary = (await t.get('/v1/ledger/summary?month=2026-11')).body;
    expect(afterSummary.expense.cents).toBe(beforeSummary.expense.cents + 128645);
    expect(afterSummary.income.cents).toBe(beforeSummary.income.cents + 52500);

    // Verify full 28-digit order ID is stored intact and account fallback replaces '/'
    const storedRefs = t.ctx.db
      .all<{ external_ref: string; account: string }>('SELECT external_ref, account FROM transactions WHERE source = ? ORDER BY occurred_at DESC', ['alipay']);
    expect(storedRefs.map((r) => r.external_ref)).toContain('2026111822001488776655443322');
    expect(storedRefs.find((r) => r.external_ref === '2026111622001488776655443320')?.account).toBe('支付宝');
    expect(storedRefs.map((r) => r.external_ref)).toContain('2026111422001488776655443318#refund:M2026111401_R1');
  });

  it('deduplicates within-file duplicates, same-file re-imports, and overlapping date ranges', async () => {
    const header = '交易时间,交易分类,交易对方,对方账号,商品说明,收/支,金额,收/付款方式,交易状态,交易订单号,商家订单号,备注';
    const rowA = '2026-11-10 12:00:00,餐饮美食,食堂A,a***,午饭,支出,18.50,余额宝,交易成功,2026111022001400000000000001\t,M1\t,';
    const rowB = '2026-11-12 08:30:00,交通出行,地铁,b***,地铁通勤,支出,4.00,花呗,交易成功,2026111222001400000000000002\t,M2\t,';
    const rowC = '2026-11-15 19:00:00,文化休闲,影院,c***,电影票,支出,49.90,余额宝,交易成功,2026111522001400000000000003\t,M3\t,';

    // File 1 has rowA duplicated twice inside the same file plus rowB
    const file1 = [header, rowA, rowA, rowB].join('\n');
    const p1 = await t.send('POST', '/v1/ledger/imports', {
      fileName: 'alipay-nov10-12.csv',
      contentBase64: Buffer.from(file1).toString('base64'),
    });
    expect(p1.body).toMatchObject({ totalRows: 3, newCount: 2, duplicateCount: 1, expenseCents: 2250, expenseLabel: '¥22.50' });
    expect(p1.body.sample.map((s: any) => s.duplicate)).toEqual([false, true, false]);
    const c1 = await t.send('POST', `/v1/ledger/imports/${p1.body.id}/confirm`);
    expect(c1.body).toMatchObject({ newCount: 2, duplicateCount: 1, expenseCents: 2250 });

    // Re-importing the exact same file yields 0 new rows
    const pSame = await t.send('POST', '/v1/ledger/imports', {
      fileName: 'alipay-nov10-12.csv',
      contentBase64: Buffer.from(file1).toString('base64'),
    });
    expect(pSame.body).toMatchObject({ totalRows: 3, newCount: 0, duplicateCount: 3, expenseCents: 0 });
    const cSame = await t.send('POST', `/v1/ledger/imports/${pSame.body.id}/confirm`);
    expect(cSame.body).toMatchObject({ newCount: 0, duplicateCount: 3, expenseCents: 0 });

    // Overlapping date range (Nov 12–15): rowB is duplicate, only rowC is new
    const file2 = [header, rowB, rowC].join('\n');
    const pOverlap = await t.send('POST', '/v1/ledger/imports', {
      fileName: 'alipay-nov12-15.csv',
      contentBase64: Buffer.from(file2).toString('base64'),
    });
    expect(pOverlap.body).toMatchObject({ totalRows: 2, newCount: 1, duplicateCount: 1, expenseCents: 4990, expenseLabel: '¥49.90' });
    expect(pOverlap.body.sample.map((s: any) => s.duplicate)).toEqual([true, false]);
    const cOverlap = await t.send('POST', `/v1/ledger/imports/${pOverlap.body.id}/confirm`);
    expect(cOverlap.body).toMatchObject({ newCount: 1, duplicateCount: 1, expenseCents: 4990 });
    expect((await t.get('/v1/ledger/summary?month=2026-11')).body.expense.cents).toBe(14200 + 2250 + 4990);
  });

  it('rejects ZIP archives with unzip guidance and supports legacy Alipay web CSV headers', async () => {
    const zipBytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
    const zipRes = await t.send('POST', '/v1/ledger/imports', {
      fileName: 'alipay_export.zip',
      contentBase64: zipBytes.toString('base64'),
    });
    expect(zipRes.status).toBe(422);
    expect(zipRes.body.error.message).toContain('ZIP');

    const legacyCsv = [
      '支付宝交易记录明细查询',
      '交易号,商家订单号,交易创建时间,付款时间,最近修改时间,交易来源地,类型,交易对方,商品名称,金额（元）,收/支,交易状态,服务费（元）,成功退款（元）,备注,资金状态',
      '2026110822001400000000000099\t,M99\t,2026-11-08 13:14:00,2026-11-08 13:14:05,2026-11-08 13:14:05,支付宝网站,即时到账交易,校园书店,编译原理,68.80,支出,交易成功,0.00,0.00,,已支出',
    ].join('\n');
    const legacy = await t.send('POST', '/v1/ledger/imports', {
      fileName: 'alipay_record_20261108.csv',
      contentBase64: Buffer.from(legacyCsv).toString('base64'),
    });
    expect(legacy.status).toBe(201);
    expect(legacy.body).toMatchObject({ source: 'alipay', totalRows: 1, newCount: 1, expenseCents: 6880, expenseLabel: '¥68.80' });
    expect(legacy.body.sample[0]).toMatchObject({ title: '编译原理', category: '学习', amountLabel: '−68.80' });
  });

  it('imports a realistic WeChat Pay XLSX (Data Descriptor, 28+/32-digit IDs, refunds, transfers, 零钱通, same-amount different IDs)', async () => {
    const serialDate = String((Date.UTC(2026, 10, 17, 9, 5, 0) - Date.UTC(1899, 11, 30)) / 86400000);
    const xlsxRows: XlsxCell[][] = [
      ['微信支付账单明细'],
      ['微信昵称：[脱敏测试用户]'],
      ['起始时间：[2026-11-01 00:00:00] 终止时间：[2026-11-19 23:59:59]'],
      ['导出类型：[全部]'],
      ['注：充值/提现/理财通购买/零钱通存取/信用卡还款等交易，将计入中性交易'],
      ['----------------------微信支付账单明细列表--------------------'],
      ['交易时间', '交易类型', '交易对方', '商品', '收/支', '金额(元)', '支付方式', '当前状态', '交易单号', '商户单号', '备注'],
      // 1 & 2: identical amount/time/merchant, 28-digit IDs differing ONLY in the 28th digit
      ['2026-11-18 12:05:00', '商户消费', '南区食堂', '午餐套餐', '支出', '¥15.50', '零钱', '支付成功', '4200002345202611181234567890\t', 'M2026111801\t', '/'],
      ['2026-11-18 12:05:00', '商户消费', '南区食堂', '午餐套餐', '支出', '¥15.50', '零钱', '支付成功', { kind: 'inline', value: '4200002345202611181234567891\t' }, 'M2026111802\t', '/'],
      // 3: Excel numeric date + float-noise numeric amount
      [{ kind: 'num', value: serialDate, style: 1 }, '商户消费', '瑞幸咖啡', '生椰拿铁', '支出', { kind: 'num', value: '19.989999999999998' }, '零钱通', '支付成功', '4200002345202611171234567892', 'M2026111701', ''],
      // 4 & 5: partial refund (original 100.00 + refund income 30.00) with 32-digit & 28-digit IDs
      ['2026-11-16 14:00:00', '商户消费', '校园书店', '教材两本', '支出', '¥100.00', '招商银行信用卡(1234)', '已退款(￥30.00)', '42000023452026111600000000000001', 'M2026111601', '/'],
      ['2026-11-16 16:30:00', '商户消费-退款', '校园书店', '教材退一本', '收入', '¥30.00', '招商银行信用卡(1234)', '已退款', '5030002345202611161234567890', 'M2026111601', '/'],
      // 6 & 7: full refund pair -> both skipped cleanly
      ['2026-11-15 10:00:00', '商户消费', '某便利店', '日用品', '支出', '¥58.00', '零钱', '已全额退款', '4200002345202611151234567893', 'M2026111501', '/'],
      ['2026-11-15 10:20:00', '商户消费-退款', '某便利店', '日用品', '收入', '¥58.00', '零钱', '已全额退款', '5030002345202611151234567893', 'M2026111501', '/'],
      // 8 & 9: returned transfer & unclaimed transfer -> skipped
      ['2026-11-14 19:00:00', '转账', '同学甲', '/', '支出', '¥200.00', '零钱', '对方已退还', '1000050001202611141234567894', '/', '/'],
      ['2026-11-14 19:10:00', '转账', '同学乙', '/', '支出', '¥66.00', '零钱', '待对方收款', '1000050001202611141234567895', '/', '/'],
      // 10, 11, 12: neutral rows (零钱通, 零钱提现, 中性退款)
      ['2026-11-13 08:00:00', '转入零钱通', '零钱通', '/', '/', '¥300.00', '零钱', '支付成功', '4200002345202611131234567896', '/', '/'],
      ['2026-11-13 09:00:00', '零钱提现', '招商银行', '/', '/', '¥100.00', '零钱', '提现已到账', '4200002345202611131234567897', '/', '/'],
      ['2026-11-12 11:00:00', '商户消费-退款', '某网店', '退运费', '/', '¥12.00', '零钱', '已退款', '5030002345202611121234567898', '/', '/'],
      // 13: WeChat red packet income with '/' counterparty/goods/account -> falls back cleanly
      ['2026-11-11 20:00:00', '微信红包', '/', '/', '收入', '¥8.88', '/', '已存入零钱', '1000039901202611111234567899', '/', '/'],
    ];

    const xlsxBuf = buildTestXlsx(xlsxRows, { dataDescriptor: true });
    const beforeSummary = (await t.get('/v1/ledger/summary?month=2026-11')).body;

    const preview = await t.send('POST', '/v1/ledger/imports', {
      fileName: '微信支付账单流水文件(20261101-20261119).xlsx',
      contentBase64: xlsxBuf.toString('base64'),
    });
    expect(preview.status).toBe(201);
    expect(preview.body).toMatchObject({
      source: 'wechatpay',
      sourceLabel: '微信支付',
      status: 'previewed',
      totalRows: 6,
      newCount: 6,
      duplicateCount: 0,
      expenseCents: 15099,
      expenseLabel: '¥150.99',
      incomeCents: 3888,
      incomeLabel: '¥38.88',
    });
    expect(preview.body.sample[0]).toMatchObject({ title: '午餐套餐', category: '餐饮', amountLabel: '−15.50', duplicate: false });
    expect(preview.body.sample[1]).toMatchObject({ title: '午餐套餐', category: '餐饮', amountLabel: '−15.50', duplicate: false });
    expect(preview.body.sample[2]).toMatchObject({ occurredAt: '2026-11-17T09:05:00+08:00', title: '生椰拿铁', category: '餐饮', amountLabel: '−19.99' });
    expect(preview.body.sample[4]).toMatchObject({ title: '教材退一本', category: '退款', amountLabel: '+30.00' });
    expect(preview.body.sample[5]).toMatchObject({ title: '微信红包', category: '红包', amountLabel: '+8.88' });
    expect(preview.body.skipped).toEqual(
      expect.arrayContaining([
        { reason: '状态为「已全额退款」', count: 2 },
        { reason: '状态为「对方已退还」', count: 1 },
        { reason: '状态为「待对方收款」', count: 1 },
        { reason: '不计收支（零钱通、理财等）', count: 1 },
        { reason: '不计收支（转账、提现等）', count: 1 },
        { reason: '不计收支（退款）', count: 1 },
      ]),
    );

    // Discard leaves ledger untouched
    const disc = await t.send('POST', `/v1/ledger/imports/${preview.body.id}/discard`);
    expect(disc.status).toBe(200);
    expect(disc.body.status).toBe('discarded');
    expect((await t.get('/v1/ledger/summary?month=2026-11')).body).toEqual(beforeSummary);
    expect((await t.send('POST', `/v1/ledger/imports/${preview.body.id}/confirm`)).status).toBe(409);

    // Re-upload and confirm
    const p2 = await t.send('POST', '/v1/ledger/imports', {
      fileName: '微信支付账单流水文件(20261101-20261119).xlsx',
      contentBase64: xlsxBuf.toString('base64'),
    });
    const c1 = await t.send('POST', `/v1/ledger/imports/${p2.body.id}/confirm`);
    expect(c1.body).toMatchObject({ status: 'confirmed', newCount: 6, duplicateCount: 0, expenseCents: 15099, incomeCents: 3888 });
    expect((await t.send('POST', `/v1/ledger/imports/${p2.body.id}/confirm`)).body).toEqual(c1.body);

    const afterSummary = (await t.get('/v1/ledger/summary?month=2026-11')).body;
    expect(afterSummary.expense.cents).toBe(beforeSummary.expense.cents + 15099);
    expect(afterSummary.income.cents).toBe(beforeSummary.income.cents + 3888);

    // Verify exact 28-digit and 32-digit refs stored intact (both ...7890 and ...7891 preserved)
    const stored = t.ctx.db.all<{ external_ref: string; account: string; title: string }>(
      'SELECT external_ref, account, title FROM transactions WHERE source = ? ORDER BY external_ref ASC',
      ['wechatpay'],
    );
    expect(stored.map((s) => s.external_ref)).toEqual([
      '1000039901202611111234567899',
      '42000023452026111600000000000001',
      '4200002345202611171234567892',
      '4200002345202611181234567890',
      '4200002345202611181234567891',
      '5030002345202611161234567890',
    ]);
    expect(stored.find((s) => s.external_ref === '1000039901202611111234567899')).toMatchObject({ account: '微信支付', title: '微信红包' });

    // Re-importing the exact same XLSX adds zero rows
    const pAgain = await t.send('POST', '/v1/ledger/imports', {
      fileName: '微信支付账单流水文件(20261101-20261119).xlsx',
      contentBase64: xlsxBuf.toString('base64'),
    });
    expect(pAgain.body).toMatchObject({ totalRows: 6, newCount: 0, duplicateCount: 6, expenseCents: 0, incomeCents: 0 });
    const cAgain = await t.send('POST', `/v1/ledger/imports/${pAgain.body.id}/confirm`);
    expect(cAgain.body).toMatchObject({ newCount: 0, duplicateCount: 6, expenseCents: 0, incomeCents: 0 });
    expect((await t.get('/v1/ledger/summary?month=2026-11')).body).toEqual(afterSummary);
  });

  it('does not merge identical transaction IDs across Alipay and WeChat Pay, and guards precision loss / plain ZIP / legacy .xls', async () => {
    const sharedRef = '2026111899998888777766665555';
    const alipayCsv = [
      '交易时间,交易分类,交易对方,对方账号,商品说明,收/支,金额,收/付款方式,交易状态,交易订单号,商家订单号,备注',
      `2026-11-18 10:00:00,餐饮美食,某面馆,a***,牛肉面,支出,20.00,余额宝,交易成功,${sharedRef}\t,MA1\t,`,
    ].join('\n');
    const wechatXlsx = buildTestXlsx([
      ['交易时间', '交易类型', '交易对方', '商品', '收/支', '金额(元)', '支付方式', '当前状态', '交易单号', '商户单号', '备注'],
      ['2026-11-18 10:05:00', '商户消费', '某便利店', '矿泉水', '支出', '¥5.00', '零钱', '支付成功', sharedRef, 'MW1', '/'],
      // Within-file duplicate of the same WeChat ref
      ['2026-11-18 10:05:00', '商户消费', '某便利店', '矿泉水', '支出', '¥5.00', '零钱', '支付成功', sharedRef, 'MW1', '/'],
    ]);

    const pAli = await t.send('POST', '/v1/ledger/imports', { fileName: 'ali.csv', contentBase64: Buffer.from(alipayCsv).toString('base64') });
    await t.send('POST', `/v1/ledger/imports/${pAli.body.id}/confirm`);

    const pWx = await t.send('POST', '/v1/ledger/imports', { fileName: 'wx.xlsx', contentBase64: wechatXlsx.toString('base64') });
    expect(pWx.status).toBe(201);
    expect(pWx.body).toMatchObject({ source: 'wechatpay', totalRows: 2, newCount: 1, duplicateCount: 1, expenseCents: 500 });
    expect(pWx.body.sample.map((s: any) => s.duplicate)).toEqual([false, true]);
    const cWx = await t.send('POST', `/v1/ledger/imports/${pWx.body.id}/confirm`);
    expect(cWx.body).toMatchObject({ newCount: 1, duplicateCount: 1, expenseCents: 500 });

    const crossRows = t.ctx.db.all<{ source: string; amount_cents: number }>(
      'SELECT source, amount_cents FROM transactions WHERE external_ref = ? ORDER BY source ASC',
      [sharedRef],
    );
    expect(crossRows).toEqual([
      { source: 'alipay', amount_cents: 2000 },
      { source: 'wechatpay', amount_cents: 500 },
    ]);

    // Guard 1: Scientific notation transaction ID rejected with clear precision-loss message
    const sciCsv = [
      '交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号,商户单号,备注',
      '2026-11-18 12:00:00,商户消费,某食堂,午饭,支出,¥12.00,零钱,支付成功,4.20000234520261E+27,M1,/',
    ].join('\n');
    const sciRes = await t.send('POST', '/v1/ledger/imports', { fileName: 'resaved.csv', contentBase64: Buffer.from(sciCsv).toString('base64') });
    expect(sciRes.status).toBe(422);
    expect(sciRes.body.error.message).toContain('科学计数法');

    // Guard 2: Real plain ZIP containing a CSV (not an XLSX) rejected with unzip guidance
    const plainZip = buildZip([{ name: '微信支付账单.csv', data: Buffer.from(alipayCsv), deflate: true }]);
    const zipRes = await t.send('POST', '/v1/ledger/imports', { fileName: '微信支付账单.zip', contentBase64: plainZip.toString('base64') });
    expect(zipRes.status).toBe(422);
    expect(zipRes.body.error.message).toContain('ZIP');

    // Guard 3: Legacy .xls / encrypted Excel OLE2 file rejected cleanly
    const ole2 = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00, 0x00]);
    const xlsRes = await t.send('POST', '/v1/ledger/imports', { fileName: 'legacy.xls', contentBase64: ole2.toString('base64') });
    expect(xlsRes.status).toBe(422);
    expect(xlsRes.body.error.message).toContain('.xls');
  });

  it('reconciles Alipay & WeChat Pay official header totals to 0 cents and flags 1-cent discrepancies', async () => {
    // 1. Alipay CSV with full official summary (共N笔记录 / 已收入 / 已支出 / 不计收支) -> exact 0-cent match
    const alipayMatched = [
      '支付宝（中国）网络技术有限公司  电子客户回单',
      '共4笔记录',
      '已收入：1笔 50.00元',
      '已支出：2笔 136.45元',
      '不计收支：1笔 200.00元',
      '交易时间,交易分类,交易对方,对方账号,商品说明,收/支,金额,收/付款方式,交易状态,交易订单号,商家订单号,备注',
      '2026-11-18 12:00:00,餐饮美食,某餐厅,a***,午餐,支出,36.45,余额宝,交易成功,2026111800000000000000000001\t,M1\t,',
      '2026-11-17 18:00:00,数码电器,某商城,b***,鼠标,支出,100.00,亲情卡,交易成功,2026111700000000000000000002\t,M2\t,',
      '2026-11-16 09:00:00,投资理财,余额宝,/,余额宝收益发放,收入,50.00,余额宝,交易成功,2026111600000000000000000003\t,M3\t,',
      '2026-11-15 08:00:00,投资理财,余额宝,/,余额宝转入,不计收支,200.00,招商银行,交易成功,2026111500000000000000000004\t,M4\t,',
    ].join('\n');
    const pAli = await t.send('POST', '/v1/ledger/imports', {
      fileName: 'alipay-reconcile-ok.csv',
      contentBase64: Buffer.from(alipayMatched).toString('base64'),
    });
    expect(pAli.status).toBe(201);
    expect(pAli.body.reconciliation).toMatchObject({
      hasOfficialSummary: true,
      matched: true,
      mode: 'settled',
      diff: { totalCount: 0, expenseCents: 0, incomeCents: 0, neutralCents: 0 },
      summaryLabel: '与官方账单头核对一致（差 ¥0.00）',
      discrepancies: [],
    });

    // 2. Tamper official header by 1 cent (136.46 instead of 136.45) -> MUST flag mismatch
    const alipayOffByOneCent = alipayMatched.replace('已支出：2笔 136.45元', '已支出：2笔 136.46元');
    const pMismatch = await t.send('POST', '/v1/ledger/imports', {
      fileName: 'alipay-reconcile-1cent-diff.csv',
      contentBase64: Buffer.from(alipayOffByOneCent).toString('base64'),
    });
    expect(pMismatch.status).toBe(201);
    expect(pMismatch.body.reconciliation).toMatchObject({
      hasOfficialSummary: true,
      matched: false,
      mode: 'mismatch',
      diff: { totalCount: 0, expenseCents: -1, incomeCents: 0, neutralCents: 0 },
    });
    expect(pMismatch.body.reconciliation.discrepancies.join(' ')).toContain('¥0.01');

    // 3. WeChat Pay XLSX with official summary including neutral & skipped full-refund pair -> exact 0-cent match (all_rows mode)
    const wxMatchedXlsx = buildTestXlsx([
      ['微信支付账单明细'],
      ['共5笔记录'],
      ['收入：1笔 58.00元'],
      ['支出：3笔 176.00元'],
      ['中性交易：1笔 300.00元'],
      ['交易时间', '交易类型', '交易对方', '商品', '收/支', '金额(元)', '支付方式', '当前状态', '交易单号', '商户单号', '备注'],
      ['2026-11-18 12:00:00', '亲属卡交易', '某超市', '日用品', '支出', '¥100.00', '亲属卡(家人)', '支付成功', '4200009901202611180000000001', 'MW1', '/'],
      ['2026-11-18 13:00:00', '商户消费', '某咖啡', '美式咖啡', '支出', '¥18.00', '零钱(立减金抵扣¥2.00)', '支付成功', '4200009901202611180000000002', 'MW2', '/'],
      ['2026-11-17 10:00:00', '商户消费', '某网店', '充电线', '支出', '¥58.00', '零钱', '已全额退款', '4200009901202611170000000003', 'MW3', '/'],
      ['2026-11-17 10:15:00', '商户消费-退款', '某网店', '充电线', '收入', '¥58.00', '零钱', '已退款', '5030009901202611170000000003', 'MW3', '/'],
      ['2026-11-16 08:00:00', '转入零钱通', '零钱通', '/', '/', '¥300.00', '零钱', '支付成功', '4200009901202611160000000004', '/', '/'],
    ]);
    const pWx = await t.send('POST', '/v1/ledger/imports', {
      fileName: 'wechat-reconcile-ok.xlsx',
      contentBase64: wxMatchedXlsx.toString('base64'),
    });
    expect(pWx.status).toBe(201);
    // Full refund pair (¥58.00 已全额退款 + ¥58.00 已退款) must BOTH be skipped -> net 0, imported expense = ¥118.00, income = ¥0.00
    expect(pWx.body).toMatchObject({
      source: 'wechatpay',
      totalRows: 2,
      newCount: 2,
      expenseCents: 11800,
      incomeCents: 0,
    });
    expect(pWx.body.skipped).toEqual(
      expect.arrayContaining([
        { reason: '状态为「已全额退款」', count: 1 },
        { reason: '已全额退款（配对冲销）', count: 1 },
        { reason: '不计收支（零钱通、理财等）', count: 1 },
      ]),
    );
    expect(pWx.body.reconciliation).toMatchObject({
      hasOfficialSummary: true,
      matched: true,
      mode: 'all_rows',
      diff: { totalCount: 0, expenseCents: 0, incomeCents: 0, neutralCents: 0 },
      summaryLabel: '与官方账单头核对一致（差 ¥0.00）',
    });
  });

  it.each([
    ['alipay', '交易时间,交易分类,交易对方,对方账号,商品说明,收/支,金额,收/付款方式,交易状态,交易订单号',
      '2026-11-18 10:00:00,餐饮美食,食堂,/,午餐,支出,10.00,余额,交易成功,T100'],
    ['wechatpay', '交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号',
      '2026-11-18 10:00:00,商户消费,食堂,午餐,支出,10.00,零钱,支付成功,T100'],
  ])('blocks manual confirmation of a one-cent %s mismatch, permits discard and accepts a corrected file once', async (source, header, detail) => {
    const preview = (officialTotal: string) => t.send('POST', '/v1/ledger/imports', {
      fileName: source + '.csv', contentBase64: Buffer.from([`支出：1笔 ${officialTotal}元`, header, detail].join('\n')).toString('base64'),
    });
    const mismatch = await preview('10.01');
    expect(mismatch).toMatchObject({ status: 201, body: { source, status: 'previewed', reconciliation: { matched: false, diff: { expenseCents: -1 } } } });
    const id = mismatch.body.id;
    const summary = () => t.get('/v1/ledger/summary?month=2026-11');
    const before = (await summary()).body;
    for (const key of ['same-confirm', 'same-confirm', 'fresh-confirm']) {
      const result = await t.send('POST', `/v1/ledger/imports/${id}/confirm`, undefined, { 'idempotency-key': key });
      expect(result).toMatchObject({ status: 422, body: { error: { code: 'BILL_RECONCILIATION_MISMATCH', retryable: false, nextAction: { kind: 'fix_input' } } } });
    }
    expect((await summary()).body).toEqual(before);
    expect(t.ctx.db.get('SELECT status, applied, confirmed_at FROM ledger_imports WHERE id = ?', [id])).toEqual({ status: 'previewed', applied: null, confirmed_at: null });
    expect(t.ctx.db.all('SELECT seq FROM domain_events WHERE entity_id = ?', [id])).toHaveLength(0);
    expect(await t.send('POST', `/v1/ledger/imports/${id}/discard`)).toMatchObject({ status: 200, body: { status: 'discarded' } });
    expect(await t.send('POST', `/v1/ledger/imports/${id}/confirm`)).toMatchObject({ status: 409, body: { error: { code: 'IMPORT_DISCARDED' } } });

    const corrected = await preview('10.00');
    const confirm = () => t.send('POST', `/v1/ledger/imports/${corrected.body.id}/confirm`);
    const applied = await confirm();
    expect(applied).toMatchObject({ status: 200, body: { status: 'confirmed', newCount: 1, expenseCents: 1000 } });
    expect((await confirm()).body).toEqual(applied.body);
    expect((await preview('10.00')).body).toMatchObject({ newCount: 0, duplicateCount: 1 });
    expect((await summary()).body.expense.cents).toBe(before.expense.cents + 1000);
  });

  it('confirms a stored preview created before reconciliation metadata existed', async () => {
    const content = [
      '交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号',
      '2026-11-18 10:00:00,商户消费,食堂,午餐,支出,10.00,零钱,支付成功,T100',
    ].join('\n');
    const preview = await t.send('POST', '/v1/ledger/imports', { fileName: 'legacy.csv', contentBase64: Buffer.from(content).toString('base64') });
    expect(preview.body.reconciliation.hasOfficialSummary).toBe(false);
    t.ctx.db.run("UPDATE ledger_imports SET rows = json_remove(rows, '$.reconciliation') WHERE id = ?", [preview.body.id]);
    const confirm = () => t.send('POST', `/v1/ledger/imports/${preview.body.id}/confirm`);
    const applied = await confirm();
    expect(applied).toMatchObject({ status: 200, body: { status: 'confirmed', newCount: 1, expenseCents: 1000 } });
    expect(applied.body).not.toHaveProperty('reconciliation');
    expect((await confirm()).body).toEqual(applied.body);
  });

  it('handles partial refunds (Alipay 退款成功 + multi-partial refunds), full refund pairs, credit repayments, and returned transfers with 0-cent accuracy', async () => {
    const alipayEdgeCsv = [
      '支付宝（中国）网络技术有限公司  电子客户回单',
      '共9笔记录',
      '收入：4笔 165.00元',
      '支出：5笔 700.00元',
      '交易时间,交易分类,交易对方,对方账号,商品说明,收/支,金额,收/付款方式,交易状态,交易订单号,商家订单号,备注',
      // 1 & 2: Alipay partial refund where original expense has status「退款成功」(¥100) + refund row (¥30) -> net expense ¥70
      '2026-11-18 10:00:00,服饰装扮,某鞋店,s***,运动鞋两双,支出,100.00,花呗,退款成功,2026111811111111111111110001\t,M_PARTIAL_1\t,',
      '2026-11-18 12:00:00,退款,某鞋店,s***,退款-退一双,收入,30.00,花呗,退款成功,2026111811111111111111110001_R1\t,M_PARTIAL_1\t,',
      // 3, 4 & 5: Alipay TWO partial refunds on one ¥100 order (¥20 + ¥15) with identical base order ID -> net expense ¥65
      '2026-11-17 10:00:00,日用百货,某超市,m***,日用品组合,支出,100.00,余额宝,退款成功,2026111711111111111111110002\t,M_PARTIAL_2\t,',
      '2026-11-17 11:00:00,退款,某超市,m***,退款-缺货1,收入,20.00,余额宝,退款成功,2026111711111111111111110002\t,/\t,',
      '2026-11-17 14:00:00,退款,某超市,m***,退款-缺货2,收入,15.00,余额宝,退款成功,2026111711111111111111110002\t,/\t,',
      // 6 & 7: Alipay full refund pair (¥100 退款成功 expense + ¥100 退款成功 income) -> BOTH skipped, net ¥0
      '2026-11-16 09:00:00,数码电器,某数码店,d***,键盘,支出,100.00,花呗,退款成功,2026111611111111111111110003\t,M_FULL_3\t,',
      '2026-11-16 09:30:00,退款,某数码店,d***,退款-键盘,收入,100.00,花呗,退款成功,2026111611111111111111110003_R1\t,M_FULL_3\t,',
      // 8: Credit card / Huabei repayment mistakenly marked as 支出 -> skipped to prevent double-counting
      '2026-11-15 20:00:00,信用借还,花呗,/,花呗主动还款,支出,300.00,招商银行储蓄卡,还款成功,2026111511111111111111110004\t,/\t,',
      // 9: Normal credit card / combo payment expense -> kept
      '2026-11-14 12:00:00,餐饮美食,某餐厅,r***,双人餐,支出,100.00,招商银行信用卡(1234)&红包,交易成功,2026111411111111111111110005\t,M_COMBO_5\t,',
    ].join('\n');

    const p = await t.send('POST', '/v1/ledger/imports', {
      fileName: 'alipay-edge-cases.csv',
      contentBase64: Buffer.from(alipayEdgeCsv).toString('base64'),
    });
    expect(p.status).toBe(201);
    // Imported expenses: 100 + 100 + 100 = 300.00 (30000 cents)
    // Imported income refunds: 30 + 20 + 15 = 65.00 (6500 cents)
    // Net expense = 300.00 - 65.00 = 235.00 (70 + 65 + 100 = 235.00, 0-cent error!)
    expect(p.body).toMatchObject({
      totalRows: 6,
      newCount: 6,
      duplicateCount: 0,
      expenseCents: 30000,
      incomeCents: 6500,
    });
    expect(p.body.skipped).toEqual(
      expect.arrayContaining([
        { reason: '状态为「退款成功」', count: 1 },
        { reason: '已全额退款（配对冲销）', count: 1 },
        { reason: '内部资金划转（还款防重复计入）', count: 1 },
      ]),
    );
    expect(p.body.reconciliation).toMatchObject({
      hasOfficialSummary: true,
      matched: true,
      mode: 'all_rows',
      diff: { totalCount: 0, expenseCents: 0, incomeCents: 0, neutralCents: 0 },
    });

    // WeChat Pay returned transfer pair (对方已退还 + 转账退还 income) -> both skipped, net 0
    const wxTransferCsv = [
      '微信支付账单明细',
      '共2笔记录',
      '收入：1笔 200.00元',
      '支出：1笔 200.00元',
      '交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号,商户单号,备注',
      '2026-11-14 19:00:00,转账,同学甲,/,支出,¥200.00,零钱,对方已退还,1000050001202611140000000001,/,/',
      '2026-11-14 19:05:00,转账-退还,同学甲,转账退还,收入,¥200.00,零钱,已存入零钱,1000050001202611140000000002,/,/',
    ].join('\n');
    const pTr = await t.send('POST', '/v1/ledger/imports', {
      fileName: 'wechat-returned-transfer.csv',
      contentBase64: Buffer.from(wxTransferCsv).toString('base64'),
    });
    expect(pTr.status).toBe(201);
    expect(pTr.body).toMatchObject({ totalRows: 0, newCount: 0, expenseCents: 0, incomeCents: 0 });
    expect(pTr.body.skipped).toEqual(
      expect.arrayContaining([
        { reason: '状态为「对方已退还」', count: 1 },
        { reason: '转账退还（配对冲销）', count: 1 },
      ]),
    );
    expect(pTr.body.reconciliation).toMatchObject({ matched: true, diff: { totalCount: 0, expenseCents: 0, incomeCents: 0 } });
  });
});

describe('月账单单文件导入', () => {
  const imports = '/v1/ledger/imports';
  const aliHeader = '交易时间,交易分类,交易对方,商品说明,收/支,金额,交易状态,交易订单号,商家订单号';
  const wxHeader = '交易时间,交易类型,交易对方,商品,收/支,金额(元),当前状态,交易单号,商户单号';
  const purchase = '2026-10-31 23:59:59,餐饮美食,样例商店,午餐,支出,10.00,交易成功,T100,M100';
  const wxPurchase = '2026-10-31 23:59:59,商户消费,样例商店,午餐,支出,10.00,支付成功,T100,M100';
  const file = (...lines: string[]) => ({ source: 'auto', fileName: 'sample.csv', contentBase64: Buffer.from(lines.join('\n')).toString('base64') });
  const eventCount = (id: string) => t.ctx.db.get("SELECT COUNT(*) AS n FROM domain_events WHERE type='ledger.imported' AND entity_id=?", [id]);

  it('enforces the decoded and JSON limits on the listening HTTP route only', async () => {
    const origin = await t.app.listen({ host: '127.0.0.1', port: 0 });
    const post = (url: string, body: unknown, key: string) => fetch(origin + url, {
      method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': key }, body: JSON.stringify(body),
    });
    const max = 10 * 1024 * 1024;
    const csv = Buffer.from([aliHeader, purchase, ''].join('\n'));
    const padding = Buffer.from(' '.repeat(1023) + '\n');
    for (const size of [2 * 1024 * 1024, max, max + 1]) {
      const bytes = Buffer.alloc(size);
      csv.copy(bytes);
      bytes.fill(padding, csv.length);
      const response = await post(imports, { fileName: 'synthetic.csv', contentBase64: bytes.toString('base64') }, 'upload-' + size);
      const body = await response.json();
      if (size <= max) {
        expect(response.status).toBe(201);
        expect(body).toMatchObject({ newCount: 1, status: 'previewed' });
      } else {
        expect(response.status).toBe(413);
        expect(body.error).toMatchObject({ code: 'BILL_TOO_LARGE', nextAction: { kind: 'fix_input' } });
      }
    }
    const body = { ...file(aliHeader, purchase), padding: ' '.repeat(14 * 1024 * 1024) };
    const tooLarge = await t.send('POST', imports, body);
    expect(tooLarge.status).toBe(413);
    expect(tooLarge.body).toMatchObject({ error: { code: 'BILL_TOO_LARGE', message: expect.stringContaining('账期') } });
    const other = await t.send('POST', '/v1/ledger/transactions', { note: ' '.repeat(2 * 1024 * 1024) });
    expect(other.status).toBe(413);
    expect(other.body).toMatchObject({ error: { code: 'FST_ERR_CTP_BODY_TOO_LARGE' } });
    expect(t.ctx.db.get('SELECT COUNT(*) AS n FROM ledger_imports')).toEqual({ n: 2 });
    expect(t.ctx.db.all('SELECT id FROM transactions WHERE import_id IS NOT NULL')).toEqual([]);
  });

  it('rejects empty or incorrectly encoded files before saving a preview', async () => {
    const valid = file(aliHeader, purchase);
    for (const contentBase64 of ['', '!', valid.contentBase64 + '*', '=AAA', 'YQ=a', 'YQ===']) {
      expect(await t.send('POST', imports, { ...valid, contentBase64 })).toMatchObject({
        status: 422, body: { error: { code: 'BILL_UNREADABLE', nextAction: { kind: 'fix_input' } } },
      });
    }
    expect(t.ctx.db.all('SELECT id FROM ledger_imports')).toEqual([]);
  });

  it('applies the XLSX expanded worksheet limit before creating a preview', async () => {
    const zip = buildZip([{ name: 'xl/worksheets/sheet1.xml', data: Buffer.alloc(32 * 1024 * 1024 + 1, 32), deflate: true }]);
    expect(zip.length).toBeLessThan(10 * 1024 * 1024);
    expect(await t.send('POST', imports, { fileName: 'sheet.xlsx', contentBase64: zip.toString('base64') }))
      .toMatchObject({ status: 413, body: { error: { code: 'BILL_TOO_LARGE' } } });
    expect(t.ctx.db.all('SELECT id FROM ledger_imports')).toEqual([]);
  });

  it.each(['支出：1笔 10.01元', '共2笔记录'])('keeps the successful receipt when the other file disagrees with %s', async (official) => {
    const [a, w] = await Promise.all([
      t.send('POST', imports, file('支出：1笔 10.00元', aliHeader, purchase)),
      t.send('POST', imports, file(official, wxHeader, wxPurchase)),
    ]);
    expect(a).toMatchObject({ status: 201, body: { source: 'alipay', reconciliation: { matched: true } } });
    expect(w).toMatchObject({ status: 201, body: { source: 'wechatpay', reconciliation: { mode: 'mismatch' } } });
    expect(a.body.id).not.toBe(w.body.id);
    const confirmed = await t.send('POST', imports + '/' + a.body.id + '/confirm');
    expect(confirmed).toMatchObject({ status: 200, body: { newCount: 1, expenseCents: 1000 } });
    expect(await t.send('POST', imports + '/' + w.body.id + '/confirm')).toMatchObject({ status: 422, body: { error: { code: 'BILL_RECONCILIATION_MISMATCH' } } });
    expect(t.ctx.db.all('SELECT source, import_id, amount_cents FROM transactions WHERE import_id IS NOT NULL')).toEqual([
      { source: 'alipay', import_id: a.body.id, amount_cents: 1000 },
    ]);
    expect(t.ctx.db.get('SELECT status FROM ledger_imports WHERE id=?', [w.body.id])).toEqual({ status: 'previewed' });
    expect(eventCount(a.body.id)).toEqual({ n: 1 });
    expect(eventCount(w.body.id)).toEqual({ n: 0 });
  });

  it('replays a lost confirmation and returns the first receipt across sessions and later ledger edits', async () => {
    t.ctx.config.devAutoLogin = false;
    const session = (name: string) => ({ cookie: 'sh_session=' + createSession(t.ctx, DEMO_IDS.owner, 'cookie', name).token });
    const first = session('desktop');
    const second = session('phone');
    const data = file(aliHeader, purchase);
    const preview = await t.send('POST', imports, data, first);
    expect(preview.body.reconciliation.hasOfficialSummary).toBe(false);
    const id = preview.body.id;
    const confirm = imports + '/' + id + '/confirm';
    const firstHeaders = { ...first, 'idempotency-key': 'desktop-confirm' };
    const [a, b] = await Promise.all([t.send('POST', confirm, undefined, firstHeaders), t.send('POST', confirm, undefined, second)]);
    expect(a).toMatchObject({ status: 200, body: { newCount: 1, expenseCents: 1000 } });
    expect(b.body).toEqual(a.body);
    const retry = await t.send('POST', confirm, undefined, firstHeaders);
    expect(retry.headers['idempotent-replayed']).toBe('true');
    expect(retry.body).toEqual(a.body);
    const duplicate = await t.send('POST', imports, data, second);
    expect(duplicate.body).toMatchObject({ newCount: 0, duplicateCount: 1 });
    const duplicateUrl = imports + '/' + duplicate.body.id + '/confirm';
    const duplicateReceipt = await t.send('POST', duplicateUrl, undefined, second);
    expect(duplicateReceipt.body).toMatchObject({ status: 'confirmed', expenseCents: 0, sample: [{ duplicate: true }] });
    expect(eventCount(id)).toEqual({ n: 1 });
    expect(eventCount(duplicate.body.id)).toEqual({ n: 1 });
    const rows = t.ctx.db.all<{ id: string; import_id: string }>('SELECT id, import_id FROM transactions WHERE import_id IS NOT NULL');
    expect(rows).toEqual([{ id: expect.any(String), import_id: id }]);
    expect((await t.send('DELETE', '/v1/ledger/transactions/' + rows[0]!.id, undefined, first)).status).toBe(200);
    expect((await t.send('POST', duplicateUrl, undefined, second)).body).toEqual(duplicateReceipt.body);
  });

  it('requires an owner session and scopes confirm and discard to the owner of the preview', async () => {
    const device = await t.send('POST', '/v1/ingest-tokens', { name: 'sample', scopes: ['health'] });
    expect(device.status).toBe(201);
    t.ctx.config.devAutoLogin = false;
    const owner = { cookie: 'sh_session=' + createSession(t.ctx, DEMO_IDS.owner, 'cookie', 'test').token };
    const data = file(aliHeader, purchase);
    const preview = await t.send('POST', imports, data, owner);
    expect(preview.status).toBe(201);
    t.ctx.db.run("INSERT INTO owners(id,display_name,created_at) VALUES ('other','Sample',0)");
    const other = { cookie: 'sh_session=' + createSession(t.ctx, 'other', 'cookie', 'test').token };
    for (const headers of [{}, { authorization: 'Bearer ' + device.body.token }] as Record<string,string>[]) {
      expect((await t.send('POST', imports, data, headers)).status).toBe(401);
      for (const action of ['confirm', 'discard']) {
        expect((await t.send('POST', imports + '/' + preview.body.id + '/' + action, undefined, headers)).status).toBe(401);
      }
    }
    for (const action of ['confirm', 'discard']) {
      expect((await t.send('POST', imports + '/' + preview.body.id + '/' + action, undefined, other)).status).toBe(404);
    }
    expect(t.ctx.db.get('SELECT status FROM ledger_imports WHERE id=?', [preview.body.id])).toEqual({ status: 'previewed' });
    expect(eventCount(preview.body.id)).toEqual({ n: 0 });
  });

  it.each([true, false])('keeps the same net when a shorter export overlaps a fully refunded pair (paid first: %s)', async paidFirst => {
    const paid = wxPurchase.replace('10-31', '11-01');
    const reversed = paid.replace('支付成功', '已全额退款');
    const refund = '2026-11-02 08:00:00,商户消费-退款,样例商店,午餐,收入,10.00,已退款,R100,M100';
    const preview = (...lines: string[]) => t.send('POST', imports, file(wxHeader, ...lines));
    const confirm = (id: string) => t.send('POST', imports + '/' + id + '/confirm');
    const overlap = await preview(reversed, refund);
    expect(overlap.body.newCount).toBe(0);
    if (paidFirst) {
      const first = await preview(paid);
      expect((await confirm(first.body.id)).body.newCount).toBe(1);
      expect((await confirm(overlap.body.id)).body).toMatchObject({ newCount: 1, duplicateCount: 1, incomeCents: 1000 });
    } else {
      expect((await confirm(overlap.body.id)).body.newCount).toBe(0);
      for (const line of [paid, refund]) {
        const shorter = await preview(line);
        expect(shorter.body.newCount).toBe(0);
        expect((await confirm(shorter.body.id)).body.newCount).toBe(0);
      }
    }
    expect(t.ctx.db.get("SELECT COALESCE(SUM(CASE type WHEN 'expense' THEN amount_cents ELSE -amount_cents END),0) AS net FROM transactions WHERE import_id IS NOT NULL")).toEqual({ net: 0 });
  });

  it('counts a repeated partial refund once when deciding whether an order was fully refunded', async () => {
    const paid = purchase.replace('10-31', '11-01').replace('交易成功', '退款成功');
    const refund = '2026-11-02 08:00:00,退款,样例商店,退款,收入,5.00,退款成功,T100_R1,M100';
    const preview = await t.send('POST', imports, file(aliHeader, paid, refund, refund));
    expect(preview.body).toMatchObject({ newCount: 2, duplicateCount: 1, expenseCents: 1000, incomeCents: 500 });
    const confirmed = await t.send('POST', imports + '/' + preview.body.id + '/confirm');
    expect(confirmed.body).toMatchObject({ newCount: 2, duplicateCount: 1, expenseCents: 1000, incomeCents: 500 });
  });

  it('identifies separate Alipay refunds of the same order across overlapping and reordered downloads', async () => {
    const refund = (day: number, amount: string) => `2026-11-${day} 09:00:00,退款,样例商店,退差额,收入,${amount},退款成功,T100,M100`;
    const early = refund(10, '1.00');
    const late = refund(12, '2.00');
    const extra = refund(12, '0.50');
    const post = async (...lines: string[]) => {
      const preview = await t.send('POST', imports, file(aliHeader, ...lines));
      expect(preview.status).toBe(201);
      const confirmed = await t.send('POST', imports + '/' + preview.body.id + '/confirm');
      expect(confirmed.status).toBe(200);
      expect(confirmed.body.newCount).toBe(preview.body.newCount);
      return confirmed.body;
    };
    await post(early);
    expect(await post(late, early)).toMatchObject({ newCount: 1, duplicateCount: 1, incomeCents: 200 });
    // Earlier releases used @time for the second distinct refund on a reused order.
    const previous = t.ctx.db.get<{ id: string; external_ref: string; import_id: string }>(
      'SELECT id, external_ref, import_id FROM transactions WHERE source=? AND amount_cents=200', ['alipay'])!;
    const oldRef = previous.external_ref.replace(/:200$/, '');
    t.ctx.db.run('UPDATE transactions SET external_ref=?, note=? WHERE id=?', [oldRef, '本人留存', previous.id]);
    t.ctx.db.run("UPDATE ledger_imports SET rows=replace(rows,?,?) WHERE id=?", [previous.external_ref, oldRef, previous.import_id]);
    expect(await post(extra, late, early)).toMatchObject({ newCount: 1, duplicateCount: 2, incomeCents: 50 });
    expect(await post(extra, early, late)).toMatchObject({ newCount: 0, duplicateCount: 3, incomeCents: 0 });
    expect(t.ctx.db.get('SELECT SUM(amount_cents) AS total FROM transactions WHERE import_id IS NOT NULL')).toEqual({ total: 350 });
  });

  it.each([
    [aliHeader, purchase.replace('交易成功', '退款成功'), '2026-11-01 00:01:00,退款,样例商店,退款,收入,3.00,退款成功,T100_R1,M100', 300],
    [wxHeader, wxPurchase.replace('支付成功', '已全额退款'), '2026-11-01 00:01:00,商户消费-退款,样例商店,退款,收入,10.00,已退款,R100,M100', 1000],
  ] as const)('preserves dated cash flows across monthly and overlapping exports for %s', async (header, payment, refund, cents) => {
    const months = ['2026-10', '2026-11'];
    const summaries = () => Promise.all(months.map(async month => (await t.get('/v1/ledger/summary?month=' + month)).body));
    const before = await summaries();
    const post = async (...lines: string[]) => {
      const p = await t.send('POST', imports, file(header, ...lines));
      expect(p.status).toBe(201);
      return (await t.send('POST', imports + '/' + p.body.id + '/confirm')).body;
    };
    expect(await post(payment)).toMatchObject({ newCount: 1, expenseCents: 1000 });
    const tx = t.ctx.db.get<{ id: string; source: string }>('SELECT id, source FROM transactions WHERE import_id IS NOT NULL')!;
    t.ctx.db.run('UPDATE transactions SET note=? WHERE id=?', ['本人的备注', tx.id]);
    expect(await post(refund)).toMatchObject({ newCount: 1, incomeCents: cents });
    expect(await post(payment, refund)).toMatchObject({ newCount: 0, duplicateCount: 2 });
    expect(t.ctx.db.get('SELECT source,note FROM transactions WHERE id=?', [tx.id])).toEqual({ source: tx.source, note: '本人的备注' });
    const after = await summaries();
    const changes = after.map((s, i) => ({ expense: s.expense.cents - before[i].expense.cents, income: s.income.cents - before[i].income.cents }));
    expect(changes).toEqual([{ expense: 1000, income: 0 }, { expense: 0, income: cents }]);
    expect(changes.reduce((net, m) => net + m.expense - m.income, 0)).toBe(1000 - cents);
  });
});

describe('订阅与续费提醒（34/35）', () => {
  it('sorted by next renewal, ¥22/month total; editing the reminder changes only the reminder record', async () => {
    const r = await t.get('/v1/subscriptions');
    expect(r.body.items.map((s: any) => `${s.name} ${s.priceLabel} ${s.nextRenewalLabel} ${s.reminder.label}`)).toEqual([
      '云存储 ¥12.00 / 月 11 月 25 日 提前 3 天提醒',
      '音乐会员 ¥10.00 / 月 12 月 5 日 提前 3 天提醒',
    ]);
    expect(r.body.monthlyTotalLabel).toBe('¥22.00 / 月');
    const cloud = r.body.items[0];
    const ledgerBefore = (await t.get('/v1/ledger/transactions?month=2026-11')).body;
    const upd = await t.send('PUT', `/v1/subscriptions/${cloud.id}/reminder`, { offsetDays: 7 }, { 'if-match': `"${cloud.reminder.version}"` });
    expect(upd.body).toMatchObject({ version: cloud.version, reminder: { offsetDays: 7, label: '提前 7 天提醒', dueToday: true } });
    expect((await t.get('/v1/ledger/transactions?month=2026-11')).body).toEqual(ledgerBefore);
    expect((await t.get('/v1/today')).body.renewals.map((s: any) => s.name)).toEqual(['云存储']);
  });

  it('a past renewal date rolls forward by cycle (including month-end clamping)', async () => {
    const r = await t.send('POST', '/v1/subscriptions', { name: '域名', amountCents: 6900, cycle: 'yearly', nextRenewalDate: '2025-02-28', reminderDays: null });
    expect(r.body).toMatchObject({ nextRenewalDate: '2027-02-28', priceLabel: '¥69.00 / 年', monthlyEquivalentCents: 575, reminder: { label: '不提醒' } });
    const m = await t.send('POST', '/v1/subscriptions', { name: '月卡', amountCents: 100, cycle: 'monthly', nextRenewalDate: '2026-08-31' });
    expect(m.body.nextRenewalDate).toBe('2026-11-30');
  });
});

describe('偏好设置（45）', () => {
  it('defaults and partial updates', async () => {
    expect((await t.get('/v1/settings')).body).toMatchObject({ appearance: 'light', readerFontSize: 17 });
    const first = await t.send('PATCH', '/v1/settings', {
      appearance: 'dark', notifications: { courseReminders: false }, defaultReminders: { courseMinutes: 35 },
    });
    expect(first.status).toBe(200);
    const r = await t.send('PATCH', '/v1/settings', { readerFontSize: 19, shortcutPlatform: 'win' });
    expect(r.body).toMatchObject({
      readerFontSize: 19, shortcutPlatform: 'win', appearance: 'dark',
      notifications: { courseReminders: false }, defaultReminders: { courseMinutes: 35 },
    });
    expect((await t.send('PATCH', '/v1/settings', { readerFontSize: 40 })).status).toBe(400);
  });
});

it('excludes a newly inactive subscription from the monthly total and today reminders', async () => {
  const before = (await t.get('/v1/subscriptions')).body;
  const created = await t.send('POST', '/v1/subscriptions', {
    name: '已停用的订阅', amountCents: 1200, cycle: 'monthly', nextRenewalDate: '2026-11-20', active: false, reminderDays: 1,
  });
  expect(created.status).toBe(201);
  expect(created.body).toMatchObject({ active: false, reminder: { dueToday: false } });
  const after = (await t.get('/v1/subscriptions')).body;
  expect(after.monthlyTotalCents).toBe(before.monthlyTotalCents);
  expect(after.upcoming).toEqual(before.upcoming);
  expect((await t.get('/v1/today')).body.renewals.map((s: any) => s.id)).not.toContain(created.body.id);
});
