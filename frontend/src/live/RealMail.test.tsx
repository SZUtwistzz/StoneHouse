import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { LiveContext, invalidate } from './api';
import { LiveMailList, LiveMailThread } from './WorkbenchMail';
import { LiveConnections } from './Messaging';
import { LiveSearchPage } from './CampusSearch';
import { chooseOption } from '../test/pickers';

/** PR-10 follow-up: connection actions sit behind each row's "···" disclosure; open any collapsed ones first. */
async function openActions(scope: { findAllByRole: typeof screen.findAllByRole } = screen) {
  for (const button of await scope.findAllByRole('button', { name: /的更多操作$/ })) {
    if (button.getAttribute('aria-expanded') === 'false') fireEvent.click(button);
  }
}


const account = { connectionId: 'account-1', name: '测试邮箱', provider: 'qqmail' };
const letter = {
  id: 'm-1', account, fromName: '项目组', fromEmail: 'team@example.test', subject: '会议纪要',
  preview: '周四发出的摘要', receivedAt: '2026-11-19T09:00:00+08:00', timeLabel: '09:00', unread: false,
  body: '', attachments: [], href: '/email/m-1', bodyState: 'unopened', mailboxUrl: 'https://mail.qq.com/',
  provenance: { sourceName: '测试邮箱', demo: false, freshness: 'live', syncedAt: null, sourceUrl: null },
};
const connection = { id: account.connectionId, provider: 'qqmail', displayName: account.name, accountLabel: 'reader@qq.com',
  category: 'email', status: 'ok', statusLabel: '正常', readScope: '仅读', replyScope: '未授权', canRead: true, demo: false };
const setup = { enabled: true, googleConfigured: false, callbackUrl: 'http://127.0.0.1:5174/v1/mail/oauth/google/callback' };
/** Provenance moved into the SourceLine popover (PR-5, §6.3): open it, then read the same facts. */
function sourceDetails() {
  fireEvent.click(screen.getByRole('button', { name: /^来源详情/ }));
  return within(screen.getByRole('dialog', { name: '来源详情' }));
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
function serve(handler: (path: string, init: RequestInit) => Response | Promise<Response>) {
  const fetch = vi.fn(async (path: string, init: RequestInit) => handler(path, init));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}
function show(url: string) {
  return render(<LiveContext value={{ ownerId: 'account-owner', localSimulation: false }}>
    <MemoryRouter initialEntries={[url]}><Routes>
      <Route path="/connections" element={<LiveConnections />} />
      <Route path="/email" element={<LiveMailList />} />
      <Route path="/email/:mailId" element={<LiveMailThread />} />
      <Route path="/search" element={<LiveSearchPage />} />
    </Routes></MemoryRouter>
  </LiveContext>);
}
function mailService(detail: () => object, body: () => Response | Promise<Response>) {
  return serve(path => {
    if (path === '/v1/mail') return json({ items: [letter], accounts: [] });
    if (path === '/v1/mail/m-1') return json(detail());
    if (path === '/v1/mail/m-1/body') return body();
    throw Error('Unexpected path');
  });
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); sessionStorage.clear(); });

it('keeps desktop automatic and URL-restored selections metadata-only until a reader opens the body', async () => {
  const fetch = mailService(() => letter, () => json({ body: '读取的邮件正文', attachments: [] }));
  show('/email?selected=m-1');
  expect(await screen.findByRole('button', { name: '读取正文' })).toBeInTheDocument();
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/v1/mail']);
  fireEvent.click(screen.getByRole('button', { name: '读取正文' }));
  expect(await screen.findByText('读取的邮件正文')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: /打开来源邮箱/ })).toHaveAttribute('href', 'https://mail.qq.com/');
});

it('keeps a mobile list metadata-only, then loads the explicit thread after a tap', async () => {
  vi.stubGlobal('innerWidth', 400);
  const fetch = mailService(() => letter, () => json({ body: '手机点开的正文', attachments: [] }));
  show('/email');
  const row = await screen.findByRole('button', { name: /会议纪要/ });
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/v1/mail']);
  fireEvent.click(row);
  expect(await screen.findByText('手机点开的正文')).toBeInTheDocument();
});

it('discards a body that arrives after its source was archived', async () => {
  let detail = letter;
  let finish!: (response: Response) => void;
  const fetch = mailService(() => detail, () => new Promise(resolve => { finish = resolve; }));
  show('/email/m-1');
  await waitFor(() => expect(fetch.mock.calls.map(([url]) => url)).toContain('/v1/mail/m-1/body'));
  detail = { ...letter, bodyState: 'removed', body: '不应显示的缓存' };
  act(invalidate);
  expect(await screen.findByText(/正文已清除/)).toBeInTheDocument();
  await act(async () => { finish(json({ body: '迟到的正文', attachments: [] })); });
  expect(screen.queryByText('迟到的正文')).toBeNull();
  expect(screen.queryByText('不应显示的缓存')).toBeNull();
});

it('reads a cached copy without contacting the provider and clears it when the record is archived', async () => {
  let detail = { ...letter, bodyState: 'cached', body: '缓存内的正文' };
  const fetch = mailService(() => detail, () => { throw Error('forbidden'); });
  show('/email/m-1');
  expect(await screen.findByText('缓存内的正文')).toBeInTheDocument();
  expect(fetch.mock.calls.map(([url]) => url)).not.toContain('/v1/mail/m-1/body');
  detail = { ...letter, bodyState: 'removed' };
  act(invalidate);
  expect(await screen.findByText(/正文已清除/)).toBeInTheDocument();
  expect(screen.queryByText('缓存内的正文')).toBeNull();
});

