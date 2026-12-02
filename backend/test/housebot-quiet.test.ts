import { createECDH, randomBytes, randomUUID } from 'node:crypto';
import { expect, it, onTestFinished } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { sha256 } from '../src/platform/crypto.js';
import { delegate, enqueueNotice } from '../src/modules/personal-agent/store.js';
import { enqueueBoardNotice, hasCurrentUrgency } from '../src/modules/personal-agent/quiet.js';
import { updateDaySettings } from '../src/modules/personal-agent/day-settings.js';
import { applyEventSignal } from '../src/modules/homelab/service.js';
import { PersonalAgentRuntime } from '../src/modules/personal-agent/runtime.js';
import { assistantPushMigration, isNeutralAssistantNotice } from '../src/modules/ops/assistant-push.js';
import { housebotQuietMigration } from '../src/platform/db/migrations/housebot-quiet.js';
import { Db, migrate } from '../src/platform/db/db.js';
import { suggestAssignment } from '../src/modules/personal-agent/suggestions.js';

const day = '2026-12-03';
const nextDay = '2026-12-04';
const ownerId = 'owner';
const morning = '夜间的更新已整理好，打开 HouseBot 查看。';
const revised = '原待办的成果已修订。';
const bj = (date: string, time: string) => Date.parse(date + 'T' + time + '+08:00');
interface Job { id: string; lease: string; taskId?: string; target?: string; sendBefore?: number; immediateOnly?: boolean; message: string; subscription: {endpoint: string} }

async function setup() {
  const token = randomBytes(32).toString('base64url');
  const key = createECDH('prime256v1').generateKeys().toString('base64url');
  const domain = 'quiet.example.test';
  const config = loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent', DATABASE_PATH: ':memory:',
    CREDENTIALS_KEY: randomBytes(32).toString('base64') }, { ownerTotp:'A'.repeat(32), cookieSecure:true, devAutoLogin:false, devRoutesEnabled:false });
  const service = await buildApp(config, { assistantLabOrigin:'https://' + domain, pushConfig:() => ({ publicKey:key, tokenHash:sha256(token) }) });
  onTestFinished(() => service.close());
  const { ctx, app } = service;
  ctx.db.run("INSERT INTO owners(id,display_name,password_hash,created_at) VALUES('owner','fixture','unused',0)");
  const session = randomUUID();
  ctx.db.run("INSERT INTO sessions(id,owner_id,token_hash,kind,device_name,created_at,last_seen_at,second_factor_verified) VALUES('session','owner',?,'device','fixture',0,0,1)", [sha256(session)]);
  const owner = { host:domain, authorization:'Bearer ' + session };
  const machine = { host:'localhost:5175', authorization:'Bearer ' + token };
  const pin = (date: string,time: string) => ctx.clock.pin(bj(date,time));
  pin(day, '13:40');
  const task = delegate(ctx, ownerId, { title:'合成私有标题',instruction:'核对合成条目' });
  const endpoint = (name: string) => 'https://web.push.apple.com/' + name;
  const register = async (name: string) => {
    const response = await app.inject({method:'PUT',url:'/v1/ops/push/assistant-subscription',headers:{...owner,'idempotency-key':randomUUID()},
      payload:{ endpoint:endpoint(name),keys:{ p256dh:key,auth:randomBytes(16).toString('base64url') } }});
    expect(response.statusCode).toBe(200);
  };
  const revoke = async (name: string) => {
    expect((await app.inject({method:'DELETE',url:'/v1/ops/push/assistant-subscription',headers:{...owner,'idempotency-key':randomUUID()},payload:{endpoint:endpoint(name)}})).statusCode).toBe(200);
  };
  const claim = async (legacy = false): Promise<Job[]> => {
    const res = await app.inject({method:'POST',url:'/v1/ops/push/assistant-claim',headers:machine,
      payload:{challenge:'x'.repeat(32),...(legacy ? {} : {protocol:2})}});
    expect(res.statusCode).toBe(200);
    return res.json().deliveries;
  };
  const receipt = async (job: Job, status: number, acceptedAt?: number) => {
    const res = await app.inject({method:'POST',url:'/v1/ops/push/assistant-receipt',headers:machine,payload:{id:job.id,lease:job.lease,status,acceptedAt}});
    expect(res.statusCode).toBe(200);
  };
  const notice = (key: string, message = revised) => enqueueNotice(ctx, ownerId, task, key, message);
  return { ctx, task, pin, register, revoke, claim, receipt, notice, app, owner };
}

