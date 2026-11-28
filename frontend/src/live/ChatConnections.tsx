import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ExternalLink, Plus } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { paths } from '../../../contracts/api-types';
import { toBeijingParts } from '../utils/dateTime';
import { ApiError, useOwnerId, write, type Get } from './api';
import { useWorkbenchAction } from './WorkbenchShared';

type Connection = Get<'/v1/connections/{id}'>;
type StartOauth = paths['/v1/chat/oauth/feishu/start']['post'];
type Disconnect = paths['/v1/chat/accounts/{id}/disconnect']['post']['responses'][200]['content']['application/json'];
export type ChatSetup = Get<'/v1/chat/setup'>;
type FeishuGrant = ChatSetup['accounts'][number];
export type ChatEditor = { connection?: Connection; origin: HTMLButtonElement };

const developerConsole = 'https://open.feishu.cn/app';
const adminGuide = 'https://www.feishu.cn/hc/zh-CN/articles/374230668270';
const authGuide = 'https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/get-user-access-token';
const historyGuide = 'https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message/list';
const sendGuide = 'https://open.feishu.cn/document/server-docs/im-v1/message/reply';
const callbackResults: Record<string, string> = {
  connected: '飞书账号已授权。可在连接列表查看实际权限和最近同步时间。',
  denied: '飞书授权已取消。可重新开始授权。',
  expired: '本次飞书授权已过期，请重新开始。',
  account_mismatch: '所选飞书账号或组织与原连接不同。请用原账号重新授权。',
  app_unavailable: '飞书应用尚未在当前组织安装或启用。请管理员在飞书管理后台确认应用已安装并启用，再回来授权。',
  app_availability: '当前飞书账号不在应用可用范围内。请管理员将此账号加入可用范围，再用同一账号授权。',
  scope_mismatch: '飞书授权范围与应用配置不一致。请管理员核对已批准的用户权限后重新授权。',
  verification_failed: '飞书未能校验本次授权。请从连接管理重新发起。如再次出现，请让工作台维护者检查授权接口。',
  failed: '飞书授权未完成。请核对应用配置、组织审批和账号权限后重试。',
};

function officialAuthorizeUrl(value: string) {
  const url = new URL(value);
  if (url.origin !== 'https://accounts.feishu.cn' || url.pathname !== '/open-apis/authen/v1/authorize' || url.username || url.password) {
    throw new Error('飞书授权地址无效');
  }
  return url.href;
}

export function officialFeishuConversation(value: string | null | undefined) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.origin === 'https://applink.feishu.cn' && url.pathname === '/client/chat/open' &&
      !url.username && !url.password && /^oc_[\w-]+$/.test(url.searchParams.get('openChatId') ?? '') ? url.href : null;
  } catch { return null; }
}

function Guide({ href, children }: { href: string; children: string }) {
  return <a className="mail-guide" href={href} target="_blank" rel="noreferrer">{children}<ExternalLink size={13} aria-hidden="true" /></a>;
}

export function AddFeishuButton({ open }: { open: (editor: ChatEditor) => void }) {
  return <button id="feishu-add" className="btn btn-primary" type="button" onClick={e => open({ origin: e.currentTarget })}>
    <Plus size={16} />添加飞书</button>;
}

export function ChatCallbackNotice({ result, ready }: { result: string | null; ready: boolean }) {
  const owner = useOwnerId();
  const notice = useRef<HTMLParagraphElement>(null);
  const handled = useRef('');
  useEffect(() => {
    if (!ready || !result || handled.current === result || !Object.hasOwn(callbackResults, result)) return;
    handled.current = result;
    let origin: string | null = null;
    try {
      const key = 'stonehouse.feishu.oauth-origin.' + owner;
      origin = sessionStorage.getItem(key);
      sessionStorage.removeItem(key);
    } catch { /* Optional focus restoration after the OAuth redirect. */ }
    ((origin ? document.getElementById(origin) : null) || notice.current)?.focus();
  }, [owner, result, ready]);
  if (!result || !Object.hasOwn(callbackResults, result)) return null;
  return <p className="msg-notice mail-feedback" role={result === 'connected' ? 'status' : 'alert'} ref={notice} tabIndex={-1}>
    {callbackResults[result]} {result === 'connected' && <Link className="btn btn-sm" to="/messages?filter=all">查看消息</Link>}
  </p>;
}

