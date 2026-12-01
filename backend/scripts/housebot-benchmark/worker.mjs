import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { createLedger, instrumentPi, readMeter } from './meter.mjs';
import { installFixtureIdentity, modules } from './fixtures.mjs';
import { harnessDigest, protocol, suite } from './protocol.mjs';
import { checkedPrice, checkout, publish, readJson, receiptPath, requireSameCheckout } from './run-files.mjs';
import { runCase } from './world.mjs';

process.umask(0o077);
// The parent isolates the child's environment and acquires the arm claim before supplying the key.
if (typeof process.send !== 'function' || process.env.STONE_HOUSE_CLOUD === '1') throw Error('ISOLATED_CHILD_REQUIRED');
const parentLost = () => process.exit(1);
process.on('disconnect', parentLost);
const [command, output, checkoutRoot, suiteName, armName, cents] = process.argv.slice(2);
const notify = data => process.send?.(data);
const safeError = e => /^[A-Z_]{2,64}$/.test(e?.message ?? '') ? e.message : 'REPLAY_FAILED';

async function main() {
  const restoreIdentity = installFixtureIdentity();
  let restorePi;
  try {
    const api = await modules(join(checkoutRoot,'backend'));
    const price = checkedPrice(api);
    const cases = await suite(suiteName);
    const identity = checkout(checkoutRoot,command !== 'offline');
    if (command === 'offline' || command === 'init') {
      const entries = [];
      for (const id of cases.ids) entries.push(await runCase({api,cases,id,suiteName,mode:'offline',armCents:Number(cents)}));
      if (command === 'init') publish(join(output,'manifest.json'),{
        protocol, suite:suiteName, harnessSha256:harnessDigest(), baseline:identity,
        totalCents:Number(cents)*2, armCents:Number(cents), price, cases:entries,
      });
      notify({event:command, cases:entries.length, idlePasses:0, liveRequests:0, price});
      return;
    }
    const manifest = readJson(join(output,'manifest.json')), dir = join(output,armName);
    requireSameCheckout(identity, readJson(join(dir,'claim.json')));
    if (command !== 'live' || !process.env.DEEPSEEK_API_KEY || !['baseline','candidate'].includes(armName) ||
      manifest.harnessSha256 !== harnessDigest() || JSON.stringify(price) !== JSON.stringify(manifest.price) ||
      JSON.stringify(cases.ids) !== JSON.stringify(manifest.cases.map(c => c.id))) throw Error('INVALID_FROZEN_RUN');
    if (armName === 'baseline') requireSameCheckout(identity, manifest.baseline);
    const ledger = join(dir,'meter.sqlite');
    createLedger(ledger);
    const {allowedMaterialName} = await api.mod('modules/personal-agent/materials-policy');
    restorePi = instrumentPi(api.Agent, allowedMaterialName);
    const traces = join(dir,'traces');
    mkdirSync(traces);
    for (const entry of manifest.cases) {
      requireSameCheckout(checkout(checkoutRoot),identity);
      if (harnessDigest() !== manifest.harnessSha256) throw Error('HARNESS_CHANGED');
      const receipt = await runCase({api,cases,id:entry.id,suiteName,mode:'live',armCents:manifest.armCents,
        ledger,expected:entry,tracePath:join(traces,entry.id+'.jsonl')});
      publish(receiptPath(dir,entry.id),receipt);
      notify({event:'case',arm:armName,id:entry.id,status:receipt.status,pass:receipt.grade?.pass ?? null,
        calls:receipt.usage.calls,accountedMicrocents:readMeter(ledger).accountedMicrocents});
      // A failed case keeps its unscored receipt. The following independent world still runs
      // under the same immutable arm cap, including any outstanding charge from this one.
    }
    publish(join(dir,'finished.json'),{cases:manifest.cases.length,usage:readMeter(ledger)});
  } finally { restorePi?.(); restoreIdentity(); }
}
try { await main(); } catch (err) {
  const code = safeError(err);
  if (command === 'live') publish(join(output,armName,'interrupted.json'),{code});
  notify({event:'error',code});
  process.exitCode = 1;
}
process.removeListener('disconnect',parentLost);
process.disconnect();
