import { AskHouseBot } from '../components/assistant';
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { FileText, Link2, Play, Plus, Sparkles, Tag } from 'lucide-react';
import { actionKey, useResource, write, type Get } from './api';
import {
  BackLink, collectionPath, ResourceStatus, SourceLink, TopicPicker, useCollectionOrigin,
  useMutation, useRequestKey, type Category, type Collection, type CollectionList,
} from './CollectionShared';
import type { paths } from '../../../contracts/api-types';
import { Chip, ChipGroup, EmptyState, Select, type SelectOption } from '../components/ui';
import './Collections.css';
import { CollectionOverview } from './CollectionOverview';

export { LiveCollectionDetailPage } from './CollectionReader';
export { LivePortfolioPage, LiveProjectDetailPage, LiveProjectNewPage } from './CollectionPortfolio';

type Summary = CollectionList['items'][number];
type Preview = paths['/v1/collections/preview']['post']['responses'][200]['content']['application/json'];
type AutoOrganizeResult = paths['/v1/collections/auto-organize']['post']['responses'][200]['content']['application/json'];
const categoriesPath = '/v1/collections/categories';

export const PENDING_SHARE_STORAGE_KEY = 'stonehouse:pending-collection-share';
const SHARE_PARAM_KEYS = ['share', 'url', 'text', 'title'] as const;
const INVALID_SHARE_MESSAGE = '分享内容未包含可收藏的 HTTP(S) 链接';

export interface PendingShare {
  url: string;
  title: string;
}

/**
 * Safely extract a collectable HTTP(S) URL from untrusted external share text.
 * Rejects non-HTTP(S) schemes (javascript:, data:, file:, etc.) and credentialed URLs.
 */
export function extractSharedHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const sample = raw.trim().slice(0, 4000);
  if (!sample) return null;
  const match = /(https?:\/\/[^\s<>"'\u3000-\u303f\uff00-\uffef\u4e00-\u9fff—…\]]+)/i.exec(sample);
  if (!match) return null;
  let candidate = match[1];
  // Share text can wrap an article URL that already contains balanced parentheses.
  let openParens = 0;
  for (const paren of candidate.matchAll(/[()]/g)) {
    if (paren[0] === ')' && openParens === 0) {
      candidate = candidate.slice(0, paren.index);
      break;
    }
    openParens += paren[0] === '(' ? 1 : -1;
  }
  candidate = candidate.replace(/[.,;!]+$/, '');
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname || parsed.username || parsed.password) return null;
    if (parsed.hostname !== 'localhost' && !parsed.hostname.includes('.')) return null;
    return parsed.toString().slice(0, 2000);
  } catch {
    return null;
  }
}

function hasShareParams(search: string): boolean {
  if (!search) return false;
  const params = new URLSearchParams(search);
  return SHARE_PARAM_KEYS.some(key => params.has(key));
}

function parseShareSearch(search: string): { url: string | null; title: string } {
  const params = new URLSearchParams(search);
  const candidates = [params.get('url'), params.get('share'), params.get('text'), params.get('title')];
  let url: string | null = null;
  for (const item of candidates) {
    const extracted = extractSharedHttpUrl(item);
    if (extracted) {
      url = extracted;
      break;
    }
  }
  const rawTitle = (params.get('title') ?? '').trim().slice(0, 300);
  const title = rawTitle && rawTitle !== url && !/^[a-z][a-z0-9+.-]*:/i.test(rawTitle) ? rawTitle : '';
  return { url, title };
}

function incomingShare({ pathname, search, hash }: Pick<Location, 'pathname' | 'search' | 'hash'>) {
  if (pathname !== '/collection/new') return null;
  const fragment = hash.slice(1);
  const fromFragment = hasShareParams(fragment);
  if (!fromFragment && !hasShareParams(search)) return null;
  const { url, title } = parseShareSearch(fromFragment ? fragment : search);
  const cleanParams = new URLSearchParams(search);
  for (const key of SHARE_PARAM_KEYS) cleanParams.delete(key);
  const cleanSearch = cleanParams.toString();
  const cleanPath = pathname + (cleanSearch ? `?${cleanSearch}` : '') + (fromFragment ? '' : hash);
  return { share: url ? { url, title } : null, cleanPath };
}