export function FeishuConnectionForm({ editor, setup, close }: {
  editor: ChatEditor;
  setup: { data: ChatSetup | null; loading: boolean; error: string | null; reload: () => void };
  close: () => void;
}) {
  const owner = useOwnerId();
  const [consent, setConsent] = useState(false);
  const [redirecting, setRedirecting] = useState(false);
  const [startErrorCode, setStartErrorCode] = useState<string | null>(null);
  const action = useWorkbenchAction();
  const title = useRef<HTMLHeadingElement>(null);
  const busy = action.busy || redirecting;
  const canAuthorize = !!(setup.data?.appConfigured && setup.data.storageReady && !setup.error);
  const sendConfigured = setup.data?.sendConfigured !== false;
  const initial = editor.connection;
  useEffect(() => { title.current?.focus(); }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !canAuthorize || !consent) return;
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const readOnly = submitter instanceof HTMLButtonElement && submitter.value === 'read-only';
    if (!readOnly && !sendConfigured) return;
    setStartErrorCode(null);
    void action.run(readOnly ? 'feishu-read' : 'feishu-full', async key => {
      const body: StartOauth['requestBody']['content']['application/json'] = {
        organizationAllowsSingapore: true, ...(initial && { connectionId: initial.id }), ...(readOnly && { readOnly: true }),
      };
      const result = await write<StartOauth['responses'][200]['content']['application/json']>('POST', '/v1/chat/oauth/feishu/start', body, { key });
      return officialAuthorizeUrl(result.authorizeUrl);
    }, url => {
      try { sessionStorage.setItem('stonehouse.feishu.oauth-origin.' + owner, editor.origin.id); } catch { /* Optional. */ }
      window.location.assign(url);
      setRedirecting(true);
    }, error => {
      setStartErrorCode(error instanceof ApiError ? (error.code ?? null) : null);
    });
  }

  const guidance = <>
    <p>在自建应用的「权限管理」申请单聊读取、群聊读取、消息搜索和本人发送。把你的账号加入可用范围，在「版本管理与发布」提交管理员审核。</p>
    {setup.data?.callbackUrl && <><p className="wb-meta">在「安全设置」的重定向 URL 中填入以下回调地址</p><code>{setup.data.callbackUrl}</code></>}
    <div className="chat-guides"><Guide href={developerConsole}>飞书开放平台</Guide><Guide href={adminGuide}>自建应用发版审核</Guide><Guide href={authGuide}>飞书用户授权</Guide></div>
    <p className="wb-meta">授权页提示 20027 时，请管理员核对飞书列出的用户权限及版本审批状态。本人发送对应 <code>im:message.send_as_user</code>。提示 20029 时，请核对上面的回调地址。</p>
  </>;

  return <section className="card mail-setup chat-setup" aria-labelledby="feishu-setup-title" onKeyDown={e => { if (e.key === 'Escape' && !busy) close(); }}>
    <h2 id="feishu-setup-title" ref={title} tabIndex={-1}>{initial ? '重新授权飞书' : '添加飞书'}</h2>
    <form noValidate onSubmit={submit}>
      {initial && <p>请选择原组织中的账号 {initial.accountLabel || initial.displayName}。</p>}
      <p>消息在新加坡加密保存，从飞书原始消息时间起最多保留 30 天。真实聊天的外部 AI 处理已关闭。</p>
      <p>飞书限流时，新消息可能延迟。撤销授权后，同步和本人回复会停止，已有缓存按原期限清理。</p>
      <p className="wb-meta">取得本人发送权限后，回复会发到原会话，飞书会为你的消息添加「应用代发」标识。</p>
      {canAuthorize ? <details className="card-subtle chat-config"><summary>查看应用与组织配置</summary><div className="mail-config">{guidance}</div></details> : <div className="card-subtle mail-config">
        {setup.loading && <p role="status">正在检查飞书配置…</p>}
        {setup.error && <p role="alert">暂时无法检查飞书配置。</p>}
        {setup.data && !setup.data.appConfigured && <p>飞书应用尚未配置。请由部署管理员在服务器配置应用 ID 和密钥。</p>}
        {setup.data && !setup.data.storageReady && <p>新加坡加密存储尚未就绪。请由部署管理员检查存储后再授权。</p>}
        {!setup.loading && guidance}
        {(setup.error || setup.data) && <div><button type="button" className="btn btn-sm" onClick={setup.reload}>重新检查配置</button></div>}
      </div>}
      {canAuthorize && <>
        <p id="feishu-read-only-help" className="wb-meta">仅授权读取会同步你获准读取的消息。本人发送权限获批后，请在连接管理中点「重新授权」，再选择「授权读取和本人发送」。</p>
        {!sendConfigured && <p className="wb-meta" role="status">当前服务器飞书应用配置仅启用了只读权限（未包含 <code>im:message</code> 与 <code>im:message.send_as_user</code>）。如需本人发送，请先更新服务器飞书配置后再重新授权。</p>}
        <label className="chat-consent"><input type="checkbox" checked={consent} disabled={busy} onChange={e => setConsent(e.target.checked)} />我已确认组织允许飞书消息在新加坡处理和存储</label>
      </>}
      {action.error && <p className="wb-error" role="alert">{startErrorCode === 'FEISHU_READ_SCOPE_UNAVAILABLE'
        ? '当前飞书应用缺少会话读取权限。请管理员核对单聊或群聊的读取权限，再重新授权。'
        : startErrorCode === 'FEISHU_SEND_SCOPE_UNCONFIGURED'
          ? '当前服务器飞书应用配置未启用本人发送权限。请先更新服务器飞书配置，再重新授权。'
          : '无法开始飞书授权。请核对应用配置和网络后重试。'}</p>}
      <div className="wb-actions">
        {canAuthorize && <>
          <button type="submit" className="btn btn-primary" disabled={!consent || !sendConfigured || busy}>授权读取和本人发送</button>
          <button type="submit" value="read-only" className="btn" aria-describedby="feishu-read-only-help" disabled={!consent || busy}>仅授权读取</button>
        </>}
        <button type="button" className="btn" disabled={busy} onClick={close}>取消</button>
        {busy && <span className="wb-meta" role="status">正在前往飞书…</span>}
      </div>
    </form>
  </section>;
}

