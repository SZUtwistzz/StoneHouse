import { AskHouseBot } from '../components/assistant';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useParams } from 'react-router-dom';
import { ArrowLeft, ArrowUpRight, CheckSquare, Mail, Paperclip, Wifi } from 'lucide-react';
import { type Get, useLocalSimulation, useOwnerId, useResource, write } from './api';
import { mailFilterLabel, officialMailUrl } from './MailConnections';
import { Filter, fromSource, LoadNotice, PageTitle, useListLocation, useReturnTo, useWorkbenchAction } from './WorkbenchShared';
import { Badge, EmptyState, Skeleton, SourceLine } from '../components/ui';

type MailList = Get<'/v1/mail'>;
type MailAccounts = MailList['accounts'];
type MailDetail = Get<'/v1/mail/{id}'>;
type MailContent = Get<'/v1/mail/{id}/body'>;

const desktopWidth = () => window.innerWidth >= 900;
function watchWidth(notify: () => void) {
  window.addEventListener('resize', notify);
  return () => window.removeEventListener('resize', notify);
}


export function LiveMailList() {
  const list = useListLocation();
  const desktop = useSyncExternalStore(watchWidth, desktopWidth);
  const owner = useOwnerId();
  const simulation = useLocalSimulation();
  const [opened, setOpened] = useState('');
  const chooseFilter = (value: string) => { setOpened(''); list.filter(value); };
  const filter = list.params.get('filter') || 'all';
  const query = filter === 'all' ? '' : filter === 'unread' ? '?unread=true' : '?account=' + encodeURIComponent(filter);
  const mail = useResource<MailList>('/v1/mail' + query);
  const selectedId = list.params.get('selected');
  const items = mail.data?.items ?? [];
  // Keep the same filter controls mounted and focused while the next list loads.
  const [previous, setPrevious] = useState<{ owner: string; accounts: MailAccounts } | null>(null);
  useEffect(() => {
    if (mail.data) setPrevious({ owner, accounts: mail.data.accounts });
  }, [mail.data, owner]);
  const accounts: MailAccounts = mail.data?.accounts ?? (mail.loading && previous?.owner === owner ? previous.accounts : []);
  const selected = selectedId ? items.find(item => item.id === selectedId) : items[0];

  return <div className="wb-page">
    <div className="page-header wb-mail-header">
      <PageTitle icon={Mail} title="多账号邮箱" />
      <button type="button" className="btn" onClick={() => list.open('/connections')}><Wifi size={15} />连接管理</button>
    </div>
    <nav aria-label="筛选邮件" className="filter-bar wb-mail-filters">
      <Filter active={filter === 'all'} onClick={() => chooseFilter('all')}>全部账号</Filter>
      {accounts.map(account => {
        const repeated = accounts.some(other => other.connectionId !== account.connectionId && other.provider === account.provider);
        const label = simulation ? account.name : mailFilterLabel(account.provider, account.accountLabel, account.name, repeated);
        const status = account.status !== 'ok' ? ' · ' + account.statusLabel : '';
        const accessibleName = account.name + (account.unread > 0 ? '，' + account.unread + ' 封未读' : '') + status;
        return <Filter key={account.connectionId} active={filter === account.connectionId} onClick={() => chooseFilter(account.connectionId)}
          title={account.name} accessibleName={accessibleName}>
          {label}{account.unread > 0 && <span className="filter-chip-count">{account.unread}</span>}{status}
        </Filter>;
      })}
      <Filter active={filter === 'unread'} onClick={() => chooseFilter('unread')}>未读</Filter>
    </nav>
    {!simulation && accounts.filter(account => account.status !== 'ok' &&
      (filter === 'all' || filter === 'unread' || filter === account.connectionId)).map(account =>
      <p className="wb-issue" key={account.connectionId}><span className="wb-issue-dot" aria-hidden="true" />{account.name}暂未更新 · {account.lastSuccessLabel
        ? '上次 ' + account.lastSuccessLabel : '还没有成功更新过'}
        <button type="button" className="link-muted" onClick={() => list.open('/connections?focus=' + encodeURIComponent(account.connectionId))}>查看</button></p>)}
    <LoadNotice {...mail} loading={!mail.data && mail.loading} />
    {mail.data && items.length === 0 && <EmptyState title="这里是空的" description="当前筛选下没有邮件。" />}
    {items.length > 0 && <div className="two-col-divided">
      <div className="wb-stack">{items.map(item => <button key={item.id} className="wb-row" aria-pressed={desktop && item.id === selected?.id} onClick={() => {
        if (!desktop || filter === 'unread') list.open(item.href, item.id);
        else { setOpened(item.id); list.select(item.id); }
      }}>
        <span className="wb-copy"><strong>{item.subject}</strong>
          <span className="wb-meta">{item.account.name} · {item.fromName}{item.unread ? ' · 未读' : ''}</span>
          <span className="wb-meta">{item.preview}</span>
        </span><time className="wb-meta" dateTime={item.receivedAt}>{item.timeLabel}</time>
      </button>)}</div>
      {desktop && <div className="desktop-only">{selected
        ? <MailRecord key={JSON.stringify([owner, selected.id])} id={selected.id} preview={selected} explicit={opened === selected.id} open={href => list.open(href, selected.id)} thread={false} />
        : <p className="wb-meta">所选邮件不在当前列表中，请选择一封邮件。</p>}</div>}
    </div>}
  </div>;
}

