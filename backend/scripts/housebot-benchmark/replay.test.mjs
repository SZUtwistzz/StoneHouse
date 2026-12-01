import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { installFixtureIdentity, modules, owner, seed } from './fixtures.mjs';
import { attachMeter, createLedger, instrumentPi, observeProviderFetch, providerFailure, readCalls, readMeter } from './meter.mjs';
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

function toolResponse(name, args, usage = {prompt_tokens:280,completion_tokens:42,total_tokens:322}) {
  const prefix = {id:'chatcmpl-local',object:'chat.completion.chunk',created:1,model:protocol.model};
  const frame = data => 'data: '+JSON.stringify({...prefix,...data})+'\n\n';
  return new Response(frame({choices:[{index:0,delta:{role:'assistant',tool_calls:[{index:0,id:'fixture_call',
    type:'function',function:{name,arguments:JSON.stringify(args)}}]},finish_reason:null}]}) +
    frame({choices:[{index:0,delta:{},finish_reason:'tool_calls'}],...(usage ? {usage} : {})}) + 'data: [DONE]\n\n',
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

test('CLI reports case receipts, positive usage, budget-limited grades and paired coverage independently',()=>{
  const dir = temp(), ids = ['one','two','three','four','five'];
  function receipt(arm,id,status,authenticated,pass) {
    publish(join(dir,arm,id+'.json'),{status,usage:{authenticated},grade:pass===null ? null : {pass}});
  }
  try {
    mkdirSync(join(dir,'baseline')); mkdirSync(join(dir,'candidate'));
    publish(join(dir,'manifest.json'),{suite:'regressions',protocol,cases:ids.map(id=>({id})),totalCents:20,armCents:10});
    receipt('baseline','one','measured',3,false); receipt('candidate','one','measured',1,true);
    receipt('baseline','two','budget_limited',0,false); receipt('candidate','two','budget_limited',2,false);
    receipt('baseline','three','unavailable',1,null); receipt('candidate','three','measured',1,false);
    receipt('baseline','four','unavailable',0,null);
    const {baseline,candidate,paired} = JSON.parse(execFileSync(process.execPath,[join(root,'index.mjs'),'report','--out',dir],
      {encoding:'utf8',env:{PATH:process.env.PATH}}));
    assert.equal(baseline.scored,2);
    assert.equal(baseline.withPositiveUsage,2);
    assert.equal(baseline.withoutPositiveUsage,2);
    assert.equal(baseline.scoredWithPositiveUsage,1);
    assert.equal(baseline.budgetLimitedWithoutPositiveUsage,1);
    assert.equal(baseline.pending,1);
    assert.equal(candidate.scoredWithPositiveUsage,3);
    assert.equal(candidate.budgetLimitedWithoutPositiveUsage,0);
    assert.deepEqual(candidate.cases.map(c=>c.positiveUsage),[true,true,true,null,null]);
    assert.deepEqual(paired,{withCaseReceipts:3,withPositiveUsage:2,observed:2,scoredWithPositiveUsage:1,gained:1,lost:0});
  } finally { remove(dir); }
});

async function piFailureWorld(fetch, deadlineHours, useSdkDefaultFetch = false) {
  const dir = temp(), ledger = join(dir,'usage.db'), tracePath = join(dir,'trace.jsonl');
  const originalFetch = globalThis.fetch;
  if (useSdkDefaultFetch) globalThis.fetch = fetch;
  const restore = instrumentPi(api.Agent), undo = installFixtureIdentity();
  const cases = {async setup(id,h) {
    const store = await h.mod('modules/personal-agent/store');
    store.delegate(h.ctx,h.owner,{title:'合成校验',instruction:'请核对进度。'});
    return {deadlineHours,grade:()=>({pass:false,checks:{completed:false}})};
  }};
  try {
    createLedger(ledger);
    const result = await runCase({api,cases,id:'provider-test',suiteName:'regressions',mode:'fixture',
      armCents:3000,ledger,tracePath,fixtureFetch:useSdkDefaultFetch ? undefined : fetch});
    const events = readFileSync(tracePath,'utf8').trim().split('\n').map(JSON.parse);
    return {result,events};
  } finally { restore(); globalThis.fetch = originalFetch; undo(); remove(dir); }
}

test('classification uses confirmed transport evidence when the driver reports INVALID_OUTPUT',()=>{
  assert.equal(providerFailure('INVALID_OUTPUT',false),false);
  assert.equal(providerFailure('INVALID_OUTPUT',true),true);
  assert.equal(providerFailure('MONTHLY_BUDGET_EXCEEDED',true),false);
  assert.equal(providerFailure(undefined,false),false);
  assert.equal(providerFailure('AUTH',false),true);
  assert.equal(providerFailure('UPSTREAM',true),true);
});

test('native Pi wrapping three upstream failures as INVALID_OUTPUT stops further dispatch and keeps the holds',async()=>{
  let attempts = 0;
  const {result,events} = await piFailureWorld(async (_url,opts)=>{
    const request = JSON.parse(String(opts.body));
    if (++attempts === 1) {
      const review = request.tools.some(t=>t.function.name === 'finish_review');
      return review ? toolResponse('finish_review',{decision:{nextReviewAt:start+hour,actions:[]}})
        : toolResponse('finish_work',{decision:{kind:'wait',reason:'等待资料。',needsOwner:false,nextCheckAt:start+hour}});
    }
    return new Response(null,{status:503});
  },8,true);
  assert.equal(result.usage.authenticated,1);
  assert.equal(result.status,'unavailable');
  assert.equal(result.unavailableReason,'provider_unavailable');
  assert.equal(result.grade,null);
  assert.equal(attempts,4);
  assert.equal(result.usage.calls,attempts);
  const failed = result.calls.filter(c=>c.providerError);
  assert.equal(failed.length,3);
  assert.ok(failed.every(c=>c.transport === 'http_error' && c.chargedMicrocents === null && c.reservedMicrocents === c.accountedMicrocents));
  assert.deepEqual(events.filter(e=>['provider_retry','provider_unavailable'].includes(e.kind)).map(e=>e.consecutive),[1,2,3]);
});

test('native Pi round exhaustion after eight settled replies is a local INVALID_OUTPUT with no ninth send',async()=>{
  let attempts = 0;
  const {result,events} = await piFailureWorld(async ()=>{
    attempts++;
    const frame = {id:'local',object:'chat.completion.chunk',model:protocol.model,
      choices:[{index:0,delta:{role:'assistant',content:'继续'},finish_reason:'stop'}],
      usage:{prompt_tokens:100,completion_tokens:12,total_tokens:112}};
    return new Response('data: '+JSON.stringify(frame)+'\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
  },0.5);
  assert.equal(result.status,'measured');
  const exhausted = events.filter(e=>e.kind === 'turn_error' && e.code === 'INVALID_OUTPUT');
  assert.ok(exhausted.length>0);
  for (const e of exhausted) assert.equal(result.calls.filter(c=>c.turn===e.turn).length,8);
  assert.equal(result.usage.authenticated,attempts);
  assert.ok(result.calls.every(c=>c.transport === 'response' && !c.providerError && c.chargedMicrocents !== null));
  assert.ok(!events.some(e=>['provider_retry','provider_unavailable','transport_unknown'].includes(e.kind)));
});

test('native Pi replies without usage receipts keep their holds and stop the world after three affected turns',async()=>{
  let attempts = 0;
  const {result} = await piFailureWorld(async (_url,opts)=>{
    const review = JSON.parse(String(opts.body)).tools.some(t=>t.function.name === 'finish_review');
    const usage = ++attempts === 1 ? undefined : null;
    return review ? toolResponse('finish_review',{decision:{nextReviewAt:start+hour,actions:[]}},usage)
      : toolResponse('finish_work',{decision:{kind:'wait',reason:'等待资料。',needsOwner:false,nextCheckAt:start+hour}},usage);
  },12);
  assert.equal(result.unavailableReason,'provider_unavailable');
  assert.equal(result.grade,null);
  assert.equal(attempts,4);
  assert.equal(result.usage.authenticated,1);
  assert.ok(result.calls.slice(1).every(c=>c.transport==='response' && c.providerError && c.chargedMicrocents===null));
});

async function withMeter(check) {
  const dir = temp(), ledger = join(dir,'usage.db'), events = [];
  const budget = await api.mod('modules/ai/model-budget');
  const app = await api.app.buildApp(api.config.loadConfig({NODE_ENV:'test',LOG_LEVEL:'silent',DATABASE_PATH:':memory:'},
    {demoClockMs:start,devRoutesEnabled:false}),{assistantWorker:true});
  try {
    createLedger(ledger);
    seed(app.ctx,api.store,()=>start,3000);
    const meter = attachMeter(app.ctx.db,{path:ledger,caseId:'test',armCents:3000,now:()=>start,
      trace:(kind,fields)=>events.push({kind,...fields})});
    const reserve = () => budget.reserveModelUsage(app.ctx,owner,'pi.review',protocol.model,500,10);
    const settle = hold => budget.settleModelUsage(app.ctx,hold,protocol.model,10,1);
    await check({meter,reserve,settle,events,calls:()=>readCalls(ledger,'test')});
  } finally { await app.close(); remove(dir); }
}
const invalidOutput = () => Object.assign(Error('synthetic decision failure'),{code:'INVALID_OUTPUT'});

test('concurrent review and work cannot send or reserve a fourth failing turn',async()=>{
  await withMeter(async ({meter,reserve,events,calls})=>{
    let attempts = 0;
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    const fetch = observeProviderFetch(async ()=>{
      if (++attempts === 3) { entered.resolve(); await release.promise; }
      throw Error('synthetic network error');
    });
    const send = async () => {
      reserve();
      try { await fetch('https://synthetic.invalid'); } catch { throw invalidOutput(); }
    };
    const review = meter.wrap(send,'review'), work = meter.wrap(send,'work');
    await assert.rejects(review(owner,{}),{code:'INVALID_OUTPUT'});
    await assert.rejects(work(owner,{}),{code:'INVALID_OUTPUT'});
    const settled = Promise.allSettled([review(owner,{}),work(owner,{})]);
    await entered.promise;
    assert.equal(calls().length,3);
    release.resolve();
    const results = await settled;
    assert.equal(results[1].reason.message,'BENCH_WORLD_STOPPED');
    assert.equal(meter.unavailableReason,'provider_unavailable');
    assert.equal(attempts,3);
    assert.ok(calls().every(c=>c.transport === 'fetch_error' && c.providerError && c.chargedMicrocents===null));
    assert.deepEqual(events.filter(e=>e.consecutive).map(e=>e.consecutive),[1,2,3]);
  });
});

test('only a confirmed provider reply resets consecutive failures across local-only work',async()=>{
  await withMeter(async ({meter,reserve,settle,events})=>{
    const review = meter.wrap(async (_owner,{outcome})=>{
      if (outcome==='local') throw invalidOutput();
      const hold = reserve();
      await observeProviderFetch(async ()=>new Response(null,{status:outcome==='ok' ? 200 : 503}))('https://synthetic.invalid');
      if (outcome==='ok') settle(hold);
      else throw invalidOutput();
    },'review');
    for (const outcome of ['http','local','http','ok','http','http','http']) {
      if (outcome==='ok') await review(owner,{outcome});
      else await assert.rejects(review(owner,{outcome}),{code:'INVALID_OUTPUT'});
    }
    assert.deepEqual(events.filter(e=>e.consecutive).map(e=>e.consecutive),[1,2,1,2,3]);
    assert.equal(meter.unavailableReason,'provider_unavailable');
  });
});

test('closing the world forbids an in-flight turn from a new reservation or a previously reserved send',async()=>{
  await withMeter(async ({meter,reserve,calls})=>{
    const release = Promise.withResolvers();
    let attempts = 0;
    const fetch = observeProviderFetch(async ()=>{attempts++;return new Response();});
    await assert.rejects(fetch('https://synthetic.invalid'),/BENCH_FETCH_WITHOUT_RESERVATION/);
    const beforeFetch = meter.wrap(async ()=>{reserve();await release.promise;await fetch('https://synthetic.invalid');},'review');
    const beforeReserve = meter.wrap(async ()=>{await release.promise;reserve();},'work');
    const fatal = meter.wrap(async ()=>{throw Object.assign(Error(),{code:'AUTH'});},'review');
    const settled = Promise.allSettled([beforeFetch(owner,{}),beforeReserve(owner,{})]);
    await assert.rejects(fatal(owner,{}),{code:'AUTH'});
    release.resolve();
    assert.ok((await settled).every(r=>r.status==='rejected' && r.reason.message==='BENCH_WORLD_STOPPED'));
    assert.equal(attempts,0);
    assert.equal(calls().length,1);
    assert.equal(calls()[0].transport,'not_sent');
    assert.equal(calls()[0].chargedMicrocents,null);
    assert.equal(meter.unavailableReason,'provider_unavailable');
  });
});

test('cancellation before dispatch and ambiguous cancellation after dispatch preserve holds separately',async()=>{
  await withMeter(async ({meter,reserve,calls,events})=>{
    let attempts = 0;
    const cancel = meter.wrap(async (_owner,{afterSend})=>{
      reserve();
      const controller = new AbortController();
      const fetch = observeProviderFetch(async ()=>{
        attempts++;
        controller.abort();
        throw Error('synthetic cancellation');
      });
      if (!afterSend) controller.abort();
      try { await fetch('https://synthetic.invalid',{signal:controller.signal}); } catch { throw invalidOutput(); }
    },'work');
    await assert.rejects(cancel(owner,{afterSend:false}),{code:'INVALID_OUTPUT'});
    await assert.rejects(cancel(owner,{afterSend:true}),{code:'INVALID_OUTPUT'});
    assert.equal(attempts,1);
    assert.deepEqual(calls().map(c=>c.transport),['not_sent','unknown']);
    assert.ok(calls().every(c=>!c.providerError && c.chargedMicrocents===null && c.accountedMicrocents===c.reservedMicrocents));
    assert.ok(events.some(e=>e.kind==='turn_error' && e.code==='INVALID_OUTPUT'));
    assert.ok(events.some(e=>e.kind==='transport_unknown'));
    assert.equal(meter.unavailableReason,null);
    await assert.rejects(cancel(owner,{afterSend:true}),{code:'INVALID_OUTPUT'});
    await assert.rejects(cancel(owner,{afterSend:true}),{code:'INVALID_OUTPUT'});
    assert.equal(meter.unavailableReason,'transport_unknown');
    assert.ok(calls().every(c=>!c.providerError && c.chargedMicrocents===null));
  });
});