export function FeishuReadScope({ grant, known }: { grant: FeishuGrant | undefined; known: boolean }) {
  if (!grant) return known ? '未授权读取' : '读取权限待核对';
  return <div className="chat-scope-lines">
    <span>私聊{grant.directRead ? '已授权' : '未授权'}</span>
    <span>群聊{grant.groupRead ? '已授权' : '未授权'}</span>
  </div>;
}

export function FeishuReplyScope({ connection, grant, known }: { connection: Connection; grant: FeishuGrant | undefined; known: boolean }) {
  if (connection.status === 'disconnected') return '未连接';
  if (!grant) return known ? '本人发送未授权' : '本人发送权限待核对';
  if (!grant.sendAsSelf) return '本人发送未授权';
  return connection.canSendAsSelf ? '本人发送已授权' : '本人发送已授权 · 工作台仅读';
}

export function FeishuAccountDetails({ connection, grant, setupError, reload }: {
  connection: Connection; grant: FeishuGrant | undefined; setupError: boolean; reload: () => void;
}) {
  const verified = toBeijingParts(connection.lastVerifiedAt);
  const defaultPlaceholderName = /^用户\d{4,}$/.test(connection.accountLabel ?? '');
  const replySummary = grant?.sendAsSelf
    ? connection.canSendAsSelf
      ? '可在原会话以本人身份回复'
      : '已获本人发送授权，当前工作台设为仅读'
    : '当前仅同步阅读；补齐发送权限后可在原会话回复';
  return <>
    {connection.status !== 'disconnected' && verified && <p>账号核验于 <time dateTime={connection.lastVerifiedAt!} title={connection.lastVerifiedAt!}>{verified.displayFull}</time></p>}
    {connection.status !== 'disconnected' && defaultPlaceholderName && <p>飞书个人资料尚未设置姓名，修改后重新授权即可同步显示。</p>}
    {connection.status !== 'disconnected' && <p>{replySummary}</p>}
    {setupError && <p role="alert">暂时无法核对授权范围。<button type="button" className="btn btn-sm" onClick={reload}>重新核对权限</button></p>}
    {!!grant?.missingScopes.length && <details className="chat-missing-scopes">
      <summary>缺少权限（{grant.missingScopes.length}）</summary>
      <ul>{grant.missingScopes.map(scope => <li key={scope}><code>{scope}</code></li>)}</ul>
      <p>请管理员调整权限或应用可用范围，再重新授权。</p>
      <div className="chat-guides"><Guide href={historyGuide}>会话读取权限</Guide><Guide href={sendGuide}>本人回复权限</Guide></div>
    </details>}
  </>;
}

