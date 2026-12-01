import crypto, { createHash } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { syncBuiltinESMExports } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { hour, start, model } from './protocol.mjs';

export const owner = 'own_bench';
const fixture = new AsyncLocalStorage();

// Product record IDs use 10 random bytes plus Date.now(). Restrict deterministic identity
// to synthetic world callbacks in this child process. Provider, lease, key and TLS randomness
// keep their normal implementation. Separate event seeds keep model-dependent work isolated.
export function installFixtureIdentity() {
  const originalNow = Date.now, random = crypto.randomBytes;
  Date.now = () => fixture.getStore()?.at ?? originalNow();
  crypto.randomBytes = function(size, ...rest) {
    const f = fixture.getStore();
    if (!f || size !== 10 || rest.length) return random.call(this, size, ...rest);
    return createHash('sha256').update(f.seed + ':' + f.counter++).digest().subarray(0, 10);
  };
  syncBuiltinESMExports();
  return () => { Date.now = originalNow; crypto.randomBytes = random; syncBuiltinESMExports(); };
}
export function inFixture(caseId, label, at, fn) {
  return fixture.run({at, seed: caseId + ':' + label, counter: 0}, fn);
}
export async function modules(backend) {
  const mod = part => import(pathToFileURL(join(backend, 'src', part + '.ts')).href);
  const [app, config, runtime, pi, store, materials, web, provider, database, prices] = await Promise.all([
    'app', 'config','modules/personal-agent/runtime','modules/personal-agent/pi','modules/personal-agent/store',
    'modules/personal-agent/materials','connectors/web/fetcher','modules/personal-agent/pi-provider',
    'platform/db/db', 'connectors/ai/pricing',
  ].map(mod));
  // Resolve the very Agent prototype imported by this checkout (including independent node_modules).
  const pkgDir = join(backend,'node_modules/@earendil-works/pi-agent-core');
  const pkg = JSON.parse(readFileSync(join(pkgDir,'package.json'), 'utf8'));
  const {Agent} = await import(pathToFileURL(join(pkgDir, pkg.exports['.'].import)).href);
  return {mod, app, config, runtime, pi, store, materials, web, provider, database, prices, Agent, sdkVersion: pkg.version};
}
export function frozenWeb(StaticContentFetcher, now) {
  const catalog = new Map();
  class Pages extends StaticContentFetcher {
    set(url, page) { super.set(url, page); catalog.set(url, structuredClone(page)); }
  }
  const pages = new Pages();
  const searchFetch = async raw => {
    const url = new URL(raw);
    const query = (url.searchParams.get('query') || url.searchParams.get('srsearch') || '').toLowerCase();
    const terms = query.match(/[\p{Script=Han}]{2,}|[a-z0-9-]{2,}/gu) ?? [];
    const found = [...catalog].flatMap(([href, page]) => {
      if (href.includes('wikipedia.org')) return [];
      const title = (page.html ?? '').match(/<title[^>]*>(.*?)<\/title>/is)?.[1] || href;
      return terms.some(t => title.toLowerCase().includes(t) || href.toLowerCase().includes(t) ||
        (t.length > 2 && title.includes(t.slice(0,2)))) ? [{title, href, page}] : [];
    }).slice(0,6);
    if (url.hostname.endsWith('wikipedia.org')) {
      for (const item of found) pages.set(url.origin + '/wiki/' + encodeURIComponent(item.title.replaceAll(' ','_')),
        {...item.page, finalUrl: item.href});
      return Response.json({query: {search: found.map(({title}) => ({title, snippet: title}))}});
    }
    return Response.json({hits: found.map(({title,href}) => ({title,url: href,created_at: new Date(now()).toISOString()}))});
  };
  return {pages, searchFetch, catalog};
}
export function seed(ctx, store, now, armCents) {
  ctx.db.raw.function('bench_now', now);
  ctx.db.run('INSERT INTO owners(id,display_name,created_at) VALUES(?,?,?)', [owner,'评测合成用户',start]);
  ctx.db.run('INSERT INTO terms(id,owner_id,name,week1_monday,weeks_count,is_current) VALUES(?,?,?,?,?,1)',
    ['term_bench',owner,'评测学期','2026-09-07',20]);
  ctx.db.exec(`CREATE TRIGGER bench_event_time AFTER INSERT ON domain_events BEGIN
    UPDATE domain_events SET created_at=bench_now() WHERE seq=NEW.seq; END;`);
  for (const table of ['tasks','calendar_events']) ctx.db.exec(
    `CREATE TRIGGER bench_${table}_created AFTER INSERT ON ${table} BEGIN
      UPDATE ${table} SET created_at=bench_now(),updated_at=bench_now() WHERE id=NEW.id; END;
    CREATE TRIGGER bench_${table}_updated AFTER UPDATE OF updated_at ON ${table}
      WHEN NEW.updated_at!=bench_now() BEGIN UPDATE ${table} SET updated_at=bench_now() WHERE id=NEW.id; END;`);
  ctx.db.run(`INSERT INTO ai_assistant_prefs(owner_id,updated_at,monthly_budget_cents,model,auto_execute_modules)
    VALUES(?,?,?,?,?)`,[owner,start,armCents,model,'[]']);
  store.ownerState(ctx,owner);
}

export function scenarioInterface({ctx, mod, pages, now, fixtureScope}) {
  const events = [], observers = [];
  return {h: {ctx, owner, start, hour, now, pages, mod, mode: 'main',
    log() {}, // Legacy scenarios log raw evidence and answers. The replay emits only event ordinals.
    at(offset, label, fn) {
      const at = start + offset * hour, index = events.length;
      if (!Number.isSafeInteger(at) || at < start || typeof fn !== 'function') throw Error('INVALID_EVENT');
      events.push({at, index, label, fire: () => fixtureScope('event-' + index, at + index + 1, fn)});
    },
    each(fn) { observers.push(fn); },
  }, events, async observe() {
    for (const [i, fn] of observers.entries()) await fixtureScope('observer-' + i + '-' + now(), now() + 100 + i, fn);
  }};
}
