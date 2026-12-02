import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { m, useIsPresent } from 'motion/react';
import {
  BookOpen, Bookmark, CheckSquare, CornerDownLeft, FolderKanban, GraduationCap, Mail, Maximize2, MessageCircle,
  NotebookPen, Receipt, Search, Sparkles, X, type LucideIcon,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { type Get, useResource } from './api';
import { paramsFor, searchTypes, type SearchState, type SearchType } from './CampusSearch';
import { useAssistant } from '../components/assistant';
import { modLabel } from '../components/shortcuts';
import { IconButton, InlineAlert, Kbd, Segmented, Skeleton } from '../components/ui';
import { MotionScope, PHONE_QUERY, PRESENCE, fade, palette, sheetBottom, useMediaQuery } from '../components/ui/motion';
import './SearchPalette.css';

type Result = Get<'/v1/search'>;
type Hit = Result['groups'][number]['items'][number];
type Option = { kind: 'hit'; hit: Hit } | { kind: 'ask' };

const TYPE_ICONS: Record<Exclude<SearchType, 'all'>, LucideIcon> = {
  assignment: BookOpen, course: GraduationCap, message: MessageCircle, email: Mail, task: CheckSquare,
  collection: Bookmark, journal: NotebookPen, portfolio: FolderKanban, transaction: Receipt,
};

/**
 * ⌘K: one borderless field on top, results you walk with ↑ ↓, ↵ to open, ⌘↵ to hand the words to the assistant.
 * The field is a combobox over a listbox, so screen readers hear the highlighted result. While the next answer is
 * on its way the previous results stay in place (dimmed), so the list never collapses and jumps back.
 */
export function SearchPalette({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const assistant = useAssistant();
  const present = useIsPresent();
  const phone = useMediaQuery(PHONE_QUERY);
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<SearchState>({ q: '', type: 'all', selected: '' });
  const [active, setActive] = useState(0);
  const query = state.q.trim();
  const result = useResource<Result>(query ? '/v1/search?q=' + encodeURIComponent(query) : null);
  const fresh = result.data?.query === query ? result.data : null;
  const last = useRef<Result | null>(null);
  if (fresh) last.current = fresh;
  const data = query ? fresh ?? last.current : null;
  const stale = !!data && !fresh;

  const groups = data?.groups.filter(group => state.type === 'all' || group.type === state.type) ?? [];
  const ask = assistant?.available && query ? () => { onClose(); assistant.ask(query); } : undefined;
  const options: Option[] = [...groups.flatMap(group => group.items.map(hit => ({ kind: 'hit' as const, hit }))), ...(ask ? [{ kind: 'ask' as const }] : [])];
  const current = Math.min(active, Math.max(0, options.length - 1));

  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => { setActive(0); }, [query, state.type]);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-index="${current}"]`)?.scrollIntoView?.({ block: 'nearest' });
  }, [current]);

  function open(href: string) {
    onClose();
    navigate(href, { state: { returnTo: '/search?' + paramsFor({ ...state, selected: href }) } });
  }
  function choose(option: Option | undefined) {
    if (!option) return;
    if (option.kind === 'ask') ask?.();
    else open(option.hit.href);
  }
  function onKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!options.length) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive((current + step + options.length) % options.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (event.metaKey || event.ctrlKey) ask?.();
      else if (fresh) choose(options[current]);
    }
  }
  function trapFocus(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Tab') return;
    const controls = event.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled])');
    if (!controls.length) return;
    const first = controls[0]!, last = controls[controls.length - 1]!;
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }

  const counts = (type: SearchType) => type === 'all' ? data?.total ?? 0 : data?.groups.find(g => g.type === type)?.items.length ?? 0;
  const filters = data ? (Object.keys(searchTypes) as SearchType[]).filter(type => type === 'all' || counts(type) > 0 || type === state.type) : [];
  const activeId = options.length ? `${listId}-${current}` : undefined;
  let index = -1;

  let status: ReactNode = null;
  if (!query) status = <p className="cmdk-hint">查找作业、课程、消息、邮件、待办、收藏和账单。</p>;
  else if (result.error && !data) status = <div className="cmdk-pad"><InlineAlert onRetry={result.reload}>{result.error}</InlineAlert></div>;
  else if (!data) status = <div className="cmdk-pad"><Skeleton label="正在搜索" lines={4} /></div>;
  else if (groups.length === 0) status = <div className="cmdk-empty" aria-live="polite">
    <p className="cmdk-empty-title">没有找到「{query}」</p>
    {state.type !== 'all' && <button type="button" className="btn btn-sm" onClick={() => { setState({ ...state, type: 'all' }); input.current?.focus(); }}>清除筛选</button>}
  </div>;

  const item = (i: number, className: string, onPick: () => void, children: ReactNode) =>
    <div key={i} id={`${listId}-${i}`} data-index={i} role="option" aria-selected={i === current}
      className={'cmdk-item' + className + (i === current ? ' is-active' : '')}
      onMouseMove={() => { if (i !== current) setActive(i); }} onClick={onPick}>{children}</div>;

  const listbox = <div id={listId} role="listbox" aria-label="搜索结果" className="cmdk-list">
    {groups.map(group => <div key={group.type} role="group" aria-label={group.label} className="cmdk-group">
      <div className="cmdk-group-label" aria-hidden="true">{group.label}</div>
      {group.items.map(hit => {
        index += 1;
        const Icon = TYPE_ICONS[hit.type];
        return item(index, '', () => open(hit.href), <>
          <Icon className="cmdk-item-icon" size={16} strokeWidth={1.7} aria-hidden="true" />
          <span className="cmdk-item-text"><span className="cmdk-item-title">{hit.title}</span>
            <span className="cmdk-item-sub">{hit.subtitle}</span></span>
          {hit.meta && <span className="cmdk-item-meta">{hit.meta}</span>}
          <CornerDownLeft className="cmdk-item-enter" size={14} aria-hidden="true" />
        </>);
      })}
    </div>)}
    {ask && <div role="group" aria-label="助手" className="cmdk-group cmdk-group--ask">
      {item(options.length - 1, ' cmdk-item--ask', () => ask(), <>
        <Sparkles className="cmdk-item-icon" size={16} strokeWidth={1.7} aria-hidden="true" />
        <span className="cmdk-item-text"><span className="cmdk-item-title">问助手：“{query}”</span></span>
        <Kbd>{modLabel('↵')}</Kbd>
      </>)}
    </div>}
  </div>;

  return <MotionScope><m.div className={'cmdk-backdrop' + (present ? '' : ' is-leaving')} variants={fade} {...PRESENCE}
    onPointerDown={event => { if (present && event.target === event.currentTarget) onClose(); }}>
    <m.div className="cmdk" role={present ? 'dialog' : undefined} aria-modal={present || undefined} aria-label="全局搜索"
      onKeyDown={trapFocus} variants={phone ? sheetBottom : palette} {...PRESENCE}>
      <div className="cmdk-field">
        <Search className="cmdk-field-icon" size={19} strokeWidth={1.8} aria-hidden="true" />
        <input ref={input} className="cmdk-input" type="search" role="combobox" aria-label="搜索 Stone House"
          aria-expanded={options.length > 0} aria-controls={listId} aria-activedescendant={activeId} aria-autocomplete="list"
          placeholder="搜索作业、课程、消息…" maxLength={200} value={state.q} enterKeyHint="search"
          onChange={event => setState({ ...state, q: event.target.value, selected: '' })} onKeyDown={onKey} />
        {state.q && <IconButton size="sm" icon={X} label="清空搜索" tooltip={false}
          onClick={() => { setState({ ...state, q: '' }); input.current?.focus(); }} />}
        <IconButton size="sm" icon={Maximize2} label="在整页打开" onClick={() => open('/search?' + paramsFor(state))} />
        <button type="button" className="cmdk-close" aria-label="关闭全局搜索" onClick={onClose}>
          {phone ? '取消' : <Kbd>Esc</Kbd>}
        </button>
      </div>
      {filters.length > 1 && <div className="cmdk-filters">
        <Segmented size="sm" label="结果类型" value={state.type} onChange={type => { setState({ ...state, type }); input.current?.focus(); }}
          options={filters.map(type => ({ value: type, label: searchTypes[type], count: counts(type) }))} />
      </div>}
      <div ref={list} className={'cmdk-body' + (stale ? ' is-stale' : '')}>{status}{listbox}</div>
      <div className="cmdk-foot" aria-hidden="true">
        <span><Kbd>↑</Kbd><Kbd>↓</Kbd>选择</span>
        <span><Kbd>↵</Kbd>打开</span>
        {assistant?.available && <span><Kbd>{modLabel('↵')}</Kbd>问助手</span>}
        <span className="cmdk-foot-end"><Kbd>Esc</Kbd>关闭</span>
      </div>
    </m.div>
  </m.div></MotionScope>;
}
