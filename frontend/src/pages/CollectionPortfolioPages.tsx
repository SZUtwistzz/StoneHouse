import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  Copy,
  Edit3,
  ExternalLink,
  FileText,
  FolderKanban,
  Link2,
  Lock,
  Play,
  Plus,
  RefreshCw,
  Sliders,
  Star,
  Tag,
  Trash2,
} from 'lucide-react';
import { useAppStore } from '../store/AppStore';
import type { CollectionItem } from '../types/models';

/* =========================================================
   18 收藏库 (支持主题多选，如同时选「技术」「AI」)
========================================================= */
export const CollectionPage: React.FC = () => {
  const navigate = useNavigate();
  const {
    collections,
    categories,
    collectionSelectedCategories: selectedCategories,
    setCollectionSelectedCategories: setSelectedCategories,
    collectionFormatFilter: formatFilter,
    setCollectionFormatFilter: setFormatFilter,
  } = useAppStore();

  const [selectedId, setSelectedId] = useState<string>(collections[0]?.id ?? '');

  const toggleCategory = (cat: string) => {
    setSelectedCategories((prev) =>
      prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat]
    );
  };

  const filtered = useMemo(() => {
    return collections.filter((item) => {
      if (formatFilter !== 'all' && item.format !== formatFilter) return false;
      if (selectedCategories.length === 0) return true;
      // Multi-select: match items containing ALL selected topics so selecting 「技术」+「AI」 narrows to items in both
      return selectedCategories.every((cat) => item.categories.includes(cat));
    });
  }, [collections, formatFilter, selectedCategories]);

  const selected = filtered.find((c) => c.id === selectedId) ?? filtered[0];

  const openDetail = (item: CollectionItem) => {
    if (item.format === 'article') navigate(`/collection/article/${item.id}`);
    else if (item.format === 'video') navigate(`/collection/video/${item.id}`);
    else navigate(`/collection/link/${item.id}`);
  };

  return (
    <div>
      <div className="page-header">
        <div className="page-header-left">
          <div className="page-title-row">
            <div className="page-icon-box">
              <Star size={22} strokeWidth={1.7} />
            </div>
            <h1 className="page-title">收藏库</h1>
          </div>
          <p className="page-subtitle">文章支持原生阅读，视频保留个人描述与原链接；可同时多选主题</p>
        </div>

        <div className="page-header-actions">
          <button
            type="button"
            className="btn"
            onClick={() => navigate('/collection/categories')}
          >
            <Tag size={15} />
            <span>管理分类</span>
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => navigate('/collection/new')}
          >
            <Plus size={15} />
            <span>添加收藏</span>
          </button>
        </div>
      </div>

      {/* Multi-select Category Filter Bar */}
      <div className="filter-bar demo-coll-1">
        <button
          type="button"
          className={`filter-chip ${selectedCategories.length === 0 ? 'active-soft' : ''}`}
          onClick={() => setSelectedCategories([])}
        >
          全部
        </button>
        {categories.map((cat) => {
          const active = selectedCategories.includes(cat);
          return (
            <button
              key={cat}
              type="button"
              className={`filter-chip ${active ? 'active' : ''}`}
              aria-pressed={active}
              onClick={() => toggleCategory(cat)}
            >
              {active && <Check size={13} />}
              <span>{cat}</span>
            </button>
          );
        })}
      </div>

      {/* Format Filter Row */}
      <div className="demo-coll-2">
        <span className="demo-coll-3">内容形式：</span>
        {(
          [
            ['all', '全部形式'],
            ['article', '文章'],
            ['video', '视频'],
            ['link-only', '仅保存链接'],
          ] as const
        ).map(([k, lbl]) => (
          <button
            key={k}
            type="button"
            className={`btn btn-sm ${formatFilter === k ? 'btn-soft' : 'btn-ghost'}`}
            onClick={() => setFormatFilter(k)}
          >
            {lbl}
          </button>
        ))}
        {selectedCategories.length > 0 && (
          <span className="demo-coll-4">
            已同时筛选：{selectedCategories.join(' + ')}（共 {filtered.length} 条）
          </span>
        )}
      </div>

      {filtered.length === 0 ? (
        <div className="card-subtle demo-coll-5">
          <p className="demo-coll-6">
            当前筛选条件下暂无收藏条目
          </p>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setSelectedCategories([]);
              setFormatFilter('all');
            }}
          >
            清除筛选
          </button>
        </div>
      ) : (
        <div className="two-col-divided">
          {/* Collection List */}
          <div className="demo-coll-7">
            {filtered.map((item) => {
              const isSelected = selected?.id === item.id;
              return (
                <div
                  key={item.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    setSelectedId(item.id);
                    if (window.innerWidth < 900) openDetail(item);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedId(item.id);
                      if (window.innerWidth < 900) openDetail(item);
                    }
                  }}
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    justifyContent: 'space-between',
                    gap: 12,
                    padding: '13px 14px',
                    borderRadius: 12,
                    background: isSelected ? 'var(--bg-selected-warm)' : 'var(--bg-main)',
                    border: isSelected ? '1px solid #EEDBD0' : '1px solid var(--border)',
                    cursor: 'pointer',
                  }}
                >
                  <div className="demo-coll-8">
                    <span className="demo-coll-9"
                    >
                      {item.format === 'article' ? (
                        <FileText size={17} />
                      ) : item.format === 'video' ? (
                        <Play size={17} />
                      ) : (
                        <Link2 size={17} />
                      )}
                    </span>
                    <div className="demo-coll-10">
                      <div className="demo-coll-11">{item.title}</div>
                      <div className="demo-coll-12">
                        {item.categories.map((cat) => (
                          <span key={cat} className="pill demo-coll-13">
                            {cat}
                          </span>
                        ))}
                        <span className="demo-coll-14">
                          {item.format === 'article'
                            ? '文章'
                            : item.format === 'video'
                            ? `视频 · ${item.duration ?? ''}`
                            : '仅保存链接'}
                        </span>
                      </div>
                    </div>
                  </div>
                  <span className="tabular demo-coll-15">
                    {item.savedAt}
                  </span>
                </div>
              );
            })}
          </div>

          {/* Desktop Preview */}
          {selected && (
            <div className="desktop-only demo-coll-16">
              <div className="demo-coll-17">
                <div>
                  <h2 className="demo-coll-18">{selected.title}</h2>
                  <div className="demo-coll-19">
                    {selected.format === 'article'
                      ? '文章'
                      : selected.format === 'video'
                      ? '视频'
                      : '仅保存链接'}{' '}
                    · {selected.sourceName} · {selected.savedAt}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => openDetail(selected)}
                >
                  {selected.format === 'article'
                    ? '打开阅读器'
                    : selected.format === 'video'
                    ? '打开视频详情'
                    : '查看链接详情'}
                </button>
              </div>

              <div className="demo-coll-20">
                {selected.categories.map((cat) => (
                  <span key={cat} className="pill pill-accent">
                    {cat}
                  </span>
                ))}
              </div>

              <p className="demo-coll-21">{selected.summary}</p>

              {selected.personalNote && (
                <div className="card-subtle">
                  <div className="demo-coll-22">个人备注</div>
                  <div className="demo-coll-23">{selected.personalNote}</div>
                </div>
              )}

              <div className="demo-coll-24">
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => navigate(`/collection/${selected.id}/edit`)}
                >
                  <Edit3 size={14} />
                  <span>编辑收藏</span>
                </button>
                <a href={selected.url} target="_blank" rel="noreferrer" className="btn btn-sm">
                  <ExternalLink size={14} />
                  <span>查看原文</span>
                </a>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

