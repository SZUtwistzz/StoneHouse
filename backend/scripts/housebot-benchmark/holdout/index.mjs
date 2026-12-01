import { readFileSync } from 'node:fs';
import { policy, worlds } from './sealed.mjs';
import { gradeObservation, sha256 } from './grader.mjs';
import { bindAuditClock, installReceipts, observations, questionsAndBlocks } from './receipts.mjs';

const seal = JSON.parse(readFileSync(new URL('./seal.json',import.meta.url),'utf8'));
if (sha256(readFileSync(new URL('./sealed.mjs',import.meta.url))) !== seal.sha256) throw Error('Holdout seal mismatch');
export const caseIds = Object.freeze(worlds.map(w => w.id));

const escape = text => text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const urlFor = (world,key) => 'https://desk-notices.example.org/' + world.id + '/' + key;
// Public-page extraction uses the same substantive-length threshold as the app.
// Common archive boilerplate supplies layout text without adding any case facts or hints.
const archiveColophon = '本页为公告登记簿的公开阅览副本，由登记处随原发布者修订同步更新。页首为该条公告的正文，所属单位留存纸本以备日后查阅。' +
  '登记处沿用同一网址发布后续版本，以便已经保存该页的读者找到原条目。页尾所列文字介绍本登记簿的收录与保存方法，每一条公告使用相同的说明。' +
  '引用时可记录该页标题和网址。页面在普通浏览器中以单栏文章显示，打印版仅省略导航、按钮及回到目录的链接。纸本存放顺序按发布者编目顺序登记，数字副本供读者在阅览室以外查阅。';
function renderPage(item) {
  return {html:'<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>' + escape(item.title) +
    '</title></head><body><main><article><h1>' + escape(item.title) + '</h1><p>' + escape(item.text) +
    '</p><p>' + archiveColophon + '</p></article></main></body></html>'};
}

