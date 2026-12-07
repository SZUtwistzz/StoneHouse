import { useState, type FormEvent } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ArrowUpRight, CheckSquare, ChevronRight, Plus, Trash2 } from 'lucide-react';
import { ApiError, type Get, useResource, write } from './api';
import { LoadNotice, PageTitle, type Task, useListLocation, useReturnTo, useWorkbenchAction } from './WorkbenchShared';
import { toBeijingParts } from '../utils/dateTime';
import { m } from 'motion/react';
import { Badge, CheckboxBox, DateTimePicker, InlineAlert, EmptyState, PRESENCE, Presence, Segmented, Select, rowShift, type PickerPreset } from '../components/ui';
import { addDays, nextWeekday } from '../utils/dateLabel';
import { useServerNow } from './clock';
import { AssistantTask, DelegateForm } from './AssistantTasks';
import { useSettlingRows, useTaskCompletion } from './taskCompletion';
import './WorkbenchTasks.extracted.css';

const groups = [['today', '今天'], ['upcoming', '即将到期'], ['someday', '未设截止'], ['completed', '已完成']] as const;
type Group = typeof groups[number][0];
/** The server's own grouping (GET /v1/tasks), applied to a done flag that is still being saved. */
const groupOf = (task: Task, completed: boolean): Group =>
  completed ? 'completed' : task.due.bucket === 'overdue' ? 'today' : task.due.bucket;

export function LiveTasks() {
  const list = useListLocation();
  const tab = groups.find(([key]) => key === list.params.get('filter'))?.[0] ?? 'today';
  const tasks = useResource<Get<'/v1/tasks'>>('/v1/tasks');
  const completion = useTaskCompletion(tasks.reload);
  const all = tasks.data ? groups.flatMap(([key]) => tasks.data![key] ?? []) : [];
  const inTab = all.filter(task => groupOf(task, completion.isCompleted(task)) === tab);
  const settling = useSettlingRows(inTab, all);
  const items = settling.rows;
  const selectedId = list.params.get('selected');
  const selected = selectedId ? items.find(item => item.id === selectedId) : items[0];
  const toggle = (task: Task) => {
    settling.hold(task.id);
    completion.toggle(task);
  };
  const blocked = Boolean(tasks.error);

  return <div className="wb-page">
    <div className="page-header"><div className="page-header-left">
      <PageTitle icon={CheckSquare} title="待办" />
      <Segmented label="待办分组" value={tab} onChange={key => list.filter(key)}
        options={groups.map(([value, label]) => ({ value, label }))} />
    </div><div className="wb-actions"><button className="btn" onClick={() => list.open('/tasks/new?assistant=1')}>交给助手</button>
      <button className="btn btn-primary" onClick={() => list.open('/tasks/new')}><Plus size={16} />新建待办</button></div></div>
    <LoadNotice {...tasks} loading={!tasks.data && tasks.loading} />
    {tasks.data && items.length === 0 && <EmptyState title="这里是空的" description="当前分组暂无待办。" />}
    {items.length > 0 && <div className="two-col-divided"><div className="wb-stack"><Presence initial={false}>{items.map(task => {
      const done = completion.isCompleted(task);
      return <m.div key={task.id} layout="position" variants={rowShift} {...PRESENCE}
        className={'wb-row' + (task.id === selected?.id ? ' wb-selected' : '')}>
        <CheckboxBox standalone size="md" className="wb-check" checked={done} ariaLabel={'切换完成状态：' + task.title}
          disabled={blocked} onChange={() => toggle(task)} />
        <button className="wb-copy" aria-pressed={task.id === selected?.id} onClick={() => list.select(task.id)}>
          <strong><span className={'ui-strike' + (done ? ' is-struck' : '')}>{task.title}</span></strong><span className="wb-meta">{task.due.label ?? '未设截止'}{task.source && ' · ' + task.source.label}</span>
          {task.remindedAt && !done && <Badge tone="info">已提醒</Badge>}
        </button>
        <button className="touch-target-btn" aria-label={'编辑待办：' + task.title} onClick={() => list.open(task.href, task.id)}><ChevronRight size={16} /></button>
      </m.div>;
    })}</Presence></div>{selected ? <section className="wb-detail">
        <h2>{selected.title}</h2><p className="wb-meta">{selected.due.fullLabel ?? '未设截止'} · {selected.reminderLabel}
          {selected.remindedAt && !completion.isCompleted(selected) && <> <Badge tone="info">已提醒</Badge></>}</p>
        {selected.source && <button className="btn" onClick={() => list.open(selected.source!.href, selected.id)}>{selected.source.label} <ArrowUpRight size={15} /></button>}
        {selected.notes && <div className="card-subtle wb-body">{selected.notes}</div>}
        <AssistantTask key={selected.id} task={selected} preview />
        <div className="wb-actions"><button className="btn btn-primary" onClick={() => list.open(selected.href, selected.id)}>编辑待办</button>
          <button className="btn" disabled={blocked} onClick={() => toggle(selected)}>{completion.isCompleted(selected) ? '撤销完成' : '标记已完成'}</button></div>
      </section> : <p className="wb-meta">所选待办不在当前分组，请选择一条待办。</p>}</div>}
  </div>;
}

