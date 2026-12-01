import { fork } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs, parseEnv } from 'node:util';
import { pathToFileURL } from 'node:url';
import { harnessDigest, root } from './protocol.mjs';
import { checkout, publish, readJson, receiptPath, requireSameCheckout } from './run-files.mjs';
import { readMeter } from './meter.mjs';

const here = resolve(root,'../../..');
const help = `HouseBot paired replay (local synthetic data)
  offline [--suite regressions|holdout] [--checkout ROOT]
  init --out NEW_DIRECTORY --baseline ROOT --total-cents EVEN_INTEGER [--suite holdout|regressions]
  arm --out DIRECTORY --arm baseline --live [--checkout ROOT] [--key-env-file FILE]
  arm --out DIRECTORY --arm candidate --checkout ROOT --live [--key-env-file FILE]
  report --out DIRECTORY
Each arm may start once. Supply credentials only for a real arm. Run 'report' during or after a pair.`;

async function child(command, output, ck, suite, arm, cents, key) {
  const tsx = join(ck.directory,'backend/node_modules/tsx');
  const exp = readJson(join(tsx,'package.json')).exports['.'];
  const loader = pathToFileURL(join(tsx, typeof exp === 'string' ? exp : exp.import)).href;
  const env = {PATH:process.env.PATH,TZ:'Asia/Shanghai',LANG:'C.UTF-8'};
  if (process.env.TMPDIR) env.TMPDIR = process.env.TMPDIR;
  if (key) env.DEEPSEEK_API_KEY = key;
  const proc = fork(join(root,'worker.mjs'),[command,output,ck.directory,suite,arm,String(cents)],{
    cwd:join(ck.directory,'backend'), execArgv:['--import',loader], env, stdio:['ignore','ignore','ignore','ipc'],
  });
  await new Promise((ok, fail) => {
    let code = 'WORKER_UNAVAILABLE';
    proc.on('message', event => {
      if (event.event === 'error') code = event.code;
      else console.log(JSON.stringify(event));
    });
    proc.once('error',() => fail(Error('WORKER_UNAVAILABLE')));
    proc.once('exit',status => status === 0 ? ok() : fail(Error(code)));
  });
}
function loadArm(out, arm, manifest) {
  const dir = join(out,arm), receipts = manifest.cases.map(({id}) => {
    const path = receiptPath(dir,id);
    return existsSync(path) ? readJson(path) : null;
  });
  const meter = join(dir,'meter.sqlite');
  const scored = receipts.filter(r => r?.grade);
  const cases = receipts.map((r,i) => ({id:manifest.cases[i].id,status:r?.status ?? 'pending',pass:r?.grade?.pass ?? null,
    positiveUsage:Number.isSafeInteger(r?.usage?.authenticated) ? r.usage.authenticated > 0 : null}));
  return {state:existsSync(join(dir,'finished.json')) ? 'finished' : existsSync(join(dir,'interrupted.json')) ?
    'interrupted' : existsSync(dir) ? 'claimed' : 'not_started',
    commit:existsSync(join(dir,'claim.json')) ? readJson(join(dir,'claim.json')).commit : null,
    planned:receipts.length, scored:scored.length, unavailable:receipts.filter(r => r?.status === 'unavailable').length,
    pending:receipts.filter(r => !r).length, budgetLimited:receipts.filter(r => r?.status === 'budget_limited').length,
    withPositiveUsage:cases.filter(c=>c.positiveUsage).length, withoutPositiveUsage:cases.filter(c=>c.positiveUsage===false).length,
    scoredWithPositiveUsage:cases.filter(c=>c.positiveUsage && c.pass!==null).length,
    budgetLimitedWithoutPositiveUsage:cases.filter(c=>c.status==='budget_limited' && c.positiveUsage===false).length,
    passed:scored.length ? scored.filter(r => r.grade.pass).length : null,
    independentPassed:scored.length && manifest.suite === 'holdout' ? scored.filter(r => r.grade.independent).length : null,
    falseCompletions:scored.length && manifest.suite === 'holdout' ? scored.reduce((s,r) => s+r.grade.falseCompletions,0) : null,
    blockedBeforeDeadline:scored.length && manifest.suite === 'holdout' ? scored.filter(r => r.grade.blockedBeforeDeadline).length : null,
    rescued:scored.length && manifest.suite === 'holdout' ? scored.filter(r => r.grade.rescued).length : null,
    meter:existsSync(meter) ? readMeter(meter) : null, cases};
}
export async function main(argv) {
  const [command,...args] = argv;
  if (!command || command === '--help') return console.log(help);
  if (process.env.STONE_HOUSE_CLOUD === '1') throw Error('LOCAL_SYNTHETIC_ONLY');
  process.umask(0o077);
  const {values:o} = parseArgs({args, options:{
    out:{type:'string'}, baseline:{type:'string'}, checkout:{type:'string'}, arm:{type:'string'},
    live:{type:'boolean'}, suite:{type:'string'}, 'total-cents':{type:'string'}, 'key-env-file':{type:'string'},
  }});
  if (command === 'offline') return child('offline','',checkout(o.checkout ?? here,false),o.suite ?? 'regressions','',1);
  if (!o.out) throw Error('OUTPUT_DIRECTORY_REQUIRED');
  const out = resolve(o.out);
  if (command === 'init') {
    const cents = Number(o['total-cents']);
    if (!o.baseline || !Number.isSafeInteger(cents * 1e6) || !Number.isSafeInteger(cents) ||
      cents < 2 || cents % 2) throw Error('BASELINE_AND_POSITIVE_EVEN_TOTAL_CENTS_REQUIRED');
    const ck = checkout(o.baseline);
    mkdirSync(dirname(out),{recursive:true});
    mkdirSync(out); // Existing or interrupted runs are never recycled.
    return child('init',out,ck,o.suite ?? 'holdout','',cents/2);
  }
  const manifest = readJson(join(out,'manifest.json'));
  if (command === 'report') {
    const baseline = loadArm(out,'baseline',manifest), candidate = loadArm(out,'candidate',manifest);
    const complete = [baseline,candidate].every(arm => arm.state === 'finished' && arm.scored === manifest.cases.length && arm.unavailable === 0);
    const dailyTrialEligible = complete && manifest.suite === 'holdout' ?
      candidate.independentPassed >= 10 && candidate.independentPassed > baseline.independentPassed && candidate.falseCompletions === 0 &&
      manifest.cases.every(({id}) => { const grade = readJson(receiptPath(join(out,'candidate'),id)).grade; return grade.independent || grade.blockedBeforeDeadline; }) : null;
    const receipts = baseline.cases.map((b,i)=>({baseline:b,candidate:candidate.cases[i]}))
      .filter(p=>p.baseline.status!=='pending' && p.candidate.status!=='pending');
    const positive = p => p.baseline.positiveUsage && p.candidate.positiveUsage;
    const pairs = receipts.filter(p=>p.baseline.pass!==null && p.candidate.pass!==null);
    return console.log(JSON.stringify({suite:manifest.suite,model:manifest.protocol.model,policy:manifest.protocol.policy,
      totalCents:manifest.totalCents,armCents:manifest.armCents,baseline,candidate,dailyTrialEligible,
      paired:{withCaseReceipts:receipts.length,withPositiveUsage:receipts.filter(positive).length,
        observed:pairs.length,scoredWithPositiveUsage:pairs.filter(positive).length,
        gained:pairs.length ? pairs.filter(p=>!p.baseline.pass && p.candidate.pass).length : null,
        lost:pairs.length ? pairs.filter(p=>p.baseline.pass && !p.candidate.pass).length : null}},null,2));
  }
  if (command !== 'arm' || !o.live || !['baseline','candidate'].includes(o.arm) ||
    o.arm === 'candidate' && !o.checkout) throw Error('LIVE_ARM_AND_CHECKOUT_REQUIRED');
  if (harnessDigest() !== manifest.harnessSha256) throw Error('HARNESS_CHANGED');
  const ck = checkout(o.checkout ?? manifest.baseline.directory);
  if (o.arm === 'baseline') requireSameCheckout(ck,manifest.baseline);
  else if (ck.commit === manifest.baseline.commit || ck.sourceTree === manifest.baseline.sourceTree) throw Error('DISTINCT_PRODUCT_CHECKOUT_REQUIRED');
  const key = (o['key-env-file'] ? parseEnv(readFileSync(o['key-env-file'],'utf8')).DEEPSEEK_API_KEY : process.env.DEEPSEEK_API_KEY)?.trim();
  if (!key) throw Error('DEEPSEEK_CREDENTIAL_UNAVAILABLE');
  const dir = join(out,o.arm);
  mkdirSync(dir); // An atomic claim also fences concurrent launches and post-crash double billing.
  publish(join(dir,'claim.json'),ck);
  await child('live',out,ck,manifest.suite,o.arm,manifest.armCents,key);
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).catch(e => {
    const code = /^[A-Z_]{2,64}$/.test(e.message) ? e.message : e.code === 'EEXIST' ? 'ALREADY_CLAIMED' :
      e.code === 'ENOENT' ? 'INPUT_NOT_FOUND' : 'BENCHMARK_COMMAND_FAILED';
    console.error(code); process.exitCode = 1;
  });
}
