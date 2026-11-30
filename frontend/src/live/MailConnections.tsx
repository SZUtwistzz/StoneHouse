import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ExternalLink, Plus } from 'lucide-react';
import { Link } from 'react-router-dom';
import { ApiError, type Get, useLocalSimulation, useOwnerId, useResource, write } from './api';
import { useWorkbenchAction } from './WorkbenchShared';
import { Skeleton } from '../components/ui';

type Connection = Get<'/v1/connections/{id}'>;
type Setup = Get<'/v1/mail/setup'>;
const providers = { gmail: 'Gmail', qqmail: 'QQ 邮箱', netease: '网易 163 邮箱', szu_exmail: '深大学生邮箱' } as const;
type Provider = keyof typeof providers;
export const supportsMail = (c: Connection) => c.category === 'email' && !c.demo && Object.hasOwn(providers, c.provider);
export function mailProviderName(provider?: string) {
  return provider && Object.hasOwn(providers, provider) ? providers[provider as Provider] : undefined;
}
export function mailFilterLabel(provider: string | undefined, address: string | null | undefined, name: string, repeated: boolean) {
  return (repeated ? address : mailProviderName(provider)) || name;
}
const guides = {
  szu_exmail: 'https://www1.szu.edu.cn/nc/view.asp?id=632',
  qqmail: 'https://help.mail.qq.com/detail/106/985',
  netease: 'https://help.mail.126.com/faqDetail.do?code=d7a5dc8471cd0c0e8b4b8f4f8e49998b374173cfe9171305fa1ce630d7f67ac286624f309a1a7089',
};
const managementPages: Record<Provider, string> = {
  gmail: 'https://myaccount.google.com/connections', qqmail: 'https://mail.qq.com/', netease: 'https://mail.163.com/', szu_exmail: 'https://exmail.qq.com/login',
};

function httpsLink(value: string | null | undefined, host: string | undefined) {
  if (!value || !host) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.host === host && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}
export function officialMailUrl(provider: string, value: string | null | undefined) {
  const hosts: Record<string,string> = { gmail: 'mail.google.com', qqmail: 'mail.qq.com', netease: 'mail.163.com', szu_exmail: 'exmail.qq.com' };
  const host = hosts[provider];
  return httpsLink(value, host);
}
const callbacks: Record<string, string> = {
  connected: 'Gmail 已连接。可在连接列表查看最近同步时间。',
  denied: 'Google 授权已取消。可以重新开始授权。',
  account_mismatch: '所选 Google 账号与原连接不同。请用原邮箱重新授权。',
  expired: '本次 Google 授权已过期，请重新开始。',
  failed: 'Gmail 连接未完成。请检查本机配置后重新授权。',
};

export function MailCallbackNotice({ result, ready }: { result: string | null; ready: boolean }) {
  const owner = useOwnerId();
  const notice = useRef<HTMLParagraphElement>(null);
  const handled = useRef('');
  useEffect(() => {
    if (!result || !ready || handled.current === result || !Object.hasOwn(callbacks, result)) return;
    handled.current = result;
    let origin: string | null = null;
    try {
      const key = 'stonehouse.mail.oauth-origin.' + owner;
      origin = sessionStorage.getItem(key);
      sessionStorage.removeItem(key);
    } catch { /* A blocked storage area still leaves the result accessible. */ }
    // Restore a full-page redirect’s keyboard origin once its account row is available.
    const target = origin ? document.getElementById(origin) : null;
    (target || notice.current)?.focus();
  }, [owner, result, ready]);
  if (!result || !Object.hasOwn(callbacks, result)) return null;
  return <p className="msg-notice mail-feedback" role={result === 'connected' ? 'status' : 'alert'} ref={notice} tabIndex={-1}>
    {callbacks[result]} {result === 'connected' && <Link className="btn btn-sm" to="/email">查看邮箱</Link>}
  </p>;
}

export type MailEditor = { connection?: Connection; origin: HTMLButtonElement };

