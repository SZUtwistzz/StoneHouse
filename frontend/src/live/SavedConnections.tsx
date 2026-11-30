import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { paths } from '../../../contracts/api-types';
import { Badge, Button, Section, Skeleton, Surface } from '../components/ui';
import { toBeijingParts } from '../utils/dateTime';
import { ApiError, invalidate, read, useLocalSimulation, useOwnerId, useResource, write, type Get } from './api';
import { useWorkbenchAction } from './WorkbenchShared';

const base = '/v1/collections/saved-accounts';
type Source = Get<typeof base>['items'][number];
type Provider = Source['provider'];
type Targets = Get<'/v1/collections/saved-accounts/{provider}/targets'>;
type Target = Targets['items'][number];
type Grant = paths['/v1/collections/saved-accounts/{provider}/authorize']['post']['responses'][200]['content']['application/json'];
type Disconnect = paths['/v1/collections/saved-accounts/{provider}']['delete']['responses'][200]['content']['application/json'];
type Notice = { text: string; manageUrl?: string };
type Panel = 'authorize' | 'targets' | 'disconnect' | null;

const providerNames: Record<Provider, string> = { youtube: 'YouTube', x: 'X', zhihu: '知乎' };
const syncIssueText: Record<NonNullable<NonNullable<Source['account']>['lastError']>, string> = {
  auth: '需要重新授权',
  quota: '平台限制了读取次数',
  billing: '请核对平台账户的余额或计费设置',
  temporary: '平台暂时无法读取',
  target: '部分清单无法读取，请核对已选清单',
};
const sourceDescription: Record<Provider, string> = {
  youtube: '可选择自己的播放列表或「喜欢的视频」。',
  x: '可选择「我的书签」。读取 X 书签可能计费。',
  zhihu: '仅同步本人公开收藏夹。读取收藏夹可能计费。',
};
const cleanupNote = '只由该来源添加且未经手工保留的内容会被清理。手工保留的收藏会留下原链接、备注与分类。';
const authorizePages: Record<Provider, string[]> = {
  youtube: ['https://accounts.google.com/o/oauth2/v2/auth'],
  x: ['https://x.com/i/oauth2/authorize', 'https://twitter.com/i/oauth2/authorize'], zhihu: [],
};
const managePage: Record<Provider, string> = {
  youtube: 'https://myaccount.google.com/connections', x: 'https://x.com/settings/connected_apps', zhihu: 'https://developer.zhihu.com/profile',
};
function authorizeUrl(value: string, provider: Provider) {
  try {
    const url = new URL(value);
    if (authorizePages[provider].includes(url.origin + url.pathname) && !url.username && !url.password) return url.href;
  } catch { /* Invalid provider URL. */ }
  return undefined;
}

export function SavedConnections() {
  const owner = useOwnerId();
  return useLocalSimulation() ? null : <SavedAccounts key={owner} />;
}

function SavedAccounts() {
  const list = useResource<Get<typeof base>>(base);
  const [params, setParams] = useSearchParams();
  const [notice, setNotice] = useState<Notice | null>(null);
  const callback = params.get('saved');
  const provider = params.get('provider');
  useEffect(() => {
    if (!callback) return;
    if (provider && Object.hasOwn(providerNames, provider)) {
      const name = providerNames[provider as Provider];
      if (callback === 'connected') setNotice({ text: name + ' 授权完成，请核对账号和同步清单。' });
      if (callback === 'denied') setNotice({ text: name + ' 授权已取消。' });
      if (callback === 'billing' || callback === 'quota') setNotice({ text: name + ' 连接未完成。' + syncIssueText[callback] + '。' });
      if (callback === 'failed') setNotice({ text: name + ' 授权未完成，请重新连接。' });
    }
    const next = new URLSearchParams(params);
    next.delete('saved');
    next.delete('provider');
    setParams(next, { replace: true });
  }, [callback, provider, params, setParams]);

  return <Section title="收藏自动同步" id="saved-accounts">
    {list.apiError?.status === 404 ? <p>请在私有工作台的「连接管理」中管理收藏同步。</p> : <>
      {notice && <p role="status" className="msg-notice">{notice.text} {notice.manageUrl &&
        <a href={notice.manageUrl} target="_blank" rel="noreferrer">管理平台授权</a>}</p>}
      {list.error && <p className="records-meta">暂时无法读取收藏连接。 <Button onClick={list.reload}>重新读取收藏连接</Button></p>}
      {list.loading && <Skeleton lines={2} label="正在读取收藏连接…" />}
      <div className="records-stack">{list.data?.items?.filter(source => Object.hasOwn(providerNames, source.provider)).map(source => <SavedAccount
        key={JSON.stringify([source.provider, source.configured, source.account?.name, source.account?.revision, source.account?.status])}
        source={source} current={list.currentSnapshot} notify={setNotice} />)}</div>
    </>}
  </Section>;
}

