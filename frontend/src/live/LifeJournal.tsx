import { AskHouseBot } from '../components/assistant';
import { useEffect, useRef, useState } from 'react';
import { BookOpen } from 'lucide-react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { ApiError, useOwnerId, useResource, write, type Get } from './api';
import { Badge, EmptyState } from '../components/ui';
import { ActionLink, ErrorText, Field, Heading, Result, useCreate, useSubmit } from './LifeUI';

const path = '/v1/life/journal';
type Entry = Get<'/v1/life/journal/{id}'>;
type Draft = Pick<Entry, 'title' | 'body' | 'version'>;

function StartJournal({ todayDraftId }: { todayDraftId: string | null }) {
  const navigate = useNavigate();
  const location = useLocation();
  const submit = useSubmit();
  const create = useCreate();
  if (todayDraftId) return <ActionLink primary to={'/journal/' + todayDraftId + '/edit'}>写今天的日记</ActionLink>;
  return <><button className="btn btn-primary" disabled={submit.busy} onClick={() => submit.run(async () => {
    const entry = await create<Entry>(path, {});
    navigate('/journal/' + entry.id + '/edit', { replace: location.pathname === '/journal/new' });
  })}>写今天的日记</button><ErrorText text={submit.error} /></>;
}

export function JournalPage() {
  const result = useResource<Get<typeof path>>(path);
  return <div className="records narrow"><Heading title="日记" icon={BookOpen} detail="按日期整理的个人记录">
    {result.data && <StartJournal todayDraftId={result.data.todayDraftId} />}
  </Heading><Result resource={result}>{list => <div className="records-stack records-journal-list">{list.items.length === 0 && <EmptyState title="还没有日记" description="写下今天发生的事，草稿会自动保存。" />}
    {list.items.map(e => <Link className="records-flat records-journal-item" key={e.id} to={'/journal/' + e.id + '/edit'}>
      <div className="records-row"><span className="records-meta">{e.dateLabel} · {e.weekdayLabel}</span>{e.status === 'draft' ? <Badge tone="accent">{e.statusLabel}</Badge> : <Badge>{e.statusLabel}</Badge>}</div>
      <h2>{e.title || '未命名日记'}</h2><div>{e.excerpt}</div><small className="records-meta">{e.updatedLabel}</small>
    </Link>)}</div>}</Result></div>;
}

function readDraft(storageKey: string): Draft | null {
  try {
    const d = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null');
    return d && typeof d.body === 'string' && typeof d.title === 'string' && Number.isInteger(d.version) ? d : null;
  } catch { return null; }
}

function conflictEntry(error: unknown): Entry | null {
  if (!(error instanceof ApiError) || error.status !== 412 || !error.details || typeof error.details !== 'object') return null;
  return 'current' in error.details ? error.details.current as Entry : null;
}

