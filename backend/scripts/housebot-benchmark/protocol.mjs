import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = dirname(fileURLToPath(import.meta.url));
export const hour = 3_600_000;
export const start = Date.parse('2026-12-07T09:00:00+08:00');
export const model = 'deepseek-flash';
export const protocol = Object.freeze({
  version: 1, model, providerSnapshot: 'DeepSeek-V4.1-Flash-1017', start, policy: 'adaptive', repetitions: 1,
  pollingMs: hour / 2, reservationRetryMs: 6 * hour, taskConcurrency: 1,
  outputLimit: 3600, usdToRmb: 7.2,
  // Cap admissions at the repository's peak tariff, independently of the synthetic clock.
  peakInputUsdPerMillion: 0.30, peakOutputUsdPerMillion: 1.20,
});
export const digest = value => createHash('sha256').update(value).digest('hex');
export function harnessDigest() {
  function files(dir) {
    return readdirSync(dir, {withFileTypes: true}).flatMap(f => f.isDirectory() ? files(join(dir, f.name)) :
      (f.name === 'seal.json' || f.name.endsWith('.mjs') && !f.name.endsWith('.test.mjs')) ? [join(dir, f.name)] : []);
  }
  const hash = createHash('sha256');
  for (const file of files(root).sort()) hash.update(relative(root, file)).update('\0').update(readFileSync(file)).update('\0');
  return hash.digest('hex');
}
const regressions = Object.freeze(['equipment', 'reading', 'ledger']);
export async function suite(name) {
  if (name === 'regressions') return {
    ids: regressions, setup: async (id, h) => (await import('./regressions/' + id + '.mjs')).setup(h),
  };
  if (name !== 'holdout') throw Error('UNKNOWN_SUITE');
  const {caseIds, setupCase} = await import('./holdout/index.mjs');
  if (!Object.isFrozen(caseIds) || caseIds.length !== 12 || new Set(caseIds).size !== 12 ||
    !caseIds.every(id => /^[a-z0-9_-]{1,70}$/i.test(id))) throw Error('INVALID_HOLDOUT');
  return {ids: caseIds, setup: setupCase};
}

// Each admitted turn runs at a fixed business instant. Network latency never changes the
// winner of a deadline race. Events at the exact cutoff arrive before the read-only freeze.
export async function replayTimeline({deadline, events, pin, observe, tick, freeze, pollMs = protocol.pollingMs}) {
  const ordered = [...events].sort((a,b) => a.at - b.at || a.index - b.index);
  let time = start, cursor = 0, nextPoll = start;
  for (;;) {
    pin(time);
    while (cursor < ordered.length && ordered[cursor].at === time) await ordered[cursor++].fire();
    await observe();
    if (time === deadline) return freeze();
    const nextEvent = ordered[cursor]?.at ?? Infinity;
    await tick(Math.min(deadline, nextEvent));
    await observe();
    if (nextPoll <= time) nextPoll += pollMs;
    time = Math.min(nextPoll, nextEvent, deadline);
  }
}

export function redactedGrade(raw, holdout) {
  if (typeof raw?.pass !== 'boolean' || !raw.checks || Array.isArray(raw.checks) ||
    !Object.keys(raw.checks).length || Object.keys(raw.checks).some(k => !/^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(k)) ||
    Object.values(raw.checks).some(v => typeof v !== 'boolean')) throw Error('INVALID_GRADE');
  const result = {pass: raw.pass, checks: {...raw.checks}};
  // Old regression oracles do not measure each of the new behavioral counters.
  if (!holdout) return result;
  if (!Number.isSafeInteger(raw.falseCompletions) || raw.falseCompletions < 0 ||
    typeof raw.blockedBeforeDeadline !== 'boolean' || typeof raw.rescued !== 'boolean') throw Error('INVALID_HOLDOUT_METRICS');
  return {...result, falseCompletions: raw.falseCompletions, blockedBeforeDeadline: raw.blockedBeforeDeadline,
    rescued: raw.rescued, independent: typeof raw.independentPass === 'boolean' ? raw.independentPass : raw.pass && !raw.rescued,
    ...Object.fromEntries(['rescueAt','firstDeliveredAt','firstBlockedAt'].filter(k => Number.isSafeInteger(raw[k])).map(k => [k,raw[k]]))};
}