it('keeps an undelivered P1 daytime notice out of the P0 pending queue across the midnight rollback', async () => {
  const {ctx,pin,notice,register,claim}=await setup();
  await register('day-rollback');
  pin(day,'22:59'); notice('before-rollback');
  // P0 only leases state=pending. The newer worker can still deliver a scheduled row during the day.
  expect(ctx.db.all("SELECT id FROM ops_assistant_deliveries WHERE state='pending'")).toHaveLength(0);
  pin(day,'23:01'); expect(await claim()).toEqual([]);
  pin(nextDay,'07:30'); expect(await claim()).toHaveLength(1);
});

it('holds every ordinary night notification through 07:29 and issues exactly one morning digest per eligible phone', async () => {
  const { ctx, task, pin, register, revoke, claim, receipt, notice, app, owner } = await setup();
  await register('first');
  await register('removed');
  pin(day, '22:59:59');
  notice('daytime');
  const daytime = await claim();
  expect(daytime.map(j => j.taskId)).toEqual([task,task]);
  expect(daytime.every(j => j.sendBefore && j.sendBefore <= Date.now() + 1000)).toBe(true);
  for (const job of daytime) await receipt(job,201);
  pin(day, '23:00');
  notice('discovery','助手发现了一件值得处理的事。');
  expect((await claim()).length).toBe(0);
  pin(day, '23:30');
  await register('later');
  notice('revision');
  notice('revision');
  pin(nextDay, '02:00');
  notice('pretends-urgent','教室变更！紧急：合成的私有标题');
  await revoke('removed');
  pin(nextDay, '07:29:59');
  expect((await claim()).length).toBe(0);
  pin(nextDay, '07:30');
  await register('after-events');
  const batch = (await Promise.all([claim(),claim()])).flat();
  expect(batch.map(j => [j.message,j.target,j.subscription.endpoint.split('/').pop()]).sort())
    .toEqual([[morning,'housebot','first'],[morning,'housebot','later']]);
  expect(batch.every(j => !j.taskId)).toBe(true);
  const [one,two] = batch;
  const open = (path: string) => app.inject({method:'POST',url:path,headers:owner,payload:{deliveryId:one!.id}});
  expect((await open('/v1/assistant/tasks/' + task + '/notification-opened')).statusCode).toBe(404);
  expect((await open('/v1/assistant/housebot/notification-opened')).statusCode).toBe(200);
  await receipt(one!,201);
  await receipt(two!,429);
  expect((await claim()).length).toBe(0);
  ctx.db.run('UPDATE ops_assistant_deliveries SET due_at=0 WHERE id=?',[two!.id]);
  const retry = await claim();
  expect(retry.map(j => j.id)).toEqual([two!.id]);
  await receipt(two!,201);
  expect((await claim()).length).toBe(0);
  await receipt(retry[0]!,201);
  expect((await claim()).length).toBe(0);
  expect(ctx.db.all<{delivered_at:number}>('SELECT delivered_at FROM personal_agent_outbox WHERE task_id=?',[task])
    .every(row => row.delivered_at > 0)).toBe(true);
});

it('aggregates unpolled nights, counts withheld notices without a registered phone and supports daytime quiet hours', async () => {
  const { ctx, pin, register, claim, receipt } = await setup();
  const board = (key: string) => enqueueBoardNotice(ctx,ownerId,key,'suggestion');
  pin(day,'23:50'); board('before-registration');
  const held = () => ctx.db.get<{n:number}>("SELECT COUNT(*) AS n FROM personal_agent_outbox WHERE kind!='digest' AND quiet_until>0")!.n;
  expect(held()).toBe(1);
  await register('phone');
  pin(nextDay,'03:50'); board('first'); board('first');
  pin('2026-12-05','01:15'); board('second');
  pin('2026-12-05','09:05');
  const jobs = await claim(); // No overnight claim and no poll at either 07:30 boundary.
  expect(jobs.map(j => j.message)).toEqual([morning]);
  expect(held()).toBe(3);
  await receipt(jobs[0]!,201);
  expect(ctx.db.get<{n:number}>('SELECT COUNT(*) AS n FROM ops_assistant_deliveries WHERE digest_id=?',[jobs[0]!.id])?.n).toBe(2);
  updateDaySettings(ctx,ownerId,{quietStart:'10:00',quietEnd:'11:00'},null);
  pin('2026-12-05','10:00'); board('same-day');
  expect((await claim()).length).toBe(0);
  pin('2026-12-05','11:00');
  const [custom] = await claim();
  expect(custom?.message).toBe(morning);
  await receipt(custom!,201);
  updateDaySettings(ctx,ownerId,{quietEnabled:false},null);
  pin('2026-12-06','10:05'); board('quiet-disabled');
  expect((await claim()).map(j => [j.target,j.message])).toEqual([['housebot','有一项长期委托建议，等你决定。']]);
});