export function AddMailButton({ open, secondary }: { open: (editor: MailEditor) => void; secondary?: boolean }) {
  return <button id="mail-add" className={'btn' + (secondary ? '' : ' btn-primary')} type="button" onClick={e => open({ origin: e.currentTarget })}>
    <Plus size={16} />添加邮箱</button>;
}

export function MailConnectionForm({ editor, close }: { editor: MailEditor; close: (notice?: string) => void }) {
  const setup = useResource<Setup>('/v1/mail/setup');
  const owner = useOwnerId();
  const simulation = useLocalSimulation();
  const cloud = setup.data?.callbackUrl.startsWith('http://localhost:5175/') || setup.data?.callbackUrl.startsWith('https://stonehousedesk.cn/');
  const initial = editor.connection;
  const [provider, setProvider] = useState<Provider>(initial ? initial.provider as Provider : 'gmail');
  const [email, setEmail] = useState(initial?.accountLabel ?? '');
  const code = useRef<HTMLInputElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const action = useWorkbenchAction();
  const [feedback, setFeedback] = useState('');
  useEffect(() => { title.current?.focus(); }, []);
  function changeProvider(value: Provider) {
    setProvider(value); setEmail(''); setFeedback('');
    if (code.current) code.current.value = '';
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!setup.data?.enabled || setup.error || action.busy) return;
    setFeedback('');
    const target = initial ? { connectionId: initial.id } : {};
    if (provider === 'gmail') {
      if (!setup.data.googleConfigured) return;
      void action.run('google', async key => {
        const result = await write<{ authorizeUrl: string }>('POST', '/v1/mail/oauth/google/start', target, { key });
        const url = httpsLink(result.authorizeUrl, 'accounts.google.com');
        if (!url) throw Error('Invalid authorization URL');
        return url;
      }, url => {
        try { sessionStorage.setItem('stonehouse.mail.oauth-origin.' + owner, editor.origin.id); } catch { /* Optional focus restoration. */ }
        window.location.assign(url);
      }, () => setFeedback('无法开始 Google 授权。请检查本机配置与网络后重试。'));
      return;
    }
    const input = code.current;
    if (!input) return;
    const authCode = input.value.trim();
    if (!authCode) { input.focus(); return; }
    input.value = '';
    // Editing the address or credential starts a new validation.
    void action.run('imap', () => write<{ connection: Connection }>('POST', '/v1/mail/accounts/imap', {
      ...target, provider, email: email.trim(), authCode,
    }), data => close(data.connection.displayName + ' 已连接。可在邮箱查看同步结果。'), error => {
      const reason = error instanceof ApiError ? error.code : undefined;
      if (reason === 'MAIL_IMAP_AUTH') setFeedback('邮箱验证未通过。请检查 IMAP 服务是否已开启，再输入有效的客户端授权码。');
      else if (reason === 'MAIL_ACCOUNT_MISMATCH') setFeedback('请输入原先连接的邮箱地址与授权码。');
      else if (reason === 'MAIL_PROVIDER_UNAVAILABLE') setFeedback(provider === 'netease'
        ? '暂时无法连接网易 163 IMAP 服务，可能触发限流、客户端身份校验或异地安全拦截。请确认网易页面提示后稍候再试。'
        : '暂时无法连接服务商。请稍后重新输入授权码再试。');
      else setFeedback('邮箱验证未完成。请检查邮箱地址、IMAP 服务与授权码，然后重新输入授权码。');
      code.current?.focus();
    });
  }

  return <section className="card mail-setup" aria-labelledby="mail-setup-title">
    <h2 id="mail-setup-title" ref={title} tabIndex={-1}>{initial ? '重新授权邮箱' : '添加邮箱'}</h2>
    {setup.loading && <Skeleton label="正在读取邮箱配置…" lines={3} variant="text" />}
    {setup.error && <p role="alert">邮箱配置暂时无法读取。 <button className="btn" onClick={setup.reload}>重试读取配置</button></p>}
    {setup.data && !setup.data.enabled && <div><p>{simulation ? '当前是模拟工作台。' : ''}真实邮箱连接需要本机邮箱工作台。</p>
      <p>首次使用请在项目目录创建本机登录账号 <code>npm --prefix backend run mail:setup</code>。</p>
      <p>启动服务 <code>npm --prefix backend run mail:start</code>。{simulation && <a className="btn btn-sm" href="http://127.0.0.1:5174/connections">打开本机邮箱工作台</a>}</p></div>}
    {setup.data?.enabled && <form method="post" autoComplete="off" onSubmit={submit}>
      <label>邮箱服务<select className="input" disabled={!!initial || action.busy} value={provider} onChange={e => changeProvider(e.target.value as Provider)}>
        {Object.entries(providers).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <p className="wb-meta">同步最近 30 天收件箱的主题、发件人和摘要，打开邮件时读取正文。已读状态只保存在工作台。</p>
      {provider === 'gmail' ? <>
        {cloud && <p className="wb-meta">此工作台在新加坡读取 Gmail。邮件及搜索索引保存在服务器加密卷，系统盘备份保留 3 天。Google 授予整箱只读权限。Stone House 遵守 <a href="https://developers.google.com/workspace/workspace-api-user-data-developer-policy" target="_blank" rel="noreferrer">Google 用户数据政策及有限使用要求</a>。</p>}
        <p>在 Google 授权页选择{initial?.accountLabel || '要连接的账号'}，允许 Stone House 只读访问 Gmail。
          {' '}<a className="mail-guide" target="_blank" rel="noreferrer" href="https://developers.google.com/workspace/gmail/api/auth/scopes?hl=zh-cn">Google 权限说明 <ExternalLink size={13}/></a></p>
        {!setup.data.googleConfigured && <div className="card-subtle mail-config"><p>{setup.data.googleConfigIssue === 'unreadable'
          ? '本机保存的 Google 配置无法读取。请重新导入客户端 JSON。'
          : '在 Google Cloud 启用 Gmail API，创建「Web 应用」OAuth 客户端并下载 JSON。'}
            {' '}<a className="mail-guide" target="_blank" rel="noreferrer" href="https://developers.google.com/identity/protocols/oauth2/web-server?hl=zh-cn">Google 配置指南 <ExternalLink size={13}/></a></p>
          <p className="wb-meta">创建客户端时填写此回调地址</p><code>{setup.data.callbackUrl}</code>
          {cloud ? <p className="wb-meta">在 Mac 上使用项目的 deploy/import-google.sh 导入下载的 JSON。</p>
            : <><p className="wb-meta">在项目目录运行命令，按提示选择下载的 JSON 文件</p><code>npm --prefix backend run mail:google</code></>}
          <div><button type="button" className="btn btn-sm" onClick={setup.reload}>重新检查配置</button></div></div>}
      </> : <>
        {provider === 'netease' && <p>在网易 163 网页版「设置 → POP3/SMTP/IMAP」开启 IMAP/SMTP 服务并新增授权密码（不要填写邮箱登录密码）。{cloud && '邮件、搜索索引及授权码密文存于新加坡加密卷，系统盘备份保留 3 天；从新加坡访问可能触发网易异地登录验证或客户端安全拦截。'}</p>}
        {provider === 'szu_exmail' && <p>用深圳大学企业微信扫码登录腾讯企业邮，在「设置 → 邮箱绑定」生成客户端专用密码。{cloud && '邮件及搜索索引存于新加坡加密卷，备份保留 3 天。'}</p>}
        <p>在邮箱设置中开启 IMAP 并生成客户端授权码。授权码可能同时允许发信，Stone House 仅用它读取邮件。
          {' '}<a className="mail-guide" target="_blank" rel="noreferrer" href={guides[provider]}>{providers[provider]}官方指南 <ExternalLink size={13}/></a></p>
        <label>邮箱地址<input className="input" type="email" required maxLength={254}
          placeholder={{ qqmail: 'name@qq.com 或 name@foxmail.com', netease: 'name@163.com', szu_exmail: '学号@mails.szu.edu.cn' }[provider]} readOnly={!!initial} disabled={action.busy} autoCapitalize="none"
          spellCheck={false} autoComplete="off" value={email} onChange={e => setEmail(e.target.value)} /></label>
        <label>客户端授权码<input className="input" type="password" ref={code} required disabled={action.busy} maxLength={256} autoComplete="off"
          placeholder="输入邮箱生成的授权码" /></label>
      </>}
      {feedback && <p className="wb-error" role="alert">{feedback}</p>}
      <div className="wb-actions">{(provider !== 'gmail' || setup.data.googleConfigured) &&
        <button className="btn btn-primary" disabled={action.busy || !!setup.error}>
          {action.busy ? (provider === 'gmail' ? '正在前往 Google…' : '正在验证…') : provider === 'gmail' ? '前往 Google 授权' : '验证并连接'}
        </button>}
        <button type="button" className="btn" disabled={action.busy} onClick={() => close()}>取消</button>
      </div>
    </form>}
    {!setup.data?.enabled && <button className="btn" onClick={() => close()}>关闭</button>}
  </section>;
}

