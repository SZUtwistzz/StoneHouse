import { BackgroundPreviews } from './BusinessPreview';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { TriangleAlert } from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAssistant } from '../components/assistant';
import { Badge, Button, DateTimePicker, Disclosure, ListGroup, ListRow, Section, Select, InlineAlert } from '../components/ui';
import { beijingDateTimeLabel } from '../utils/dateTime';
import { ApiError, type Get, invalidate, useResource, write } from './api';
import { AssistantMarkdown } from './assistantMarkdown';
import { DeliverableBlocks } from './DeliverableBlocks';
import { AssistantNotificationOpened } from './assistantNotification';
import { useServerNow } from './clock';
import { LoadNotice, type Task, useWorkbenchAction } from './WorkbenchShared';
import './AssistantTasks.css';

type Assignment = NonNullable<Get<'/v1/assistant/tasks/{id}'>['assignment']>;
type Action = 'accept' | 'dismiss' | 'pause' | 'resume' | 'retry';
type Unit = 'day' | 'week' | 'month';

export const assignmentStateLabel = {
  queued: '待处理', running: '正在处理', waiting: '等待下次处理', done: '已交付', skipped: '已跳过',
  paused: '已暂停', suggested: '等你决定', dismissed: '已忽略',
} as const;
const actionLabel = { accept: '接受长期委托', dismiss: '忽略建议', pause: '暂停委托', resume: '恢复委托', retry: '重新处理' };
const unitLabel = { day: '天', week: '周', month: '月' };
const taskPath = (id: string) => '/tasks/' + encodeURIComponent(id) + '/edit';

export function DelegateForm({ existing, onCancel }: { existing?: Task; onCancel?: () => void }) {
  const { state } = useLocation();
  const navigate = useNavigate();
  const action = useWorkbenchAction();
  const now = useServerNow();
  const shell = useAssistant();
  const handedOver = state?.fromAssistant ? shell?.delegationDraft ?? '' : '';
  const clearHandoff = shell?.setDelegationDraft;
  useEffect(() => { if (handedOver) clearHandoff?.(''); }, [handedOver,clearHandoff]);
  const [title, setTitle] = useState(existing?.title ?? handedOver.trim().split('\n')[0]?.slice(0, 80) ?? '');
  const [instruction, setInstruction] = useState(handedOver.slice(0, 5000));
  const [unit, setUnit] = useState<Unit | ''>('');
  const [every, setEvery] = useState('1');
  const [firstAt, setFirstAt] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !instruction.trim()) return;
    const body = { title: title.trim(), instruction: instruction.trim(), taskId: existing?.id,
      cadence: unit ? { unit, every: Number(every) } : undefined,
      firstAt: firstAt ? Date.parse(firstAt + ':00+08:00') : undefined };
    void action.run(JSON.stringify(body), key => write<{taskId: string}>('POST', '/v1/assistant/tasks', body, { key }), result => {
      if (existing) onCancel?.();
      else navigate(taskPath(result.taskId), { replace: true, state: { returnTo: '/tasks' } });
    });
  };
  return <form className="card" onSubmit={submit} aria-label="委托助手">
    <fieldset className="wb-tasks-1" disabled={action.busy}>
      {!existing && <label className="field"><span className="field-label">待办标题</span>
        <input className="input" required maxLength={200} value={title} onChange={e => setTitle(e.target.value)} /></label>}
      <label className="field"><span className="field-label">希望助手做什么</span>
        <textarea className="textarea" required maxLength={5000} rows={3} value={instruction} onChange={e => setInstruction(e.target.value)} /></label>
      <label className="field"><span className="field-label">重复</span>
        <Select<Unit | ''> ariaLabel="重复" value={unit} onChange={setUnit}
          options={[{ value: '', label: '只做一次' }, { value: 'day', label: '按天' }, { value: 'week', label: '按周' }, { value: 'month', label: '按月' }]} /></label>
      {unit && <label className="field"><span className="field-label">间隔（{unitLabel[unit]}）</span>
        <input className="input" type="number" min="1" max="365" step="1" required value={every} onChange={e => setEvery(e.target.value)} /></label>}
      <div className="field"><span className="field-label">{unit ? '首次处理时间' : '开始时间'}</span>
        <DateTimePicker label={unit ? '首次处理时间' : '开始时间'} value={firstAt} onChange={setFirstAt} clearable now={now} placeholder="立即开始" /></div>
      <p className="wb-meta">{unit ? '每期成果会送到 HouseBot 对话里，各期都留在这里。' : '成果会写回这条待办。'}</p>
      {action.error && <InlineAlert>{action.error}</InlineAlert>}
      <div className="wb-actions"><Button type="submit" variant="primary" busy={action.busy}>开始委托</Button>
        {onCancel && <Button onClick={onCancel}>取消委托</Button>}</div>
    </fieldset>
  </form>;
}