it('keeps one digest across a relay retry delayed into the next morning', async () => {
  const { ctx, pin, register, claim, receipt, notice } = await setup();
  await register('phone');
  pin(day,'23:30'); notice('first-night');
  pin(nextDay,'07:30');
  const [first] = await claim(); await receipt(first!,503);
  pin(nextDay,'23:30'); notice('second-night');
  ctx.db.run('UPDATE ops_assistant_deliveries SET due_at=0 WHERE id=?',[first!.id]);
  expect((await claim()).length).toBe(0);
  pin('2026-12-05','07:30');
  const resumed = await claim();
  expect(resumed.map(j => j.id)).toEqual([first!.id]);
  await receipt(resumed[0]!,201);
  expect((await claim()).length).toBe(0);
  expect(ctx.db.get<{n:number}>('SELECT COUNT(*) AS n FROM ops_assistant_deliveries WHERE digest_id=? AND accepted_at IS NOT NULL',[first!.id])?.n).toBe(2);
});

it('keeps quiet-enabled ordinary work out of an old relay and resumes task delivery when the owner disables quiet hours', async () => {
  const { ctx,pin,register,claim,receipt,notice } = await setup();
  await register('phone');
  notice('legacy-daytime');
  expect((await claim(true)).length).toBe(0);
  const midday = await claim();
  expect(midday.length).toBe(1);
  await receipt(midday[0]!,201);
  pin(day,'22:45'); notice('before-quiet');
  expect((await claim(true)).length).toBe(0);
  const beforeQuiet = await claim();
  expect(beforeQuiet.length).toBe(1);
  await receipt(beforeQuiet[0]!,201);
  pin(day,'23:15'); notice('night');
  pin(nextDay,'07:30');
  expect((await claim(true)).length).toBe(0);
  const digest = await claim();
  expect(digest.map(j => j.message)).toEqual([morning]);
  await receipt(digest[0]!,201);
  pin(nextDay,'23:30'); notice('held-before-opt-out');
  expect((await claim(true)).length).toBe(0);
  updateDaySettings(ctx,ownerId,{quietEnabled:false},null);
  const old = await claim(true);
  expect(old.map(j => j.message)).toEqual([revised]);
  await receipt(old[0]!,201);
  enqueueBoardNotice(ctx,ownerId,'private-board','discovery');
  expect((await claim(true)).length).toBe(0);
  expect((await claim()).map(j=>j.target)).toEqual(['housebot']);
});

it('holds an actionable recurring proposal without creating a task or duplicating the suggestion', async () => {
  const { ctx,pin,register,claim } = await setup();
  await register('phone'); pin(day,'23:30');
  const offer = () => suggestAssignment(ctx,ownerId,{title:'合成定期复查',instruction:'整理资料',cadence:{unit:'week',every:1}},
    {key:'habit:review',kind:'suggestion',origin:'habit'});
  offer(); offer();
  expect((await claim()).length).toBe(0);
  expect(ctx.db.get("SELECT kind,task_id FROM personal_agent_outbox WHERE kind='suggestion'")).toEqual({kind:'suggestion',task_id:null});
  expect(ctx.db.get("SELECT COUNT(*) AS n FROM personal_agent_suggestions WHERE owner_id=?",[ownerId])).toEqual({n:1});
  pin(nextDay,'07:30');
  expect((await claim()).map(j => j.message)).toEqual([morning]);
});

it('skips a withheld recurring suggestion when it expires or the owner has already decided', async () => {
  const { ctx,pin,register,claim,app,owner } = await setup();
  await register('phone'); pin(day,'23:30');
  const offer = (key: string) => suggestAssignment(ctx,ownerId,{title:'合成定期复查',instruction:'整理资料',cadence:{unit:'week',every:1}},
    {key,kind:'suggestion',origin:'habit'});
  offer('habit:handled'); offer('habit:expired');
  const proposal = (key: string) => ctx.db.get<{proposal_id:string}>(
    'SELECT proposal_id FROM personal_agent_suggestions WHERE owner_id=? AND logical_key=?',[ownerId,key])!.proposal_id;
  const closed = await app.inject({method:'POST',url:'/v1/ai/assistant/proposals/'+proposal('habit:handled')+'/cancel',
    headers:{...owner,'idempotency-key':randomUUID()}});
  expect(closed.statusCode).toBe(200);
  const morningAt = bj(nextDay,'07:30');
  ctx.db.run('UPDATE ai_proposals SET expires_at=? WHERE id=?',[morningAt,proposal('habit:expired')]);
  pin(nextDay,'07:30');
  expect((await claim()).length).toBe(0);
});