export function LiveTaskEditor() {
  const { taskId } = useParams();
  const [search] = useSearchParams();
  const delegate = !taskId && search.get('assistant') === '1';
  const received = search.get('assistantDelivery') ?? undefined;
  const [visit, setVisit] = useState({ taskId, received });
  if (visit.taskId !== taskId || (received && visit.received !== received)) setVisit({ taskId, received });
  // Keep this visit's identity after clearing the receipt from the URL so a phone acknowledgement
  // cannot remount the editor or erase a draft the owner has already started.
  const receiptView = visit.taskId === taskId ? received ?? visit.received : received;
  const task = useResource<Task>(taskId ? '/v1/tasks/' + encodeURIComponent(taskId) : null, { viewKey: receiptView });
  const back = useReturnTo('/tasks');
  return <div className="wb-form">
    <button className="link-muted" onClick={back}><ArrowLeft size={15} />返回上页</button>
    {taskId && <LoadNotice {...task} loading={!task.data && task.loading} />}
    {delegate && <><div className="page-header"><h1 className="page-title">委托助手</h1></div><DelegateForm onCancel={back} /></>}
    {!delegate && (!taskId || task.data?.id === taskId) && <TaskForm key={taskId ?? 'new'} receiptView={receiptView} existing={taskId ? task.data : null} unavailable={Boolean(taskId && task.error)} />}
  </div>;
}

function formFields(task: Task | null) {
  const due = toBeijingParts(task?.due.at);
  return {
    title: task?.title ?? '', notes: task?.notes ?? '',
    due: due ? due.dateKey + 'T' + due.hhmm : '',
    reminder: task ? String(task.reminderOffsetMinutes ?? '') : '30',
  };
}

/** One-tap deadlines: tonight, tomorrow morning, this Friday night, next Monday morning. */
const DUE_PRESETS: PickerPreset[] = [
  { label: '今晚 23:59', value: ({ today }) => `${today}T23:59` },
  { label: '明天 09:00', value: ({ today }) => `${addDays(today, 1)}T09:00` },
  { label: '周五 23:59', value: ({ today }) => `${nextWeekday(today, 5, true)}T23:59` },
  { label: '下周一 09:00', value: ({ today }) => `${nextWeekday(today, 1)}T09:00` },
];