function MaterialRun({ id }: { id: string }) {
  const resource = useResource<Get<'/v1/assistant/runs/{id}'>>('/v1/assistant/runs/' + encodeURIComponent(id));
  const [rerun, setRerun] = useState<typeof resource.data>(null);
  const action = useWorkbenchAction();
  const run = resource.data;
  if (!run) return <LoadNotice {...resource} />;
  return <div className="assistant-artifact">
    {run.artifact
      ? <a className="btn" href={run.artifact.downloadHref} download={run.artifact.name}>下载 {run.artifact.name}</a>
      : <p className="wb-meta">{run.name} · 生成失败{run.errorCode && ' · ' + run.errorCode}
        {run.diagnostic && <> · {run.diagnostic.type}{run.diagnostic.line !== null && ' · 第 ' + run.diagnostic.line + ' 行'} · {run.diagnostic.message}</>}</p>}
    <Disclosure summary="查看生成记录">
      <p className="wb-meta">{run.engine} · {beijingDateTimeLabel(run.createdAt)}</p>
      {!!run.inputs.length && <ListGroup label="输入文件">{run.inputs.map(file => <ListRow key={file.id} title={file.name} subtitle={'SHA-256 · ' + file.sha256}
        to={taskPath(file.taskId)} actions={<a className="btn btn-sm" href={file.downloadHref} download={file.name}>下载原件</a>} />)}</ListGroup>}
      <h4>脚本</h4><pre>{run.script}</pre><h4>参数</h4><pre>{JSON.stringify(run.params, null, 2)}</pre>
      {run.artifact && <p className="wb-meta">输出 SHA-256 · {run.artifact.sha256}</p>}
      <Button busy={action.busy} onClick={() => void action.run('rerun:' + id, key => write<Get<'/v1/assistant/runs/{id}'>>('POST',
        '/v1/assistant/runs/' + encodeURIComponent(id) + '/rerun', undefined, { key, refresh: false }), setRerun)}>用原始输入重新生成</Button>
      {rerun && <p role="status">{rerun.artifact
        ? <a href={rerun.artifact.downloadHref} download={rerun.artifact.name}>下载重新生成的 {rerun.artifact.name}</a>
        : '重新生成失败'}</p>}
      {action.error && <InlineAlert>{action.error}</InlineAlert>}
    </Disclosure>
  </div>;
}

/** A board preview, background tab, or older revision cannot receive a newer delivery. */
function useVisibleReceipt(path: string | null, revisionId?: string) {
  const target = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!path || !target.current) return;
    let active = true, sending = false;
    let inView = typeof IntersectionObserver === 'undefined';
    let timer: number | undefined;
    let delay = 1500;
    const mark = async () => {
      if (!active || sending || !inView || document.visibilityState === 'hidden') return;
      sending = true;
      try {
        const { recorded } = await write<{ recorded: boolean }>('POST', path,
          revisionId ? { revisionId } : undefined, { refresh: false });
        active = false;
        if (recorded) invalidate('assistant');
      } catch (error) {
        if (active && !(error instanceof ApiError && error.status >= 400 && error.status < 500)) {
          window.clearTimeout(timer);
          timer = window.setTimeout(mark, delay);
          delay = Math.min(60000, delay * 2);
        }
      } finally { sending = false; }
    };
    const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(([entry]) => {
      inView = !!entry?.isIntersecting;
      void mark();
    });
    observer?.observe(target.current);
    void mark();
    document.addEventListener('visibilitychange', mark);
    window.addEventListener('online', mark);
    return () => {
      active = false;
      observer?.disconnect();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', mark);
      window.removeEventListener('online', mark);
    };
  }, [path, revisionId]);
  return target;
}

