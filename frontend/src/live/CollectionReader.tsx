import { AskHouseBot } from '../components/assistant';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { useResource, write } from './api';
import { SourceBackLink, ResourceStatus, SourceLink, collectionPath, useCollectionOrigin, useMutation, type Collection } from './CollectionShared';

type Position = Pick<NonNullable<Collection['readingPosition']>, 'blockIndex' | 'blockOffset' | 'progress'>;
type Block = Collection['blocks'][number];

function CodeBlock({ block }: { block: Extract<Block, { type: 'code' }> }) {
  const node = useRef<HTMLElement>(null);
  const [message, setMessage] = useState('');
  async function copy() {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(block.text);
      setMessage('已复制');
    } catch {
      let copied = false;
      if (node.current) {
        const range = document.createRange();
        range.selectNodeContents(node.current);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        try {
          copied = typeof document.execCommand === 'function' && document.execCommand('copy');
        } catch {
          copied = false;
        }
      }
      setMessage(copied ? '已复制' : '请手动复制所选代码');
    }
  }
  return <div><div className="collection-actions"><small>{block.lang || '代码'}</small>
    <button type="button" className="btn btn-sm" onClick={() => void copy()}>复制代码</button><small role="status">{message}</small></div>
    <pre><code ref={node}>{block.text}</code></pre></div>;
}

function ContentBlock({ block }: { block: Block }) {
  switch (block.type) {
    case 'heading': return block.level === 2 ? <h2>{block.text}</h2> : block.level === 3 ? <h3>{block.text}</h3> : <h4>{block.text}</h4>;
    case 'paragraph': return <p>{block.text}</p>;
    case 'quote': return <blockquote>{block.text}</blockquote>;
    case 'list': {
      const List = block.ordered ? 'ol' : 'ul';
      return <List>{block.items.map((text, index) => <li key={index}>{text}</li>)}</List>;
    }
    case 'code': return <CodeBlock block={block} />;
    case 'image': return <figure className="collection-image-ref">
      {block.alt && <figcaption>{block.alt}</figcaption>}
      <SourceLink url={block.src}>查看原图</SourceLink>
    </figure>;
  }
}

function Reader({ item }: { item: Collection }) {
  const article = useRef<HTMLElement>(null);
  const initial = useRef(item.readingPosition);
  const [fontSize, setFontSize] = useState(17);
  const [saveError, setSaveError] = useState('');
  const [saving, setSaving] = useState(false);
  const pending = useRef<Position | null>(null);
  const sending = useRef(false);
  const dirtyScroll = useRef(false);
  const timeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mounted = useRef(false);
  const flush = async () => {
    if (sending.current || !pending.current) return;
    sending.current = true;
    if (mounted.current) { setSaving(true); setSaveError(''); }
    try {
      while (pending.current) {
        const position = pending.current;
        pending.current = null;
        try {
          await write('PUT', collectionPath(item.id) + '/reading-position', {
            ...position, deviceName: window.innerWidth < 900 ? '移动浏览器' : '桌面浏览器',
          });
        } catch (error) {
          pending.current ??= position;
          throw error;
        }
      }
    } catch (error) {
      if (mounted.current) setSaveError(error instanceof Error ? error.message : '阅读位置保存失败');
    } finally {
      sending.current = false;
      if (mounted.current) setSaving(false);
    }
  };
  const flushRef = useRef(flush);
  flushRef.current = flush;
  function jump(position: Position, save: boolean) {
    const target = article.current?.children[position.blockIndex];
    const main = article.current?.closest('main');
    if (target && main) {
      const rect = target.getBoundingClientRect();
      main.scrollTop += rect.top - main.getBoundingClientRect().top + rect.height * position.blockOffset;
    }
    if (save) {
      dirtyScroll.current = false;
      clearTimeout(timeout.current);
      pending.current = position;
      void flushRef.current();
    }
  }
  useEffect(() => {
    mounted.current = true;
    const main = article.current?.closest('main');
    let rafId: number | undefined;
    if (initial.current) {
      jump(initial.current, false);
      if (typeof window.requestAnimationFrame === 'function') {
        rafId = window.requestAnimationFrame(() => {
          if (mounted.current && !dirtyScroll.current && initial.current) jump(initial.current, false);
        });
      }
    }
    const userScroll = () => { dirtyScroll.current = true; };
    const keyScroll = (event: KeyboardEvent) => {
      if (['PageDown', 'PageUp', 'ArrowDown', 'ArrowUp', 'Home', 'End', ' '].includes(event.key)) userScroll();
    };
    const onScroll = () => {
      if (!main || !article.current || !dirtyScroll.current) return;
      const blocks = Array.from(article.current.children);
      if (!blocks.length) return;
      const top = main.getBoundingClientRect().top;
      let blockIndex = blocks.findIndex(node => node.getBoundingClientRect().bottom > top);
      if (blockIndex < 0) blockIndex = blocks.length - 1;
      const rect = blocks[blockIndex].getBoundingClientRect();
      const blockOffset = Math.max(0, Math.min(1, (top - rect.top) / Math.max(rect.height, 1)));
      pending.current = { blockIndex, blockOffset, progress: (blockIndex + blockOffset) / blocks.length };
      clearTimeout(timeout.current);
      timeout.current = setTimeout(() => { dirtyScroll.current = false; void flushRef.current(); }, 350);
    };
    main?.addEventListener('scroll', onScroll, { passive: true });
    main?.addEventListener('wheel', userScroll, { passive: true });
    main?.addEventListener('touchmove', userScroll, { passive: true });
    main?.addEventListener('pointerdown', userScroll, { passive: true });
    window.addEventListener('keydown', keyScroll);
    const saveOnHide = () => { if (document.visibilityState === 'hidden') void flushRef.current(); };
    const saveOnPageHide = () => { void flushRef.current(); };
    document.addEventListener('visibilitychange', saveOnHide);
    window.addEventListener('pagehide', saveOnPageHide);
    return () => {
      mounted.current = false;
      if (rafId !== undefined && typeof window.cancelAnimationFrame === 'function') window.cancelAnimationFrame(rafId);
      main?.removeEventListener('scroll', onScroll);
      main?.removeEventListener('wheel', userScroll);
      main?.removeEventListener('touchmove', userScroll);
      main?.removeEventListener('pointerdown', userScroll);
      window.removeEventListener('keydown', keyScroll);
      document.removeEventListener('visibilitychange', saveOnHide);
      window.removeEventListener('pagehide', saveOnPageHide);
      clearTimeout(timeout.current);
      void flushRef.current();
    };
  }, []);
  return <>
    <div className="collection-actions">
      <span>阅读位置 {Math.round((item.readingProgress || 0) * 100)}%{item.readingPosition?.deviceName ? ' · ' + item.readingPosition.deviceName : ''}</span>
      {item.readingPosition && <button type="button" className="btn btn-sm" onClick={() => jump(item.readingPosition!, false)}>回到已存段落</button>}
      {saving && <small role="status">正在保存阅读位置</small>}
    </div>
    {saveError && <p role="alert">{saveError} <button type="button" className="btn" onClick={() => void flush()}>重试保存位置</button></p>}
    <details><summary>阅读设置与目录</summary>
      <label className="field">正文字号 <select className="select" value={fontSize} onChange={e => setFontSize(Number(e.target.value))}>
        {[15, 17, 20, 24].map(size => <option key={size} value={size}>{size} px</option>)}
      </select></label>
      <div className="collection-actions">{item.blocks.map((block, index) => block.type === 'heading' &&
        <button type="button" key={index} className="btn btn-sm" onClick={() => jump({ blockIndex: index, blockOffset: 0, progress: index / item.blocks.length }, true)}>{block.text}</button>)}</div>
    </details>
    <article ref={article} aria-label="文章正文" style={{ fontSize }}>{item.blocks.map((block, index) =>
      <div key={index}><ContentBlock block={block} /></div>)}</article>
  </>;
}