/* =========================================================
   19 添加与编辑收藏
========================================================= */
function MissingCollection() {
  const navigate = useNavigate();
  return <div><h1 className="page-title">收藏不可用</h1><p>这条收藏已删除或无法访问。</p>
    <button className="btn" onClick={() => navigate('/collection')}>返回收藏库</button></div>;
}

export const CapturePage: React.FC = () => {
  const { itemId } = useParams();
  const { collections } = useAppStore();
  const existing = collections.find(c => c.id === itemId);
  if (itemId && !existing) return <MissingCollection />;
  return <DemoCaptureForm key={itemId || 'new'} existing={existing} />;
};

function DemoCaptureForm({ existing }: { existing?: CollectionItem }) {
  const navigate = useNavigate();
  const { categories, saveCollectionItem } = useAppStore();
  const isNew = !existing;

  const [url, setUrl] = useState(existing?.url ?? '');
  const [title, setTitle] = useState(existing?.title ?? '');
  const [sourceName, setSourceName] = useState(existing?.sourceName ?? '个人网站');
  const [format, setFormat] = useState<'article' | 'video' | 'link-only'>(existing?.format ?? 'article');
  const [selectedCats, setSelectedCats] = useState<string[]>(existing?.categories ?? ['技术', 'AI']);
  const [personalNote, setPersonalNote] = useState(existing?.personalNote ?? '');

  const toggleCat = (cat: string) => {
    setSelectedCats((prev) =>
      prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat]
    );
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    const saved = saveCollectionItem({
      id: existing?.id,
      url: url.trim() || 'https://example.org/bpe',
      title: title.trim(),
      sourceName: sourceName.trim() || '网页收藏',
      format,
      categories: selectedCats.length > 0 ? selectedCats : ['未分类'],
      summary: existing?.summary ?? (personalNote.trim() || '已保存至 Stone House 收藏库。'),
      personalNote: personalNote.trim(),
      author: existing?.author ?? '原作者',
      readMinutes: existing?.readMinutes ?? 5,
      duration: format === 'video' ? existing?.duration ?? '12:00' : undefined,
      restrictedReason:
        format === 'link-only' ? '仅保存链接，文章内容受访问限制，无法在此查看正文。' : undefined,
      articleSections: existing?.articleSections,
    });
    if (saved.format === 'article') navigate(`/collection/article/${saved.id}`);
    else if (saved.format === 'video') navigate(`/collection/video/${saved.id}`);
    else navigate(`/collection/link/${saved.id}`);
  };

  return (
    <div className="demo-coll-25">
      <div className="page-header">
        <div className="page-header-left">
          <button
            type="button"
            className="link-muted demo-coll-26"
            onClick={() => navigate('/collection')}
          >
            <ArrowLeft size={15} />
            <span>返回收藏库</span>
          </button>
          <h1 className="page-title demo-coll-27">
            {isNew ? '添加收藏' : '编辑收藏'}
          </h1>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="card">
        <div className="field">
          <label className="field-label" htmlFor="cap-url">
            原始链接
          </label>
          <input
            id="cap-url"
            className="input"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://example.org/bpe"
          />
        </div>

        <div className="field">
          <label className="field-label" htmlFor="cap-title">
            标题
          </label>
          <input
            id="cap-title"
            className="input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="例如：从零实现 BPE"
            required
          />
        </div>

        <div className="demo-coll-28">
          <div className="field">
            <label className="field-label" htmlFor="cap-format">
              内容形式
            </label>
            <select
              id="cap-format"
              className="select"
              value={format}
              onChange={(e) => setFormat(e.target.value as 'article' | 'video' | 'link-only')}
            >
              <option value="article">文章（原生阅读）</option>
              <option value="video">视频（原平台观看）</option>
              <option value="link-only">受限文章（仅保存链接）</option>
            </select>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="cap-source">
              来源平台
            </label>
            <input
              id="cap-source"
              className="input"
              value={sourceName}
              onChange={(e) => setSourceName(e.target.value)}
            />
          </div>
        </div>

        <div className="field">
          <span className="field-label">主题分类（可多选）</span>
          <div className="demo-coll-29">
            {categories.map((cat) => {
              const active = selectedCats.includes(cat);
              return (
                <button
                  key={cat}
                  type="button"
                  className={`btn btn-sm ${active ? 'btn-primary' : ''}`}
                  onClick={() => toggleCat(cat)}
                >
                  {active && <Check size={13} />}
                  <span>{cat}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="field">
          <label className="field-label" htmlFor="cap-note">
            个人备注
          </label>
          <textarea
            id="cap-note"
            className="textarea"
            value={personalNote}
            onChange={(e) => setPersonalNote(e.target.value)}
            placeholder="写下收藏理由、关键时间点或阅读笔记…"
          />
        </div>

        <div className="demo-coll-30">
          <button type="button" className="btn" onClick={() => navigate('/collection')}>
            取消
          </button>
          <button type="submit" className="btn btn-primary" disabled={!title.trim()}>
            保存收藏
          </button>
        </div>
      </form>
    </div>
  );
};

/* =========================================================
   20 分类管理
========================================================= */
export const CategoriesPage: React.FC = () => {
  const navigate = useNavigate();
  const { categories, collections, addCategory, renameCategory } = useAppStore();

  const [newName, setNewName] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');

  return (
    <div className="demo-coll-25">
      <div className="page-header">
        <div className="page-header-left">
          <button
            type="button"
            className="link-muted demo-coll-26"
            onClick={() => navigate('/collection')}
          >
            <ArrowLeft size={15} />
            <span>返回收藏库</span>
          </button>
          <h1 className="page-title demo-coll-27">
            管理分类
          </h1>
          <p className="page-subtitle">一条收藏可以同时属于多个主题（例如同时归入「技术」与「AI」）</p>
        </div>
      </div>

      <form className="demo-coll-31"
        onSubmit={(e) => {
          e.preventDefault();
          if (addCategory(newName)) setNewName('');
        }}
      >
        <input
          className="input"
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          placeholder="输入新分类名称…"
        />
        <button type="submit" className="btn btn-primary" disabled={!newName.trim()}>
          <Plus size={15} />
          <span>新建分类</span>
        </button>
      </form>

      <div className="card demo-coll-32">
        {categories.map((cat, idx) => {
          const count = collections.filter((c) => c.categories.includes(cat)).length;
          const isEditing = editing === cat;
          return (
            <div
              key={cat}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                padding: '13px 18px',
                borderBottom: idx === categories.length - 1 ? 'none' : '1px solid var(--border)',
              }}
            >
              {isEditing ? (
                <div className="demo-coll-33">
                  <input
                    className="input demo-coll-34"
                    value={draftName}
                    onChange={(e) => setDraftName(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() => {
                      renameCategory(cat, draftName);
                      setEditing(null);
                    }}
                  >
                    保存
                  </button>
                  <button type="button" className="btn btn-sm" onClick={() => setEditing(null)}>
                    取消
                  </button>
                </div>
              ) : (
                <>
                  <div className="demo-coll-35">
                    <Tag size={15} color="var(--accent)" />
                    <strong className="demo-coll-36">{cat}</strong>
                    <span className="pill tabular">{count} 条</span>
                  </div>
                  {cat !== '未分类' && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        setEditing(cat);
                        setDraftName(cat);
                      }}
                    >
                      重命名
                    </button>
                  )}
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};

/* =========================================================
   21 原生文章阅读器
========================================================= */
export const ReaderPage: React.FC = () => {
  const { itemId } = useParams();
  const { collections } = useAppStore();
  const item = collections.find(c => c.id === itemId && c.format === 'article');
  return item ? <DemoReaderPage key={item.id} item={item} /> : <MissingCollection />;
};

function DemoReaderPage({ item }: { item: CollectionItem }) {
  const navigate = useNavigate();
  const { readerFontSize, setReaderFontSize, updateCollectionProgress, pushToast } = useAppStore();
  const sections = item.articleSections ?? [];
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [copyFallbackIndex, setCopyFallbackIndex] = useState<number | null>(null);
  const sectionRefs = useRef<(HTMLElement | null)[]>([]);
  const codeRefs = useRef<(HTMLElement | null)[]>([]);

  // P1-3: Restore saved section reading anchor on mount
  useEffect(() => {
    const savedIdx = item.readSectionIndex ?? 0;
    const el = sectionRefs.current[savedIdx];
    if (savedIdx > 0 && el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'auto', block: 'start' });
    }
  }, [item.id, item.readSectionIndex]);

  const jumpToSection = (idx: number) => {
    const pct = sections.length > 1 ? Math.round((idx / (sections.length - 1)) * 100) : 100;
    updateCollectionProgress(item.id, pct, idx);
    sectionRefs.current[idx]?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  // P1-3: Honest clipboard write — only toast success when writeText actually succeeds; provide manual selection fallback on failure
  const copyCode = async (code: string, secIdx: number) => {
    if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
      setCopyFallbackIndex(secIdx);
      pushToast('当前环境不支持自动复制，已为你选中代码块，请手动复制', 'info');
      return;
    }
    try {
      await navigator.clipboard.writeText(code);
      setCopyFallbackIndex(null);
      pushToast('代码片段已复制');
    } catch {
      setCopyFallbackIndex(secIdx);
      const node = codeRefs.current[secIdx];
      if (node && window.getSelection) {
        const range = document.createRange();
        range.selectNodeContents(node);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
      }
      pushToast('剪贴板写入失败，请手动复制已高亮的代码块', 'danger');
    }
  };

  const activeSectionIdx = item.readSectionIndex ?? 0;

  return (
    <div className="demo-coll-37">
      <div className="demo-coll-38"
      >
        <button
          type="button"
          className="link-muted demo-coll-39"
          onClick={() => navigate('/collection')}
        >
          <ArrowLeft size={15} />
          <span>返回收藏库</span>
        </button>

        <div className="demo-coll-40">
          <span className="tabular demo-coll-41">
            阅读位置 {item.readProgress ?? 0}%（第 {activeSectionIdx + 1}/{Math.max(1, sections.length)} 节）
          </span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setSettingsOpen((v) => !v)}
          >
            <Sliders size={14} />
            <span>阅读设置</span>
          </button>
          <a href={item.url} target="_blank" rel="noreferrer" className="btn btn-sm btn-soft">
            <ExternalLink size={14} />
            <span>查看原文</span>
          </a>
        </div>
      </div>

      {/* Section Reading Anchors (P1-3: real paragraph/section binding & persisted resume) */}
      {sections.length > 1 && (
        <div
          className="filter-bar demo-coll-42"
        >
          <span className="demo-coll-3">章节定位：</span>
          {sections.map((sec, idx) => (
            <button
              key={sec.heading}
              type="button"
              className={`btn btn-sm ${activeSectionIdx === idx ? 'btn-soft' : 'btn-ghost'}`}
              onClick={() => jumpToSection(idx)}
            >
              {idx + 1}. {sec.heading.slice(0, 12)}
            </button>
          ))}
        </div>
      )}

      {settingsOpen && (
        <div
          className="card-subtle demo-coll-43"
        >
          <span className="demo-coll-44">正文字号：{readerFontSize} px</span>
          <div className="demo-coll-24">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setReaderFontSize(readerFontSize - 1)}
            >
              A−
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setReaderFontSize(16)}
            >
              默认
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setReaderFontSize(readerFontSize + 1)}
            >
              A+
            </button>
          </div>
        </div>
      )}

      <article>
        <h1 className="demo-coll-45">{item.title}</h1>
        <div className="demo-coll-46">
          <span className="pill pill-accent">{item.categories.join(' · ')}</span>
          <span className="demo-coll-19">
            作者：{item.author ?? '未知'} · {item.savedAt} · 约 {item.readMinutes ?? 6} 分钟阅读
          </span>
        </div>

        <div style={{ fontSize: readerFontSize, lineHeight: 1.85 }}>
          {sections.map((sec, secIdx) => (
            <section
              key={sec.heading}
              ref={(el) => {
                sectionRefs.current[secIdx] = el;
              }}
              data-section-index={secIdx}
              onClick={() => {
                const pct =
                  sections.length > 1 ? Math.round((secIdx / (sections.length - 1)) * 100) : 100;
                updateCollectionProgress(item.id, pct, secIdx);
              }}
              style={{
                marginBottom: 26,
                paddingLeft: activeSectionIdx === secIdx ? 12 : 0,
                borderLeft: activeSectionIdx === secIdx ? '3px solid var(--accent)' : 'none',
              }}
            >
              <h2 style={{ fontSize: Math.round(readerFontSize * 1.25), margin: '0 0 10px' }}>
                {sec.heading}
              </h2>
              {sec.paragraphs.map((p, i) => (
                <p className="demo-coll-47" key={i}>
                  {p}
                </p>
              ))}
              {sec.code && (
                <div
                  style={{
                    background: 'var(--bg-subtle)',
                    border:
                      copyFallbackIndex === secIdx
                        ? '1.5px solid var(--accent)'
                        : '1px solid var(--border)',
                    borderRadius: 12,
                    overflow: 'hidden',
                    marginTop: 12,
                  }}
                >
                  <div className="demo-coll-48"
                  >
                    <span>
                      {sec.code.lang}
                      {copyFallbackIndex === secIdx && ' · 请手动选中下方代码复制'}
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      onClick={(e) => {
                        e.stopPropagation();
                        void copyCode(sec.code!.content, secIdx);
                      }}
                    >
                      <Copy size={13} />
                      <span>复制</span>
                    </button>
                  </div>
                  <pre className="demo-coll-49"
                  >
                    <code
                      ref={(el) => {
                        codeRefs.current[secIdx] = el;
                      }}
                    >
                      {sec.code.content}
                    </code>
                  </pre>
                </div>
              )}
            </section>
          ))}
        </div>
      </article>
    </div>
  );
};