function RevisionHistory({ revisions, base, received, checkedItemIds }: {
  revisions: Assignment['revisions']; base: string; received?: number; checkedItemIds?: string[];
}) {
  const [selected, setSelected] = useState('');
  const checked = useMemo(() => new Set(checkedItemIds), [checkedItemIds]);
  const latest = revisions.reduce((a, b) => a.number > b.number ? a : b);
  const revision = revisions.find(r => r.id === selected) ?? latest;
  const receipt = useVisibleReceipt(received !== undefined && revision.number > received ? base + '/received' : null, revision.id);
  return <div className="assistant-revisions">
    <header className="assistant-revisions-head">
      <div className="assistant-revisions-title"><h3>交付成果</h3>
        <p className="wb-meta">第 {revision.number} 版 · {beijingDateTimeLabel(revision.createdAt)}</p></div>
      {revisions.length > 1 && <Select ariaLabel="成果版本" value={revision.id === latest.id ? '' : revision.id} onChange={setSelected}
        options={[{ value: '', label: `最新 · 第 ${latest.number} 版` }, ...revisions.filter(r => r.id !== latest.id).map(r => ({ value: r.id, label: `第 ${r.number} 版` }))]} />}
    </header>
    <div ref={receipt} className="ai-markdown assistant-revision-body"><AssistantMarkdown text={revision.body} /></div>
    {revision.citations.length > 0 && <div className="ai-sources"><span className="ai-sources-label">来源</span>{revision.citations.map((citation, index) =>
      citation.href.startsWith('/') ? <Link className="ai-source-chip" key={index} to={citation.href}>{citation.label}</Link>
        : <a className="ai-source-chip" key={index} href={citation.href} target="_blank" rel="noreferrer noopener">{citation.label}</a>)}</div>}
    <DeliverableBlocks blocks={revision.blocks} checklist={{ base, revisionId: revision.id, checked }} />
    {revision.runIds.length > 0 && <div className="assistant-attachments"><h4>附件</h4>{revision.runIds.map(id => <MaterialRun key={id} id={id} />)}</div>}
  </div>;
}

function CandidateDraft({ draft, base, onDecision }: {draft: NonNullable<Assignment['candidate']>; base: string; onDecision?: () => void}) {
  const action = useWorkbenchAction();
  const labels = { pending_review:'等待复核', reviewing:'复核中', pending_repair:'已复核，待返修', repairing:'返修中',
    unreviewed:'未复核', needs_repair:'仍有待核对项', ready:'待确认保存', published:'已保存', cancelled:'已取消' };
  const hasDataBlocks = draft.blocks?.some(block => ['metrics', 'table', 'chart'].includes(block.type));
  const canConfirm = draft.status === 'ready' || (!hasDataBlocks && ['unreviewed', 'needs_repair'].includes(draft.status));
  const decide = (choice:'confirm'|'cancel') => void action.run(draft.id + ':' + draft.version + ':' + choice,
    key => write('POST',base+'/candidates/'+encodeURIComponent(draft.id),{action:choice,version:draft.version},{key}),onDecision);
  return <section className="ai-proposal assistant-draft" aria-label="候选草稿">
    <div className="ai-proposal-head"><h3>草稿</h3><Badge>{labels[draft.status]}</Badge></div>
    {draft.previousBody && <Disclosure summary="当前成果"><AssistantMarkdown text={draft.previousBody} /></Disclosure>}
    <div className="ai-markdown"><AssistantMarkdown text={draft.body} /></div>
    {draft.citations.length > 0 && <div className="ai-sources">{draft.citations.map((item,i) => item.href.startsWith('/')
      ? <Link key={i} to={item.href}>{item.label}</Link> : <a key={i} href={item.href} target="_blank" rel="noreferrer">{item.label}</a>)}</div>}
    <DeliverableBlocks blocks={draft.blocks} />
    {draft.runIds.map(id => <MaterialRun key={id} id={id} />)}
    {draft.issues.length > 0 && <div className="deliverable-callout deliverable-callout--warning assistant-issues">
      <TriangleAlert size={16} aria-hidden="true" />
      <div><h4>待核对项</h4><ul>{draft.issues.map((issue,i) => <li key={i}>{issue}</li>)}</ul></div></div>}
    <p className="wb-meta assistant-draft-state">待办状态　{draft.before} → {draft.after}</p>
    <div className="wb-actions">{canConfirm && <Button variant="primary" busy={action.busy} onClick={() => decide('confirm')}>{draft.issues.length ? '确认按此稿保存' : '确认保存'}</Button>}
      <Button disabled={action.busy} onClick={() => decide('cancel')}>取消保存</Button></div>
    {action.error && <InlineAlert>{action.error}</InlineAlert>}
  </section>;
}

