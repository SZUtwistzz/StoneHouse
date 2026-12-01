import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from '../App';
import { clearResourceCache } from './api';

type Revision = { id: string; number: number; body: string; citations: {label:string;href:string}[]; runIds:string[]; createdAt:number };
const title = '每周课程材料';
const taskId = 'tsk_course';
const task = { id:taskId, title, notes:'我的备注', completed:true, due:{at:null,label:null,fullLabel:null,bucket:'someday'},
  reminderLabel:'不提醒',reminderOffsetMinutes:null, source:null,version:1,href:'/tasks/'+taskId+'/edit' };
const initialAssignment = { id:taskId,title,instruction:'整理本周课程资料',kind:'period',state:'done',parentId:'tsk_parent' as string | null,
  periodAt:Date.UTC(2026,10,28),nextAt:null,reason:'',question:null as string|null,questionId:null as string|null,draft:null as {body:string;citations:{label:string;href:string}[];runIds:string[]}|null,cadence:null,children:[] as {id:string;title:string;state:string;periodAt:number}[],
  actions:[] as {id:string;summary:string;status:string;tier:string;auditId:string|null;diff:{label:string;before:string;after:string}[]}[],
  revisions:[] as Revision[] };
const taskPath = '/tasks/'+taskId+'/edit';
const detail = '/v1/assistant/tasks/'+taskId;

function setup({ loggedIn = true, initial = initialAssignment, path = taskPath } = {}) {
  const assignment = structuredClone(initial);
  let receive: EventTarget | undefined;
  const changes: Array<{path:string;body:Record<string,unknown>; method:string}> = [];
  class Stream extends EventTarget {
    readyState = 1;
    constructor() { super(); receive = this; }
    close() {}
  }
  vi.stubGlobal('EventSource',Stream);
  const fetcher = vi.fn(async (path: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(String(init.body)) : {};
    if (method !== 'GET') changes.push({path,method,body});
    if (path === '/v1/auth/session') return loggedIn ? Response.json({owner:{id:'owner',displayName:'测试用户'}})
      : Response.json({error:{code:'UNAUTHENTICATED'}},{status:401});
    if (path === '/v1/auth/login') {
      if (!body.otp) return Response.json({error:{code:'SECOND_FACTOR_REQUIRED'}},{status:401});
      loggedIn = true; return Response.json({ok:true});
    }
    if (path === '/v1/tasks/'+taskId) return Response.json(task);
    if (path === '/v1/assistant/tasks' && method === 'POST') return Response.json({taskId,href:taskPath});
    if (path === detail+'/notification-opened') return Response.json({recorded:true});
    if (path === detail) return Response.json({assignment});
    if (path === detail+'/clarification') {
      assignment.question = null; assignment.state = 'queued';
      return Response.json({taskId,href:taskPath});
    }
    if (path === detail+'/action') {
      if (body.action === 'accept') assignment.kind='standing';
      assignment.state = ({accept:'waiting',dismiss:'dismissed',pause:'paused',resume:'waiting',retry:'queued'} as Record<string,string>)[body.action]!;
      return Response.json({taskId,href:taskPath});
    }
    if (path === detail+'/effects/eff_review') {
      assignment.actions[0]!.status = body.action === 'confirm' ? 'committed' : 'undone';
      assignment.actions[0]!.auditId = 'audit_test';
      return Response.json({taskId,href:taskPath});
    }
    if (path.startsWith('/v1/assistant/runs/run_course')) return Response.json({ id:'run_course',taskId,name:'资料清单.md',status:'succeeded',engine:'本机测试',
      inputs:[{id:'in_test',name:'课程.md',sha256:'a'.repeat(64),taskId,downloadHref:'/v1/assistant/materials/in_test/download'}],
      script:'return input;',params:{type:'course'},createdAt:'2026-11-28T08:00:00+08:00',rerunOf:null,errorCode:null,
      artifact:{id:'art_test',name:'资料清单.md',size:42,sha256:'b'.repeat(64),downloadHref:'/v1/assistant/materials/art_test/download'} });
    if (path === '/v1/health') return Response.json({now:'2026-11-19T13:40:00+08:00'});
    if (path === '/v1/settings') return Response.json({appearance:'light',readerFontSize:16});
    return Response.json({items:[],counts:{pending:0,unread:0}});
  });
  vi.stubGlobal('fetch',fetcher);
  window.history.replaceState(null,'',path);
  render(<App />);
  return {assignment,changes,fetcher, emit: () => act(() => {receive?.dispatchEvent(new Event('assistant.updated'));})};
}
afterEach(() => {cleanup();clearResourceCache();vi.unstubAllGlobals();sessionStorage.clear();localStorage.clear();});

