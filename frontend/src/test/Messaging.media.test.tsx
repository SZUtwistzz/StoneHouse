import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { SessionGate } from '../live/Session';
import { LiveMessages } from '../live/Messaging';
import { invalidate } from '../live/api';
import sample from '../../../contracts/samples/07-thread.json';
import list from '../../../contracts/samples/06-conversations.json';

const media = '/v1/chat/media/';
const original = media + 'photo-1';
const thumb = original + '?size=thumb';
const conversation = { ...sample.response.body.conversation, channel: 'qq', channelLabel: 'QQ', avatarUrl: media + 'group', unreadCount: 0, mentionsMe: false };
const mixed = {
  ...sample.response.body.messages[0], id: 'msg_mixed', authorName: '合成同名', authorAvatarUrl: media + 'avatar-a',
  text: '前[图片]后',
  parts: [{ type: 'text', text: '前' }, { type: 'image', index: 0, status: 'ready', url: original, thumbnailUrl: thumb, width: 640, height: 240 }, { type: 'text', text: '后' }],
};
const missing = {
  ...mixed, id: 'msg_older', authorAvatarUrl: media + 'avatar-b', text: '[图片]',
  parts: [{ type: 'image', index: 0, status: 'unavailable' }],
};
const response = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
function openChat(messages: unknown[] = [mixed], single = async () => response(mixed), detailReady = Promise.resolve()) {
  const events = new EventTarget();
  vi.stubGlobal('EventSource', class {
    readyState = 1;
    addEventListener = events.addEventListener.bind(events);
    close() {}
  });
  let status = 'unavailable';
  const historical = () => ({ ...missing, authorAvatarUrl: status === 'ready' ? media + 'avatar-recovered' : missing.authorAvatarUrl, parts: [{type: 'image', index: 0, status, ...(status === 'ready' && {url: media + 'photo-2', thumbnailUrl: media + 'photo-2?size=thumb'})}] });
  const requests = vi.fn(async (url: string, init: RequestInit) => {
    if (url === '/v1/auth/session') return response({owner: {id: 'synthetic'}});
    if (url.includes('?filter=')) return response({...list.response.body, items: [conversation]});
    if (url === '/v1/chat/activity' || url.endsWith('/ai/status')) return response({});
    if (url === '/v1/conversations/conv_design?limit=30') { await detailReady; return response({...sample.response.body, conversation, permission: {...sample.response.body.permission, canSendAsSelf:false}, messages, olderCursor: mixed.id}); }
    if (url.includes('?beforeMessageId=')) return response({...sample.response.body, conversation, messages: [historical()], olderCursor: null});
    if (url === '/v1/messages/msg_older/media/0/retry' && init.method === 'POST') { status = 'pending'; return response({ok:true}); }
    if (url === '/v1/messages/msg_older') return response(historical());
    if (url === '/v1/messages/msg_mixed') return single();
    throw new Error('Unexpected mock route ' + url);
  });
  vi.stubGlobal('fetch', requests);
  render(<SessionGate><MemoryRouter initialEntries={['/messages/conv_design']}><Routes><Route path="/messages/:threadId" element={<LiveMessages/>}/></Routes></MemoryRouter></SessionGate>);
  const notifyImage = (messageId: string, conversationId = conversation.id) => act(() => events.dispatchEvent(
    new MessageEvent('message.status', {data:JSON.stringify({entityId:messageId, payload:{conversationId, reason:'media', mediaKind:'image'}})})));
  return {requests, notifyImage, finishImage: () => { status = 'ready'; notifyImage(missing.id); }};
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); sessionStorage.clear(); localStorage.clear(); invalidate(); });

it('详情仍在传输时收到图片就绪通知，首屏显示后补读该图', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const pending = {...mixed, parts:[{type:'image', index:0, status:'pending'}]};
  const {requests, notifyImage} = openChat([pending], async () => response(mixed), gate);
  await waitFor(() => expect(requests.mock.calls.some(([url]) => url.endsWith('limit=30'))).toBe(true));
  notifyImage(mixed.id);
  await act(async () => release());
  expect(await screen.findByRole('button', {name:'查看大图'})).toBeVisible();
});