function permittedActions(a: Assignment): Action[] {
  if (a.candidate) return [];
  if (a.needsAttention) return ['retry'];
  if ((a.state === 'done' || a.state === 'skipped') && (a.kind === 'once' || a.kind === 'period')) return ['retry'];
  if (a.state === 'suggested') return ['accept','dismiss'];
  if (a.state === 'paused') return ['resume'];
  if (a.state === 'waiting') return a.kind === 'standing' ? ['pause'] : ['retry','pause'];
  if (a.state === 'queued' || a.state === 'running') return ['pause'];
  return [];
}

function CopyFollowUp({ text }: { text:string }) {
  const [status,setStatus] = useState<'idle'|'copied'|'manual'>('idle');
  return <div className="wb-actions"><Button size="sm" onClick={async () => {
    try { await navigator.clipboard.writeText(text); setStatus('copied'); }
    catch { setStatus('manual'); }
  }}>{status==='copied' ? '已复制跟进稿' : '复制跟进稿'}</Button>
    {status==='manual' && <span role="status">请选择上方草稿正文复制。</span>}
  </div>;
}

function Clarification({ base, question, onAnswered }: { base: string; question: string; onAnswered?: () => void }) {
  const [answer, setAnswer] = useState('');
  const change = useWorkbenchAction();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!answer.trim()) return;
    void change.run(JSON.stringify([question, answer]), key => write('POST', base + '/clarification', { answer: answer.trim() }, { key }),
      () => { setAnswer(''); onAnswered?.(); });
  };
  return <form className="ai-proposal" onSubmit={submit}>
    <p>{question}</p>
    <label className="field"><span className="field-label">补充回答</span>
      <textarea className="textarea" maxLength={2000} required value={answer} disabled={change.busy} onChange={e => setAnswer(e.target.value)} /></label>
    <Button type="submit" variant="primary" busy={change.busy} disabled={!answer.trim()}>提交补充</Button>
    {change.error && <InlineAlert>{change.error}</InlineAlert>}
  </form>;
}