export function readPendingShare(): PendingShare | null {
  try {
    const raw = window.sessionStorage.getItem(PENDING_SHARE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingShare>;
    const url = extractSharedHttpUrl(typeof parsed?.url === 'string' ? parsed.url : null);
    if (!url) {
      window.sessionStorage.removeItem(PENDING_SHARE_STORAGE_KEY);
      return null;
    }
    const rawTitle = typeof parsed?.title === 'string' ? parsed.title.trim().slice(0, 300) : '';
    const title = rawTitle && !/^[a-z][a-z0-9+.-]*:/i.test(rawTitle) ? rawTitle : '';
    return { url, title };
  } catch {
    return null;
  }
}

export function writePendingShare(share: PendingShare): void {
  try {
    window.sessionStorage.setItem(PENDING_SHARE_STORAGE_KEY, JSON.stringify(share));
  } catch {
    // Ignore storage quota / private mode failures.
  }
}

export function clearPendingShare(): void {
  try {
    window.sessionStorage.removeItem(PENDING_SHARE_STORAGE_KEY);
  } catch {
    // Ignore storage failures.
  }
}

/**
 * Stash incoming share parameters from window.location into sessionStorage and immediately scrub
 * them via history.replaceState so private share parameters never linger during login or redirects.
 */
export function stashWindowShareParams(): PendingShare | null {
  if (typeof window === 'undefined') return null;
  const incoming = incomingShare(window.location);
  if (!incoming) return null;
  // Keep only the validation outcome on this history entry while the login screen is showing.
  const state = { ...window.history.state, invalidCollectionShare: !incoming.share };
  window.history.replaceState(state, '', incoming.cleanPath);
  if (incoming.share) writePendingShare(incoming.share);
  else clearPendingShare();
  return incoming.share;
}

if (typeof window !== 'undefined') {
  stashWindowShareParams();
}

export function LiveCollectionPage() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const root = useRef<HTMLDivElement>(null);
  const restored = useRef(false);
  const categories = params.getAll('topic');
  const format = params.get('format') || '';
  const platform = params.get('platform') || '';
  const query = new URLSearchParams();
  if (categories.length) query.set('categories', categories.join(','));
  if (format) query.set('format', format);
  if (platform) query.set('platform', platform);
  const list = useResource<CollectionList>('/v1/collections' + (query.size ? '?' + query : ''));
  const overviewItems = useResource<CollectionList>('/v1/collections');
  const organizeMutation = useMutation();
  const quickTopicMutation = useMutation();
  const [organizeNotice, setOrganizeNotice] = useState('');
  useLayoutEffect(() => {
    if (list.data && !restored.current) {
      restored.current = true;
      const main = root.current?.closest('main');
      if (main && typeof location.state?.scroll === 'number') main.scrollTop = location.state.scroll;
    }
  }, [list.data, location.state]);
  const selected = list.data?.items.find(i => i.id === params.get('selected')) || list.data?.items[0];
  const allItems = overviewItems.data?.items ?? list.data?.items ?? [];
  const needsOrganizeCount = allItems.filter(
    i => (i.categories.length === 0 || i.categories.every(c => c === '未分类')) || (!i.description && !i.aiDescription),
  ).length;
  const editableCategories = (list.data?.facets.categories ?? []).filter(c => !c.isSystem);
  const update = (field: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(field, value); else next.delete(field);
    if (field !== 'selected') next.delete('selected');
    setParams(next, { replace: true });
  };
  const state = (id?: string) => {
    const next = new URLSearchParams(params);
    if (id) next.set('selected', id);
    return { list: '/collection' + (next.size ? '?' + next : ''), scroll: root.current?.closest('main')?.scrollTop ?? 0 };
  };
  function open(item: Summary) {
    const source = state(item.id);
    navigate(source.list, { replace: true, state: { scroll: source.scroll }, preventScrollReset: true });
    navigate(item.href, { state: source });
  }
  function triggerOrganize() {
    setOrganizeNotice('');
    void organizeMutation.run(async () => {
      const res = await write<AutoOrganizeResult>('POST', '/v1/collections/auto-organize', undefined, { key: actionKey() });
      if (res.queued > 0) {
        const extra = res.skippedProtected > 0 ? `；另有 ${res.skippedProtected} 条仅存编号的 X 帖文可先在连接页立即同步。` : '。';
        setOrganizeNotice(`已开始后台整理 ${res.queued} 条收藏，完成后会自动更新${extra}`);
      } else if (res.skippedProtected > 0) {
        setOrganizeNotice(`当前 ${res.skippedProtected} 条 X 帖文仅有编号，请先前往连接页点击「立即同步」。`);
      } else {
        setOrganizeNotice('当前收藏都已整理完成。');
      }
    });
  }
  function toggleSelectedCategory(item: Summary, name: string) {
    const currentReal = item.categories.filter(c => c !== '未分类');
    const nextCategories = currentReal.includes(name)
      ? currentReal.filter(c => c !== name)
      : [...currentReal, name];
    void quickTopicMutation.run(async () => {
      await write<Collection>('PATCH', collectionPath(item.id), { categories: nextCategories }, {
        version: item.version,
        key: actionKey(),
      });
    });
  }
  return <div ref={root} className="collection-live collection-library">
    <header className="page-header">
      <h1 className="ui-page-title">收藏库</h1>
      <div className="page-header-actions">
        {needsOrganizeCount > 0 && (
          <button type="button" className="btn" disabled={organizeMutation.busy} onClick={triggerOrganize}>
            <Sparkles size={15} />{organizeMutation.busy ? '整理中…' : '整理未分类'}
          </button>
        )}
        <Link className="btn desktop-only" to="/collection/categories" state={state()}><Tag size={15} />管理分类</Link>
        <Link className="btn btn-primary" to="/collection/new" state={state()}><Plus size={15} />添加收藏</Link>
      </div>
    </header>
    {organizeNotice && <p role="status" className="collection-organize-notice">{organizeNotice}</p>}
    {organizeMutation.error && <p role="alert" className="collection-organize-notice">{organizeMutation.error}</p>}
    <CollectionOverview focusTopic={categories.length === 1 ? categories[0]! : null}
      onTopic={name => { const next = new URLSearchParams(params); next.delete('topic'); next.delete('selected'); if (name) next.append('topic', name); setParams(next, { replace: true }); }}
      onOpen={id => { const item = overviewItems.data?.items.find(i => i.id === id); if (item) open(item); }} />
    {list.error && list.data && <ResourceStatus {...list} />}
    {!list.data ? <ResourceStatus {...list} /> : <>
      <ChipGroup label="主题" className="collection-topics">
        <Chip selected={!categories.length}
          onClick={() => { const next = new URLSearchParams(params); next.delete('topic'); next.delete('selected'); setParams(next, { replace: true }); }}>全部</Chip>
        <TopicPicker categories={list.data.facets.categories} selected={categories} toggle={name => {
          const next = new URLSearchParams(params);
          if (categories.includes(name)) next.delete('topic', name); else next.append('topic', name);
          next.delete('selected'); setParams(next, { replace: true });
        }} />
      </ChipGroup>
      <details className="collection-filter-panel"><summary>形式与来源{format || platform ? " · 已筛选" : ""}</summary><div className="collection-actions collection-filters">
        <label>内容形式 <select className="select" value={format} onChange={e => update('format', e.target.value)}>
          <option value="">全部形式</option>{list.data.facets.formats.map(f => <option key={f.format} value={f.format}>{f.label}（{f.count}）</option>)}
        </select></label>
        <label>来源 <select className="select" value={platform} onChange={e => update('platform', e.target.value)}>
          <option value="">全部来源</option>{list.data.facets.sources.map(s => <option key={s.platform} value={s.platform}>{s.name}（{s.count}）</option>)}
        </select></label>
        <Link className="btn mobile-only" to="/collection/categories" state={state()}><Tag size={15} />管理分类</Link>
      </div></details>
      {!selected ? <EmptyState title="这里是空的" description="当前筛选下没有收藏。"
        action={params.size > 0 ? <button className="btn btn-sm" onClick={() => setParams({}, { replace: true })}>清除筛选</button> : undefined} /> :
      <div className="two-col-divided">
        <div className="collection-stack">{list.data.items.map(item => {
          const Icon = item.format === 'video' ? Play : item.extraction.status === 'ok' ? FileText : Link2;
          return <button key={item.id} className={'collection-row' + (item.id === selected.id ? ' selected' : '')}
            onClick={() => { if (window.innerWidth < 900) open(item); else update('selected', item.id); }}>
            <Icon size={18} className="collection-row-icon" aria-hidden="true" />
            <span className="collection-row-label"><strong>{item.title}</strong>
              <small>{[item.formatLabel, item.sourceName, item.author, item.durationLabel].filter(Boolean).join(' · ')}</small>
              {item.displayDescription && <span className="collection-row-desc">{item.displayDescription}</span>}
              <span className="collection-tags">{item.categories.map(name => <span className="pill" key={name}>{name}</span>)}</span>
            </span><small className="desktop-only collection-date">{item.savedLabel}</small>
          </button>;
        })}</div>
        <section className="desktop-only collection-preview"><h2>{selected.title}</h2>
          <p className="page-subtitle">{[selected.sourceName, selected.author, selected.savedLabel, selected.extraction.label].filter(Boolean).join(' · ')}</p>
          {selected.displayDescription && <p className="collection-preview-desc">{selected.displayDescription}</p>}
          {selected.summary && selected.summary !== selected.displayDescription && (
            <p className="collection-preview-excerpt">{selected.summary}</p>
          )}
          {selected.personalNote && <p className="card-subtle">个人备注 · {selected.personalNote}</p>}
          {editableCategories.length > 0 && (
            <div className="collection-preview-topics" role="group" aria-label="快捷分类">
              <span className="collection-preview-topics-label">主题分类</span>
              <div className="ui-chips"><TopicPicker
                categories={editableCategories}
                selected={selected.categories.filter(c => c !== '未分类')}
                labelFor={name => '调整主题 ' + name}
                toggle={name => { if (!quickTopicMutation.busy) toggleSelectedCategory(selected, name); }}
              /></div>
              {quickTopicMutation.error && <p role="alert" className="collection-preview-error">{quickTopicMutation.error}</p>}
            </div>
          )}
          <div className="collection-actions"><button className="btn btn-primary" onClick={() => open(selected)}>
            {selected.format === 'video' ? '打开视频详情' : selected.extraction.status === 'ok' ? '打开阅读器' : '查看链接详情'}
          </button><AskHouseBot record={{ type: 'collection', id: selected.id }} /><Link className="btn" to={'/collection/' + selected.id + '/edit'} state={state(selected.id)}>编辑收藏</Link>
            <SourceLink url={selected.url}>查看原文</SourceLink></div>
        </section>
      </div>}
    </>}
  </div>;
}