/* =========================================================
   22 视频详情
========================================================= */
export const VideoDetailPage: React.FC = () => {
  const { itemId } = useParams();
  const { collections } = useAppStore();
  const item = collections.find(c => c.id === itemId && c.format === 'video');
  return item ? <DemoVideoDetailPage key={item.id} item={item} /> : <MissingCollection />;
};

function DemoVideoDetailPage({ item }: { item: CollectionItem }) {
  const navigate = useNavigate();
  const { updateCollectionNote } = useAppStore();
  const [note, setNote] = useState(item.personalNote);

  return (
    <div className="demo-coll-50">
      <div className="page-header">
        <div className="page-header-left">
          <button
            type="button"
            className="link-muted demo-coll-26"
            onClick={() => navigate('/collection')}
          >
            <ArrowLeft size={15} />
            <span>返回收藏库</span>
          </button>
          <div className="page-title-row demo-coll-51">
            <div className="page-icon-box">
              <Play size={20} />
            </div>
            <div>
              <h1 className="page-title demo-coll-52">
                {item.title}
              </h1>
              <p className="page-subtitle">
                {item.sourceName} · 视频 · {item.duration ?? '18:37'}
              </p>
            </div>
          </div>
        </div>

        <button
          type="button"
          className="btn"
          onClick={() => navigate(`/collection/${item.id}/edit`)}
        >
          <Edit3 size={15} />
          <span>编辑</span>
        </button>
      </div>

      <div className="demo-coll-53">
        {item.categories.map((cat) => (
          <span key={cat} className="pill pill-accent">
            {cat}
          </span>
        ))}
      </div>

      {/* Low-saturation tokenizer illustration card + Watch on original platform CTA */}
      <div className="demo-coll-54"
      >
        <div
          className="card-accent demo-coll-55"
        >
          <div className="demo-coll-56">分词器：将文本切分为词元</div>
          <div className="demo-coll-57">
            <span className="pill demo-coll-58">
              今天天气很好
            </span>
            <span className="demo-coll-59">→</span>
            {['今天', '天气', '很', '好'].map((tok) => (
              <span key={tok} className="pill pill-accent demo-coll-60">
                {tok}
              </span>
            ))}
          </div>
          <div className="demo-coll-61">
            <span className="demo-coll-41">视频缩略示意</span>
            <span
              className="tabular demo-coll-62"
            >
              {item.duration ?? '18:37'}
            </span>
          </div>
        </div>

        <a
          href={item.url}
          target="_blank"
          rel="noreferrer"
          className="btn btn-primary demo-coll-63"
        >
          <ExternalLink size={16} />
          <span>观看原视频</span>
        </a>
      </div>

      <div className="card">
        <div className="demo-coll-64">我的描述</div>
        <textarea
          className="textarea demo-coll-65"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="添加一句描述…"
        />
        <div className="demo-coll-66">
          <button
            type="button"
            className="btn btn-sm btn-soft"
            onClick={() => updateCollectionNote(item.id, note)}
          >
            保存描述
          </button>
        </div>
      </div>
    </div>
  );
};