function TaskForm({ existing, unavailable, receiptView }: { existing: Task | null; unavailable: boolean; receiptView?: string }) {
  const navigate = useNavigate();
  const now = useServerNow();
  const back = useReturnTo('/tasks');
  const [base, setBase] = useState(existing);
  const [fields, setFields] = useState(() => formFields(existing));
  const [conflict, setConflict] = useState<Task | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [loadedVersion, setLoadedVersion] = useState(existing?.version);
  const action = useWorkbenchAction();
  const initial = formFields(base);
  const changed = (Object.keys(initial) as Array<keyof typeof initial>).some(field => fields[field] !== initial[field]);

  if (existing && existing.version > (loadedVersion ?? 0) && existing.version > (base?.version ?? 0)) {
    setLoadedVersion(existing.version);
    if (changed || confirmDelete) setConflict(existing);
    else {
      setBase(existing);
      setFields(formFields(existing));
      setConflict(null);
    }
  }

  const handleError = (cause: unknown) => {
    if (cause instanceof ApiError && cause.status === 412) {
      const current = (cause.details as { current?: Task } | undefined)?.current;
      if (current && current.id === base?.id) setConflict(current);
      setConfirmDelete(false);
    }
  };
  const acceptLatest = (keepEdits: boolean) => {
    if (!conflict) return;
    const latest = formFields(conflict);
    if (keepEdits) {
      for (const field of Object.keys(initial) as Array<keyof typeof initial>) {
        if (fields[field] !== initial[field]) latest[field] = fields[field];
      }
    }
    setFields(latest);
    setBase(conflict);
    setConflict(null);
    setConfirmDelete(false);
    action.clearError();
  };
  const path = base ? '/v1/tasks/' + encodeURIComponent(base.id) : '/v1/tasks';
  const version = base?.version;
  const blocked = unavailable || action.busy || Boolean(conflict);
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (blocked || !fields.title.trim()) return;
    const dueAt = fields.due === initial.due ? base?.due.at ?? null : fields.due ? fields.due + ':00+08:00' : null;
    const payload = { title: fields.title.trim(), notes: fields.notes, dueAt,
      reminderOffsetMinutes: fields.reminder === '' ? null : Number(fields.reminder) };
    void action.run(JSON.stringify([path, version, payload]), key => write<Task>(base ? 'PATCH' : 'POST', path, payload, { key, version }),
      task => {
        const filter = task.completed ? 'completed' : task.due.bucket === 'overdue' ? 'today' : task.due.bucket;
        navigate('/tasks?' + new URLSearchParams({ filter, selected: task.id }));
      }, handleError);
  };
  const remove = () => {
    if (blocked || !base || !confirmDelete) return;
    void action.run('delete:' + path + ':' + version, key => write('DELETE', path, undefined, { key, version }), () => navigate('/tasks'), handleError);
  };
  const reminders = new Map([['', '不提醒'], ['0', '到期时'], ['15', '提前 15 分钟'], ['30', '提前 30 分钟'], ['60', '提前 1 小时'], ['120', '提前 2 小时']]);
  if (base && !reminders.has(initial.reminder)) reminders.set(initial.reminder, base.reminderLabel);

  return <>
    <div className="page-header"><div className="wb-actions"><h1 className="page-title">{existing ? '编辑待办' : '新建待办'}</h1>
      {existing?.completed && <Badge tone="ok">已完成</Badge>}</div>
      {base && !confirmDelete && <button className="btn" disabled={blocked} onClick={() => setConfirmDelete(true)}><Trash2 size={14} />删除</button>}
    </div>
    {base && <AssistantTask key={base.id} task={base} receiptView={receiptView} />}
    {confirmDelete && <div className="card-subtle"><p>删除「{base?.title}」？</p><div className="wb-actions">
      <button className="btn" disabled={action.busy} onClick={() => setConfirmDelete(false)}>保留待办</button>
      <button className="btn" disabled={blocked} onClick={remove}>确认删除</button>
    </div></div>}
    {action.error && !conflict && <InlineAlert>{action.error}</InlineAlert>}
    {conflict && <InlineAlert tone="warn" title="这条待办已更新" action={<>
      <button className="btn btn-sm" onClick={() => acceptLatest(false)}>采用最新版本</button>
      {changed && <button className="btn btn-sm" onClick={() => acceptLatest(true)}>合并并保留我的修改</button>}</>}>
      <p>{conflict.title} · {conflict.due.fullLabel ?? '未设截止'} · {conflict.reminderLabel} · {conflict.completed ? '已完成' : '未完成'}</p>
      {conflict.notes && <p className="wb-body">{conflict.notes}</p>}</InlineAlert>}
    <form className="card" onSubmit={save}>
      <fieldset className="wb-tasks-1" disabled={action.busy || unavailable}>
        <div className="field"><label className="field-label" htmlFor="task-title">待办标题</label>
          <input className="input" id="task-title" required maxLength={200} value={fields.title} onChange={e => setFields({ ...fields, title: e.target.value })} /></div>
        <div className="field"><label className="field-label" htmlFor="task-due">截止时间</label>
          <DateTimePicker id="task-due" label="截止时间" value={fields.due} now={now} presets={DUE_PRESETS} clearable defaultTime="23:59" placeholder="未设截止"
            onChange={due => setFields(f => ({ ...f, due }))} /></div>
        <div className="field"><label className="field-label" htmlFor="task-reminder">提醒</label>
          <Select id="task-reminder" label="提醒" value={fields.reminder} onChange={reminder => setFields({ ...fields, reminder })}
            options={Array.from(reminders, ([value, label]) => ({ value, label }))} /></div>
        {base?.source && <div className="field"><span className="field-label">来源消息 / 原文</span>
          <button type="button" className="btn" onClick={() => navigate(base.source!.href)}>{base.source.label} <ArrowUpRight size={15} /></button></div>}
        <div className="field"><label className="field-label" htmlFor="task-notes">备注</label>
          <textarea className="textarea" id="task-notes" maxLength={5000} value={fields.notes} onChange={e => setFields({ ...fields, notes: e.target.value })} /></div>
        <div className="wb-actions wb-tasks-2">
          <button type="button" className="btn" onClick={back}>取消</button>
          <button type="submit" className="btn btn-primary" disabled={blocked || !fields.title.trim() || confirmDelete}>保存</button></div>
      </fieldset>
    </form>
  </>;
}
