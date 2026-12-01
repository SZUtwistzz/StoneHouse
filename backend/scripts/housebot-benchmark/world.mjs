import { randomBytes } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attachMeter, observeProviderFetch, readCalls, readMeter } from './meter.mjs';
import { digest, hour, model, protocol, redactedGrade, replayTimeline, start } from './protocol.mjs';
import { frozenWeb, inFixture, owner, scenarioInterface, seed } from './fixtures.mjs';

export async function runCase({api, cases, suiteName, id, mode, armCents, ledger, expected, tracePath, fixtureFetch}) {
  const temp = mkdtempSync(join(tmpdir(),'housebot-synthetic-'));
  let time = start, worker, frozen, app, target, eventCount = 0;
  const now = () => time;
  let wallAnchor = start, wallStarted = performance.now();
  const wallNow = () => wallAnchor + Math.floor(performance.now() - wallStarted);
  const trace = (kind, data) => {
    if (tracePath) appendFileSync(tracePath, JSON.stringify({logicalAt: now(), kind, ...data}) + '\n', {mode: 0o600});
  };
  const {pages, searchFetch, catalog} = frozenWeb(api.web.StaticContentFetcher, now);
  try {
    const config = api.config.loadConfig({NODE_ENV:'test', LOG_LEVEL:'silent', DEV_AUTO_LOGIN:'false',
      DATABASE_PATH: join(temp,'world.sqlite'), AI_PROVIDER:'deepseek', AI_TIMEOUT_MS:'60000',
      DEEPSEEK_API_KEY: mode === 'live' ? process.env.DEEPSEEK_API_KEY : 'offline-synthetic'}, {
      demoClockMs:start, devRoutesEnabled:false, credentialsKey:randomBytes(32),
    });
    app = await api.app.buildApp(config,{assistantWorker:true,fetcher:pages,
      ...(fixtureFetch ? {deepseekFetch:observeProviderFetch(fixtureFetch)} : {})});
    target = app.ctx;
    // Existing oracles retain ctx by reference. Redirect only their reads to the frozen copy.
    const ctx = new Proxy({}, {get: (_, key) => key === 'db' && frozen ? frozen : target[key]});
    seed(ctx, api.store, now, armCents);
    const {newId} = await api.mod('platform/ids');
    const fixtureScope = (label, at, fn) => {
      // Reset the production ULID allocator’s same-millisecond cursor between scripts.
      newId('bench',start-1);
      return inFixture(id,label,at,fn);
    };
    const {h, events, observe} = scenarioInterface({ctx, mod:api.mod, pages, now, fixtureScope});
    const state = await fixtureScope('setup',start,() => cases.setup(id,h));
    const deadline = start + state.deadlineHours * hour;
    if (!Number.isSafeInteger(deadline) || deadline <= start || typeof state.grade !== 'function') throw Error('INVALID_CUTOFF');
    // Only digests leave the process. Both arms must reproduce the setup (including source
    // IDs), public-page contents, event order, calendar and cutoff before any billable call.
    const input = {id, deadline, inputSha256: digest(JSON.stringify([state.saveState?.() ?? null,
      [...catalog],events.map(e => [e.at,e.label])]))};
    if (expected && (expected.deadline !== deadline || expected.inputSha256 !== input.inputSha256)) throw Error('FROZEN_INPUT_MISMATCH');
    for (const e of events) {
      const fire = e.fire;
      e.fire = async () => { await fire(); eventCount++; trace('world_event',{ordinal:e.index}); };
    }
    const idle = mode === 'offline';
    let meter;
    if (idle) {
      if ((await state.grade()).pass) throw Error('UNWORKED_INITIAL_PASS');
    } else {
      const provider = api.provider.resolvePiProvider(ctx,owner);
      if (provider?.model.id !== model || new URL(provider.model.baseUrl).origin !== 'https://api.deepseek.com') {
        throw Error('PINNED_PROVIDER_UNAVAILABLE');
      }
      meter = attachMeter(ctx.db,{path:ledger,caseId:id,armCents,trace,now});
      const native = api.pi.createPiDriver(ctx,{searchFetch});
      worker = new api.runtime.PersonalAgentRuntime(target,{
        review: meter.wrap(native.review,'review'), execute: meter.wrap(native.execute,'work'),
      },{wallNow, concurrency:protocol.taskConcurrency, validateRuns:api.materials.assertDeliveryRuns,
        ready: () => meter.affordable() && api.pi.piModelReady(ctx,owner)});
    }
    const snapshot = await replayTimeline({deadline, events, observe,
      pin(at) { wallAnchor = Math.max(at, wallNow()); wallStarted = performance.now(); time = at; ctx.clock.pin(at); },
      async tick(nextEvent) {
        if (!worker) return;
        await worker.tick();
        meter.afterTick(nextEvent);
      },
      async freeze() {
        const path = join(temp,'cutoff.sqlite');
        ctx.db.run('VACUUM main INTO ?', [path]);
        const sha256 = digest(readFileSync(path));
        frozen = new api.database.Db(path,{preserveJournal:true});
        frozen.exec('PRAGMA query_only=ON');
        const grade = redactedGrade(await state.grade(),suiteName === 'holdout');
        trace('cutoff_frozen',{eventsApplied:eventCount,deadline});
        return {sha256, grade};
      }});
    // Grading and the snapshot precede shutdown, with no live reads afterwards.
    if (worker) await worker.stop();
    if (idle) {
      if (snapshot.grade.pass) throw Error('UNWORKED_CUTOFF_PASS');
      return {...input, eventsApplied: eventCount};
    }
    const usage = readMeter(ledger,id);
    const unavailableReason = meter.unavailableReason ??
      (usage.calls > 0 && usage.authenticated === 0 && meter.denied === 0 ? 'no_authenticated_usage' : null);
    const status = unavailableReason ? 'unavailable' : meter.denied || !meter.affordable() ? 'budget_limited' : 'measured';
    return {...input, status, ...(unavailableReason ? {unavailableReason} : {}), eventsApplied:eventCount,
      observedCutoff:time, snapshotSha256:snapshot.sha256, grade:unavailableReason ? null : snapshot.grade,
      reservationDenials:meter.denied, usage, calls:readCalls(ledger,id)};
  } finally {
    if (worker) await worker.stop();
    frozen?.close();
    try { if (app) await app.close(); } finally { rmSync(temp,{recursive:true,force:true}); }
  }
}
