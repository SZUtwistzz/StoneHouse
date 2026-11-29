import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { LiveContext, invalidate } from '../live/api';
import { LiveMessages, LiveConnections } from '../live/Messaging';
import { DraftSession, bufferKey, type Thread, type Message } from '../live/MessagingDraft';
import threadFixture from '../../../contracts/samples/07-thread.json';
import listFixture from '../../../contracts/samples/06-conversations.json';
import connectionsFixture from '../../../contracts/samples/46-connections.json';
import pendingFixture from '../../../contracts/samples/08-message-pending.json';

const reply = (data: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(data), { status, headers: {'content-type': 'application/json'} }));
const baseDraft = {text: '', version: 0, updatedAt: null};
function page(url: string, localSimulation = true) {
  return render(<LiveContext value={{ownerId: 'owner', localSimulation}}><MemoryRouter initialEntries={[url]}><Routes>
    <Route path="/messages/:threadId?" element={<LiveMessages/>}/><Route path="/connections" element={<LiveConnections/>}/>
  </Routes></MemoryRouter></LiveContext>);
}

beforeEach(() => { sessionStorage.clear(); invalidate(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('联调消息与授权', () => {
  it('QQ 入群只取末页，已读后仍能按原边界跳到首条未读并接续下一页', async () => {
    const base = threadFixture.response.body;
    const conversation = {...base.conversation, channel:'qq', unreadCount:80};
    const msg = (n: number) => ({...base.messages[0], id:'entry-'+n, text:'模拟消息 '+n});
    const boundary = {firstMessageId:'entry-1', throughMessageId:'entry-80'};
    let acknowledged = false;
    const replies = vi.fn(async (url: string, init: RequestInit) => {
      if (url.includes('?filter=')) return reply(listFixture.response.body);
      if (url.endsWith('/ai/status')) return reply({enabled:false});
      if (url.endsWith('/read')) {
        expect(JSON.parse(String(init.body))).toEqual({throughMessageId:'entry-80'});
        acknowledged = true;
        return reply({unreadCount:0});
      }
      const query = new URL(url, 'http://local').searchParams;
      expect(query.get('limit')).toBe('30');
      const from = query.get('fromMessageId'), after = query.get('afterMessageId');
      if (from) expect(query.get('unreadThroughMessageId')).toBe('entry-80');
      const start = from ? 1 : after ? 31 : 51;
      return reply({...base, conversation:{...conversation, unreadCount:acknowledged ? 0 : 80},
        messages:Array.from({length:30}, (_,i) => msg(start+i)), unreadBoundary:acknowledged ? null : boundary,
        readThroughMessageId:'entry-80', resolvedUnreadMessageId:from, newerCursor:start < 51 ? 'entry-'+(start+29) : null, olderCursor:start > 1 ? 'entry-'+start : null});
    });
    vi.stubGlobal('fetch', replies);
    page('/messages/conv_design');
    expect(await screen.findByText('模拟消息 80')).toBeVisible();
    await waitFor(() => expect(acknowledged).toBe(true));
    act(() => invalidate());
    fireEvent.click(await screen.findByRole('button',{name:'回到未读'}));
    expect(await screen.findByText('模拟消息 1')).toBeVisible();
    expect(screen.getByText('模拟消息 2')).toBeVisible();
    expect(screen.getByText('以下为进入前未读')).toBeInTheDocument();
    expect(screen.queryByRole('button',{name:'回到未读'})).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'加载后续消息'}));
    expect(await screen.findByText('模拟消息 31')).toBeVisible();
  });

  it('QQ 在后台保留未读，回到可见标签才回执；延迟历史页不会恢复已撤回内容', async () => {
    const base = threadFixture.response.body;
    const conversation = {...base.conversation, channel:'qq', unreadCount:1};
    const latest = {...base.messages[0], id:'last', text:'可见的新消息'};
    let finish!: () => void;
    const delayed = new Promise<void>(resolve => { finish = resolve; });
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const requests = vi.fn(async (url: string) => {
      if (url.includes('?filter=')) return reply({...listFixture.response.body,items:[conversation]});
      if (url.endsWith('/ai/status')) return reply({enabled:false});
      if (url.endsWith('/read')) return reply({unreadCount:0});
      if (url.includes('beforeMessageId=')) {
        await delayed;
        return reply({...base, conversation, messages:[{...latest,id:'withdrawn',text:'撤回前的合成内容'}],olderCursor:null});
      }
      return reply({...base, conversation, messages:[latest], olderCursor:'last', readThroughMessageId:'last'});
    });
    vi.stubGlobal('fetch', requests);
    try {
      page('/messages/conv_design');
      await screen.findByText(latest.text);
      expect(requests.mock.calls.some(([url]) => url.endsWith('/read'))).toBe(false);
      visibility.mockReturnValue('visible');
      fireEvent(document, new Event('visibilitychange'));
      await waitFor(() => expect(requests.mock.calls.some(([url]) => url.endsWith('/read'))).toBe(true));
      fireEvent.click(screen.getByRole('button',{name:'加载更早消息'}));
      act(() => window.dispatchEvent(new CustomEvent('stonehouse-chat-recall', {detail:{conversationId:conversation.id,messageId:'withdrawn'}})));
      await act(async () => finish());
      expect(await screen.findByText('消息已撤回')).toBeVisible();
      expect(screen.queryByText('撤回前的合成内容')).toBeNull();
    } finally { visibility.mockRestore(); }
  });

  it('切到未加载完成的群再返回，采用本次打开的未读位置', async () => {
    const base = threadFixture.response.body;
    const first = {...base.conversation, id:'first', href:'/messages/first', channel:'qq', title:'甲群', unreadCount:0, mentionsMe:false};
    const second = {...first, id:'second', href:'/messages/second', title:'乙群'};
    let opens = 0;
    let finish!: () => void;
    const delayed = new Promise<void>(resolve => { finish = resolve; });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('?filter=')) return reply({...listFixture.response.body, items:[first,second]});
      if (url.endsWith('/ai/status') || url.endsWith('/read')) return reply({});
      if (url.includes('/second?')) { await delayed; return reply({...base,conversation:second}); }
      opens++;
      const boundary = opens === 1 ? null : {firstMessageId:'outside-page',throughMessageId:'current'};
      return reply({...base,conversation:first, unreadBoundary:boundary,readThroughMessageId:boundary?.throughMessageId});
    }));
    page('/messages/first');
    await screen.findByRole('textbox');
    expect(screen.queryByRole('button',{name:'回到未读'})).toBeNull();
    fireEvent.click(screen.getByRole('link',{name:/乙群/}));
    await screen.findByRole('heading',{name:'乙群'});
    fireEvent.click(screen.getByRole('link',{name:/甲群/}));
    expect(await screen.findByRole('button',{name:'回到未读'})).toBeVisible();
    await act(async () => finish());
    expect(screen.getByRole('heading',{name:'甲群'})).toBeVisible();
  });

  it('同名 QQ 会话在列表按连接显示归属，并保留各自的原会话入口', async () => {
    const base = listFixture.response.body.items[0];
    const rows = ['QQ', 'QQ 大号'].map((label, i) => ({
      ...base, id: `qq-thread-${i}`, href: `/messages/qq-thread-${i}`, channel: 'qq', channelLabel: 'QQ',
      title: '合成同名群', connectionLabel: label, preview: '同一条预览', canSendAsSelf: false,
    }));
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('?filter=')) return reply({ ...listFixture.response.body, items: rows });
      if (url.endsWith('/ai/status')) return reply({ enabled: false });
      return reply(threadFixture.response.body);
    }));
    page('/messages?filter=all');
    const links = await screen.findAllByRole('link', { name: /合成同名群/ });
    expect(links).toHaveLength(2);
    for (const [i, row] of rows.entries()) {
      expect(links[i]).toHaveTextContent(row.connectionLabel + ' · 同一条预览');
      expect(links[i]).toHaveAttribute('href', row.href);
    }
  });

  it('消息页离线时展示缓存，仅在线且可见时上报活动', async () => {
    const replies = vi.fn(async (_url: string, _init: RequestInit) => reply({ ...listFixture.response.body, items: [] }));
    vi.stubGlobal('fetch', replies);
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    try {
      page('/messages', false);
      expect(await screen.findByText('已离线，显示的是刚才的内容')).toBeInTheDocument();
      expect(replies.mock.calls.some(([url]) => url === '/v1/chat/activity')).toBe(false);
      online.mockReturnValue(true);
      fireEvent(window, new Event('online'));
      expect(replies.mock.calls.some(([url]) => url === '/v1/chat/activity')).toBe(false);
      visibility.mockReturnValue('visible');
      fireEvent(document, new Event('visibilitychange'));
      await waitFor(() => expect(replies.mock.calls.some(([url]) => url === '/v1/chat/activity')).toBe(true));
      expect(screen.queryByText('已离线，显示的是刚才的内容')).toBeNull();
    } finally { online.mockRestore(); visibility.mockRestore(); }
  });

  it('草稿修改发生在写入期间时串行推进版本；刷新后隔离会话与账户', async () => {
    let finish!: () => void;
    const blocked = new Promise<void>(r => { finish = r; });
    const seen: {text: string; baseVersion: number}[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const data = JSON.parse(String(init.body));
      seen.push(data);
      if (seen.length === 1) await blocked;
      return reply({...baseDraft, text: data.text, version: data.baseVersion + 1});
    }));
    const key = bufferKey('account', 'one');
    const editor = new DraftSession(key, '/v1/conversations/one', baseDraft);
    editor.active = true;
    editor.edit('A'); const done = editor.flush(); editor.edit('B');
    expect(new DraftSession(key, '', baseDraft).state.text).toBe('B');
    expect(new DraftSession(bufferKey('other', 'one'), '', baseDraft).state.text).toBe('');
    expect(new DraftSession(bufferKey('account', 'two'), '', baseDraft).state.text).toBe('');
    finish(); await done; editor.stop();
    expect(seen).toEqual([{text:'A',baseVersion:0},{text:'B',baseVersion:1}]);
    expect(editor.state).toMatchObject({text:'B',version:2,dirty:false});
  });

  it('草稿断网后刷新可以重放同一保存操作，412 保留两个版本直至本人选择', async () => {
    const key = bufferKey('account', 'one');
    const editor = new DraftSession(key, '/v1/conversations/one', baseDraft);
    editor.active = true; editor.edit('本机');
    const calls: RequestInit[] = [];
    const server = {text:'另一台设备', version:1, updatedAt:null};
    vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
      calls.push(init);
      if (calls.length === 1) throw new TypeError('offline');
      if (calls.length === 2) return reply({error:{message:'草稿版本冲突',details:{current:server}}},412);
      return reply({...server, text:'本机', version:2});
    }));
    await expect(editor.flush()).rejects.toThrow(); editor.stop();
    const resumed = new DraftSession(key, '/v1/conversations/one', baseDraft);
    resumed.active = true;
    await expect(resumed.flush()).rejects.toThrow('草稿版本冲突');
    expect(resumed.state.text).toBe('本机'); expect(resumed.conflict).toEqual(server);
    expect(calls[0].headers).toEqual(calls[1].headers);
    resumed.resolve(true); await resumed.flush(); resumed.stop();
    expect(JSON.parse(String(calls[2].body))).toEqual({text:'本机',baseVersion:1});
    expect(resumed.state).toMatchObject({text:'本机',version:2,dirty:false});
  });

  it('话题回复的目标随正文保存；待确认时重放保留原目标', async () => {
    const seen: unknown[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
      const body = JSON.parse(String(init.body));
      seen.push(body);
      return reply({...baseDraft, text:body.text, version:body.baseVersion+1, replyToMessageId:body.replyToMessageId});
    }));
    const key = bufferKey('account', 'one');
    const draft = new DraftSession(key, '/v1/conversations/one', baseDraft);
    draft.active = true;
    draft.edit('话题内回复');
    draft.setReplyTarget('original');
    await draft.flush();
    const first = draft.rememberSend('话题内回复', draft.state.version);
    draft.setReplyTarget(null);
    await draft.flush();
    draft.stop();
    expect(seen).toEqual([
      {text:'话题内回复',baseVersion:0,replyToMessageId:'original'},
      {text:'话题内回复',baseVersion:1,replyToMessageId:null},
    ]);
    expect(first.replyToMessageId).toBe('original');
    expect(new DraftSession(key, '', baseDraft).state.sends).toEqual([first]);
  });

  it.each([true, false])('模拟模式 %s 下刷新沿用发送编号，迟到回执保留较新草稿', async localSimulation => {
    const thread = structuredClone(threadFixture.response.body) as Thread;
    const pending = structuredClone(pendingFixture.response.body) as Message;
    const submissions: {body: {clientMessageId: string; draftVersion: number; text: string}; key: string}[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (url.includes('?filter=')) return reply(listFixture.response.body);
      if (url === '/v1/chat/activity') return reply({queued:false});
      if (url.endsWith('/ai/status')) return reply({enabled:false});
      if (url === '/v1/conversations/conv_design?limit=30') return reply(thread);
      if (url.startsWith('/v1/conversations/conv_design/messages/')) return reply({error:{message:'发送请求不存在'}},404);
      if (url.endsWith('/read')) { thread.conversation.unreadCount = 0; thread.conversation.mentionsMe = false; return reply({unreadCount:0}); }
      if (url.endsWith('/draft')) {
        const saved = JSON.parse(String(init.body));
        thread.draft = {...thread.draft,text:saved.text,version:saved.baseVersion+1};
        return reply(thread.draft);
      }
      if (url.endsWith('/messages')) {
        const body = JSON.parse(String(init.body));
        submissions.push({body,key:(init.headers as Record<string,string>)['Idempotency-Key']});
        if (submissions.length === 1) throw new TypeError('请求响应丢失');
        Object.assign(pending, {text:body.text,clientMessageId:body.clientMessageId,draftVersion:body.draftVersion});
        thread.messages.push(pending); return reply(pending);
      }
      if (url.endsWith('/reconcile') || url === `/v1/messages/${pending.id}`) {
        pending.status='sent'; pending.statusLabel='已发送'; pending.canReconcile=false; pending.confirmedAt=pending.sentAt; return reply(pending);
      }
      throw new Error(`unexpected ${url}`);
    }));
    const storageContents = () => Object.keys(sessionStorage).map(key => sessionStorage.getItem(key)).join(' ');
    const textA = '模拟隐私测试标记 A';
    const textB = '另一份隐私测试标记 B';
    const view = page('/messages/conv_design', localSimulation);
    const input = await screen.findByRole('textbox', {name:'回复输入框'});
    fireEvent.change(input,{target:{value:textA}});
    fireEvent.compositionStart(input); fireEvent.keyDown(input,{key:'Enter',keyCode:229}); fireEvent.compositionEnd(input); fireEvent.keyDown(input,{key:'Enter'});
    expect(submissions).toHaveLength(0);
    const send = screen.getByRole('button',{name:'发送'});
    fireEvent.click(send); fireEvent.click(send);
    expect(await screen.findByRole('button',{name:'核对此次请求'})).toBeInTheDocument();
    await waitFor(() => expect(submissions).toHaveLength(1));
    if (!localSimulation) {
      expect(storageContents()).not.toContain(textA);
      expect(JSON.parse(sessionStorage.getItem(bufferKey('owner', 'conv_design'))!)).toEqual({
        sends: [{clientMessageId:submissions[0].key, draftVersion:submissions[0].body.draftVersion}],
      });
    }
    view.unmount(); const reopened = page('/messages/conv_design', localSimulation);
    expect(await screen.findByRole('button',{name:'发送'})).toBeDisabled();
    fireEvent.click(screen.getByRole('button',{name:'核对此次请求'}));
    const checkLabel = localSimulation ? '核对原会话' : '刷新发送状态';
    expect(await screen.findByRole('button',{name:checkLabel})).toBeInTheDocument();
    if (!localSimulation) {
      expect(screen.getByText('飞书发送结果待确认，请在原会话核对。')).toBeInTheDocument();
      expect(screen.queryByText('应用代发')).toBeNull();
    }
    expect(submissions[0]).toEqual(submissions[1]);
    expect(screen.queryByRole('button',{name:'重试发送'})).toBeNull();
    fireEvent.change(screen.getByRole('textbox'),{target:{value:textB}});
    if (!localSimulation) expect(storageContents()).not.toContain(textB);
    await waitFor(() => expect(thread.draft.text).toBe(textB));
    fireEvent.click(screen.getByRole('button',{name:checkLabel}));
    expect(await screen.findByText('已发送')).toBeInTheDocument(); expect(screen.getByRole('textbox')).toHaveValue(textB);
    expect(document.querySelectorAll(`[data-client-message-id="${submissions[0].key}"]`)).toHaveLength(1);
    if (!localSimulation) {
      expect(screen.getByText('应用代发')).toBeInTheDocument();
      expect(storageContents()).not.toContain(textB);
      reopened.unmount(); sessionStorage.clear(); page('/messages/conv_design', false);
      expect(await screen.findByRole('textbox')).toHaveValue(textB);
    }
  });

  it('真实飞书核对旧编号时不会把较新草稿作为原请求发送', async () => {
    const thread = structuredClone(threadFixture.response.body) as Thread;
    const olderSend = structuredClone(pendingFixture.response.body) as Message;
    const key = bufferKey('owner', 'conv_design');
    const originalId = 'old-attempt-0001';
    const textB = '仅从服务器读回的草稿 B';
    thread.conversation.unreadCount = 0;
    thread.conversation.mentionsMe = false;
    thread.draft = { ...thread.draft, text:textB, version:2 };
    sessionStorage.setItem(key, JSON.stringify({text:'旧版明文标记',version:1,dirty:false,sends:[{
      clientMessageId:originalId, text:'旧版发送明文标记',draftVersion:1,
    }]}));
    let committed = false;
    const fetch = vi.fn(async (url: string, _init: RequestInit) => {
      if (url.includes('?filter=')) return reply(listFixture.response.body);
      if (url.endsWith('/ai/status')) return reply({enabled:false});
      if (url === '/v1/chat/activity') return reply({queued:false});
      if (url === '/v1/conversations/conv_design?limit=30') return reply(thread);
      if (url.endsWith('/messages/' + originalId)) return committed ? reply(olderSend) : reply({error:{message:'发送请求不存在'}},404);
      if (url === '/v1/messages/' + olderSend.id) return reply(olderSend);
      throw new Error(`unexpected ${url}`);
    });
    vi.stubGlobal('fetch', fetch);
    page('/messages/conv_design', false);
    fireEvent.click(await screen.findByRole('button',{name:'核对此次请求'}));
    expect(await screen.findByText('原草稿版本已更新。请在飞书原会话核对此次发送。')).toBeInTheDocument();
    expect(screen.getByRole('textbox')).toHaveValue(textB);
    expect(fetch.mock.calls.some(([url, req]) => url.endsWith('/messages') && req.method === 'POST')).toBe(false);
    expect(JSON.parse(sessionStorage.getItem(key)!)).toEqual({sends:[{clientMessageId:originalId,draftVersion:1}]});

    committed = true;
    fireEvent.click(screen.getByRole('button',{name:'核对此次请求'}));
    expect(await screen.findByRole('button',{name:'刷新发送状态'})).toBeEnabled();
    expect(screen.getByRole('textbox')).toHaveValue(textB);
    expect(sessionStorage.getItem(key)).toBeNull();
    expect(fetch.mock.calls.some(([url, req]) => url.endsWith('/messages') && req.method === 'POST')).toBe(false);
  });

  it('真实飞书仅给已确认的 Stone House 本人发送标记应用代发', async () => {
    const thread = structuredClone(threadFixture.response.body) as Thread;
    const base = { ...thread.messages[0]!, status: 'sent' as const, confirmedAt: thread.messages[0]!.sentAt };
    thread.conversation.unreadCount = 0;
    thread.conversation.mentionsMe = false;
    thread.messages = [
      { ...base, id:'msg_app', text:'排期机器人发来通知', authorType:'app', mine:false, status:null },
      { ...base, id:'msg_native', text:'我在飞书里发送', authorType:'user', mine:true, clientMessageId:null },
      { ...base, id:'msg_through_app', text:'我从工作台发送', authorType:'user', mine:true, clientMessageId:'workspace-send-001' },
    ];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('?filter=')) return reply(listFixture.response.body);
      if (url === '/v1/conversations/conv_design?limit=30') return reply(thread);
      if (url === '/v1/chat/activity') return reply({queued:false});
      if (url.endsWith('/ai/status')) return reply({enabled:false});
      throw new Error(`unexpected ${url}`);
    }));
    page('/messages/conv_design', false);
    const app = (await screen.findByText('排期机器人发来通知')).closest('article')!;
    expect(within(app).getByText('应用消息')).toBeInTheDocument();
    const native = screen.getByText('我在飞书里发送').closest('article')!;
    expect(within(native).queryByText('应用代发')).toBeNull();
    const sent = screen.getByText('我从工作台发送').closest('article')!;
    expect(within(sent).getByText('应用代发')).toBeInTheDocument();
    expect(screen.getAllByText('应用代发')).toHaveLength(1);
  });

  it('只读会话保留可编辑草稿，设置使用服务版本号；深链只选中该渠道', async () => {
    const thread = structuredClone(threadFixture.response.body) as Thread;
    thread.permission.canSendAsSelf = false; thread.permission.reason = '飞书当前为只读';
    const list = structuredClone(connectionsFixture.response.body);
    const feishu = list.items.find(c => c.id === 'conn_feishu')!;
    feishu.canSendAsSelf = false;
    let permissionRequest: RequestInit | null = null;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (url.includes('?filter=')) return reply(listFixture.response.body);
      if (url.endsWith('/ai/status')) return reply({enabled:false});
      if (url === '/v1/conversations/conv_design?limit=30') return reply(thread);
      if (url.endsWith('/read')) { thread.conversation.unreadCount = 0; thread.conversation.mentionsMe = false; return reply({unreadCount:0}); }
      if (url === '/v1/connections') return reply(list);
      if (url.endsWith('/permissions')) { permissionRequest=init; feishu.canSendAsSelf=true; return reply(feishu); }
      throw new Error(`unexpected ${url}`);
    }));
    page('/messages/conv_design');
    expect(await screen.findByRole('button',{name:'发送'})).toBeDisabled(); expect(screen.getByRole('textbox')).toHaveValue(thread.draft.text);
    fireEvent.click(screen.getByRole('link',{name:'查看连接状态'}));
    const source = await screen.findByRole('article',{name:'飞书连接'});
    expect(screen.queryByRole('article',{name:'微信连接'})).toBeNull();
    fireEvent.click(within(source).getByRole('button',{name:'开放回复'}));
    expect(await within(source).findByText('已开启本人回复权限')).toBeInTheDocument();
    expect(permissionRequest).toMatchObject({headers:{'If-Match':`"${feishu.version}"`},body:'{"canSendAsSelf":true}'});
    act(() => invalidate());
  });

  it('真实小号只开放已有私聊，可以关回仅读；大号不显示开关', async () => {
    const seed = connectionsFixture.response.body.items.find(c => c.provider === 'qq')!;
    const secondary = {...seed, id:'secondary', displayName:'测试小号', demo:false, canRead:true,
      status:'ok', canSendAsSelf:false, version:5, replyScope:'不能回复'};
    const main = {...secondary, id:'main', displayName:'测试大号'};
    const updates: RequestInit[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (url === '/v1/connections') return reply({items:[secondary, main]});
      if (url === '/v1/bridge/edges') return reply({items:[{online:true, revoked:false, connections:[
        {...secondary, channel:'qq', channelState:'online', allowedSendKinds:secondary.canSendAsSelf ? ['direct'] : []},
        {...main, channel:'qq', channelState:'online', qqAccountRole:'main_read_only', allowedSendKinds:[]},
      ]}]});
      if (url === '/v1/connections/secondary/permissions') {
        updates.push(init);
        secondary.canSendAsSelf = JSON.parse(String(init.body)).canSendAsSelf;
        secondary.version += 1;
        secondary.replyScope = secondary.canSendAsSelf ? '仅私聊（仅已有会话）' : '不能回复';
        return reply(secondary);
      }
      throw new Error(`unexpected ${url}`);
    }));
    page('/connections?focus=secondary', false);
    fireEvent.click(await screen.findByRole('button', {name:'开启已有私聊回复'}));
    expect(await screen.findByText('仅私聊（仅已有会话）')).toBeVisible();
    expect(updates[0]).toMatchObject({headers:{'If-Match':'"5"'}, body:'{"canSendAsSelf":true,"allowedSendKinds":["direct"]}'});
    fireEvent.click(await screen.findByRole('button', {name:'关闭本人回复'}));
    expect(await screen.findByText('已关闭本人回复')).toBeVisible();
    expect(updates[1]).toMatchObject({headers:{'If-Match':'"6"'}, body:'{"canSendAsSelf":false}'});
    fireEvent.click(screen.getByRole('button', {name:'测试大号'}));
    const mainRow = await screen.findByRole('article', {name:'测试大号连接'});
    expect(within(mainRow).queryByRole('button', {name:/开启已有私聊回复|关闭本人回复/})).toBeNull();
  });

  it('按渠道分段切换 QQ / 飞书 / 微信，首次优先落在有未读渠道，未接入渠道展示引导空态', async () => {
    const base = listFixture.response.body.items[0]!;
    const qqItem = { ...base, id: 'conv_qq_1', href: '/messages/conv_qq_1', channel: 'qq', channelLabel: 'QQ', title: '1746', unreadCount: 3, mentionsMe: false, needsAttention: true };
    const feishuItem = { ...base, id: 'conv_fs_1', href: '/messages/conv_fs_1', channel: 'feishu', channelLabel: '飞书', title: '开发者小助手', unreadCount: 0, mentionsMe: false, needsAttention: false };
    const counts = { attention: 1, all: 2, unread: 1, mentions: 0, direct: 1, group: 1 };
    const channelCounts = {
      all: { all: 2, unread: 3, attention: 1, mentions: 0 },
      qq: { all: 1, unread: 3, attention: 1, mentions: 0 },
      feishu: { all: 1, unread: 0, attention: 0, mentions: 0 },
      wechat: { all: 0, unread: 0, attention: 0, mentions: 0 },
    };
    const channels = [
      { connectionId: 'conn_qq', channel: 'qq', historyNote: '仅保留接入后消息', name: 'QQ', status: 'ok', statusLabel: '正常', accountLabel: '小号', lastSuccessLabel: '刚刚', lastSuccessAt: null, coverage: null, canSendAsSelf: false },
      { connectionId: 'conn_fs', channel: 'feishu', name: '飞书', status: 'ok', statusLabel: '正常', accountLabel: 'OwnWay', lastSuccessLabel: '刚刚', lastSuccessAt: null, coverage: null, canSendAsSelf: false },
    ];
    const requestedUrls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      requestedUrls.push(url);
      if (url.startsWith('/v1/conversations?')) {
        const q = new URL(url, 'http://local').searchParams;
        const ch = q.get('channel');
        const items = ch === 'qq' ? [qqItem] : ch === 'feishu' ? [feishuItem] : ch === 'wechat' ? [] : [qqItem, feishuItem];
        return reply({ ...listFixture.response.body, filter: q.get('filter') ?? 'attention', ...(ch ? { channel: ch } : {}), items, counts, channelCounts, channels });
      }
      if (url === '/v1/chat/activity' || url.endsWith('/ai/status')) return reply({ enabled: false, queued: false });
      return reply({ ...threadFixture.response.body, conversation: qqItem, messages: [] });
    }));

    page('/messages?filter=all', false);
    const channelGroup = await screen.findByRole('group', { name: '消息渠道' });
    await waitFor(() => expect(within(channelGroup).getByRole('button', { name: /QQ/ })).toHaveAttribute('aria-pressed', 'true'));
    expect(within(channelGroup).getByRole('button', { name: /QQ/ })).toHaveTextContent('3');
    expect(screen.getByText(/历史可能不完整/)).toBeInTheDocument();

    fireEvent.click(within(channelGroup).getByRole('button', { name: /飞书/ }));
    await waitFor(() => expect(within(channelGroup).getByRole('button', { name: /飞书/ })).toHaveAttribute('aria-pressed', 'true'));
    expect(screen.queryByText(/历史可能不完整/)).toBeNull();
    expect(requestedUrls.some(u => u.includes('channel=feishu'))).toBe(true);

    fireEvent.click(within(channelGroup).getByRole('button', { name: /微信/ }));
    expect(await screen.findByText('微信暂未接入')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '前往连接管理' })).toHaveAttribute('href', '/connections?focus=conn_wechat');

    fireEvent.click(within(channelGroup).getByRole('button', { name: /全部/ }));
    await waitFor(() => expect(within(channelGroup).getByRole('button', { name: /全部/ })).toHaveAttribute('aria-pressed', 'true'));
  });
});