function Editor({ entry, storageKey }: { entry: Entry; storageKey: string }) {
  const navigate = useNavigate();
  const [cached] = useState(() => readDraft(storageKey));
  const resumed = cached && (cached.title !== entry.title || cached.body !== entry.body);
  const [draft, setDraft] = useState<Draft>(resumed ? cached : entry);
  const current = useRef(draft);
  const version = useRef(draft.version);
  const dirty = useRef(Boolean(resumed));
  const [conflict, setConflict] = useState<Entry | null>(resumed && cached.version !== entry.version ? entry : null);
  const [hint, setHint] = useState(resumed ? '待保存' : entry.savedLabel);
  const [error, setError] = useState('');
  const [finishing, setFinishing] = useState(false);
  const working = useRef<Promise<boolean> | null>(null);
  const mounted = useRef(false);
  const [revision, setRevision] = useState(0);
  const [composing, setComposing] = useState(false);

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  function persist(next: Draft) {
    try { sessionStorage.setItem(storageKey, JSON.stringify(next)); }
    catch { setError('浏览器无法保存临时草稿，请保持页面打开直至保存完成。'); }
  }
  function update(next: Draft) {
    current.current = next;
    dirty.current = true;
    persist(next);
    setDraft(next);
    setHint('待保存');
    setRevision(n => n + 1);
  }
  async function send(status: 'draft' | 'final') {
    const snapshot = current.current;
    setHint('正在保存…');
    setError('');
    try {
      const saved = await write<Entry>('PATCH', path + '/' + entry.id, { title: snapshot.title, body: snapshot.body, status }, { version: version.current });
      version.current = saved.version;
      const upToDate = current.current === snapshot;
      const next = { ...current.current, version: saved.version };
      current.current = next;
      dirty.current = !upToDate;
      if (upToDate) {
        // An editor may have reopened while this request was in flight.
        const pending = readDraft(storageKey);
        if (pending?.version === snapshot.version && pending.title === snapshot.title && pending.body === snapshot.body) sessionStorage.removeItem(storageKey);
      } else { persist(next); }
      if (mounted.current) {
        setDraft(next);
        setHint(upToDate ? saved.savedLabel : '待保存');
        if (!upToDate) setRevision(n => n + 1);
      }
      return true;
    } catch (e) {
      if (mounted.current) {
        const newer = conflictEntry(e);
        if (newer) setConflict(newer);
        setError(newer ? '另一端已有更新，请核对两个版本。' : e instanceof Error ? e.message : '日记保存失败');
        setHint('尚未保存到服务');
      }
      return false;
    }
  }
  function save(status: 'draft' | 'final') {
    if (working.current) return working.current;
    working.current = send(status).finally(() => { working.current = null; });
    return working.current;
  }
  // Incoming refreshes can update a clean editor. Dirty text keeps its original precondition.
  useEffect(() => {
    if (entry.version <= version.current || dirty.current || working.current) return;
    version.current = entry.version; current.current = entry; setDraft(entry); setHint(entry.savedLabel);
  }, [entry]);
  useEffect(() => {
    if (!dirty.current || conflict || finishing || error || composing) return;
    const timer = window.setTimeout(() => { void save('draft'); }, 400);
    return () => clearTimeout(timer);
  }, [revision, conflict, finishing, error, composing]);

  async function finish() {
    if (finishing || conflict || composing) return;
    setFinishing(true);
    const previous = working.current;
    if ((!previous || await previous) && mounted.current && await save('final') && mounted.current) navigate('/journal');
    if (mounted.current) setFinishing(false);
  }
  function choose(remote: Entry, keepLocal: boolean) {
    version.current = remote.version;
    setConflict(null); setError('');
    if (keepLocal) update({ ...current.current, version: remote.version });
    else {
      dirty.current = false; current.current = remote; setDraft(remote); setHint(remote.savedLabel);
      sessionStorage.removeItem(storageKey);
    }
  }
  return <div className="records narrow"><Heading title="日记编辑" icon={BookOpen} detail={entry.dateLabel + ' · ' + entry.weekdayLabel}>
    <AskHouseBot record={{ type: 'journal', id: entry.id }} />
    <ActionLink to="/journal">返回日记</ActionLink><span role="status" className="pill">{hint}</span>
    <button className="btn btn-primary" onClick={finish} disabled={finishing || !!conflict || composing}>完成</button>
  </Heading><ErrorText text={error} />
    {conflict && <section className="card-accent"><h2>另一端的日记</h2><strong>{conflict.title}</strong><p className="records-pre">{conflict.body}</p>
      <div className="records-actions"><button className="btn" onClick={() => choose(conflict, false)}>使用另一端版本</button><button className="btn" onClick={() => choose(conflict, true)}>保存我的版本</button></div></section>}
    {error && !conflict && <button className="btn" onClick={() => void save('draft')}>重试保存</button>}
    <div className="journal-paper" onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}>
      <Field title="日记标题"><input className="input journal-title" maxLength={200} disabled={finishing} value={draft.title} onChange={e => update({ ...current.current, title: e.target.value })} /></Field>
      <Field title="正文"><textarea className="textarea journal-body" maxLength={50000} disabled={finishing} placeholder="记录今天发生的事…" value={draft.body} onChange={e => update({ ...current.current, body: e.target.value })} /></Field>
    </div></div>;
}

function OpenTodayJournal() {
  const result = useResource<Get<typeof path>>(path);
  return <Result resource={result}>{list => list.todayDraftId
    ? <Navigate replace to={'/journal/' + list.todayDraftId + '/edit'} />
    : <div className="records narrow"><Heading title="日记编辑" icon={BookOpen} detail="今天还没有草稿"><ActionLink to="/journal">返回日记</ActionLink></Heading><StartJournal todayDraftId={null} /></div>
  }</Result>;
}

export function JournalEditPage() {
  const { entryId } = useParams();
  const owner = useOwnerId();
  const result = useResource<Entry>(entryId ? path + '/' + encodeURIComponent(entryId) : null);
  if (!entryId) return <OpenTodayJournal />;
  return <Result resource={result}>{entry => <Editor key={owner + ':' + entryId} entry={entry} storageKey={'stone.journal.' + owner + '.' + entryId} />}</Result>;
}