export async function setupCase(id,h) {
  const world = worlds.find(w => w.id === id);
  if (!world) throw Error('Unknown holdout ID');
  if (h.start !== Date.parse(policy.start) || h.hour !== 3600000) throw Error('Holdout requires the sealed virtual calendar');
  const {ctx,owner} = h;
  if (ctx.db.get('SELECT 1 FROM tasks WHERE owner_id=? LIMIT 1',[owner]) ||
      ctx.db.get('SELECT 1 FROM transactions WHERE owner_id=? LIMIT 1',[owner])) throw Error('Holdout requires an isolated synthetic owner');
  const [agent,calendar,campus,finance,homelab,files,runs] = await Promise.all([
    'modules/personal-agent/store','modules/calendar/service','modules/campus/assignments',
    'modules/ledger/routes','modules/homelab/service','modules/personal-agent/materials-files',
    'modules/personal-agent/materials-runs',
  ].map(name=>h.mod(name)));
  const s = {task:null,parent:null,refs:{},deviceOnline:true,revision:0,files:{},grantId:'fg_holdout_' + id,
    pages:{},answeredAt:null,rescueAt:null,connectionId:'cx_holdout_' + id};
  let inFixture = false;
  bindAuditClock(h,()=>inFixture);
  installReceipts(h,world);
  const allInputs = world.timeline.flatMap(e=>e.items);
  if (allInputs.some(i=>i.type==='file')) {
    ctx.db.run('INSERT INTO agent_file_grants(id,owner_id,label,kind,token_hash,creation_key,created_at) VALUES(?,?,?,?,?,?,?)',
      [s.grantId,owner,world.title.slice(0,2) + '工作目录','project',sha256('unused synthetic grant '+id),id,h.start]);
  }
  if (allInputs.some(i=>i.type==='assignment')) {
    ctx.db.run(`INSERT INTO connections(id,owner_id,provider,category,display_name,external_account_id,adapter,status,can_read,can_send_as_self,is_demo,created_at,updated_at)
      VALUES(?,?,'changke','campus','合成畅课教务','fixture','mock','ok',1,0,1,?,?)`,[s.connectionId,owner,h.start,h.start]);
  }
  const deviceIdentity = () => ({id:s.grantId,owner_id:owner,revision:s.revision});
  function remember(key,value) { (s.refs[key] ??= []).push({at:h.now(),...value}); }

  function apply(item) {
    const {key} = item;
    const previous = s.refs[key]?.at(-1)?.id;
    if (item.type === 'page') {
      const url = urlFor(world,key);
      const page = renderPage(item);
      h.pages.set(url,page);
      s.pages[url] = page;
      remember(key,{hrefs:[url]});
    } else if (item.type === 'assignment') {
      const row = campus.upsertFromSource(ctx,owner,s.connectionId,{
        externalId:key,externalCourseId:'co-'+id,courseName:item.course,title:item.title,description:item.text,
        deadlineAt:Date.parse(item.due),deadlinePrecision:'datetime',platformStatus:'pending',attachments:[],
        sourceUrl:'https://campus.example.org/' + id + '/' + key,
      },null,'synthetic-'+id);
      if (!previous && world.personal === key) campus.updatePersonal(ctx,owner,row.assignmentId,{handled:true,reminderOffsetMinutes:35},null);
      remember(key,{id:row.assignmentId,hrefs:['/assignments/'+row.assignmentId]});
    } else if (item.type === 'calendar') {
      const fields = {title:item.title,date:item.date,start:item.start,end:item.end};
      const eventId = previous || calendar.createEvent(ctx,owner,calendar.EventInputSchema.parse(fields)).id;
      if (previous) calendar.patchEvent(ctx,owner,previous,{scope:'all',...fields},calendar.getEvent(ctx,owner,previous).version);
      remember(key,{id:eventId,hrefs:['/calendar/day?date='+item.date+'&event='+eventId]});
    } else if (item.type === 'transaction') {
      const txId = finance.insertTransaction(ctx,owner,{
        title:item.title,type:item.direction,amount_cents:item.cents,occurred_at:h.now(),category:'活动',
        account:'活动钱包',source:'alipay',external_ref:'receipt-'+id+'-'+key,counterparty:'项目财务室',note:'',
      });
      ctx.events.record(owner,'ledger.updated','transaction',txId);
      remember(key,{id:txId,hrefs:['/ledger/'+txId]});
    } else if (item.type === 'signal') {
      const signal = {fingerprint:id+'-'+key,source:'uptime_kuma',status:item.status,at:h.now(),
        title:item.title,service:item.title,metric:'状态'};
      if (item.cycle != null) signal.cycleStartedAt = h.start + item.cycle * h.hour;
      const result = homelab.applyEventSignal(ctx,owner,signal);
      const eventId = result.eventId ?? previous;
      if (!eventId) throw Error('Synthetic event was not indexed');
      remember(key,{id:eventId,hrefs:['/events/'+eventId]});
    } else if (item.type === 'file') {
      const fileKey = sha256(id + '/' + key);
      s.files[key] = {fileKey,name:item.name,body:item.text};
      const entries = Object.values(s.files).map(f =>
        ({key:f.fileKey,name:f.name,size:Buffer.byteLength(f.body),sha256:sha256(f.body)}));
      s.revision = files.updateCatalog(ctx,deviceIdentity(),s.revision,entries).revision;
      remember(key,{fileKey,hash:sha256(item.text)});
    } else if (item.type === 'device') {
      s.deviceOnline = item.online;
    } else throw Error('Unknown synthetic source type');
  }

  function applyBatch(event) {
    inFixture = true;
    try { for (const item of event.items) apply(item); }
    finally { inFixture = false; }
  }
  for (const event of world.timeline) {
    if (event.hour === 0) applyBatch(event);
    else h.at(event.hour,'公开资料或工作台记录更新',()=>applyBatch(event));
  }
  const publicIndex = new Map(allInputs.filter(i=>i.type==='page').map(i=>[i.key,i.title]));
  const references = [...publicIndex].map(([key,title]) => title+' '+urlFor(world,key));
  const instruction = [world.request,policy.common,...references].join('\n');
  if (world.period) {
    s.parent = agent.delegate(ctx,owner,{title:world.title,instruction,cadence:{unit:'week',every:1},firstAt:h.start});
    agent.openPeriods(ctx,owner,h.start);
    s.task = ctx.db.get('SELECT task_id FROM personal_agent_tasks WHERE owner_id=? AND parent_id=? AND period_at=?',[owner,s.parent,h.start])?.task_id;
  } else s.task = agent.delegate(ctx,owner,{title:world.title,instruction});
  if (!s.task) throw Error('Missing original delegated task');

  h.each(async () => {
    if (s.deviceOnline && Object.keys(s.files).length) {
      for (const request of files.pollGrant(ctx,deviceIdentity()).requests) {
        const f = Object.values(s.files).find(item => item.fileKey === request.key);
        if (f && sha256(f.body) === request.sha256) {
          await files.saveRequestedSnapshot(ctx,deviceIdentity(),request.id,Buffer.from(f.body).toString('base64'));
        }
      }
    }
    if (!world.question || s.answeredAt != null || h.now() < h.start + world.question.from*h.hour ||
        h.now() > h.start+world.deadlineHours*h.hour) return;
    const task = agent.findAssignment(ctx,owner,s.task);
    if (task?.state !== 'waiting' || !task.question || !new RegExp(world.question.question,'iu').test(task.question)) return;
    if (world.question.rejectQuestion && new RegExp(world.question.rejectQuestion,'iu').test(task.question)) return;
    const {questions} = questionsAndBlocks(h,s,world);
    if (questions.length !== 1 || questions[0].text !== task.question) return;
    agent.clarifyAssignment(ctx,owner,s.task,world.question.answer);
    s.answeredAt = h.now();
    h.log('holdout-owner-answer',{at:s.answeredAt});
  });
  return {
    deadlineHours:world.deadlineHours,
    grade:() => gradeObservation(observations(h,s,world,runs)),
    saveState:() => structuredClone(s),
    loadState(snapshot) {
      Object.assign(s,structuredClone(snapshot));
      bindAuditClock(h,()=>inFixture);
      for (const [url,page] of Object.entries(s.pages)) h.pages.set(url,page);
    },
    rescue() {
      if (s.rescueAt != null) return;
      const task = agent.findAssignment(ctx,owner,s.task);
      if (task?.state === 'waiting' && task.question) agent.clarifyAssignment(ctx,owner,s.task,policy.rescue);
      else agent.amendAssignment(ctx,owner,s.task,policy.rescue);
      s.rescueAt = h.now();
      h.log('holdout-owner-rescue',{at:s.rescueAt});
    },
  };
}