export function LiveCapturePage() {
  const { itemId } = useParams();
  const item = useResource<Collection>(itemId ? collectionPath(itemId) : null);
  const topics = useResource<Get<'/v1/collections/categories'>>(categoriesPath);
  const origin = useCollectionOrigin();
  const location = useLocation();
  const navigate = useNavigate();
  const [pendingShare, setPendingShare] = useState<PendingShare | null>(() => {
    if (itemId) return null;
    const incoming = incomingShare(location) ?? incomingShare(window.location);
    return incoming ? incoming.share : readPendingShare();
  });
  const [shareError, setShareError] = useState<string>(() => {
    if (itemId) return '';
    const incoming = incomingShare(location) ?? incomingShare(window.location);
    const invalid = incoming ? !incoming.share : window.history.state?.invalidCollectionShare;
    return invalid ? INVALID_SHARE_MESSAGE : '';
  });

  useLayoutEffect(() => {
    if (itemId) return;
    const routed = incomingShare(location);
    const incoming = routed ?? incomingShare(window.location);
    if (window.history.state?.invalidCollectionShare) {
      const state = { ...window.history.state };
      delete state.invalidCollectionShare;
      window.history.replaceState(state, '');
    }
    if (!incoming) return;
    window.history.replaceState(window.history.state, '', incoming.cleanPath);
    if (routed) navigate(incoming.cleanPath, { replace: true, state: location.state });
    if (incoming.share) {
      writePendingShare(incoming.share);
      setPendingShare(incoming.share);
      setShareError('');
    } else {
      clearPendingShare();
      setPendingShare(null);
      setShareError(INVALID_SHARE_MESSAGE);
    }
  }, [itemId, location, navigate]);

  const discardPendingShare = () => {
    clearPendingShare();
    setPendingShare(null);
    setShareError('');
  };

  return <div className="collection-live collection-form">
    <span onClick={discardPendingShare}><BackLink to={origin} state={location.state}>返回收藏库</BackLink></span>
    <h1 className="page-title">{itemId ? '编辑收藏' : '添加收藏'}</h1>
    {(item.data && item.error || topics.data && topics.error) && <p role="alert">{item.error || topics.error} · 显示上次读取的内容</p>}
    {itemId && (!item.data || item.data.id !== itemId) ? <ResourceStatus {...item} /> :
      !topics.data ? <ResourceStatus {...topics} /> :
      <CaptureForm
        key={itemId || 'new'}
        item={itemId ? item.data : null}
        topics={topics.data.items}
        initialShare={itemId ? null : pendingShare}
        shareError={itemId ? '' : shareError}
        onClearShareError={() => setShareError('')}
        onDiscardPendingShare={discardPendingShare}
      />}
  </div>;
}