function SavedAccount({ source, current, notify }: { source: Source; current: boolean; notify: (notice: Notice) => void }) {
  const { provider, configured, account } = source;
  const name = providerNames[provider];
  const path = base + '/' + provider;
  const paid = provider !== 'youtube';
  const [panel, setPanel] = useState<Panel>(null);
  const [consent, setConsent] = useState(false);
  const [choices, setChoices] = useState<Target[] | null>(null);
  const [discoveryLimit, setDiscoveryLimit] = useState<number>();
  const [selected, setSelected] = useState<string[]>([]);
  const { run, busy, error, clearError } = useWorkbenchAction();
  const editor = useRef(0);
  const disabled = busy || !current;
  function open(next: Panel) {
    editor.current++;
    clearError();
    setConsent(false);
    setChoices(null);
    setDiscoveryLimit(undefined);
    setPanel(next);
  }
  function changed(note: Notice) {
    open(null);
    notify(note);
    invalidate();
  }
  function onError(cause: unknown) {
    if (cause instanceof ApiError && cause.status === 412) {
      changed({ text: name + ' 账号或清单已有更新，请核对后重新操作。' });
    }
  }
  function choose() {
    if (!account) return;
    open('targets');
    const attempt = editor.current;
    void run('list targets', () => read<Targets>(path + '/targets'), result => {
      if (attempt !== editor.current) return;
      if (result.revision !== account.revision) {
        changed({ text: name + ' 账号或清单已有更新，请重新选择。' });
        return;
      }
      const options = new Map(result.items.map(t => [t.id, t]));
      for (const t of account.targets) if (!options.has(t.id)) options.set(t.id, t);
      setDiscoveryLimit(result.discoveryLimit);
      setChoices([...options.values()]);
      setSelected(account.targets.map(t => t.id));
    }, onError);
  }
  function editExisting() {
    if (!account) return;
    open('targets');
    setChoices(account.targets);
    setSelected(account.targets.map(t => t.id));
  }
  function save() {
    if (!account || !choices) return;
    void run(JSON.stringify(['save targets', account.revision, selected]), key =>
      write('PUT', path + '/targets', { targetIds: selected }, { key, version: account.revision, refresh: false }),
    () => changed({ text: name + ' 同步清单已更新。' }), onError);
  }
  function authorize() {
    if (!configured || (paid && !consent)) return;
    void run('authorize', key =>
      write<Grant>('POST', path + '/authorize', paid ? { acceptCharges: true } : {}, { key, refresh: false }),
    result => {
      if (provider === 'zhihu' && 'connected' in result && result.connected) { changed({ text: '知乎已连接，请选择要同步的公开收藏夹。' }); return; }
      const url = 'authorizationUrl' in result && authorizeUrl(result.authorizationUrl, provider);
      if (!url) throw new Error(name + ' 授权地址无效，请重新连接。');
      window.location.assign(url);
    }, onError);
  }
  function syncNow() {
    if (!account) return;
    void run('sync now', key =>
      write<{ ok: true; queued: true }>('POST', path + '/sync', undefined, { key, version: account.revision, refresh: false }),
    () => changed({ text: '已开始同步 ' + name + '，稍后可在收藏库查看最新标题与内容。' }), onError);
  }
  function disconnect() {
    if (!account) return;
    void run('disconnect', key => write<Disconnect>('DELETE', path, undefined,
      { key, version: account.revision, refresh: false }), result =>
      changed(result.remoteRevoked ? { text: name + ' 同步已停止，平台授权已撤销。' } :
        { text: name + ' 同步已停止，还需到平台管理页撤销授权。', manageUrl: result.manageUrl === managePage[provider] ? result.manageUrl : undefined }), onError);
  }

  const nextRetry = toBeijingParts(account?.nextRetryAt);
  const issue = account?.lastError ? syncIssueText[account.lastError] : undefined;
  const lastSync = toBeijingParts(account?.lastSuccessAt);
  const removed = account?.targets.some(t => !selected.includes(t.id));
  const hasChanges = removed || account?.targets.length !== selected.length;
  return <Surface as="section" aria-label={name} className="records-stack chat-setup">
    <div className="calends-head"><h3>{name}</h3>
      {account && account.status !== 'connected' && <Badge tone="warn">{issue ?? (account.status === 'needs_reauth' ? '需要重新授权' : '上次同步异常')}</Badge>}
    </div>
    {account && account.status !== 'connected' && nextRetry && <p className="records-meta">下次重试 <time dateTime={account.nextRetryAt}>{nextRetry.displayFull}</time></p>}
    <p className="records-meta">{sourceDescription[provider]}</p>
    {account && <><strong>{account.name}</strong>
      <p className="records-meta">{account.targets.length ? '同步清单 · ' + account.targets.map(t => t.name).join('、') : '尚未选择同步清单'}
        {lastSync && <> · 最近同步 <time dateTime={account.lastSuccessAt ?? undefined}>{lastSync.displayFull}</time></>}</p></>}
    {!configured && <p>此工作台尚未配置{name}收藏连接。</p>}
    {!panel && <div className="records-row">
      {account && (configured && account.status !== 'needs_reauth'
        ? <>
            <Button disabled={disabled} onClick={choose}>选择清单</Button>
            {account.targets.length > 0 && <Button disabled={disabled} onClick={syncNow}>立即同步</Button>}
          </>
        : account.targets.length > 0 && <Button disabled={disabled} onClick={editExisting}>管理已选清单</Button>)}
      {configured && <Button disabled={disabled} onClick={() => open('authorize')}>{account ? '重新授权' : '连接' + name}</Button>}
      {account && <Button variant="ghost" disabled={disabled} onClick={() => open('disconnect')}>断开连接</Button>}
    </div>}
    {panel === 'authorize' && <>
      <p>{provider === 'zhihu' ? '将使用私有工作台配置的知乎身份连接。' : '继续后会前往平台选择账号并授权读取。'}所选清单中的收藏会保存到私有工作台。</p>
      {account && <p>继续使用原账号会保留已选清单。换用其他账号后需要重新选择清单。{cleanupNote}</p>}
      {paid && <label className="chat-consent"><input type="checkbox" checked={consent} disabled={busy}
        onChange={e => setConsent(e.target.checked)} />我同意{name}可能对查询清单和自动同步计费</label>}
      <div className="records-row"><Button variant="primary" disabled={disabled || (paid && !consent)} onClick={authorize}>确认连接</Button>
        <Button disabled={busy} onClick={() => open(null)}>取消</Button></div>
    </>}
    {panel === 'targets' && <>
      {busy && !choices && <Skeleton label="正在读取清单…" lines={3} />}
      {choices && <fieldset className="records-stack"><legend>选择要自动同步的清单</legend>
        {provider === 'zhihu' && discoveryLimit && <p className="records-meta">系统从前 {discoveryLimit} 个收藏夹中查找公开收藏夹。之前选过的也会列出。</p>}
        {choices.length === 0 && <p>此账号暂无可选清单。</p>}
        {choices.map(t => <label className="chat-consent" key={t.id}><input type="checkbox" checked={selected.includes(t.id)}
          disabled={disabled} onChange={e => setSelected(e.target.checked ? [...selected, t.id] : selected.filter(id => id !== t.id))} />{t.name}</label>)}
      </fieldset>}
      {choices && removed && <p>{cleanupNote}</p>}
      <div className="records-row">{choices && <Button variant="primary" disabled={disabled || !hasChanges} onClick={save}>保存选择</Button>}
        {error && !choices && <Button disabled={disabled} onClick={choose}>重新读取清单</Button>}
        {error && !choices && !!account?.targets.length && <Button disabled={disabled} onClick={editExisting}>管理已选清单</Button>}
        <Button disabled={busy && choices !== null} onClick={() => open(null)}>取消</Button></div>
    </>}
    {panel === 'disconnect' && <><p>断开后将停止从{name}同步收藏。{cleanupNote}</p>
      <div className="records-row"><Button variant="danger" disabled={disabled} onClick={disconnect}>确认断开</Button>
        <Button disabled={busy} onClick={() => open(null)}>取消</Button></div></>}
    {error && panel && <p role="alert" className="records-error">{error}</p>}
  </Surface>;
}