export function AssistantTask({ task, preview = false, receiptView, decisionOnly = false, onDecision }: { task: Task; preview?: boolean; receiptView?: string; decisionOnly?: boolean; onDecision?: () => void }) {
  const base = '/v1/assistant/tasks/' + encodeURIComponent(task.id);
  const resource = useResource<Get<'/v1/assistant/tasks/{id}'>>(base, { viewKey: receiptView });
  const [delegating, setDelegating] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const action = useWorkbenchAction();
  const a = resource.data?.assignment;
  const discovery = useVisibleReceipt(!preview && !decisionOnly && resource.currentSnapshot && a?.id === task.id &&
    a.origin === 'discovery' && a.discoveryOpened === false ? base + '/discovery-opened' : null);
  if (!resource.data) return resource.error ? <LoadNotice {...resource} /> : null;
  if (!a) return preview || decisionOnly ? null : <Section id="assistant-task" title="助手委托">
    <BackgroundPreviews taskId={task.id} />
    {delegating ? <DelegateForm existing={task} onCancel={() => setDelegating(false)} /> : <Button onClick={() => setDelegating(true)}>交给助手</Button>}
  </Section>;
  const question = a.state === 'waiting' ? a.question : null;
  const label = question ? '等你补充' : assignmentStateLabel[a.state];
  const choices = question || a.actions?.some(item => item.status === 'pending')
    ? permittedActions(a).filter(choice => choice !== 'retry') : permittedActions(a);
  const heading = a.kind === 'suggestion' ? '长期委托建议' : a.kind === 'standing' ? '长期委托' : a.kind === 'period' ? '本期委托' : '助手委托';
  if (preview) return <Link to={taskPath(task.id)} className="btn">{a.revisions.length ? '查看交付成果' : '查看' + heading} · {label}</Link>;
  const change = (choice: Action) => void action.run(a.id + ':' + choice, key => write('POST', base + '/action', { action: choice }, { key }), onDecision);
  const remove = () => void action.run(a.id + ':delete', key => write('DELETE', '/v1/assistant/assignments/' + encodeURIComponent(a.id), undefined, { key }),
    () => setConfirmingDelete(false));
  const effect = (id: string, choice: 'confirm' | 'cancel' | 'undo' | 'refresh') => void action.run(id + ':' + choice, key => write('POST',
    base + '/effects/' + encodeURIComponent(id), { action: choice }, { key }), onDecision);
  return <Section id={decisionOnly ? 'housebot-decision' : 'assistant-task'} className="assistant-task" title={a.title} action={<Badge tone={a.state === 'done' ? 'ok' : 'neutral'}>{label}</Badge>}>
    <BackgroundPreviews taskId={task.id} />
    {resource.error && <LoadNotice {...resource} />}
    {receiptView && resource.currentSnapshot && a.id === task.id && <AssistantNotificationOpened taskId={task.id} />}
    <div ref={discovery}><p className="wb-meta">{heading}</p><p className="wb-body">{a.instruction}</p></div>
    {a.parentId && <Link to={taskPath(a.parentId)}>查看长期委托</Link>}
    {a.periodAt !== null && <p className="wb-meta">本期 · {beijingDateTimeLabel(a.periodAt)}</p>}
    {a.cadence && <p className="wb-meta">每 {a.cadence.every} {unitLabel[a.cadence.unit]}{a.nextAt !== null && a.state !== 'paused' && ' · 下次 ' + beijingDateTimeLabel(a.nextAt)}</p>}
    {a.reason && a.reason !== question && <p>{a.reason}</p>}
    {question && <Clarification key={question} base={base} question={question} onAnswered={onDecision} />}
    {a.candidate && <CandidateDraft draft={a.candidate} base={base} onDecision={onDecision} />}
    {!decisionOnly && a.revisions.length > 0 && <RevisionHistory revisions={a.revisions} base={base} checkedItemIds={a.checkedItemIds} received={resource.currentSnapshot ? a.receivedRevisionNumber : undefined} />}
    {a.actions?.filter(item => !decisionOnly || item.status === 'pending' || (a.candidate && item.status === 'expired')).map(item => <div className="ai-proposal" key={item.id}><h4>{item.summary}</h4>
      {item.diff.length > 0 && <dl className="ai-diff">{item.diff.map((row,i) => <div key={i}><dt>{row.label}</dt>
        <dd>{row.before ?? '—'} → {row.after ?? '—'}</dd></div>)}</dl>}
      {item.copyableDraft && item.diff[0]?.after && <CopyFollowUp key={item.diff[0].after} text={item.diff[0].after} />}
      {(item.status === 'expired' || item.status === 'pending' && action.error) && <Button disabled={action.busy} onClick={() => effect(item.id,'refresh')}>重新预览</Button>}
      {item.status === 'pending' ? <div className="wb-actions"><Button busy={action.busy} variant={item.tier === 'L2' ? 'danger' : 'primary'}
        onClick={() => effect(item.id,'confirm')}>{item.tier === 'L2' ? '确认修改' : '确认执行'}</Button>
        <Button disabled={action.busy} onClick={() => effect(item.id,'cancel')}>取消操作</Button></div>
        : <div className="wb-actions"><Badge>{{ committed:'已执行', cancelled:'已取消', expired:'已过期', undone:'已撤销' }[item.status]}</Badge>
          {item.status === 'committed' && item.auditId && <Button disabled={action.busy} onClick={() => effect(item.id,'undo')}>撤销修改</Button>}</div>}
    </div>)}
    {!decisionOnly && a.children.length > 0 && <div><h3>各期记录</h3><ListGroup label="各期记录">{a.children.map(child =>
      <ListRow key={child.id} title={child.title} to={taskPath(child.id)} subtitle={child.periodAt !== null && beijingDateTimeLabel(child.periodAt)} meta={<Badge>{assignmentStateLabel[child.state]}</Badge>} />)}</ListGroup></div>}
    {(choices.length > 0 || !decisionOnly) && <div className="wb-actions">{choices.filter(choice => !decisionOnly || choice === 'accept' || choice === 'dismiss').map(choice =>
      <Button key={choice} disabled={action.busy} onClick={() => change(choice)}>{choice === 'accept' && a.kind === 'once' ? '让助手接手' : actionLabel[choice]}</Button>)}
      {!decisionOnly && !confirmingDelete && <Button variant="ghost" disabled={action.busy} onClick={() => setConfirmingDelete(true)}>删除委托</Button>}</div>}
    {!decisionOnly && confirmingDelete && <div className="ai-proposal" role="group" aria-label="删除委托">
      <p>{a.kind === 'standing' ? '将移除这项长期委托、各期委托及未确认的草稿。各条待办' : '将移除这项委托及未确认的草稿。这条待办'}和已写入待办、日程等处的成果不受影响。</p>
      <div className="wb-actions"><Button variant="danger" busy={action.busy} onClick={remove}>确认删除</Button>
        <Button disabled={action.busy} onClick={() => setConfirmingDelete(false)}>取消</Button></div>
    </div>}
    {action.error && <InlineAlert>{action.error}</InlineAlert>}
  </Section>;
}