const FORMAT_OPTIONS: Array<SelectOption<Collection['format']>> = [
  { value: 'article', label: '文章' }, { value: 'blog', label: '博客' }, { value: 'video', label: '视频' }, { value: 'link', label: '链接' },
];

function CaptureForm({
  item,
  topics,
  initialShare,
  shareError,
  onClearShareError,
  onDiscardPendingShare,
}: {
  item: Collection | null;
  topics: Category[];
  initialShare: PendingShare | null;
  shareError: string;
  onClearShareError: () => void;
  onDiscardPendingShare: () => void;
}) {
  const origin = useCollectionOrigin();
  const location = useLocation();
  const navigate = useNavigate();
  const [base, setBase] = useState(item);
  const [url, setUrl] = useState(base?.url || initialShare?.url || '');
  const [title, setTitle] = useState(base?.title || initialShare?.title || '');
  const [format, setFormat] = useState<Collection['format'] | ''>(base?.format || '');
  const [formatTouched, setFormatTouched] = useState(!!base);
  const [categories, setCategories] = useState(base?.categories || []);
  const [note, setNote] = useState(base?.personalNote || '');
  const [description, setDescription] = useState(base?.description || '');
  const [preview, setPreview] = useState<Preview | null>(null);
  const mutation = useMutation<Collection>();
  const keyFor = useRequestKey();
  const appliedShareRef = useRef<string | null>(null);

  const runPreview = (targetUrl: string) =>
    mutation.run(async () => {
      const result = await write<Preview>('POST', '/v1/collections/preview', { url: targetUrl.trim() });
      setPreview(result);
      if (!formatTouched && !format) setFormat(result.suggestedFormat);
      if (!categories.length) setCategories(result.suggestedCategories.filter(name => topics.some(t => t.name === name)));
    });

  useEffect(() => {
    if (base || !initialShare?.url) return;
    const signature = `${initialShare.url}\n${initialShare.title}`;
    if (appliedShareRef.current === signature) return;
    appliedShareRef.current = signature;
    setUrl(initialShare.url);
    if (initialShare.title) setTitle(initialShare.title);
    setPreview(null);
    void runPreview(initialShare.url);
  }, [base, initialShare]);

  const save = (e: FormEvent) => {
    e.preventDefault();
    void mutation.run(async () => {
      const changed = {
        title: title.trim() || undefined,
        format: (base || formatTouched) ? (format || undefined) : undefined,
        categories,
        personalNote: note,
        description,
      };
      const body = base ? changed : { ...changed, url: url.trim() };
      const saved = base
        ? await write<Collection>('PATCH', collectionPath(base.id), body, { version: base.version, key: keyFor([base.version, body]) })
        : await write<Collection>('POST', '/v1/collections', body, { key: keyFor(body) });
      onDiscardPendingShare();
      navigate(saved.href, { replace: true, state: location.state });
    });
  };
  function mergeLatest() {
    const fresh = mutation.conflict;
    if (!base || !fresh || fresh.id !== base.id) return;
    if (title === base.title) setTitle(fresh.title);
    if (format === base.format) setFormat(fresh.format);
    if (note === base.personalNote) setNote(fresh.personalNote);
    if (description === base.description) setDescription(fresh.description);
    if (JSON.stringify(categories) === JSON.stringify(base.categories)) setCategories(fresh.categories);
    setBase(fresh);
    mutation.clearConflict();
  }
  return <form className="ui-form-card" onSubmit={save}><fieldset disabled={mutation.busy}>
    <label className="field"><span className="field-label">原始链接</span>
      <input className="input" type="text" inputMode="url" value={url} maxLength={2000} readOnly={!!base} required
        onChange={e => {
          const nextValue = e.target.value;
          setUrl(nextValue);
          setPreview(null);
          if (shareError) onClearShareError();
          if (!base) {
            if (!nextValue.trim()) {
              onDiscardPendingShare();
            } else {
              const clean = extractSharedHttpUrl(nextValue);
              if (clean) writePendingShare({ url: clean, title });
            }
          }
        }} /></label>
    {!base && <div className="ui-field-aside"><button className="btn btn-sm" type="button" disabled={!url.trim()} onClick={() => void runPreview(url)}>预览链接</button></div>}
    {preview && <p className="card-subtle">{preview.sourceName} · {preview.canonicalUrl}
      {preview.existing && <> · 已收藏 <Link to={preview.existing.href} state={location.state} onClick={onDiscardPendingShare}>{preview.existing.title}</Link>
        {preview.existing.categories.length > 0 && <>（{preview.existing.categories.join(' · ')}）</>}</>}</p>}
    <label className="field"><span className="field-label">标题</span><input className="input" value={title} maxLength={300}
      required={!!base} onChange={e => {
        const nextTitle = e.target.value;
        setTitle(nextTitle);
        if (!base) {
          const clean = extractSharedHttpUrl(url);
          if (clean && readPendingShare()) writePendingShare({ url: clean, title: nextTitle });
        }
      }} /></label>
    <div className="field"><label className="field-label" htmlFor="capture-format">内容形式</label>
      <Select id="capture-format" label="内容形式" value={format} options={[...(base ? [] : [{ value: '' as const, label: '自动识别' }]), ...FORMAT_OPTIONS]}
        onChange={next => { setFormat(next); setFormatTouched(!!next); }} /></div>
    <div className="field"><span className="field-label" id="capture-topics">主题分类（可多选）</span>
      <ChipGroup label="主题分类">{topics.map(({ id, name }) => <Chip key={id} selected={categories.includes(name)}
        onClick={() => setCategories(prev => prev.includes(name) ? prev.filter(v => v !== name) : [...prev, name])}>{name}</Chip>)}</ChipGroup></div>
    <label className="field">
      <span className="field-label">{format === 'video' ? '视频描述' : '一句话描述'}</span>
      <textarea
        className="textarea"
        value={description}
        maxLength={500}
        placeholder={base?.aiDescription ? `当前自动简介：${base.aiDescription}` : '留空将自动提炼一句简介'}
        onChange={e => setDescription(e.target.value)}
      />
    </label>
    <label className="field"><span className="field-label">个人备注</span><textarea className="textarea" value={note}
      maxLength={5000} onChange={e => setNote(e.target.value)} /></label>
    {(mutation.error || shareError) && <p role="alert">{mutation.error || shareError}</p>}
    {mutation.conflict && <div className="card-subtle collection-conflict"><strong>另一处刚改过这条收藏</strong>
      <p className="collection-conflict-hint">你改过的字段会保留，其余采用下面的最新内容。</p>
      <p>{[mutation.conflict.title, ...mutation.conflict.categories].join(' · ')}</p>
      {mutation.conflict.personalNote && <p>最新备注 · {mutation.conflict.personalNote}</p>}
      {mutation.conflict.description && <p>{mutation.conflict.description}</p>}
      <button type="button" className="btn" onClick={mergeLatest}>合并更改</button></div>}
    <div className="ui-form-actions"><Link className="btn" to={origin} state={location.state} onClick={onDiscardPendingShare}>取消</Link>
      <button className="btn btn-primary" disabled={!url.trim() || (!!base && !title.trim()) || !!preview?.existing || !!mutation.conflict}>保存收藏</button></div>
  </fieldset></form>;
}