export function LiveCollectionDetailPage() {
  const { itemId } = useParams();
  const origin = useCollectionOrigin();
  const { state } = useLocation();
  const resource = useResource<Collection>(itemId ? collectionPath(itemId) : null);
  const item = resource.data;
  const mutation = useMutation();
  return <div className="collection-live collection-reader"><SourceBackLink fallback={origin}>返回收藏库</SourceBackLink>
    {resource.error && item && <p role="alert">{resource.error} · 显示上次读取的内容</p>}
    {!item || item.id !== itemId ? <ResourceStatus {...resource} /> : <>
      <h1 className="page-title">{item.title}</h1>
      <p className="page-subtitle">{[item.formatLabel, item.sourceName, item.author, item.durationLabel,
        item.readMinutes ? item.readMinutes + ' 分钟阅读' : null, item.savedLabel].filter(Boolean).join(' · ')}</p>
      <p>{item.categories.map(name => <span className="pill" key={name}>{name}</span>)}</p>
      <div className="collection-actions"><SourceLink url={item.url}>{item.format === 'video' ? '在原平台观看' : '查看原文'}</SourceLink>
        <AskHouseBot record={{ type: 'collection', id: item.id }} /><Link className="btn" to={'/collection/' + item.id + '/edit'} state={state}>编辑收藏</Link></div>
      {item.format === 'video' ? <section><h2>视频描述</h2><p>{item.displayDescription || item.descriptionHint}</p>
        {item.summary && item.summary !== item.displayDescription && <p className="collection-preview-excerpt">{item.summary}</p>}</section> :
      item.extraction.status === 'ok' ? <>
        {(item.description || item.aiDescription) && <p className="collection-preview-desc">{item.description || item.aiDescription}</p>}
        <Reader key={item.id} item={item} />
      </> :
      <section><h2>{item.extraction.label}</h2>{item.extraction.reason && <p>{item.extraction.reason}</p>}
        {item.displayDescription && <p className="collection-preview-desc">{item.displayDescription}</p>}
        {item.summary && item.summary !== item.displayDescription && <p className="collection-preview-excerpt">{item.summary}</p>}{item.extraction.canRetry &&
          <button className="btn" disabled={mutation.busy} onClick={() => void mutation.run(async () => {
            await write('POST', collectionPath(item.id) + '/extract');
          })}>重新读取正文</button>}
        {item.extraction.status === 'pending' && <button className="btn" onClick={resource.reload}>刷新读取状态</button>}
      </section>}
      {item.personalNote && <aside className="card-subtle"><strong>个人备注</strong><p>{item.personalNote}</p></aside>}
      {mutation.error && <p role="alert">{mutation.error}</p>}
    </>}
  </div>;
}
