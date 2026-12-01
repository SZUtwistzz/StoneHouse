import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { installFixtureIdentity, modules, owner, seed } from './fixtures.mjs';
import { attachMeter, createLedger, instrumentPi, readCalls, readMeter } from './meter.mjs';
import { hour, protocol, replayTimeline, root, start } from './protocol.mjs';
import { publish } from './run-files.mjs';
import { runCase } from './world.mjs';

const api = await modules(resolve(root,'../..'));
const temp = () => mkdtempSync(join(tmpdir(),'bench-test-'));
const remove = path => rmSync(path,{recursive:true,force:true});

test('verified development oracles still reject the old counterexamples', async () => {
  for (const id of ['equipment','reading','ledger']) {
    const {selfTest} = await import('./regressions/' + id + '.mjs');
    const result = await selfTest();
    assert.ok((result.passed ?? result.checks ?? result.length) > 10, id);
  }
});

test('an expensive refusal preserves a later affordable call, cutoff evidence and the next case’s cap', async () => {
  const dir = temp(), path = join(dir,'meter.sqlite');
  const budget = await api.mod('modules/ai/model-budget');
  createLedger(path);
  let now = start, app;
  const open = async () => {
    app = await api.app.buildApp(api.config.loadConfig({NODE_ENV:'test',LOG_LEVEL:'silent',DATABASE_PATH:':memory:'},
      {demoClockMs:now,devRoutesEnabled:false}),{assistantWorker:true});
    seed(app.ctx,api.store,()=>now,2);
    return attachMeter(app.ctx.db,{path,caseId:'tiny',armCents:2,trace:()=>{},now:()=>now});
  };
  try {
    let meter = await open();
    let size = 12_000, successful = 0, lateEvidence = false;
    const request = meter.wrap(async () => {
      budget.reserveModelUsage(app.ctx,owner,'pi.review',protocol.model,size,0);
      successful++;
    },'review');
    const cutoff = start + 2*hour;
    const grade = await replayTimeline({deadline:cutoff, events:[
      {at:start+hour,index:0,fire:()=>{size=5_000;}},
      {at:cutoff,index:1,fire:()=>{lateEvidence=true;}},
      {at:cutoff+1,index:2,fire:()=>{throw Error('POST_CUTOFF_EVENT');}},
    ], pin(t){now=t; app.ctx.clock.pin(t);}, observe:async()=>{},
    async tick(next) {
      if (now === start || now === start+hour) await request(owner,{}).catch(()=>{});
      meter.afterTick(next);
    },
    freeze:()=>({now,lateEvidence,successful})});
    assert.deepEqual(grade,{now:cutoff,lateEvidence:true,successful:1});
    assert.equal(meter.denied,1);
    assert.equal(readMeter(path).outstandingMicrocents,1_080_000);
    await app.close();
    meter = await open();
    assert.throws(()=>budget.reserveModelUsage(app.ctx,owner,'pi.review',protocol.model,5_000,0));
    const affordable = budget.reserveModelUsage(app.ctx,owner,'pi.review',protocol.model,2_000,0);
    budget.settleModelUsage(app.ctx,affordable,protocol.model,1_000,20);
    const usage = readMeter(path);
    assert.equal(usage.calls,2);
    assert.equal(usage.authenticated,1);
    assert.equal(usage.accountedMicrocents,1_080_000 + 1_000*216 + 20*864);
    assert.ok(usage.accountedMicrocents < 2e6);
  } finally { await app?.close(); remove(dir); }
});

