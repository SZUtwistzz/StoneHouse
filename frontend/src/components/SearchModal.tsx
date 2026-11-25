import { useLive } from '../live/api';
import { LiveSearchModal } from '../live/CampusSearch';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  BookOpen,
  Calendar,
  CheckSquare,
  ExternalLink,
  Mail,
  MessageCircle,
  Search,
  Star,
  X,
} from 'lucide-react';
import { useAppStore } from '../store/AppStore';
import { formatAssignmentDeadlineBeijing } from '../utils/dateTime';

export type SearchTypeFilter = 'all' | 'assignment' | 'email' | 'collection' | 'course' | 'message' | 'task';

export interface SearchHit {
  id: string;
  type: Exclude<SearchTypeFilter, 'all'>;
  typeLabel: string;
  title: string;
  subtitle: string;
  detail: string;
  route: string;
  metaTag?: string;
}

export function useSearchResults(query: string, filter: SearchTypeFilter): SearchHit[] {
  const { assignments, emails, collections, courses, conversations, tasks } = useAppStore();

  return useMemo(() => {
    const q = query.trim().toLowerCase();
    const hits: SearchHit[] = [];

    const matches = (text: string) => !q || text.toLowerCase().includes(q);

    assignments.forEach((a) => {
      if (matches(`${a.title} ${a.courseName} ${a.description} 作业 畅课`)) {
        const ddl = formatAssignmentDeadlineBeijing(a.sourceDeadlineIso, a.sourceDeadlineDisplay);
        hits.push({
          id: `asg-${a.id}`,
          type: 'assignment',
          typeLabel: '作业',
          title: a.title,
          subtitle: `畅课作业 · 截止：${ddl.full}`,
          detail: a.description,
          route: `/assignments/${a.id}`,
          metaTag: a.courseName,
        });
      }
    });

    emails.forEach((m) => {
      if (matches(`${m.subject} ${m.sender} ${m.preview} ${m.body} ${m.account} 邮件`)) {
        hits.push({
          id: `mail-${m.id}`,
          type: 'email',
          typeLabel: '邮件',
          title: m.subject,
          subtitle: `${m.account} · ${m.sender} · ${m.timeLabel}`,
          detail: m.preview,
          route: `/email/${m.id}`,
          metaTag: m.account,
        });
      }
    });

    collections.forEach((c) => {
      if (matches(`${c.title} ${c.summary} ${c.personalNote} ${c.categories.join(' ')} 收藏`)) {
        const route =
          c.format === 'article'
            ? `/collection/article/${c.id}`
            : c.format === 'video'
            ? `/collection/video/${c.id}`
            : `/collection/link/${c.id}`;
        hits.push({
          id: `col-${c.id}`,
          type: 'collection',
          typeLabel: '收藏',
          title: c.title,
          subtitle: `${c.sourceName} · ${c.categories.join(' / ')}`,
          detail: c.personalNote || c.summary,
          route,
          metaTag: c.format === 'link-only' ? '仅保存链接' : c.format === 'video' ? '视频' : '文章',
        });
      }
    });

    courses.forEach((c) => {
      if (matches(`${c.name} ${c.room} ${c.teacher} ${c.dayLabel} 课程`)) {
        hits.push({
          id: `crs-${c.id}`,
          type: 'course',
          typeLabel: '课程',
          title: c.name,
          subtitle: `${c.dayLabel} ${c.startTime}–${c.endTime} · ${c.room}`,
          detail: `任课教师：${c.teacher} · ${c.weeks} ${c.frequency}`,
          route: `/courses/${c.id}`,
          metaTag: c.room,
        });
      }
    });

    conversations.forEach((conv) => {
      if (matches(`${conv.title} ${conv.preview} 消息`)) {
        hits.push({
          id: `conv-${conv.id}`,
          type: 'message',
          typeLabel: '消息',
          title: conv.title,
          subtitle: `${conv.channel === 'wechat' ? '微信' : '飞书'} · ${conv.timeLabel}`,
          detail: conv.preview,
          route: `/messages/${conv.id}`,
        });
      }
    });

    tasks.forEach((t) => {
      if (matches(`${t.title} ${t.notes ?? ''} 待办`)) {
        hits.push({
          id: `task-${t.id}`,
          type: 'task',
          typeLabel: '待办',
          title: t.title,
          subtitle: `截止：${t.dueLabel}${t.sourceRef ? ` · 来源：${t.sourceRef.label}` : ''}`,
          detail: t.notes ?? '个人待办事项',
          route: `/tasks/${t.id}/edit`,
        });
      }
    });

    if (filter === 'all') return hits;
    return hits.filter((h) => h.type === filter);
  }, [query, filter, assignments, emails, collections, courses, conversations, tasks]);
}