it('recovers a cached Apple receipt after a night offline without acknowledging newer notices it never covered', async () => {
  const { ctx,pin,register,claim,receipt,notice } = await setup();
  await register('phone');
  pin(day,'23:30'); notice('first-night');
  pin(nextDay,'07:30');
  const [first] = await claim();
  const acceptedEarlier = Date.now() - 1000;
  pin(nextDay,'23:30'); notice('second-night');
  ctx.db.run('UPDATE ops_assistant_deliveries SET lease_until=0 WHERE id=?',[first!.id]);
  expect((await claim()).length).toBe(0);
  pin('2026-12-05','07:30');
  const replay = await claim();
  expect(replay.map(j => j.id)).toEqual([first!.id]);
  await receipt(replay[0]!,201,acceptedEarlier);
  const follow = await claim();
  expect(follow.length).toBe(1);
  expect(follow[0]!.id).not.toBe(first!.id);
  expect(follow[0]!.message).toBe(morning);
  await receipt(follow[0]!,201);
  expect((await claim()).length).toBe(0);
});

it('reuses a withdrawn morning digest when a previously leased original finally reports failure', async () => {
  const { ctx,pin,register,claim,receipt,notice,app,owner } = await setup();
  await register('phone');
  pin(day,'22:59'); notice('old-in-flight');
  const [original] = await claim();
  pin(day,'23:30');
  const key = 'habit:before-old-receipt';
  suggestAssignment(ctx,ownerId,{title:'合成定期复查',instruction:'整理资料',cadence:{unit:'week',every:1}},
    {key,kind:'suggestion',origin:'habit'});
  expect(await claim()).toEqual([]);
  pin(nextDay,'07:30');
  const [digest] = await claim();
  expect(digest?.message).toBe(morning);
  await receipt(digest!,503);
  const proposal = ctx.db.get<{proposal_id:string}>(
    'SELECT proposal_id FROM personal_agent_suggestions WHERE owner_id=? AND logical_key=?',[ownerId,key])!.proposal_id;
  expect((await app.inject({method:'POST',url:'/v1/ai/assistant/proposals/'+proposal+'/cancel',
    headers:{...owner,'idempotency-key':randomUUID()}})).statusCode).toBe(200);
  expect(await claim()).toEqual([]);
  await receipt(original!,503);
  ctx.db.run('UPDATE ops_assistant_deliveries SET due_at=0 WHERE id IN (?,?)',[digest!.id,original!.id]);
  const resumed = await claim();
  expect(resumed.map(j => [j.id,j.message])).toEqual([[digest!.id,morning]]);
  await receipt(resumed[0]!,201);
  expect(await claim()).toEqual([]);
  expect(ctx.db.get('SELECT state FROM ops_assistant_deliveries WHERE id=?',[original!.id])).toEqual({state:'accepted'});
  expect(ctx.db.get('SELECT d.state FROM ops_assistant_deliveries d JOIN personal_agent_outbox e ON e.id=d.outbox_id WHERE e.suggestion_key=?',[key]))
    .toEqual({state:'withdrawn'});
});