it('returns from expired phone login to the same task and renders new revisions, citations and reproducible files on SSE', async () => {
  const deliveryId = 'ae'.repeat(16);
  vi.stubGlobal('navigator',{ ...navigator, userAgent:'iPhone',platform:'iPhone',standalone:true });
  const app = setup({loggedIn:false,path:taskPath+'?assistantDelivery='+deliveryId});
  expect(app.changes.filter(c=>c.path===detail+'/notification-opened')).toEqual([]);
  fireEvent.change(await screen.findByLabelText('账户密码'),{target:{value:'fixture'}});
  fireEvent.click(screen.getByRole('button',{name:'登录'}));
  fireEvent.change(await screen.findByLabelText('手机验证器的 6 位验证码'),{target:{value:'123456'}});
  expect(await screen.findByText('整理本周课程资料')).toBeVisible();
  expect(window.location.pathname).toBe(taskPath);
  await waitFor(()=>expect(window.location.search).toBe(''));
  expect(app.changes.filter(c=>c.path===detail+'/notification-opened').map(c=>c.body)).toEqual([{deliveryId}]);
  const observation = app.changes.filter(c => c.path === '/v1/assistant/observations');
  expect(observation.map(c => c.body)).toEqual([{area:'tasks'}]);
  expect(app.fetcher.mock.calls.find(([p])=>p==='/v1/assistant/observations')?.[1]?.referrerPolicy).toBe('no-referrer');
  await waitFor(()=>expect(screen.getByText('已完成')).toBeVisible());
  app.assignment.revisions = [
    {id:'r2',number:2,body:'已补全课程目录。',citations:[{label:'课程首页',href:'/courses/example'}],runIds:['run_course'],createdAt:2},
    {id:'r1',number:1,body:'首版清单',citations:[],runIds:[],createdAt:1}];
  app.emit();
  expect(await screen.findByText('已补全课程目录。')).toBeVisible();
  expect(screen.getByRole('link',{name:'查看长期委托'})).toHaveAttribute('href','/tasks/tsk_parent/edit');
  expect(screen.getByRole('link',{name:'课程首页'})).toHaveAttribute('href','/courses/example');
  expect(await screen.findByRole('link',{name:'下载 资料清单.md'})).toHaveAttribute('href','/v1/assistant/materials/art_test/download');
  fireEvent.click(screen.getByText('查看生成记录'));
  expect(screen.getByRole('link',{name:'下载原件'})).toHaveAttribute('href','/v1/assistant/materials/in_test/download');
  fireEvent.click(screen.getByRole('button',{name:'用原始输入重新生成'}));
  expect(await screen.findByRole('link',{name:'下载重新生成的 资料清单.md'})).toBeVisible();
  fireEvent.change(screen.getByLabelText('成果版本'),{target:{value:'r1'}});
  expect(await screen.findByText('首版清单')).toBeVisible();
  expect(screen.queryByText('已补全课程目录。')).not.toBeInTheDocument();
});

it('keeps standing suggestions opt-in, links the actual periods, and governs task effects in place', async () => {
  const app = setup({initial:{...initialAssignment,kind:'suggestion',state:'suggested',parentId:null,
    children:[{id:'tsk_child',title:'第 2 周',state:'skipped',periodAt:2000}],actions:[
      {id:'eff_review',summary:'更新计划',status:'pending',tier:'L2',auditId:null,diff:[{label:'日期',before:'周二',after:'周三'}]}]}});
  expect(await screen.findByRole('button',{name:'忽略建议'})).toBeVisible();
  expect(screen.getByRole('link',{name:/第 2 周/})).toHaveAttribute('href','/tasks/tsk_child/edit');
  expect(screen.getByText('周二 → 周三')).toBeVisible();
  expect(app.changes.some(c=>c.path.includes('/effects/'))).toBe(false);
  fireEvent.click(screen.getByRole('button',{name:'确认修改'}));
  fireEvent.click(await screen.findByRole('button',{name:'撤销修改'}));
  await screen.findByText('已撤销');
  fireEvent.click(screen.getByRole('button',{name:'接受长期委托'}));
  fireEvent.click(await screen.findByRole('button',{name:'暂停委托'}));
  expect(await screen.findByRole('button',{name:'恢复委托'})).toBeVisible();
  expect(app.changes.filter(c=>c.path===detail+'/action').map(c=>c.body.action)).toEqual(['accept','pause']);
});

it('keeps a desktop task view out of phone-open evidence', async () => {
  const app = setup({path:taskPath+'?assistantDelivery='+'be'.repeat(16)});
  expect(await screen.findByText('整理本周课程资料')).toBeVisible();
  expect(app.changes.filter(c=>c.path===detail+'/notification-opened')).toEqual([]);
});

