import { AskHouseBot } from '../components/assistant';
import { refForRoute } from './housebotContext';
import { ArrowUpRight, BookOpen, CheckSquare, Clock, Inbox, Mail, MessageCircle, Paperclip } from 'lucide-react';
import { type Get, useResource, write } from './api';
import { EmptyState } from '../components/ui';
import { Filter, fromSource, LoadNotice, PageTitle, useListLocation, useWorkbenchAction } from './WorkbenchShared';

type InboxData = Get<'/v1/inbox'>;
const tabs = [['pending', '待分拣'], ['snoozed', '稍后处理'], ['done', '已处理']] as const;

export function LiveInbox() {
  const list = useListLocation();
  const tab = tabs.find(([key]) => key === list.params.get('filter'))?.[0] ?? 'pending';
  const inbox = useResource<InboxData>('/v1/inbox?status=' + tab);
  const selectedId = list.params.get('selected');
  const items = inbox.data?.items ?? [];
  const selected = selectedId ? items.find(item => item.id === selectedId) : items[0];
  const action = useWorkbenchAction();

  return <div className="wb-page">
    <div className="page-header"><div className="page-header-left">
      <PageTitle icon={Inbox} title="收件箱" />
      <div className="filter-bar">{tabs.map(([key, label]) =>
        <Filter key={key} active={tab === key} onClick={() => { if (!action.busy) list.filter(key); }}>{label} {inbox.data?.counts[key] ?? ''}</Filter>)}</div>
    </div></div>
    <LoadNotice {...inbox} loading={!inbox.data && inbox.loading} />
    {action.error && <div className="wb-error" role="alert">{action.error}</div>}
    {inbox.data && items.length === 0 && <EmptyState title="这里是空的" description="当前分组没有通知。" />}
    {items.length > 0 && <div className="two-col-divided">
      <div className="wb-stack">{items.map(item => {
        const Icon = { message: MessageCircle, assignment: BookOpen, email: Mail }[item.source.type];
        return <button type="button" key={item.id} className="wb-row" aria-pressed={item.id === selected?.id} disabled={action.busy} onClick={() => list.select(item.id)}>
          <Icon size={18} className="wb-icon" /><span className="wb-copy"><strong>{item.title}</strong>
          <span className="wb-meta">{item.subtitle}{item.taskId ? ' · 已关联待办' : ''}</span></span>
          <time className="wb-meta" dateTime={item.receivedAt}>{item.timeLabel}</time>
        </button>;
      })}</div>
      {selected ? <InboxDetail item={selected} open={href => list.open(href, selected.id)} disabled={Boolean(inbox.error)} action={action} />
        : <p className="wb-meta">所选通知已离开当前分组，请选择一条通知。</p>}
    </div>}
  </div>;
}

function InboxDetail({ item, open, disabled, action }: { item: InboxData['items'][number]; open: (href: string) => void; disabled: boolean; action: ReturnType<typeof useWorkbenchAction> }) {
  const blocked = disabled || action.busy;
  const original = refForRoute(item.source.href);
  const update = (kind: 'snooze' | 'resume' | 'done') => {
    // Ending a snooze at this already-received instant puts it back in the pending group.
    const path = kind === 'resume' ? 'snooze' : kind;
    const body = kind === 'resume' ? { until: item.receivedAt } : kind === 'snooze' ? {} : undefined;
    return action.run(kind + ':' + item.id, key => write('POST', '/v1/inbox/' + encodeURIComponent(item.id) + '/' + path, body, { key }));
  };
  const convert = () => action.run('convert:' + item.id, key => fromSource('inbox', item.id, key), result => open(result.task.href));

  return <section className="wb-detail">
    <h2>{item.title}</h2>
    <p className="wb-meta">{item.subtitle} · <time dateTime={item.receivedAt}>{item.timeLabel}</time></p>
    <p className="wb-body">{item.bodyPreview}</p>
    {item.attachmentLabel && <button className="btn" onClick={() => open(item.source.href)}><Paperclip size={15} />{item.attachmentLabel}</button>}
    <div className="wb-actions">
      {original && <AskHouseBot record={original} />}
      <button className="btn" onClick={() => open(item.source.href)}>查看原文 <ArrowUpRight size={15} /></button>
      {item.taskId && item.status === 'done'
        ? <button className="btn" onClick={() => open('/tasks/' + encodeURIComponent(item.taskId!) + '/edit')}>打开已关联待办</button>
        : <button className="btn" disabled={blocked} onClick={convert}><CheckSquare size={15} />{item.taskId ? '转待办（已有同源待办）' : '转待办'}</button>}
      {item.status === 'pending' && <button className="btn" disabled={blocked} onClick={() => update('snooze')}><Clock size={15} />稍后处理（3 小时）</button>}
      {item.status === 'snoozed' && <button className="btn" disabled={blocked} onClick={() => update('resume')}>移回待分拣</button>}
      {item.status !== 'done' && <button className="btn" disabled={blocked} onClick={() => update('done')}>标记已处理</button>}
    </div>
    {item.status === 'snoozed' && item.snoozedUntil && <p className="wb-meta">{item.snoozedUntil.slice(0, 16).replace('T', ' ')} 回到待分拣</p>}
  </section>;
}
