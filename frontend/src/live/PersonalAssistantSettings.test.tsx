// @vitest-environment-options {"url":"http://127.0.0.1:5173"}
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { LiveContext } from './api';
import { PersonalAssistantSettings } from './PersonalAssistantSettings';
import { chooseOption } from '../test/pickers';

afterEach(()=>{cleanup();vi.unstubAllGlobals();});

it('pauses background work, forgets a preference and manages a private device file grant from Settings', async () => {
  let enabled = true, remembered = true, granted = false, revoked = false;
  const clipboard = vi.fn(async () => {});
  vi.stubGlobal('navigator',{...navigator,platform:'MacIntel',clipboard:{writeText:clipboard}});
  const token = 'test-only-fixture';
  const fetcher = vi.fn(async (path:string, init:RequestInit) => {
    const body = init.body && JSON.parse(String(init.body));
    if (path === '/v1/assistant/status') {
      if (init.method==='PATCH') enabled = body.enabled;
      return Response.json({enabled,state:enabled?'ready':'paused',nextReviewAt:3000,lastReviewAt:2000,lastWorkerAt:1000,
        suggestions:[{id:'tsk_offer',title:'每周浏览课程计划'}],preferences:remembered?[{key:'morning',value:'上午处理课程'}]:[]});
    }
    if (path === '/v1/assistant/preferences/morning' && init.method === 'DELETE') {remembered=false;return Response.json({ok:true});}
    if (path === '/v1/assistant/file-grants') {
      if (init.method==='POST') { expect(body).toEqual({label:'课程资料',kind:'course'}); granted=true;return Response.json({id:'fg_test',token},{status:201}); }
      return Response.json({items:granted?[{id:'fg_test',label:'课程资料',kind:'course',revoked,lastSeenAt:null,createdAt:'2026-11-28T13:00:00+08:00'}]:[]});
    }
    if (path === '/v1/assistant/file-grants/fg_test' && init.method === 'DELETE') {revoked=true;return Response.json({ok:true});}
    return Response.json({});
  });
  vi.stubGlobal('fetch',fetcher);
  render(<LiveContext value={{ownerId:'owner',localSimulation:true}}><MemoryRouter><PersonalAssistantSettings /></MemoryRouter></LiveContext>);
  expect(await screen.findByRole('link',{name:'每周浏览课程计划'})).toHaveAttribute('href','/tasks/tsk_offer/edit');
  fireEvent.click(screen.getByRole('checkbox',{name:'持续查看工作台并处理委托'}));
  expect(await screen.findByText('已暂停')).toBeVisible();
  fireEvent.click(screen.getByRole('button',{name:'忘记'}));
  await waitFor(()=>expect(screen.queryByText('上午处理课程')).not.toBeInTheDocument());
  fireEvent.click(screen.getByText('项目与课程文件夹'));
  fireEvent.change(screen.getByLabelText('文件夹名称'),{target:{value:'课程资料'}});
  chooseOption(screen.getByRole('combobox',{name:'用途'}),'课程');
  fireEvent.click(screen.getByRole('button',{name:'授权文件夹'}));
  const code = await screen.findByLabelText('一次性授权码');
  expect(code).toHaveValue(token);expect(code).toHaveAttribute('type','password');
  expect(screen.getByText(/STONEHOUSE_ASSISTANT_ORIGIN.*watch\.mjs authorize/)).toHaveTextContent('http://127.0.0.1:5173');
  fireEvent.click(screen.getByRole('button',{name:'复制授权码'}));
  await waitFor(()=>expect(clipboard).toHaveBeenCalledWith(token));
  fireEvent.click(screen.getByRole('button',{name:'完成并隐藏授权码'}));
  expect(screen.queryByLabelText('一次性授权码')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'撤销授权'}));
  expect(await screen.findByText('课程 · 已撤销')).toBeVisible();
});