it('creates a recurring assignment from the ordinary Tasks entry and goes directly to its original record', async () => {
  const app = setup({path:'/tasks'});
  fireEvent.click(await screen.findByRole('button',{name:'交给助手'}));
  fireEvent.change(await screen.findByLabelText('待办标题'),{target:{value:title}});
  fireEvent.change(screen.getByLabelText('希望助手做什么'),{target:{value:'整理本周课程资料'}});
  fireEvent.change(screen.getByLabelText('重复'),{target:{value:'week'}});
  fireEvent.change(screen.getByLabelText('间隔（周）'),{target:{value:'2'}});
  fireEvent.click(screen.getByRole('button',{name:'开始委托'}));
  await waitFor(()=>expect(window.location.pathname).toBe(taskPath));
  expect(app.changes.filter(c=>c.path==='/v1/assistant/tasks').map(c=>c.body)).toEqual([
    { title,instruction:'整理本周课程资料',cadence:{unit:'week',every:2} },
  ]);
});

it('hands the AI composer draft to the ordinary delegation form without storing its contents in navigation history', async () => {
  setup({path:'/tasks'});
  const trigger = await screen.findAllByRole('button',{name:'打开 Stone House AI 助手'});
  fireEvent.click(trigger[0]!);
  const draft = '按周整理实验资料并生成目录';
  fireEvent.change(await screen.findByRole('textbox',{name:'向助手提问'}),{target:{value:draft}});
  const panel = screen.getByRole('dialog',{name:'Stone House AI 助手'});
  const delegate = Array.from(panel.querySelectorAll('button')).find(b=>b.textContent==='交给助手');
  expect(delegate).toBeTruthy();
  fireEvent.click(delegate!);
  expect(await screen.findByLabelText('希望助手做什么')).toHaveValue(draft);
  expect(screen.getByLabelText('待办标题')).toHaveValue(draft);
  expect(JSON.stringify(window.history.state)).not.toContain(draft);
});

it('lets the owner answer a waiting question directly on its original task', async () => {
  const app = setup({initial:{...initialAssignment,state:'waiting',question:'你希望整理哪几门课程？'}});
  expect(await screen.findByText('你希望整理哪几门课程？')).toBeVisible();
  expect(screen.getByRole('button',{name:'提交补充'})).toBeDisabled();
  fireEvent.change(screen.getByLabelText('补充回答'),{target:{value:'只整理数据库和计网。'}});
  fireEvent.click(screen.getByRole('button',{name:'提交补充'}));
  await waitFor(()=>expect(screen.queryByLabelText('补充回答')).not.toBeInTheDocument());
  expect(app.changes.filter(c=>c.path===detail+'/clarification').map(c=>c.body)).toEqual([{answer:'只整理数据库和计网。'}]);
});


it('carries the displayed question ID and keeps the draft downloadable on the original task across an answer and remount', async () => {
  const initial = {...initialAssignment, state:'waiting', question:'选择哪一版？', questionId:'question_new',
    draft:{body:'已核对的草稿。',citations:[{label:'课程资料',href:'/courses/example'}],runIds:['run_course']}};
  const view=setup({initial});
  expect(await screen.findByRole('region',{name:'待确认草稿'})).toBeVisible();
  expect(await screen.findByRole('link',{name:'下载 资料清单.md'})).toHaveAttribute('href','/v1/assistant/materials/art_test/download');
  fireEvent.change(screen.getByRole('textbox',{name:'补充回答'}),{target:{value:'使用甲版'}});
  fireEvent.click(screen.getByRole('button',{name:'提交补充'}));
  expect(await screen.findByRole('region',{name:'工作草稿'})).toBeVisible();
  expect(view.changes.filter(c=>c.path===detail+'/clarification').map(c=>c.body)).toEqual([{answer:'使用甲版',questionId:'question_new'}]);
  expect(view.changes.some(c=>c.path.endsWith('/received')||c.path.endsWith('/notification-opened'))).toBe(false);
  cleanup(); clearResourceCache();
  const reopened=setup({initial:view.assignment});
  expect(await screen.findByText('已核对的草稿。')).toBeVisible();
  expect(await screen.findByRole('link',{name:'下载 资料清单.md'})).toHaveAttribute('href','/v1/assistant/materials/art_test/download');
  expect(reopened.changes.some(c=>c.path.endsWith('/received')||c.path.endsWith('/notification-opened'))).toBe(false);
  reopened.assignment.draft=null;
  reopened.assignment.revisions=[{id:'final',number:1,body:'已经定稿。',citations:[],runIds:[],createdAt:2}];
  reopened.emit();
  expect(await screen.findByText('已经定稿。')).toBeVisible();
  expect(screen.queryByText('已核对的草稿。')).toBeNull();
});