export function LiveMailThread() {
  const { mailId } = useParams();
  const owner = useOwnerId();
  const list = useListLocation();
  const back = useReturnTo('/email');
  return <div className="wb-page wb-page--read">
    <button className="link-muted" onClick={back}><ArrowLeft size={15} />返回上页</button>
    {mailId && <MailRecord key={JSON.stringify([owner, mailId])} id={mailId} open={list.open} thread explicit />}
  </div>;
}

function MailRecord({ id, open, thread, explicit, preview }: {
  id: string; open: (href: string) => void; thread: boolean; explicit: boolean; preview?: MailList['items'][number];
}) {
  const [requested, setRequested] = useState(false);
  const reading = explicit || requested;
  const simulation = useLocalSimulation();
  // Detail may carry previously cached text. Passive real previews use only list metadata.
  const loadDetail = reading || simulation;
  const mail = useResource<MailDetail>(loadDetail ? '/v1/mail/' + encodeURIComponent(id) : null);
  const record = mail.data?.id === id ? mail.data : null;
  const shown = record || (!loadDetail ? preview : null);
  const action = useWorkbenchAction();
  const read = useWorkbenchAction();
  const attempted = useRef(false);
  const markRead = () => read.run('read', key => write('POST', '/v1/mail/' + encodeURIComponent(id) + '/read', undefined, { key }));
  useEffect(() => {
    if (reading && record?.unread && !mail.error && !attempted.current) {
      attempted.current = true;
      void markRead();
    }
  }, [reading, record?.unread, mail.error]);

  const body = useResource<MailContent>(
    reading && mail.currentSnapshot && record?.bodyState === 'unopened' && (!record.unread || read.error)
      ? '/v1/mail/' + encodeURIComponent(id) + '/body' : null,
    { freshOnly: true },
  );
  const cached = record && (!record.bodyState || record.bodyState === 'cached');
  const removed = record?.bodyState === 'removed' || body.apiError?.status === 410 || body.apiError?.status === 404;
  const content = mail.currentSnapshot && !removed ? (cached ? record : body.data) : null;
  const original = record && !record.provenance.demo && officialMailUrl(record.account.provider, record.provenance.sourceUrl);
  const mailbox = record && !record.provenance.demo && officialMailUrl(record.account.provider, record.mailboxUrl);

  const Title = thread ? 'h1' : 'h2';
  const convert = () => action.run('convert', key => fromSource('email', id, key), result => open(result.task.href));

  function bodyView() {
    if (record && !mail.currentSnapshot) return <p className="wb-meta" role="status">
      {mail.error ? '正文等待核对来源状态。' : '正在核对来源状态…'}</p>;
    if (removed) return <p className="card-subtle">这封邮件已从同步范围移除，正文已清除。可凭主题、发件人与时间在来源邮箱查找。</p>;
    if (content) return <div className="card-subtle wb-body">{content.body || '这封邮件没有可显示的文字正文。'}</div>;
    if (record && body.apiError?.code === 'MAIL_REAUTH_REQUIRED') return <div className="card-subtle" role="alert">邮箱授权需要更新。
      <button className="btn" onClick={() => open('/connections?focus=' + encodeURIComponent(record.account.connectionId))}>查看邮箱连接</button></div>;
    if (body.apiError?.code === 'MAIL_BODY_TOO_LARGE') return <p className="card-subtle" role="alert">这封邮件超过本机正文读取上限，请打开来源邮箱阅读。</p>;
    if (body.error) return <div className="card-subtle" role="alert">暂时无法读取正文。请检查网络与邮箱授权。
      <button className="btn" onClick={body.reload}>重试读取正文</button></div>;
    if (reading) return <Skeleton label="正在读取正文…" lines={4} variant="text" />;
    return <div className="card-subtle wb-stack"><p>{shown?.preview || '正文尚未读取。'}</p>
      <div><button className="btn" onClick={() => setRequested(true)}>读取正文</button></div></div>;
  }

  return <section className="wb-detail">
    <LoadNotice {...mail} loading={!record && mail.loading} />
    {shown && <>
      <div className="wb-mail-head"><Badge>{shown.account.name}</Badge>
        <Title className={thread ? 'ui-page-title wb-mail-title' : 'wb-mail-title'}>{shown.subject}</Title>
        <p className="wb-meta">{shown.fromName} &lt;{shown.fromEmail}&gt; · <time dateTime={shown.receivedAt}>{!simulation && shown.receivedAt
          ? shown.receivedAt.slice(0, 16).replace('T', ' ') : shown.timeLabel}</time></p>
      </div>
      <div className="wb-actions">
        {record?.taskId
          ? <button className="btn" onClick={() => open('/tasks/' + encodeURIComponent(record.taskId!) + '/edit')}>打开已关联待办</button>
          : <button className="btn" disabled={action.busy || Boolean(mail.error)} onClick={convert}><CheckSquare size={15} />转待办</button>}
        {record && <AskHouseBot record={{ type: 'email', id: record.id }} />}
        {!thread && <button className="btn btn-primary" onClick={() => open(shown.href)}>打开线程</button>}
        {record?.linkedAssignmentId && <button className="btn" onClick={() => open('/assignments/' + encodeURIComponent(record.linkedAssignmentId!))}>查看关联作业 <ArrowUpRight size={14} /></button>}
      </div>
      {action.error && <div className="wb-error" role="alert">{action.error}</div>}
      {read.error && <div role="alert" className="wb-error">{read.error} <button disabled={read.busy || Boolean(mail.error)} className="btn" onClick={markRead}>重试标记已读</button></div>}
      {bodyView()}
      {content && content.attachments.length > 0 && <div className="wb-actions">{content.attachments.map((file, index) =>
        <span key={index} className="pill"><Paperclip size={13} />{file.name}{file.size && '（' + file.size + '）'}</span>)}</div>}
      {(original || mailbox) && <div className="wb-actions"><a className="btn" href={original || mailbox || undefined} target="_blank" rel="noreferrer">
        {original ? '查看邮件原文' : '打开来源邮箱'} <ArrowUpRight size={14} /></a></div>}
      {record && <SourceLine source={record.provenance.sourceName} updatedAt={record.provenance.syncedAt}
        updatedLabel={record.provenance.syncedAt ? record.provenance.syncedAt.slice(0, 16).replace('T', ' ') : undefined}
        cached={record.provenance.freshness === 'cached' ? true : undefined}
        extra={<>
          {record.provenance.demo && <span className="ui-source-pop-row"><span>数据</span><strong>演示样例</strong></span>}
          {!record.provenance.demo && <span className="ui-source-pop-row"><span>已读状态</span><strong>仅记录在工作台</strong></span>}
          {content && !record.provenance.demo && <span className="ui-source-pop-row"><span>正文</span><strong>正文已缓存</strong></span>}
        </>} />}
    </>}
  </section>;
}