function toolResponse(name, args) {
  const prefix = {id:'chatcmpl-local',object:'chat.completion.chunk',created:1,model:protocol.model};
  const frame = data => 'data: '+JSON.stringify({...prefix,...data})+'\n\n';
  return new Response(frame({choices:[{index:0,delta:{role:'assistant',tool_calls:[{index:0,id:'fixture_call',
    type:'function',function:{name,arguments:JSON.stringify(args)}}]},finish_reason:null}]}) +
    frame({choices:[{index:0,delta:{},finish_reason:'tool_calls'}],
      usage:{prompt_tokens:280,completion_tokens:42,total_tokens:322}}) + 'data: [DONE]\n\n',
    {headers:{'content-type':'text/event-stream'}});
}
test('native Pi emits a pre-validation argument shape, redacted timings, and a cutoff-frozen grade', async () => {
  const dir = temp(), ledger = join(dir,'usage.db'), tracePath = join(dir,'trace.jsonl');
  const undo = installFixtureIdentity(), restore = instrumentPi(api.Agent);
  const cases = {async setup(id,h) {
    const store = await h.mod('modules/personal-agent/store');
    const task = store.delegate(h.ctx,h.owner,{title:'合成待办',instruction:'请留下处理记录。'});
    let late = false;
    h.at(1,'合成补充证据',()=>{late=true;});
    return {deadlineHours:1, saveState:()=>({task}),grade:()=>({pass:false,checks:{lateVisible:late}})};
  }};
  let work = 0;
  const fixtureFetch = async (_url,opts) => {
    const req = JSON.parse(String(opts.body));
    if (req.tools.some(t => t.function.name === 'finish_review')) return toolResponse('finish_review',
      {decision:{nextReviewAt:start+24*hour,actions:[]}});
    if (++work === 1) return toolResponse('run_script',{filename:'SECRET_TITLE.csv',script:'SECRET_CODE',inputIds:[]});
    return toolResponse('finish_work',{decision:{kind:'wait',reason:'等待后续资料。',needsOwner:false,nextCheckAt:start+10*hour}});
  };
  try {
    createLedger(ledger);
    const args = {api,cases,id:'offline-pi',suiteName:'regressions',armCents:3000};
    const expected = await runCase({...args,mode:'offline'});
    const result = await runCase({...args,mode:'fixture',expected,ledger,tracePath,fixtureFetch});
    assert.equal(result.status,'measured');
    assert.equal(result.grade.checks.lateVisible,true);
    assert.equal(result.observedCutoff,result.deadline);
    assert.ok(result.usage.authenticated >= 3);
    assert.ok(result.calls.every(c=>c.durationMs !== null && c.durationMs >= 0 && c.accountedMicrocents > 0));
    const raw = readFileSync(tracePath,'utf8');
    const events = raw.trim().split('\n').map(JSON.parse);
    const bad = events.find(e=>e.kind === 'tool_start' && e.tool === 'run_script');
    assert.equal(bad.fields.filename,true);
    assert.equal(bad.fields.name,false);
    assert.equal(bad.fields.params,false);
    assert.ok(events.find(e=>e.kind === 'tool_end' && e.tool === 'run_script' && e.error));
    assert.equal(events.at(-1).kind,'cutoff_frozen');
    assert.doesNotMatch(raw + JSON.stringify(result),/SECRET_TITLE|SECRET_CODE|合成待办|处理记录/);
    assert.ok(readCalls(ledger,args.id).some(c=>c.stage === 'tool_repair'));
  } finally { restore(); undo(); remove(dir); }
});

test('receipts refuse an existing path without overwriting it', () => {
  const dir = temp(), path = join(dir,'receipt.json');
  try {
    publish(path,{grade:null});
    assert.throws(()=>publish(path,{grade:false}),{code:'EEXIST'});
    assert.deepEqual(JSON.parse(readFileSync(path,'utf8')),{grade:null});
  } finally { remove(dir); }
});

test('Pi can emit an error message for its local round limit after a successful provider response',async()=>{
  const {providerFailure}=await import('./meter.mjs');
  assert.equal(providerFailure('INVALID_OUTPUT',true),false);
  assert.equal(providerFailure('MONTHLY_BUDGET_EXCEEDED',false),false);
  assert.equal(providerFailure(undefined,false),false);
  assert.equal(providerFailure('AUTH',false),true);
  assert.equal(providerFailure('UPSTREAM',true),true);
});