it('可见的待读图按消息合并上报，滚出视口、移走或结束会话时释放观察', async () => {
  const callbacks = new Map<Element, (visible: boolean) => void>();
  const disconnect = vi.fn();
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private callback: (entries: unknown[]) => void) {}
    observe(element: Element) { callbacks.set(element, isIntersecting => this.callback([{target:element, isIntersecting}])); }
    unobserve(element: Element) { callbacks.delete(element); }
    disconnect = disconnect;
  });
  const parts = [0,1].map(index => ({type:'image', status:'pending', index}));
  const {requests} = openChat([{...mixed, parts}, {...missing, parts}]);
  await waitFor(() => expect(document.querySelectorAll('[data-pending-image]')).toHaveLength(4));
  const elements = [...document.querySelectorAll('[data-pending-image]')];
  await waitFor(() => expect(callbacks.has(elements[3])).toBe(true));
  act(() => { callbacks.get(elements[0])!(true); callbacks.get(elements[1])!(true); callbacks.get(elements[2])!(false); });
  const reports = () => requests.mock.calls.filter(([url]) => url === '/v1/chat/activity').map(([,init]) => JSON.parse(String(init.body)));
  await waitFor(() => expect(reports().at(-1)).toMatchObject({conversationId: conversation.id, visibleMessageIds:[mixed.id]}));
  act(() => { callbacks.get(elements[0])!(false); callbacks.get(elements[1])!(false); callbacks.get(elements[2])!(true); });
  await waitFor(() => expect(reports().at(-1)).toMatchObject({visibleMessageIds:[missing.id]}));
  expect(reports().filter(item => item.visibleMessageIds?.length)).toHaveLength(2);
  act(() => window.dispatchEvent(new Event('stonehouse-session-expired')));
  expect(disconnect).toHaveBeenCalled();
});

it('同名群成员各自显示头像，图文按原序显示；看大图后可返回缩略图', async () => {
  openChat();
  const open = await screen.findByRole('button', {name: '查看大图'});
  const parts = open.closest('.msg-parts')!;
  expect(Array.from(parts.children).map(node => node.textContent || node.querySelector('img')?.getAttribute('src'))).toEqual(['前', thumb, '后']);
  expect(parts.querySelectorAll('.msg-bubble')).toHaveLength(2);
  expect(open.closest('.msg-bubble')).toBeNull();
  expect(open.querySelector('img')).toHaveAttribute('width', '320');
  expect(open.querySelector('img')).toHaveAttribute('height', '120');
  expect(document.querySelectorAll('img[src="' + media + 'group"]')).toHaveLength(2);
  expect(document.querySelector('img[src="' + original + '"]')).toBeNull();
  open.focus(); fireEvent.click(open);
  const dialog = await screen.findByRole('dialog', {name: '消息图片'});
  expect(within(dialog).getByRole('img')).toHaveAttribute('src', original);
  expect(within(dialog).getByRole('button', {name: '关闭大图'})).toHaveFocus();
  fireEvent.keyDown(dialog, {key:'Escape'});
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(open).toHaveFocus();

  fireEvent.click(screen.getByRole('button', {name:'加载更早消息'}));
  await screen.findByText('图片暂不可用');
  const avatars = Array.from(document.querySelectorAll('.msg-author-avatar img'));
  expect(avatars.map(image => image.getAttribute('src'))).toEqual([media + 'avatar-b', media + 'avatar-a']);
  fireEvent.error(avatars[0]);
  expect(document.querySelector('#live-msg-msg_older .msg-author-avatar')).toHaveTextContent('合');
});