const TYPE_ICONS: Record<Exclude<SearchTypeFilter, 'all'>, React.ReactNode> = {
  assignment: <BookOpen size={15} />,
  email: <Mail size={15} />,
  collection: <Star size={15} />,
  course: <Calendar size={15} />,
  message: <MessageCircle size={15} />,
  task: <CheckSquare size={15} />,
};

export const SearchWorkbench: React.FC<{
  initialQuery?: string;
  onSelectResult?: (route: string) => void;
  compact?: boolean;
}> = ({ initialQuery = '数据库', onSelectResult, compact = false }) => {
  const navigate = useNavigate();
  const [query, setQuery] = useState(initialQuery);
  const [filter, setFilter] = useState<SearchTypeFilter>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setQuery(initialQuery);
  }, [initialQuery]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const allHits = useSearchResults(query, 'all');
  const filteredHits = useSearchResults(query, filter);

  const selectedHit =
    filteredHits.find((h) => h.id === selectedId) ?? filteredHits[0] ?? null;

  const grouped = useMemo(() => {
    const map = new Map<string, SearchHit[]>();
    filteredHits.forEach((h) => {
      const list = map.get(h.typeLabel) ?? [];
      list.push(h);
      map.set(h.typeLabel, list);
    });
    return Array.from(map.entries());
  }, [filteredHits]);

  const counts = useMemo(() => {
    return {
      all: allHits.length,
      assignment: allHits.filter((h) => h.type === 'assignment').length,
      email: allHits.filter((h) => h.type === 'email').length,
      collection: allHits.filter((h) => h.type === 'collection').length,
      course: allHits.filter((h) => h.type === 'course').length,
      message: allHits.filter((h) => h.type === 'message').length,
    };
  }, [allHits]);

  const openRoute = (route: string) => {
    if (onSelectResult) {
      onSelectResult(route);
    } else {
      navigate(route);
    }
  };

  return (
    <div className="demo-search-1">
      {/* Input Box */}
      <div className="demo-search-2">
        <Search
          size={17}
          color="var(--text-muted)"
          style={{ position: 'absolute', left: 13, top: '50%', transform: 'translateY(-50%)' }}
        />
        <input
          ref={inputRef}
          type="text"
          className="input demo-search-3"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索 Stone House（作业、课程、邮件、消息、收藏）"
          aria-label="搜索 Stone House"
        />
        {query && (
          <button className="demo-search-4"
            type="button"
            onClick={() => setQuery('')}
            aria-label="清空搜索词"
          >
            <X size={13} />
          </button>
        )}
      </div>

      {/* Type filter pills */}
      <div className="filter-bar">
        {(
          [
            ['all', '全部', counts.all],
            ['assignment', '作业', counts.assignment],
            ['email', '邮件', counts.email],
            ['collection', '收藏', counts.collection],
            ['course', '课程', counts.course],
            ['message', '消息', counts.message],
          ] as [SearchTypeFilter, string, number][]
        ).map(([key, label, count]) => (
          <button
            key={key}
            type="button"
            className={`filter-chip ${filter === key ? 'active-soft' : ''}`}
            onClick={() => setFilter(key)}
          >
            <span>{label}</span>
            <span className="tabular demo-search-5">
              {count}
            </span>
          </button>
        ))}
      </div>

      {/* Empty State (#49 搜索无结果): 清除筛选保留原关键词；返回搜索保留原查询并聚焦 */}
      {filteredHits.length === 0 ? (
        <div
          className="card-subtle demo-search-6"
        >
          <div className="page-icon-box demo-search-7">
            <Search size={24} strokeWidth={1.6} />
          </div>
          <h3 className="demo-search-8">无匹配结果</h3>
          <p className="demo-search-9">
            搜索内容：「<strong>{query || '（空）'}</strong>」
            {filter !== 'all' ? ` · 筛选类型：${filter}` : ''}。试试更短的关键词，或清除筛选条件。
          </p>
          <div className="demo-search-10">
            <button
              type="button"
              className="btn"
              onClick={() => {
                // Keep original query intact and focus input so user can edit without resetting to a hardcoded term
                inputRef.current?.focus();
                inputRef.current?.select();
              }}
            >
              返回搜索
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                // Clear ONLY type filter while preserving user's query
                setFilter('all');
                inputRef.current?.focus();
              }}
            >
              清除筛选
            </button>
          </div>
        </div>
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: compact ? '1fr' : 'minmax(0, 1.3fr) minmax(0, 0.9fr)',
            gap: 20,
            alignItems: 'start',
          }}
        >
          {/* Grouped Results */}
          <div className="demo-search-11">
            {grouped.map(([groupLabel, items]) => (
              <div key={groupLabel}>
                <div className="demo-search-12"
                >
                  <span>{groupLabel}</span>
                  <span className="tabular demo-search-13">
                    {items.length}
                  </span>
                </div>
                <div className="demo-search-14">
                  {items.map((hit) => {
                    const isSelected = selectedHit?.id === hit.id;
                    return (
                      <div
                        key={hit.id}
                        onClick={() => {
                          setSelectedId(hit.id);
                          if (compact) openRoute(hit.route);
                        }}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 12,
                          padding: '10px 12px',
                          borderRadius: 10,
                          background: isSelected ? 'var(--bg-selected-warm)' : 'transparent',
                          border: isSelected ? '1px solid #EEDBD0' : '1px solid transparent',
                          cursor: 'pointer',
                        }}
                      >
                        <div className="demo-search-15">
                          <span className="demo-search-16"
                          >
                            {TYPE_ICONS[hit.type]}
                          </span>
                          <div className="demo-search-17">
                            <div className="demo-search-18">{hit.title}</div>
                            <div className="demo-search-19"
                            >
                              {hit.subtitle}
                            </div>
                          </div>
                        </div>

                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          onClick={(e) => {
                            e.stopPropagation();
                            openRoute(hit.route);
                          }}
                        >
                          <ExternalLink size={13} />
                          <span>打开结果</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>

          {/* Desktop Preview Pane */}
          {!compact && selectedHit && (
            <div className="card desktop-only">
              <div className="demo-search-20">
                <div>
                  <span className="pill pill-accent demo-search-21">
                    {selectedHit.typeLabel}
                  </span>
                  <h3 className="demo-search-22">{selectedHit.title}</h3>
                  <div className="demo-search-23">
                    {selectedHit.subtitle}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => openRoute(selectedHit.route)}
                >
                  <ExternalLink size={13} />
                  <span>打开结果</span>
                </button>
              </div>
              <div className="demo-search-24" />
              <div className="demo-search-25">
                {selectedHit.detail}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

const DemoSearchModal: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const navigate = useNavigate();

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="全局搜索"
      onClick={onClose}
    >
      <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
        <div className="demo-search-26"
        >
          <span className="demo-search-27">全局搜索</span>
          <div className="demo-search-28">
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => {
                onClose();
                navigate('/search?q=数据库');
              }}
            >
              在整页打开
            </button>
            <button type="button" className="btn btn-sm" onClick={onClose}>
              Esc 关闭
            </button>
          </div>
        </div>
        <div className="demo-search-29">
          <SearchWorkbench
            initialQuery="数据库"
            compact
            onSelectResult={(route) => {
              onClose();
              navigate(route);
            }}
          />
        </div>
      </div>
    </div>
  );
};

export const SearchModal = (props: { onClose: () => void }) => useLive() ? <LiveSearchModal {...props} /> : <DemoSearchModal {...props} />;