it('retries an explicit body read after a temporary failure without exposing provider details', async () => {
  let calls = 0;
  mailService(() => letter, () => ++calls === 1 ? json({ error: { message: 'private-provider-response' } }, 503)
    : json({ body: '重新读取成功', attachments: [{ name: '报告.pdf', size: '1 KB' }] }));
  show('/email/m-1');
  fireEvent.click(await screen.findByRole('button', { name: '重试读取正文' }));
  expect(screen.queryByText('private-provider-response')).toBeNull();
  expect(await screen.findByText('重新读取成功')).toBeInTheDocument();
  expect(screen.getByText(/报告.pdf/)).toBeInTheDocument();
});

it('opens an IMAP form, explains authority and shows Gmail setup when needed', async () => {
  const fetch = serve((url, init) => {
    if (url === '/v1/mail/setup') return json(setup);
    if (url === '/v1/connections') return json({ items: [] });
    if (url === '/v1/mail/accounts/imap' && init.method === 'POST') return json({ connection });
    throw Error('Unexpected path');
  });
  show('/connections');
  fireEvent.click(await screen.findByRole('button', { name: '添加邮箱' }));
  expect(await screen.findByText('npm --prefix backend run mail:google')).toBeInTheDocument();
  chooseOption(screen.getByRole('combobox', { name: '邮箱服务' }), '深大学生邮箱');
  expect(screen.getByPlaceholderText('学号@mails.szu.edu.cn')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: /深大学生邮箱官方/ })).toHaveAttribute('href','https://www1.szu.edu.cn/nc/view.asp?id=632');
  chooseOption(screen.getByRole('combobox', { name: '邮箱服务' }), 'QQ 邮箱');
  expect(screen.getByRole('link', { name: /QQ 邮箱官方/ })).toHaveAttribute('href', 'https://help.mail.qq.com/detail/106/985');
  expect(screen.getByText(/授权码可能同时允许发信/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('邮箱地址'), { target: { value: 'reader@qq.com' } });
  const code = screen.getByLabelText('客户端授权码');
  expect(code).toHaveAttribute('type', 'password');
  fireEvent.change(code, { target: { value: 'synthetic-test-code' } });
  fireEvent.click(screen.getByRole('button', { name: '验证并连接' }));
  await waitFor(() => expect(screen.queryByLabelText('客户端授权码')).toBeNull());
  const sent = fetch.mock.calls.find(([url]) => url === '/v1/mail/accounts/imap');
  expect(JSON.parse(String(sent?.[1].body))).toEqual({ provider: 'qqmail', email: 'reader@qq.com', authCode: 'synthetic-test-code' });
});

it('opens the original mailbox for an oversized body and shows the last sync for an expired account', async () => {
  const list = {items:[letter], accounts:[{...account, status:'needs_reauth', statusLabel:'授权待更新', unread:0, lastSuccessLabel:'昨天 09:00'}]};
  serve(path => {
    if (path === '/v1/mail') return json(list);
    if (path === '/v1/mail/m-1') return json(letter);
    if (path === '/v1/mail/m-1/body') return json({error:{code:'MAIL_BODY_TOO_LARGE',message:'fixture limit'}},413);
    throw Error('Unexpected path');
  });
  show('/email');
  expect(await screen.findByText(/暂未更新 · 上次 昨天 09:00/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', {name:'读取正文'}));
  expect(await screen.findByText(/超过本机正文读取上限/)).toBeInTheDocument();
  expect(screen.queryByRole('button', {name:'重试读取正文'})).toBeNull();
  expect(screen.getByRole('link',{name:'打开来源邮箱'})).toHaveAttribute('href','https://mail.qq.com/');
});

it('reauthorizes the original account and confirms local disconnect before directing the user to their provider', async () => {
  const fetch = serve(url => {
    if (url === '/v1/mail/setup') return json(setup);
    if (url === '/v1/connections') return json({ items: [connection] });
    if (url.endsWith('/disconnect')) return json({ connection: { ...connection, status: 'disconnected' }, remoteRevoked: false, manageUrl: 'https://mail.qq.com/' });
    throw Error('Unexpected path');
  });
  show('/connections');
  await openActions();
  fireEvent.click(await screen.findByRole('button', { name: '重新授权' }));
  expect(await screen.findByLabelText('邮箱地址')).toHaveValue('reader@qq.com');
  fireEvent.click(screen.getByRole('button', { name: '取消' }));
  expect(screen.getByRole('button', { name: '重新授权' })).toHaveFocus();
  fireEvent.click(screen.getByRole('button', { name: '断开连接' }));
  expect(fetch.mock.calls.some(([url]) => url.endsWith('/disconnect'))).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: '确认断开' }));
  expect(await screen.findByRole('link', { name: /前往邮箱管理授权/ })).toHaveAttribute('href', 'https://mail.qq.com/');
});

it('retains the provider management link after a refresh and explains an unreadable Google client', async () => {
  serve(url => {
    if (url === '/v1/mail/setup') return json({ ...setup, googleConfigIssue:'unreadable' });
    if (url === '/v1/connections') return json({items:[{...connection, status:'disconnected', canRead:false}]});
    throw Error('Unexpected path');
  });
  show('/connections');
  expect(await screen.findByRole('link', {name:'前往邮箱管理授权'})).toHaveAttribute('href', 'https://mail.qq.com/');
  fireEvent.click(screen.getByRole('button', {name:'添加邮箱'}));
  expect(await screen.findByText(/重新导入客户端 JSON/)).toBeInTheDocument();
  chooseOption(screen.getByRole('combobox', { name: '邮箱服务' }), '网易 163 邮箱');
  expect(screen.getByLabelText('客户端授权码')).toBeInTheDocument();
});