it('本会话多次收到图片就绪通知仅刷新该消息，其他会话不会触发读取', async () => {
  const pending = {...mixed, parts:[{type:'image',index:0,status:'pending'}]};
  const {requests, notifyImage} = openChat([pending]);
  await screen.findByText('正在读取图片…');
  notifyImage(mixed.id, 'other');
  notifyImage('other');
  notifyImage(mixed.id); notifyImage(mixed.id); notifyImage(mixed.id);
  await screen.findByRole('button', {name:'查看大图'});
  expect(requests.mock.calls.filter(([url]) => url === '/v1/messages/msg_mixed')).toHaveLength(1);
  expect(requests.mock.calls.filter(([url]) => url === '/v1/conversations/conv_design?limit=30')).toHaveLength(1);
  expect(requests.mock.calls.filter(([url]) => url.includes('?filter='))).toHaveLength(1);
});

it('已撤回的消息不会被较早的图片响应重新打开', async () => {
  let resolve!: (value: Response) => void;
  const incoming = new Promise<Response>(done => {resolve = done;});
  const messages = [{...mixed, parts:[{type:'image',index:0,status:'pending'}]}];
  const {requests, notifyImage} = openChat(messages, () => incoming);
  await screen.findByText('正在读取图片…');
  notifyImage(mixed.id);
  await waitFor(() => expect(requests.mock.calls.some(([url]) => url === '/v1/messages/msg_mixed')).toBe(true));
  messages[0].parts[0].status = 'unavailable';
  act(() => invalidate());
  await screen.findByText('图片暂不可用');
  await act(async () => resolve(response(mixed)));
  expect(screen.queryByRole('button', {name:'查看大图'})).toBeNull();
});

it('较早的 QQ 图片可在只能查看时重试，内容随更新出现，退出时清除原图和缩略图', async () => {
  const { requests, finishImage } = openChat();
  fireEvent.click(await screen.findByRole('button', {name:'加载更早消息'}));
  const retry = await screen.findByRole('button', {name:'重试图片'});
  fireEvent.click(retry);
  await screen.findByText('正在读取图片…');
  expect(requests.mock.calls.filter(([url]) => url.endsWith('/media/0/retry'))).toHaveLength(1);
  expect(requests.mock.calls.find(([url]) => url.endsWith('/media/0/retry'))![1]).toMatchObject({method:'POST', credentials:'same-origin'});
  finishImage();
  const old = document.getElementById('live-msg-msg_older')!;
  const oldThumb = await within(old).findByRole('button', {name:'查看大图'});
  expect(old.querySelector('.msg-bubble')).toBeNull();
  expect(oldThumb).toHaveTextContent('正在读取图片…');
  fireEvent.load(oldThumb.querySelector('img')!);
  expect(oldThumb).not.toHaveTextContent('正在读取图片…');
  fireEvent.error(oldThumb.querySelector('img')!);
  fireEvent.click(oldThumb);
  await screen.findByRole('dialog', {name: '消息图片'});
  expect(old.querySelector('.msg-author-avatar img')).toHaveAttribute('src', media + 'avatar-recovered');
  act(() => window.dispatchEvent(new Event('stonehouse-session-expired')));
  await waitFor(() => expect(document.querySelector('img[src^="/v1/chat/media/"]')).toBeNull());
  expect(screen.queryByRole('dialog')).toBeNull();
  for (const storage of [sessionStorage, localStorage]) {
    expect(Array.from({length:storage.length}, (_,i) => storage.getItem(storage.key(i)!)).join(' ')).not.toContain(media);
  }
});