/* =========================================================
   23 受限文章与链接预览
========================================================= */
export const LinkOnlyPage: React.FC = () => {
  const { itemId } = useParams();
  const { collections } = useAppStore();
  const item = collections.find(c => c.id === itemId && c.format === 'link-only');
  return item ? <DemoLinkOnlyPage key={item.id} item={item} /> : <MissingCollection />;
};

function DemoLinkOnlyPage({ item }: { item: CollectionItem }) {
  const navigate = useNavigate();
  const { updateCollectionNote, retryExtractLink } = useAppStore();
  const [note, setNote] = useState(item.personalNote);

  return (
    <div className="demo-coll-67">
      <div className="page-header">
        <div className="page-header-left">
          <button
            type="button"
            className="link-muted demo-coll-26"
            onClick={() => navigate('/collection')}
          >
            <ArrowLeft size={15} />
            <span>返回收藏库</span>
          </button>
          <h1 className="page-title demo-coll-51">
            {item.title}
          </h1>
          <p className="page-subtitle">
            <Link2 size={14} />
            <span>{item.sourceName}</span>
            <span>·</span>
            <span>仅保存链接</span>
            <span>·</span>
            <span>{item.categories.join(' / ')}</span>
          </p>
        </div>
      </div>

      <div
        className="card-accent demo-coll-68"
      >
        <Lock size={22} color="var(--accent)" />
        <div>
          <div className="demo-coll-11">正文暂不可读</div>
          <div className="demo-coll-69">
            {item.restrictedReason ?? '仅保存链接，文章内容受访问限制，无法在此查看正文。'}
          </div>
        </div>
      </div>

      <div className="card demo-coll-70">
        <div className="demo-coll-71">个人备注</div>
        <textarea
          className="textarea"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        <div className="demo-coll-66">
          <button
            type="button"
            className="btn btn-sm btn-soft"
            onClick={() => updateCollectionNote(item.id, note)}
          >
            保存备注
          </button>
        </div>
      </div>

      <div className="demo-coll-72">
        <a href={item.url} target="_blank" rel="noreferrer" className="btn btn-primary">
          <ExternalLink size={15} />
          <span>打开原文</span>
        </a>
        <button type="button" className="btn" onClick={() => retryExtractLink(item.id)}>
          <RefreshCw size={15} />
          <span>重新读取</span>
        </button>
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() => navigate(`/collection/${item.id}/edit`)}
        >
          编辑信息
        </button>
      </div>
    </div>
  );
};