it('keeps a search preview metadata-only until the result is opened', async () => {
  const fetch = serve(url => {
    if (url.startsWith('/v1/search?')) return json({ total: 1, query: '会议', groups: [{ type:'email', label:'邮件', items:[
      { type:'email', href:letter.href, title:letter.subject, subtitle:letter.preview, meta:letter.fromName },
    ] }] });
    if (url === '/v1/mail/m-1') return json(letter);
    if (url === '/v1/mail/m-1/body') return json({ body:'从搜索打开的正文', attachments:[] });
    throw Error('Unexpected path');
  });
  show('/search?q=会议&type=email');
  const hit = await screen.findByRole('button', { name: /会议纪要/ });
  fireEvent.click(hit);
  expect(fetch.mock.calls.some(([url]) => url.startsWith('/v1/mail'))).toBe(false);
  fireEvent.click(screen.getByRole('link', { name:'打开结果' }));
  expect(await screen.findByText('从搜索打开的正文')).toBeInTheDocument();
});

it('discards an old owner’s delayed body even if the next session opens the same route', async () => {
  let finish!: (response: Response) => void;
  let owner = 'first';
  const fetch = mailService(() => owner === 'first' ? letter : { ...letter, subject:'新会话邮件', body:'新会话正文', bodyState:'cached' },
    () => new Promise(resolve => { finish = resolve; }));
  const app = () => <LiveContext value={{ ownerId:owner, localSimulation:false }}>
    <MemoryRouter initialEntries={['/email/m-1']}><Routes><Route path="/email/:mailId" element={<LiveMailThread />} /></Routes></MemoryRouter>
  </LiveContext>;
  const view = render(app());
  await waitFor(() => expect(fetch.mock.calls.map(([p]) => p)).toContain('/v1/mail/m-1/body'));
  owner = 'second';
  view.rerender(app());
  expect(await screen.findByText('新会话正文')).toBeInTheDocument();
  await act(async () => finish(json({ body:'原账号的正文', attachments:[] })));
  expect(screen.queryByText('原账号的正文')).toBeNull();
});