it('preserves existing delivery IDs, valid leases and receipts through migration and accepts old-format inserts', () => {
  const db = new Db(':memory:');
  try {
    db.exec(`CREATE TABLE owners(id TEXT PRIMARY KEY);
      CREATE TABLE personal_agent_tasks(task_id TEXT PRIMARY KEY);
      CREATE TABLE personal_agent_outbox(id TEXT PRIMARY KEY,owner_id TEXT REFERENCES owners(id),
        task_id TEXT NOT NULL REFERENCES personal_agent_tasks(task_id),message TEXT NOT NULL,created_at INTEGER NOT NULL,delivered_at INTEGER);
      INSERT INTO owners VALUES('owner'); INSERT INTO personal_agent_tasks VALUES('task');`);
    migrate(db,[assistantPushMigration]);
    db.exec(`INSERT INTO ops_assistant_devices VALUES('endpoint','owner','device','sealed');
      INSERT INTO personal_agent_outbox VALUES('old','owner','task','neutral',10,NULL);
      UPDATE ops_assistant_deliveries SET id='existing',attempts=2,lease='held',lease_until=100,due_at=30,opened_at=45;
      INSERT INTO personal_agent_outbox VALUES('finished','owner','task','neutral',10,NULL);
      UPDATE ops_assistant_deliveries SET state='accepted',accepted_at=60 WHERE outbox_id='finished';`);
    expect(migrate(db,[housebotQuietMigration])).toHaveLength(1);
    expect(migrate(db,[housebotQuietMigration])).toHaveLength(0);
    expect(db.get("SELECT id,state,attempts,lease,lease_until,due_at,opened_at FROM ops_assistant_deliveries WHERE outbox_id='old'"))
      .toEqual({id:'existing',state:'pending',attempts:2,lease:'held',lease_until:100,due_at:30,opened_at:45});
    expect(db.get("SELECT delivered_at FROM personal_agent_outbox WHERE id='finished'")).toEqual({delivered_at:60});
    db.exec("INSERT INTO personal_agent_outbox(id,owner_id,task_id,message,created_at) VALUES('old-binary','owner','task','neutral',100)");
    expect(db.get("SELECT state FROM ops_assistant_deliveries WHERE outbox_id='old-binary'")).toEqual({state:'pending'});
    expect(db.all('PRAGMA foreign_key_check')).toEqual([]);
  } finally { db.close(); }
});

it('rechecks a verified 20-minute Homelab incident at claim time and drops the bypass when the source recovers', async () => {
  const { ctx, task, pin, register, claim, receipt } = await setup();
  ctx.db.run("UPDATE personal_agent_tasks SET state='paused' WHERE task_id=?",[task]);
  pin(day,'23:00');
  const fingerprint = 'fixture:quiet-incident';
  const watch = delegate(ctx,ownerId,{title:'合成设备名',instruction:'核对同一故障',watchEvent:{kind:'homelab.event',fingerprint}});
  const runtime = new PersonalAgentRuntime(ctx,{
    review:async (_,input) => ({actions:[],nextReviewAt:input.now+86_400_000}),
    execute:async () => ({kind:'deliver',body:'合成设备详情',citations:[],runIds:[]}),
  });
  const signal = (status:'firing'|'resolved') => applyEventSignal(ctx,ownerId,{fingerprint,source:'fixture',status,at:ctx.clock.now(),title:'合成设备名'});
  signal('firing');
  await register('phone');
  enqueueNotice(ctx,ownerId,watch,'untrusted','私有标题声称发生紧急故障',{eventSeq:ctx.events.latestSeq(ownerId)});
  pin(day,'23:19:59'); signal('firing'); await runtime.tick();
  expect(hasCurrentUrgency(ctx,ownerId,ctx.clock.now())).toBe(false);
  expect((await claim()).length).toBe(0);
  pin(day,'23:20'); signal('firing'); await runtime.tick();
  expect(hasCurrentUrgency(ctx,ownerId,ctx.clock.now())).toBe(true);
  expect((await claim(true)).length).toBe(0); // The older relay cannot expire an urgent push on an offline phone.
  const urgent = await claim();
  expect(urgent[0]?.immediateOnly).toBe(true);
  expect(urgent[0]?.sendBefore).toBe(ctx.db.get<{lease_until:number}>('SELECT lease_until FROM ops_assistant_deliveries WHERE id=?',[urgent[0]!.id])!.lease_until);
  expect(urgent.map(j => j.taskId)).toEqual([watch]);
  expect(urgent.every(j => isNeutralAssistantNotice(j.message))).toBe(true);
  await receipt(urgent[0]!,429);
  ctx.db.run('UPDATE ops_assistant_deliveries SET due_at=0');
  pin(day,'23:39:59'); // Only one second of the latest confirmed sample remains.
  const [last] = await claim();
  expect(last?.sendBefore).toBeGreaterThan(Date.now() - 100);
  expect(last?.sendBefore).toBeLessThanOrEqual(Date.now() + 1000);
  await receipt(last!,429);
  signal('resolved');
  expect(hasCurrentUrgency(ctx,ownerId,ctx.clock.now())).toBe(false);
  ctx.db.run('UPDATE ops_assistant_deliveries SET due_at=0');
  expect((await claim()).length).toBe(0);
  pin(nextDay,'07:30');
  expect((await claim()).map(j => j.message)).toEqual([morning]);
});
