import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ExternalLink, Search, Sparkles, X } from 'lucide-react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { type Get, useResource } from './api';
import { CampusHeader, CampusPending } from './CampusShared';
import { useAssistant } from '../components/assistant';
import { Kbd, Page } from '../components/ui';
import type { RecordRef } from './housebotContext';
import { SHORTCUT_PRIORITY, useShortcut, modLabel } from '../components/shortcuts';
import './CampusSearch.extracted.css';

type Result = Get<'/v1/search'>;
const types = { all: '全部', assignment: '作业', course: '课程', message: '消息', email: '邮件', task: '待办', collection: '收藏', journal: '日记', portfolio: '作品', transaction: '账单' };
type SearchState = { q: string; type: keyof typeof types; selected: string };
function paramsFor({ q, type, selected }: SearchState) {
  const params = new URLSearchParams();
  if (q) params.set('q',q);
  if (type !== 'all') params.set('type', type);
  if (selected) params.set('selected', selected);
  return params;
}

function SearchBody({ state, change, open, compact, ask }: {
  state: SearchState; change: (state: SearchState) => void; open: (href: string) => void; compact?: boolean;
  /** Hand the query to the assistant (only when the assistant is available). */
  ask?: (query: string, ref?: RecordRef) => void;
}) {
  const { q, type, selected } = state;
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  const query = q.trim();
  const result = useResource<Result>(query ? '/v1/search?q=' + encodeURIComponent(query) : null);
  const data = result.data?.query === query ? result.data : null;
  const groups = data?.groups.filter(group => type === 'all' || type === group.type) ?? [];
  const hits = groups.flatMap(group => group.items);
  const hit = hits.find(item => item.href === selected) ?? hits[0];
  const selectedRecord = selected && hit?.href === selected ? { type: hit.type, id: hit.id } : undefined;
  useShortcut({ key: 'j', mod: true, priority: SHORTCUT_PRIORITY.search }, () => ask?.(query, selectedRecord), !!ask);
  return <div className="campus-stack campus-view">
    <div className="campus-actions"><input className="input" type="search" aria-label="搜索 Stone House" ref={ref}
      placeholder="搜索作业、课程、消息…" maxLength={200} value={q}
      onChange={e => change({ ...state, q: e.target.value, selected: '' })}
      onKeyDown={e => {
        if (ask && query && e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) { e.preventDefault(); ask(query, selectedRecord); }
      }} /></div>
    {ask && query && <button type="button" className="search-ask" onClick={() => ask(query, selectedRecord)}>
      <Sparkles size={15} aria-hidden="true" /><span className="search-ask-label">问 HouseBot：“{query}”</span><Kbd>{modLabel('↵')}</Kbd>
    </button>}
    <div className="campus-choices">{(Object.keys(types) as (keyof typeof types)[]).map(key =>
      <button key={key} className={'filter-chip ' + (key === type ? 'active-soft' : '')} aria-pressed={key === type}
        onClick={() => change({ ...state, type: key, selected: '' })}>{types[key]}
        {data && <span className="tabular">{key === 'all' ? data.total : data.groups.find(g => g.type === key)?.items.length ?? 0}</span>}
      </button>)}</div>
    {!query ? <p className="campus-muted">输入关键词以查找来源记录。</p> :
    (!data || result.error) ? <CampusPending {...result} /> :
    hits.length === 0 ? <section className="card-subtle campus-panel" aria-live="polite"><h2>无匹配结果</h2><p>搜索内容「{q}」{type !== 'all' && ' · ' + types[type]}</p>
      <div className="campus-actions"><button className="btn" onClick={() => { ref.current?.focus(); ref.current?.select(); }}>返回搜索</button>
        <button className="btn btn-primary" onClick={() => { change({ ...state, type: 'all', selected: '' }); ref.current?.focus(); }}>清除筛选</button></div></section> :
    <div className={compact ? 'campus-stack' : 'campus-search-grid'}><div className="campus-stack">
      {groups.map(group => <section key={group.type} className="campus-panel"><h2>{group.label} <small className="campus-muted">{group.items.length}</small></h2>
        {group.items.map(item => <div key={item.href} className="campus-actions">
          <button className="campus-search-hit" aria-pressed={!compact && hit.href === item.href} onClick={() => {
            if (compact || window.matchMedia?.('(max-width: 899px)').matches) open(item.href);
            else change({ ...state, selected: item.href });
          }}><strong>{item.title}</strong><small>{item.subtitle}{item.meta && ' · ' + item.meta}</small></button>
        </div>)}</section>)}
    </div>{!compact && hit && <aside className="card desktop-only"><span className="pill pill-accent">{types[hit.type]}</span><h2>{hit.title}</h2>
      <p>{hit.subtitle}</p>{hit.meta && <p className="campus-muted">{hit.meta}</p>}<Link to={hit.href} className="btn btn-primary" state={{ campusOrigin: true, returnTo: '/search?' + paramsFor({ ...state, selected: hit.href }) }}><ExternalLink size={15} />打开结果</Link></aside>}</div>}
  </div>;
}

export function LiveSearchPage() {
  const [params, setParams] = useSearchParams();
  const assistant = useAssistant();
  const navigate = useNavigate();
  const type = params.get('type');
  const state: SearchState = {
    q: params.get('q') || '',
    type: type && Object.hasOwn(types,type) ? type as keyof typeof types : 'all',
    selected: params.get('selected') || '',
  };
  return <Page width="wide"><CampusHeader title="全局搜索" icon={Search} /><SearchBody state={state}
    change={s => setParams(paramsFor(s), { replace: true, preventScrollReset: true })}
    open={href => navigate(href, { state: { campusOrigin: true, returnTo: '/search?' + paramsFor({ ...state, selected: href }) } })}
    ask={assistant?.available ? (query, ref) => assistant.enter(ref, query) : undefined} /></Page>;
}

export function LiveSearchModal({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const assistant = useAssistant();
  const ask = assistant?.available ? (query: string, ref?: RecordRef) => { onClose(); assistant.enter(ref, query); } : undefined;
  const [state, setState] = useState<SearchState>({ q: '', type: 'all', selected: '' });
  function open(href: string) {
    onClose();
    navigate(href, { state: { returnTo: '/search?' + paramsFor({ ...state, selected: href }) } });
  }
  function trapFocus(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Tab') return;
    const controls = event.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), a[href]');
    if (!controls.length) return;
    const first = controls[0], last = controls[controls.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }
  return <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="全局搜索" onClick={onClose} onKeyDown={trapFocus}>
    <div className="modal-panel" onClick={e => e.stopPropagation()}><div className="campus-row campus-search-1">
      <strong>全局搜索</strong><div className="campus-actions"><button className="btn" onClick={() => open('/search?' + paramsFor(state))}>在整页打开</button>
        <button className="btn" aria-label="关闭全局搜索" onClick={onClose}><X size={16} /></button></div></div>
      <div className="campus-search-2"><SearchBody compact state={state} change={setState} open={open} ask={ask} /></div>
    </div>
  </div>;
}