it('shows safe provider guidance after a rejected IMAP grant and clears the submitted code', async () => {
  const fetch = serve(url => {
    if (url === '/v1/mail/setup') return json(setup);
    if (url === '/v1/connections') return json({ items:[connection] });
    return json({ error:{ code:'MAIL_IMAP_AUTH', message:'provider echoed a secret' } },409);
  });
  show('/connections');
  await openActions();
  fireEvent.click(await screen.findByRole('button', {name:'重新授权'}));
  const code = await screen.findByLabelText('客户端授权码');
  fireEvent.change(code, { target:{ value:'disposable-test-code' } });
  fireEvent.click(screen.getByRole('button', { name:'验证并连接' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('检查 IMAP 服务');
  expect(screen.queryByText(/provider echoed/)).toBeNull();
  expect(code).toHaveValue('');
  expect(JSON.parse(String(fetch.mock.calls.find(([path]) => path.endsWith('/imap'))?.[1].body))).toMatchObject({
    provider:'qqmail', connectionId:connection.id, email:connection.accountLabel,
  });
});

it('marks a disappeared source distinctly when reading the body receives a removal response', async () => {
  mailService(() => letter, () => json({ error:{ code:'MAIL_REMOVED', message:'gone' } },410));
  show('/email/m-1');
  expect(await screen.findByText(/正文已清除/)).toBeInTheDocument();
  expect(screen.queryByRole('button',{ name:'重试读取正文' })).toBeNull();
});

it('starts Google reauthorization for the selected Gmail account and rejects an unexpected destination', async () => {
  const fetch = serve(url => {
    if (url === '/v1/mail/setup') return json({ ...setup, googleConfigured:true });
    if (url === '/v1/connections') return json({ items:[{ ...connection, provider:'gmail' }] });
    return json({ authorizeUrl:'https://unexpected.example.test/' });
  });
  show('/connections');
  await openActions();
  fireEvent.click(await screen.findByRole('button',{ name:'重新授权' }));
  fireEvent.click(await screen.findByRole('button',{ name:'前往 Google 授权' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('无法开始 Google 授权');
  const call = fetch.mock.calls.find(([url]) => url.endsWith('/google/start'));
  expect(JSON.parse(String(call?.[1].body))).toEqual({ connectionId:connection.id });
});

it.each([['connected','Gmail 已连接'], ['expired','授权已过期'], ['denied','授权已取消'],
  ['account_mismatch','与原连接不同'], ['failed','连接未完成']])('presents the safe callback result %s', async (code, label) => {
  serve(() => json({ items:[] }));
  show('/connections?mail=' + code);
  expect(await screen.findByText(new RegExp(label))).toBeInTheDocument();
});

it('shows the private workspace startup command in demo mode and never accepts credentials', async () => {
  const fetch = serve(path => path === '/v1/mail/setup' ? json({ ...setup, enabled:false }) : json({ items:[] }));
  render(<LiveContext value={{ ownerId:'demo', localSimulation:true }}><MemoryRouter><LiveConnections /></MemoryRouter></LiveContext>);
  fireEvent.click(screen.getByRole('button',{name:'添加邮箱'}));
  expect(await screen.findByText('npm --prefix backend run mail:start')).toBeInTheDocument();
  expect(screen.getByRole('link',{name:'打开本机邮箱工作台'})).toHaveAttribute('href','http://127.0.0.1:5174/connections');
  expect(screen.queryByLabelText('客户端授权码')).toBeNull();
  expect(fetch.mock.calls.every(([, init]) => init.method === 'GET')).toBe(true);
});

const accountFilters = [
  { provider:'gmail', connectionId:'one', name:'Gmail · owner@example.test', accountLabel:'owner@example.test', unread:3, status:'ok', statusLabel:'正常' },
  { provider:'qqmail', connectionId:'two', name:'QQ 邮箱 · work@qq.com', accountLabel:'work@qq.com', unread:0, status:'ok', statusLabel:'正常' },
  { provider:'qqmail', connectionId:'three', name:'QQ 邮箱 · other@qq.com', accountLabel:'other@qq.com', unread:1, status:'ok', statusLabel:'正常' },
];

it('keeps a single mailbox compact and lets two accounts from the same provider select their own IDs', async () => {
  const fetch = serve(() => json({ accounts:accountFilters, items:[] }));
  show('/email');
  const single = await screen.findByTitle(accountFilters[0].name);
  expect(single).toHaveTextContent('Gmail');
  expect(single).toHaveTextContent('3');
  expect(single).not.toHaveTextContent('@');
  expect(single).toHaveAccessibleName(/owner@example.test/);
  for (const a of accountFilters.slice(1)) {
    const tab = screen.getByTitle(a.name);
    expect(tab).toHaveTextContent(a.accountLabel);
    fireEvent.click(tab);
    await waitFor(() => expect(fetch.mock.calls.map(([path])=>path)).toContain('/v1/mail?account=' + a.connectionId));
    expect(tab).toHaveAttribute('aria-pressed','true');
  }
});

it('renders the email address once per connection row and uses compact, distinct account filters', async () => {
  const items = accountFilters.map(a => ({...connection, id:a.connectionId, displayName:a.name, accountLabel:a.accountLabel, provider:a.provider}));
  serve(() => json({ items }));
  show('/connections');
  const unique = await screen.findByRole('article',{name:items[0].displayName+'连接'});
  expect(unique.textContent?.split(items[0].accountLabel)).toHaveLength(2);
  expect(screen.getByTitle(items[0].displayName)).toHaveTextContent('Gmail');
  expect(screen.getByTitle(items[0].displayName)).not.toHaveTextContent('@');
  const third = screen.getByTitle(items[2].displayName);
  expect(third).toHaveTextContent('other@qq.com');
  fireEvent.click(third);
  expect(screen.getAllByRole('article')).toHaveLength(1);
  expect(screen.getByRole('article')).toHaveTextContent('other@qq.com');
});

it('shows NetEase 163 setup, Singapore volume/risk disclosure, and sanitized temporary-error guidance', async () => {
  const cloudSetup = { enabled: true, googleConfigured: false, callbackUrl: 'http://localhost:5175/v1/mail/oauth/google/callback' };
  const neteaseConnection = {
    ...connection,
    id: 'account-163',
    provider: 'netease',
    displayName: '网易 163 邮箱 · reader@163.com',
    accountLabel: 'reader@163.com',
  };
  let attempts = 0;
  const fetch = serve((url, init) => {
    if (url === '/v1/mail/setup') return json(cloudSetup);
    if (url === '/v1/connections') return json({ items: [] });
    if (url === '/v1/mail/accounts/imap' && init.method === 'POST') {
      return ++attempts === 1
        ? json({ error: { code: 'MAIL_PROVIDER_UNAVAILABLE', message: 'Unsafe Login kefu@188.com' } }, 503)
        : json({ connection: neteaseConnection });
    }
    throw Error('Unexpected path');
  });
  show('/connections');
  fireEvent.click(await screen.findByRole('button', { name: '添加邮箱' }));
  chooseOption(await screen.findByRole('combobox', { name: '邮箱服务' }), '网易 163 邮箱');
  expect(screen.getByPlaceholderText('name@163.com')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: /网易 163 邮箱官方指南/ })).toHaveAttribute(
    'href',
    'https://help.mail.126.com/faqDetail.do?code=d7a5dc8471cd0c0e8b4b8f4f8e49998b374173cfe9171305fa1ce630d7f67ac286624f309a1a7089',
  );
  expect(screen.getByText(/POP3\/SMTP\/IMAP/)).toBeInTheDocument();
  expect(screen.getByText(/新加坡加密卷/)).toBeInTheDocument();
  expect(screen.getByText(/异地登录验证/)).toBeInTheDocument();

  fireEvent.change(screen.getByLabelText('邮箱地址'), { target: { value: 'reader@163.com' } });
  const code = screen.getByLabelText('客户端授权码');
  fireEvent.change(code, { target: { value: 'synthetic-163-code' } });
  fireEvent.click(screen.getByRole('button', { name: '验证并连接' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(/限流、客户端身份校验或异地安全拦截/);
  expect(screen.queryByText(/kefu@188\.com/)).toBeNull();
  expect(code).toHaveValue('');

  fireEvent.change(code, { target: { value: 'synthetic-163-code-2' } });
  fireEvent.click(screen.getByRole('button', { name: '验证并连接' }));
  await waitFor(() => expect(screen.queryByLabelText('客户端授权码')).toBeNull());
  const calls = fetch.mock.calls.filter(([url]) => url === '/v1/mail/accounts/imap');
  expect(calls).toHaveLength(2);
  expect(JSON.parse(String(calls[1]?.[1].body))).toEqual({
    provider: 'netease',
    email: 'reader@163.com',
    authCode: 'synthetic-163-code-2',
  });
});

it('isolates two Gmail accounts in /email filters, keeps previews metadata-only, and opens unread Gmail bodies with local-only read notice', async () => {
  const gmailAccounts = [
    { provider: 'gmail', connectionId: 'gmail-1', name: 'Gmail · first@gmail.com', accountLabel: 'first@gmail.com', unread: 1, status: 'ok', statusLabel: '正常', lastSuccessLabel: '3 分钟前' },
    { provider: 'gmail', connectionId: 'gmail-2', name: 'Gmail · second@gmail.com', accountLabel: 'second@gmail.com', unread: 1, status: 'ok', statusLabel: '正常', lastSuccessLabel: '2 分钟前' },
  ];
  let unread1 = true;
  const mail1 = () => ({
    id: 'gm-1',
    account: { connectionId: 'gmail-1', provider: 'gmail', name: 'Gmail · first@gmail.com' },
    fromName: 'Alpha',
    fromEmail: 'alpha@example.test',
    subject: 'Gmail 一号测试邮件',
    preview: '一号摘要',
    receivedAt: '2026-11-21T10:00:00+08:00',
    timeLabel: '10:00',
    unread: unread1,
    hasAttachments: false,
    body: '',
    attachments: [],
    href: '/email/gm-1',
    bodyState: 'unopened',
    mailboxUrl: 'https://mail.google.com/',
    linkedAssignmentId: null,
    taskId: 'tsk-gm-1',
    provenance: { connectionId: 'gmail-1', provider: 'gmail', sourceName: 'Gmail · first@gmail.com', demo: false, freshness: 'live', syncedAt: '2026-11-21T10:05:00+08:00', sourceUrl: null },
  });
  const mail2 = {
    id: 'gm-2',
    account: { connectionId: 'gmail-2', provider: 'gmail', name: 'Gmail · second@gmail.com' },
    fromName: 'Beta',
    fromEmail: 'beta@example.test',
    subject: 'Gmail 二号独立邮件',
    preview: '二号摘要',
    receivedAt: '2026-11-21T10:02:00+08:00',
    timeLabel: '10:02',
    unread: true,
    hasAttachments: false,
    body: '',
    attachments: [],
    href: '/email/gm-2',
    bodyState: 'unopened',
    mailboxUrl: 'https://mail.google.com/',
    linkedAssignmentId: null,
    taskId: null,
    provenance: { connectionId: 'gmail-2', provider: 'gmail', sourceName: 'Gmail · second@gmail.com', demo: false, freshness: 'live', syncedAt: '2026-11-21T10:06:00+08:00', sourceUrl: null },
  };
  const fetch = serve((path, init) => {
    if (path === '/v1/mail') return json({ items: [mail1(), mail2], accounts: gmailAccounts });
    if (path === '/v1/mail?account=gmail-1') return json({ items: [mail1()], accounts: gmailAccounts });
    if (path === '/v1/mail?account=gmail-2') return json({ items: [mail2], accounts: gmailAccounts });
    if (path === '/v1/mail/gm-1') return json(mail1());
    if (path === '/v1/mail/gm-1/read' && init.method === 'POST') {
      unread1 = false;
      return json({ unread: false });
    }
    if (path === '/v1/mail/gm-1/body') return json({ body: 'Gmail 一号显式读取正文', attachments: [] });
    throw Error('Unexpected path: ' + path);
  });

  show('/email');
  const tab1 = await screen.findByTitle('Gmail · first@gmail.com');
  const tab2 = screen.getByTitle('Gmail · second@gmail.com');
  expect(tab1).toHaveTextContent('first@gmail.com');
  expect(tab2).toHaveTextContent('second@gmail.com');
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/v1/mail']);

  fireEvent.click(tab1);
  await waitFor(() => expect(screen.queryByRole('button', { name: /Gmail 二号独立邮件/ })).toBeNull());
  expect(screen.getByRole('button', { name: /Gmail 一号测试邮件/ })).toBeInTheDocument();
  expect(fetch.mock.calls.some(([url]) => String(url).endsWith('/body'))).toBe(false);

  fireEvent.click(screen.getByRole('button', { name: /Gmail 一号测试邮件/ }));
  expect(await screen.findByText('Gmail 一号显式读取正文')).toBeInTheDocument();
  expect(fetch.mock.calls.some(([url, init]) => url === '/v1/mail/gm-1/read' && init?.method === 'POST')).toBe(true);
  const details = sourceDetails();
  expect(details.getByText('仅记录在工作台')).toBeInTheDocument();
  expect(details.getByText('正文已缓存')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: /打开来源邮箱/ })).toHaveAttribute('href', 'https://mail.google.com/');
  expect(screen.getByRole('button', { name: '打开已关联待办' })).toBeInTheDocument();

  fireEvent.click(tab2);
  expect(await screen.findByRole('button', { name: /Gmail 二号独立邮件/ })).toBeInTheDocument();
  expect(screen.queryByText('Gmail 一号显式读取正文')).toBeNull();
  expect(fetch.mock.calls.some(([url]) => url === '/v1/mail/gm-2/body')).toBe(false);
});

it('shows Gmail reauth guidance and webmail fallback for one expired Gmail account without blocking the second Gmail account', async () => {
  const gmailAccounts = [
    { provider: 'gmail', connectionId: 'gmail-1', name: 'Gmail · first@gmail.com', accountLabel: 'first@gmail.com', unread: 1, status: 'needs_reauth', statusLabel: '授权待更新', lastSuccessLabel: '昨天 09:00' },
    { provider: 'gmail', connectionId: 'gmail-2', name: 'Gmail · second@gmail.com', accountLabel: 'second@gmail.com', unread: 0, status: 'ok', statusLabel: '正常', lastSuccessLabel: '刚刚' },
  ];
  const mail1 = {
    ...letter,
    id: 'gm-exp',
    account: { connectionId: 'gmail-1', provider: 'gmail', name: 'Gmail · first@gmail.com' },
    subject: '过期账号未读邮件',
    href: '/email/gm-exp',
    mailboxUrl: 'https://mail.google.com/',
    provenance: { sourceName: 'Gmail · first@gmail.com', demo: false, freshness: 'cached', syncedAt: '2026-11-20T09:00:00+08:00', sourceUrl: null },
  };
  const mail2 = {
    ...letter,
    id: 'gm-ok',
    account: { connectionId: 'gmail-2', provider: 'gmail', name: 'Gmail · second@gmail.com' },
    subject: '正常账号邮件',
    href: '/email/gm-ok',
    mailboxUrl: 'https://mail.google.com/',
    provenance: { sourceName: 'Gmail · second@gmail.com', demo: false, freshness: 'live', syncedAt: '2026-11-21T10:00:00+08:00', sourceUrl: null },
  };
  serve(path => {
    if (path === '/v1/mail') return json({ items: [mail1, mail2], accounts: gmailAccounts });
    if (path === '/v1/mail?account=gmail-1') return json({ items: [mail1], accounts: gmailAccounts });
    if (path === '/v1/mail?account=gmail-2') return json({ items: [mail2], accounts: gmailAccounts });
    if (path === '/v1/mail/gm-exp') return json(mail1);
    if (path === '/v1/mail/gm-exp/body') return json({ error: { code: 'MAIL_REAUTH_REQUIRED', message: '请先连接邮箱，再读取正文' } }, 409);
    if (path === '/v1/mail/gm-ok') return json(mail2);
    if (path === '/v1/mail/gm-ok/body') return json({ body: '第二个 Gmail 正常读取正文', attachments: [] });
    throw Error('Unexpected path: ' + path);
  });

  show('/email');
  fireEvent.click(await screen.findByTitle('Gmail · first@gmail.com'));
  expect(await screen.findByText(/暂未更新 · 上次 昨天 09:00/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '读取正文' }));
  expect(await screen.findByText(/邮箱授权需要更新/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '查看邮箱连接' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: /打开来源邮箱/ })).toHaveAttribute('href', 'https://mail.google.com/');

  fireEvent.click(screen.getByTitle('Gmail · second@gmail.com'));
  expect(await screen.findByRole('button', { name: /正常账号邮件/ })).toBeInTheDocument();
  expect(screen.queryByText(/上次 昨天 09:00/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '读取正文' }));
  expect(await screen.findByText('第二个 Gmail 正常读取正文')).toBeInTheDocument();
});

it('reads an unread QQ Mail body with local-only read notice, links reply/source to https://mail.qq.com/, and reauthorizes a needs_reauth QQ Mail account without affecting the independent QQ chat connection', async () => {
  let unreadQq = true;
  const qqAccount = {
    provider: 'qqmail',
    connectionId: 'qq-mail-1',
    name: 'QQ 邮箱 · owner@qq.com',
    accountLabel: 'owner@qq.com',
    unread: 1,
    status: 'ok',
    statusLabel: '正常',
    lastSuccessLabel: '1 分钟前',
  };
  const qqMailRecord = () => ({
    ...letter,
    id: 'qq-m-1',
    account: { connectionId: 'qq-mail-1', provider: 'qqmail', name: 'QQ 邮箱 · owner@qq.com' },
    fromName: 'QQ 邮箱通知',
    fromEmail: 'notice@qq.com',
    subject: 'QQ 邮箱阅读与转待办测试',
    unread: unreadQq,
    href: '/email/qq-m-1',
    bodyState: 'unopened',
    mailboxUrl: 'https://mail.qq.com/',
    taskId: 'tsk-qq-1',
    provenance: {
      connectionId: 'qq-mail-1',
      provider: 'qqmail',
      sourceName: 'QQ 邮箱 · owner@qq.com',
      demo: false,
      freshness: 'live',
      syncedAt: '2026-11-21T22:00:00+08:00',
      sourceUrl: null,
    },
  });

  const fetchMail = serve((path, init) => {
    if (path === '/v1/mail') return json({ items: [qqMailRecord()], accounts: [qqAccount] });
    if (path === '/v1/mail?account=qq-mail-1') return json({ items: [qqMailRecord()], accounts: [qqAccount] });
    if (path === '/v1/mail/qq-m-1') return json(qqMailRecord());
    if (path === '/v1/mail/qq-m-1/read' && init.method === 'POST') {
      unreadQq = false;
      return json({ unread: false });
    }
    if (path === '/v1/mail/qq-m-1/body') return json({ body: 'QQ 邮箱只读 INBOX 正文（超5000字末尾关键词命中）', attachments: [] });
    throw Error('Unexpected path: ' + path);
  });

  show('/email');
  const qqFilter = await screen.findByTitle('QQ 邮箱 · owner@qq.com');
  expect(qqFilter).toHaveTextContent('QQ 邮箱');
  expect(fetchMail.mock.calls.map(([url]) => url)).toEqual(['/v1/mail']);

  fireEvent.click(screen.getByRole('button', { name: /QQ 邮箱阅读与转待办测试/ }));
  expect(await screen.findByText('QQ 邮箱只读 INBOX 正文（超5000字末尾关键词命中）')).toBeInTheDocument();
  expect(fetchMail.mock.calls.some(([url, init]) => url === '/v1/mail/qq-m-1/read' && init?.method === 'POST')).toBe(true);
  const details = sourceDetails();
  expect(details.getByText('仅记录在工作台')).toBeInTheDocument();
  expect(details.getByText('正文已缓存')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: /打开来源邮箱/ })).toHaveAttribute('href', 'https://mail.qq.com/');
  expect(screen.getByRole('button', { name: '打开已关联待办' })).toBeInTheDocument();

  cleanup();

  const expiredQqMail = {
    ...connection,
    id: 'qq-mail-test',
    provider: 'qqmail',
    displayName: 'QQ 邮箱 · test@foxmail.com',
    accountLabel: 'test@foxmail.com',
    status: 'needs_reauth',
    statusLabel: '授权待更新',
    replyScope: '在原邮箱回复',
  };
  const qqChatConn = {
    id: 'qq-chat-edge',
    provider: 'qq',
    displayName: 'QQ 小号只读',
    accountLabel: '10001',
    category: 'chat',
    status: 'ok',
    statusLabel: '正常',
    readScope: '私聊与群 @',
    replyScope: '未授权',
    canRead: true,
    canSendAsSelf: false,
    demo: false,
  };
  let reauthed = false;
  const fetchConns = serve((url, init) => {
    if (url === '/v1/mail/setup') return json(setup);
    if (url === '/v1/connections') {
      return json({
        items: [
          reauthed ? { ...expiredQqMail, status: 'ok', statusLabel: '正常' } : expiredQqMail,
          qqChatConn,
        ],
      });
    }
    if (url === '/v1/mail/accounts/imap' && init.method === 'POST') {
      reauthed = true;
      return json({ connection: { ...expiredQqMail, status: 'ok', statusLabel: '正常' } });
    }
    throw Error('Unexpected path: ' + url);
  });

  show('/connections');
  expect(await screen.findByRole('article', { name: 'QQ 小号只读连接' })).toHaveTextContent('私聊与群 @');
  await openActions();
  fireEvent.click(await screen.findByRole('button', { name: '重新授权' }));
  expect(await screen.findByLabelText('邮箱地址')).toHaveValue('test@foxmail.com');
  fireEvent.change(screen.getByLabelText('客户端授权码'), { target: { value: 'recovered-qq-auth-code' } });
  fireEvent.click(screen.getByRole('button', { name: '验证并连接' }));
  await waitFor(() => expect(screen.queryByLabelText('客户端授权码')).toBeNull());
  const imapCall = fetchConns.mock.calls.find(([url]) => url === '/v1/mail/accounts/imap');
  expect(JSON.parse(String(imapCall?.[1].body))).toEqual({
    connectionId: 'qq-mail-test',
    provider: 'qqmail',
    email: 'test@foxmail.com',
    authCode: 'recovered-qq-auth-code',
  });
  expect(screen.getByRole('article', { name: 'QQ 小号只读连接' })).toHaveTextContent('正常');
});