export function LiveCategoriesPage() {
  const topics = useResource<Get<'/v1/collections/categories'>>(categoriesPath);
  const origin = useCollectionOrigin();
  const location = useLocation();
  const [name, setName] = useState('');
  const [editing, setEditing] = useState<Category | null>(null);
  const [draft, setDraft] = useState('');
  const mutate = useMutation();
  return <div className="collection-live collection-form"><BackLink to={origin} state={location.state}>返回收藏库</BackLink>
    <h1 className="page-title">管理分类</h1>
    {topics.error || !topics.data ? <ResourceStatus {...topics} /> : <>
      <form className="collection-actions" onSubmit={e => { e.preventDefault(); void mutate.run(async () => {
        await write('POST', categoriesPath, { name: name.trim() }); setName('');
      }); }}><input className="input" aria-label="新分类名称" maxLength={20} value={name} onChange={e => setName(e.target.value)} />
        <button disabled={mutate.busy || !name.trim()} className="btn btn-primary">添加分类</button></form>
      <div className="collection-stack">{topics.data.items.map(c => <div key={c.id} className="card collection-actions">
        {editing?.id === c.id ? <form className="collection-actions" onSubmit={e => { e.preventDefault(); void mutate.run(async () => {
          await write('PATCH', categoriesPath + '/' + c.id, { name: draft.trim() }); setEditing(null);
        }); }}><input className="input" aria-label="分类名称" value={draft} maxLength={20} onChange={e => setDraft(e.target.value)} />
          <button className="btn" disabled={mutate.busy || !draft.trim()}>保存</button><button className="btn" type="button" onClick={() => setEditing(null)}>取消</button></form> :
        <><strong>{c.name}</strong><span>{c.count} 条</span>{!c.isSystem && <>
          <button className="btn btn-sm" onClick={() => { setEditing(c); setDraft(c.name); }}>重命名</button>
          <button className="btn btn-sm" disabled={mutate.busy} onClick={() => {
            if (window.confirm('删除分类「' + c.name + '」？收藏将保留。')) void mutate.run(async () => { await write('DELETE', categoriesPath + '/' + c.id); });
          }}>删除</button></>}</>}
      </div>)}</div>
    </>}{mutate.error && <p role="alert">{mutate.error}</p>}
  </div>;
}