/* =========================================================
   24 作品集 (首次进入只显示标题和「添加作品集」按钮)
========================================================= */
export const PortfolioPage: React.FC = () => {
  const navigate = useNavigate();
  const { portfolio, deletePortfolioItem, movePortfolioItem } = useAppStore();

  // Strict first-visit state per HANDOFF.md & 24-portfolio-desktop.png / 24-portfolio-iphone.png
  if (portfolio.length === 0) {
    return (
      <div>
        <h1 className="page-title demo-coll-73">
          作品集
        </h1>
        <button
          type="button"
          className="btn btn-primary demo-coll-74"
          onClick={() => navigate('/portfolio/new')}
        >
          <Plus size={17} />
          <span>添加作品集</span>
        </button>
      </div>
    );
  }

  return (
    <div className="demo-coll-75">
      <div className="page-header">
        <div className="page-header-left">
          <div className="page-title-row">
            <div className="page-icon-box">
              <FolderKanban size={22} strokeWidth={1.7} />
            </div>
            <h1 className="page-title">作品集</h1>
          </div>
          <p className="page-subtitle">已保存 {portfolio.length} 项由你手动添加的作品（刷新后保持保留）</p>
        </div>

        <button
          type="button"
          className="btn btn-primary"
          onClick={() => navigate('/portfolio/new')}
        >
          <Plus size={15} />
          <span>添加作品集</span>
        </button>
      </div>

      <div className="demo-coll-76">
        {portfolio.map((proj, idx) => (
          <div key={proj.id} className="card demo-coll-77">
            <div className="demo-coll-78">
              <div className="demo-coll-79">{proj.name}</div>
              {proj.link && (
                <a className="demo-coll-80"
                  href={proj.link.startsWith('http') ? proj.link : `https://${proj.link}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  <ExternalLink size={13} />
                  <span>{proj.link}</span>
                </a>
              )}
              {proj.summary && (
                <p className="demo-coll-81">
                  {proj.summary}
                </p>
              )}
            </div>

            <div className="demo-coll-82">
              <button
                type="button"
                className="btn btn-sm"
                disabled={idx === 0}
                onClick={() => movePortfolioItem(proj.id, 'up')}
                aria-label="上移"
              >
                <ArrowUp size={14} />
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={idx === portfolio.length - 1}
                onClick={() => movePortfolioItem(proj.id, 'down')}
                aria-label="下移"
              >
                <ArrowDown size={14} />
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => deletePortfolioItem(proj.id)}
                aria-label="删除作品"
              >
                <Trash2 size={14} />
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

/* =========================================================
   25 添加作品集 (初始输入框为空，取消回原页，保存持久化)
========================================================= */
export const ProjectEditPage: React.FC = () => {
  const navigate = useNavigate();
  const { addPortfolioItem } = useAppStore();

  // Strictly empty initial inputs per HANDOFF.md & 25-project-edit-desktop.png
  const [name, setName] = useState('');
  const [link, setLink] = useState('');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    addPortfolioItem({ name, link });
    navigate('/portfolio');
  };

  return (
    <div className="demo-coll-83">
      <div className="page-header">
        <div className="page-title-row">
          <div className="page-icon-box">
            <FolderKanban size={22} strokeWidth={1.7} />
          </div>
          <h1 className="page-title">添加作品集</h1>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="card">
        <div className="field">
          <label className="field-label" htmlFor="portfolio-name">
            作品名称
          </label>
          <input
            id="portfolio-name"
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder=""
            autoFocus
            required
          />
        </div>

        <div className="field">
          <label className="field-label" htmlFor="portfolio-link">
            作品链接（选填）
          </label>
          <input
            id="portfolio-link"
            className="input"
            value={link}
            onChange={(e) => setLink(e.target.value)}
            placeholder=""
          />
        </div>

        <div className="demo-coll-84">
          <button
            type="button"
            className="btn"
            onClick={() => navigate('/portfolio')}
          >
            取消
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={!name.trim()}
          >
            保存
          </button>
        </div>
      </form>
    </div>
  );
};

export function DemoProjectDetailPage() {
  const { id } = useParams();
  const { portfolio } = useAppStore();
  const navigate = useNavigate();
  const item = portfolio.find(project => project.id === id);
  return <div><button className="link-muted" onClick={() => navigate('/portfolio')}>返回作品集</button>
    <h1 className="page-title">{item?.name || '作品不可用'}</h1>
    {item ? <>{item.summary && <p>{item.summary}</p>}{item.link && /^https?:\/\//i.test(item.link) &&
      <a href={item.link} target="_blank" rel="noreferrer" className="btn">打开作品链接</a>}</> :
      <p>这件作品已删除或无法访问。</p>}
  </div>;
}