it('飞书附件逐个按需下载，过期、越权的附件只提供原会话入口', async () => {
  const chatUrl = 'https://applink.feishu.cn/client/chat/open?openChatId=oc_synthetic';
  const download = '/v1/messages/msg_feishu/feishu-attachments/0';
  const files = [
    {kind: 'file', name: '讲义.pdf', downloadUrl: download},
    {kind: 'image', name: '照片.png', downloadUrl: 'https://invalid.example/private'},
    {kind: 'file', name: '笔记.txt'},
  ];
  const fetch = vi.fn(async (url: string) => {
    if (url === '/v1/auth/session') return response({owner:{id:'synthetic'}});
    if (url.includes('?filter=')) return response(list.response.body);
    if (url === download) return new Response('', {status:403});
    if (url === '/v1/conversations/conv_design?limit=30') return response({...sample.response.body,
      conversation:{...sample.response.body.conversation, unreadCount:0, mentionsMe:false, platformChatUrl:chatUrl},
      messages:[{...sample.response.body.messages[0], id:'msg_feishu', feishuAttachments:files}]});
    return response({});
  });
  vi.stubGlobal('fetch', fetch);
  render(<SessionGate><MemoryRouter initialEntries={['/messages/conv_design']}><Routes><Route path="/messages/:threadId" element={<LiveMessages/>}/></Routes></MemoryRouter></SessionGate>);
  const button = await screen.findByRole('button', {name:'下载 讲义.pdf'});
  expect(document.querySelector('img[src*="invalid.example"], a[href*="invalid.example"]')).toBeNull();
  expect(fetch.mock.calls.flat()).not.toContain(download);
  expect(screen.getByRole('link', {name:'在飞书查看 照片.png'})).toHaveAttribute('href', chatUrl);
  expect(screen.getByRole('link', {name:'在飞书查看 笔记.txt'})).toHaveAttribute('href', chatUrl);
  fireEvent.click(button);
  expect(await screen.findByRole('link', {name:'在飞书查看 讲义.pdf'})).toHaveAttribute('href', chatUrl);
  expect(fetch.mock.calls.filter(([url]) => url === download)).toHaveLength(1);
});

it('飞书与非 QQ 渠道同样支持会话头像、内联图片预览与大图灯箱，且不重复显示已内联图片附件', async () => {
  const preview = '/v1/messages/msg_feishu_img/feishu-attachments/0/preview';
  const feishuAvatar = media + 'avatar-feishu-grp?size=thumb';
  const feishuConv = { ...sample.response.body.conversation, channel: 'feishu', channelLabel: '飞书', avatarUrl: feishuAvatar, unreadCount: 0, mentionsMe: false };
  const feishuMsg = {
    ...sample.response.body.messages[0],
    id: 'msg_feishu_img',
    authorAvatarUrl: media + 'avatar-feishu-user?size=thumb',
    text: '设计稿［图片］',
    parts: [
      { type: 'text', text: '设计稿' },
      { type: 'image', index: 0, status: 'ready', url: preview, thumbnailUrl: preview + '?size=thumb', width: 400, height: 300 },
    ],
    feishuAttachments: [
      { kind: 'image', name: '图片', downloadUrl: '/v1/messages/msg_feishu_img/feishu-attachments/0' },
      { kind: 'file', name: '规格说明.pdf', downloadUrl: '/v1/messages/msg_feishu_img/feishu-attachments/1' },
    ],
  };
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/v1/auth/session') return response({ owner: { id: 'synthetic' } });
    if (url.includes('?filter=')) return response({ ...list.response.body, items: [feishuConv] });
    if (url === '/v1/conversations/conv_design?limit=30') return response({ ...sample.response.body, conversation: feishuConv, messages: [feishuMsg] });
    return response({});
  }));
  render(<SessionGate><MemoryRouter initialEntries={['/messages/conv_design']}><Routes><Route path="/messages/:threadId" element={<LiveMessages/>}/></Routes></MemoryRouter></SessionGate>);
  const thumbBtn = await screen.findByRole('button', { name: '查看大图' });
  expect(thumbBtn.querySelector('img')).toHaveAttribute('src', preview + '?size=thumb');
  expect(document.querySelectorAll(`img[src="${feishuAvatar}"]`)).toHaveLength(2);
  expect(screen.getByRole('button', { name: '下载 规格说明.pdf' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '下载 图片' })).toBeNull();
  fireEvent.click(thumbBtn);
  const dialog = await screen.findByRole('dialog', { name: '消息图片' });
  expect(within(dialog).getByRole('img')).toHaveAttribute('src', preview);
});