it('reads an unread SZU Student Mail body in Beijing time with local-only read notice, links reply/source to Tencent Exmail, and isolates dedicated-password reauth/disconnect from Gmail and QQ Mail', async () => {
  let unreadSzu = true;
  const szuAccount = {
    provider: 'szu_exmail',
    connectionId: 'szu-mail-1',
    name: '深大学生邮箱 · 20240001@mails.szu.edu.cn',
    accountLabel: '20240001@mails.szu.edu.cn',
    unread: 1,
    status: 'ok',
    statusLabel: '正常',
    lastSuccessLabel: '5 分钟前',
  };
  const szuMailRecord = () => ({
    ...letter,
    id: 'szu-m-1',
    account: { connectionId: 'szu-mail-1', provider: 'szu_exmail', name: '深大学生邮箱 · 20240001@mails.szu.edu.cn' },
    fromName: '深大教务部',
    fromEmail: 'jwb@mails.szu.edu.cn',
    subject: '深大学生邮箱首次同步后阅读与转待办测试',
    receivedAt: '2026-11-21T22:09:00+08:00',
    timeLabel: '22:09',
    unread: unreadSzu,
    href: '/email/szu-m-1',
    bodyState: 'unopened',
    mailboxUrl: 'https://exmail.qq.com/login',
    taskId: 'tsk-szu-1',
    provenance: {
      connectionId: 'szu-mail-1',
      provider: 'szu_exmail',
      sourceName: '深大学生邮箱 · 20240001@mails.szu.edu.cn',
      demo: false,
      freshness: 'live',
      syncedAt: '2026-11-21T22:09:00+08:00',
      sourceUrl: null,
    },
  });

  const fetchMail = serve((path, init) => {
    if (path === '/v1/mail') return json({ items: [szuMailRecord()], accounts: [szuAccount] });
    if (path === '/v1/mail?account=szu-mail-1') return json({ items: [szuMailRecord()], accounts: [szuAccount] });
    if (path === '/v1/mail/szu-m-1') return json(szuMailRecord());
    if (path === '/v1/mail/szu-m-1/read' && init.method === 'POST') {
      unreadSzu = false;
      return json({ unread: false });
    }
    if (path === '/v1/mail/szu-m-1/body') {
      return json({ body: '深大学生邮箱只读 INBOX 正文（超5000字末尾关键词命中）', attachments: [{ name: '实验指导书.pdf', size: '3 KB' }] });
    }
    throw Error('Unexpected path: ' + path);
  });

  show('/email');
  const szuFilter = await screen.findByTitle('深大学生邮箱 · 20240001@mails.szu.edu.cn');
  expect(szuFilter).toHaveTextContent('深大学生邮箱');
  expect(fetchMail.mock.calls.map(([url]) => url)).toEqual(['/v1/mail']);

  fireEvent.click(screen.getByRole('button', { name: /深大学生邮箱首次同步后阅读与转待办测试/ }));
  expect(await screen.findByText('深大学生邮箱只读 INBOX 正文（超5000字末尾关键词命中）')).toBeInTheDocument();
  expect(fetchMail.mock.calls.some(([url, init]) => url === '/v1/mail/szu-m-1/read' && init?.method === 'POST')).toBe(true);
  expect(screen.getByText('2026-11-21 22:09')).toBeInTheDocument();
  const details = sourceDetails();
  expect(details.getByText('仅记录在工作台')).toBeInTheDocument();
  expect(details.getByText('正文已缓存')).toBeInTheDocument();
  expect(details.getByText('2026-11-21 22:09')).toBeInTheDocument();
  expect(screen.getByText(/实验指导书\.pdf/)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: /打开来源邮箱/ })).toHaveAttribute('href', 'https://exmail.qq.com/login');
  expect(screen.getByRole('button', { name: '打开已关联待办' })).toBeInTheDocument();

  cleanup();

  const expiredSzuMail = {
    ...connection,
    id: 'szu-mail-test',
    provider: 'szu_exmail',
    displayName: '深大学生邮箱 · 20240002@mails.szu.edu.cn',
    accountLabel: '20240002@mails.szu.edu.cn',
    status: 'needs_reauth',
    statusLabel: '授权待更新',
    replyScope: '在原邮箱回复',
  };
  const gmailPeer = {
    ...connection,
    id: 'gmail-peer',
    provider: 'gmail',
    displayName: 'Gmail · owner@gmail.com',
    accountLabel: 'owner@gmail.com',
    status: 'ok',
    statusLabel: '正常',
  };
  let statusSzu = 'needs_reauth';
  const fetchConns = serve((url, init) => {
    if (url === '/v1/mail/setup') return json({ ...setup, callbackUrl: 'http://localhost:5175/v1/mail/oauth/google/callback' });
    if (url === '/v1/connections') {
      return json({
        items: [
          statusSzu === 'ok'
            ? { ...expiredSzuMail, status: 'ok', statusLabel: '正常' }
            : statusSzu === 'disconnected'
              ? { ...expiredSzuMail, status: 'disconnected', statusLabel: '已断开', canRead: false }
              : expiredSzuMail,
          gmailPeer,
          connection,
        ],
      });
    }
    if (url === '/v1/mail/accounts/imap' && init.method === 'POST') {
      statusSzu = 'ok';
      return json({ connection: { ...expiredSzuMail, status: 'ok', statusLabel: '正常' } });
    }
    if (url === '/v1/mail/accounts/szu-mail-test/disconnect' && init.method === 'POST') {
      statusSzu = 'disconnected';
      return json({
        connection: { ...expiredSzuMail, status: 'disconnected', statusLabel: '已断开', canRead: false },
        remoteRevoked: false,
        manageUrl: 'https://exmail.qq.com/login',
      });
    }
    throw Error('Unexpected path: ' + url);
  });

  show('/connections');
  expect(await screen.findByRole('article', { name: 'Gmail · owner@gmail.com连接' })).toHaveTextContent('正常');
  expect(screen.getByRole('article', { name: '测试邮箱连接' })).toHaveTextContent('正常');

  const szuCard = screen.getByRole('article', { name: '深大学生邮箱 · 20240002@mails.szu.edu.cn连接' });
  fireEvent.click(szuCard.querySelector('#mail-auth-szu-mail-test')!);
  expect(await screen.findByLabelText('邮箱地址')).toHaveValue('20240002@mails.szu.edu.cn');
  expect(screen.getByText(/用深圳大学企业微信扫码登录腾讯企业邮/)).toBeInTheDocument();
  expect(screen.getByText(/邮件及搜索索引存于新加坡加密卷/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('客户端授权码'), { target: { value: 'recovered-szu-dedicated-pass' } });
  fireEvent.click(screen.getByRole('button', { name: '验证并连接' }));
  await waitFor(() => expect(screen.queryByLabelText('客户端授权码')).toBeNull());
  const imapCall = fetchConns.mock.calls.find(([url]) => url === '/v1/mail/accounts/imap');
  expect(JSON.parse(String(imapCall?.[1].body))).toEqual({
    connectionId: 'szu-mail-test',
    provider: 'szu_exmail',
    email: '20240002@mails.szu.edu.cn',
    authCode: 'recovered-szu-dedicated-pass',
  });

  // Disconnect the test SZU mailbox and confirm Tencent Exmail management link is presented while Gmail and QQ Mail stay '正常'.
  const updatedSzuCard = await screen.findByRole('article', { name: '深大学生邮箱 · 20240002@mails.szu.edu.cn连接' });
  const disconnectButtons = Array.from(updatedSzuCard.querySelectorAll('button')).filter(b => b.textContent === '断开连接');
  fireEvent.click(disconnectButtons[0]!);
  fireEvent.click(screen.getByRole('button', { name: '确认断开' }));
  expect(await screen.findByRole('link', { name: /前往邮箱管理授权/ })).toHaveAttribute('href', 'https://exmail.qq.com/login');
  expect(screen.getByRole('article', { name: 'Gmail · owner@gmail.com连接' })).toHaveTextContent('正常');
  expect(screen.getByRole('article', { name: '测试邮箱连接' })).toHaveTextContent('正常');
});