export function MailAccountActions({ connection, open }: { connection: Connection; open: (editor: MailEditor) => void }) {
  const c = connection;
  const action = useWorkbenchAction();
  const [confirm, setConfirm] = useState(false);
  const [notice, setNotice] = useState('');
  const [management, setManagement] = useState<string | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const active = c.status !== 'disconnected';
  const managementUrl = management || (active ? null : managementPages[c.provider as Provider]);
  function disconnect() {
    void action.run('disconnect', key => write<{ connection: Connection; remoteRevoked: boolean; manageUrl: string }>('POST',
      '/v1/mail/accounts/' + encodeURIComponent(c.id) + '/disconnect', undefined, { key }), result => {
      setConfirm(false);
      setNotice(result.remoteRevoked ? '已断开，Google 已撤销授权。' : '本机连接已断开。请在服务商处撤销剩余授权。');
      setManagement(result.remoteRevoked ? null : (c.provider === 'gmail' ? httpsLink(result.manageUrl, 'myaccount.google.com') : officialMailUrl(c.provider, result.manageUrl)));
    });
  }
  return <>
    {active && c.canRead && c.status !== 'needs_reauth' && <button className="btn btn-sm" disabled={action.busy || confirm} onClick={() => {
      setNotice(''); void action.run('sync', key => write('POST', '/v1/connections/' + encodeURIComponent(c.id) + '/sync', undefined, { key }), () => setNotice('同步已排队，请查看最近同步时间。'));
    }}>立即同步</button>}
    <button className="btn btn-sm" id={'mail-auth-' + c.id} disabled={action.busy || confirm} onClick={e => {
      setNotice(''); setManagement(null); open({ connection: c, origin: e.currentTarget });
    }}>{active ? '重新授权' : '重新连接'}</button>
    {active && !confirm && <button className="btn btn-sm" ref={trigger} onClick={() => { setConfirm(true); setNotice(''); }} disabled={action.busy}>断开连接</button>}
    {confirm && <div className="mail-confirm" role="group" aria-label="确认断开邮箱">
      <p>断开 {c.accountLabel || c.displayName} 后将停止同步与读取新正文。</p>
      <button className="btn btn-sm" disabled={action.busy} onClick={disconnect}>确认断开</button>{' '}
      <button className="btn btn-sm" disabled={action.busy} onClick={() => { setConfirm(false); requestAnimationFrame(() => trigger.current?.focus()); }}>取消</button>
    </div>}
    {action.busy && <span role="status">正在处理…</span>}
    {action.error && <span role="alert">操作未完成。请检查连接状态后重试。</span>}
    {notice && <span role="status">{notice}</span>}
    {managementUrl && <a className="btn btn-sm" href={managementUrl} target="_blank" rel="noreferrer">前往邮箱管理授权</a>}
  </>;
}