export function FeishuAccountActions({ connection, grant, open, reload }: { connection: Connection; grant: FeishuGrant | undefined; open: (editor: ChatEditor) => void; reload: () => void }) {
  const c = connection;
  const action = useWorkbenchAction();
  const [confirm, setConfirm] = useState(false);
  const [notice, setNotice] = useState('');
  const trigger = useRef<HTMLButtonElement>(null);
  const reauth = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const path = '/v1/connections/' + encodeURIComponent(c.id);
  const connected = c.status !== 'disconnected';
  const active = connected && c.status !== 'needs_reauth';
  useEffect(() => { if (confirm) cancel.current?.focus(); }, [confirm]);

  function dismiss() {
    setConfirm(false);
    action.clearError();
    requestAnimationFrame(() => trigger.current?.focus());
  }
  function togglePermission() {
    setNotice('');
    void action.run(`permission-${c.version}`, key => write<Connection>('PUT', `${path}/permissions`, { canSendAsSelf: !c.canSendAsSelf }, { key, version: c.version }),
      saved => setNotice(saved.canSendAsSelf ? '已开启工作台本人回复' : '工作台已设为仅读'), error => {
        if (error instanceof ApiError && error.status === 412) {
          reload();
          setNotice('连接已在其他设备更新，请核对最新权限后再操作。');
        }
      });
  }
  function disconnect() {
    void action.run('disconnect', key => write<Disconnect>('POST', `/v1/chat/accounts/${encodeURIComponent(c.id)}/disconnect`, undefined, { key }), result => {
      setConfirm(false);
      setNotice(result.remoteRevoked ? '工作台与飞书已断开。' : '工作台已移除凭证。可在飞书撤销应用授权。');
      requestAnimationFrame(() => reauth.current?.focus());
    });
  }

  return <>
    {active && c.canRead && <button type="button" className="btn btn-sm" disabled={action.busy || confirm} onClick={() => {
      setNotice('');
      void action.run('sync', key => write('POST', `${path}/sync`, undefined, { key }), () => setNotice('同步请求已提交，请查看最近同步时间。'));
    }}>立即同步</button>}
    <button type="button" className="btn btn-sm" id={'feishu-auth-' + c.id} ref={reauth} disabled={action.busy || confirm} onClick={e => {
      setNotice(''); action.clearError(); open({ connection: c, origin: e.currentTarget });
    }}>{connected ? '重新授权' : '重新连接'}</button>
    {active && grant?.sendAsSelf && <button type="button" className="btn btn-sm" disabled={action.busy || confirm} onClick={togglePermission}>{c.canSendAsSelf ? '设为仅读' : '开放回复'}</button>}
    {connected && !confirm && <button type="button" className="btn btn-sm" ref={trigger} disabled={action.busy} onClick={() => {
      setNotice(''); action.clearError(); setConfirm(true);
    }}>断开连接</button>}
    {connected && confirm && <div className="mail-confirm" role="group" aria-label="确认断开飞书" onKeyDown={e => { if (e.key === 'Escape' && !action.busy) dismiss(); }}>
      <p>断开 {c.accountLabel || c.displayName} 后将停止收发。已有消息缓存仍可读取，保留期届满后清理。</p>
      <button type="button" className="btn btn-sm" disabled={action.busy} ref={cancel} onClick={dismiss}>取消</button>{' '}
      <button type="button" className="btn btn-sm" disabled={action.busy} onClick={disconnect}>确认断开</button>
    </div>}
    {action.busy && <span role="status">正在处理…</span>}
    {action.error && !notice && <span role="alert">{action.error}</span>}
    {notice && <span role="status">{notice}</span>}
  </>;
}
