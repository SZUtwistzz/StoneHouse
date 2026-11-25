import React, { useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  Check,
  CheckSquare,
  ChevronRight,
  Clock,
  Inbox,
  Mail,
  MessageCircle,
  Paperclip,
  Plus,
  Search,
  Trash2,
} from 'lucide-react';
import { buildTaskSourceKey, useAppStore } from '../store/AppStore';
import { useLive } from '../live/api';
import { LiveInbox } from '../live/WorkbenchInbox';
import { LiveTaskEditor, LiveTasks } from '../live/WorkbenchTasks';
import { SearchWorkbench } from '../components/SearchModal';

/* =========================================================
   02 收件箱
========================================================= */
export const InboxPage: React.FC = () => useLive() ? <LiveInbox /> : <PrototypeInboxPage />;

const PrototypeInboxPage: React.FC = () => {
  const navigate = useNavigate();
  const { inbox, tasks, convertToTask, snoozeInboxItem, viewFilters, setViewFilter } = useAppStore();

  const tab = (viewFilters['inbox'] as 'pending' | 'snoozed') || 'pending';
  const [selectedId, setSelectedId] = useState<string>(inbox[0]?.id ?? '');

  const pendingItems = inbox.filter((i) => i.status === 'pending');
  const snoozedItems = inbox.filter((i) => i.status === 'snoozed');
  const visibleItems = tab === 'pending' ? pendingItems : snoozedItems;
  const selected = visibleItems.find((i) => i.id === selectedId) ?? visibleItems[0];

  const getSourceRoute = (item: (typeof inbox)[number]) => {
    if (item.sourceType === 'message') {
      return item.sourceMessageId
        ? `/messages/${item.sourceId}?highlightMessage=${item.sourceMessageId}`
        : `/messages/${item.sourceId}`;
    }
    if (item.sourceType === 'assignment') return `/assignments/${item.sourceId}`;
    return `/email/${item.sourceId}`;
  };

  const getDedupKey = (item: (typeof inbox)[number]) =>
    item.sourceType === 'message' ? item.sourceMessageId ?? item.sourceId : item.sourceId;

  const buildInboxSourceRef = (item: (typeof inbox)[number]) => ({
    type: item.sourceType,
    id: getDedupKey(item),
    account: item.sourceAccount,
    threadId: item.sourceType === 'message' ? item.sourceId : undefined,
    messageId: item.sourceMessageId,
    label: item.sourceLabel,
    route: getSourceRoute(item),
  });

  const getLinkedTask = (item: (typeof inbox)[number]) => {
    const key = buildTaskSourceKey(buildInboxSourceRef(item));
    return tasks.find((t) => t.sourceRef && buildTaskSourceKey(t.sourceRef) === key);
  };

  const handleConvert = (item: (typeof inbox)[number]) => {
    const res = convertToTask({
      title:
        item.sourceId === 'conv-design'
          ? '看新版首页稿'
          : item.title.split('·')[0].trim(),
      dueLabel: '11 月 19 日 17:00',
      sourceRef: buildInboxSourceRef(item),
    });
    navigate(`/tasks/${res.task.id}/edit`);
  };

  const linkedTask = selected ? getLinkedTask(selected) : undefined;

  return (
    <div>
      <div className="page-header">
        <div className="page-header-left">
          <div className="page-title-row">
            <div className="page-icon-box">
              <Inbox size={22} strokeWidth={1.7} />
            </div>
            <h1 className="page-title">收件箱</h1>
          </div>
          <div className="filter-bar demo-wb-1">
            <button
              type="button"
              className={`filter-chip ${tab === 'pending' ? 'active-soft' : ''}`}
              onClick={() => setViewFilter('inbox', 'pending')}
            >
              <span>待分拣</span>
              <span className="tabular demo-wb-2">
                {pendingItems.length}
              </span>
            </button>
            <button
              type="button"
              className={`filter-chip ${tab === 'snoozed' ? 'active-soft' : ''}`}
              onClick={() => setViewFilter('inbox', 'snoozed')}
            >
              <span>稍后处理</span>
              {snoozedItems.length > 0 && (
                <span className="tabular">{snoozedItems.length}</span>
              )}
            </button>
          </div>
        </div>

        {selected && (
          <div className="page-header-actions">
            <button type="button" className="btn" onClick={() => handleConvert(selected)}>
              <CheckSquare size={15} />
              <span>转待办</span>
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => snoozeInboxItem(selected.id)}
            >
              <Clock size={15} />
              <span>{selected.status === 'snoozed' ? '移回待分拣' : '稍后处理'}</span>
            </button>
          </div>
        )}
      </div>

      {visibleItems.length === 0 ? (
        <div className="card-subtle demo-wb-3">
          <p className="demo-wb-4">
            {tab === 'pending' ? '当前没有待分拣通知' : '当前没有稍后处理项'}
          </p>
        </div>
      ) : (
        <div className="two-col-divided">
          {/* Left List */}
          <div className="demo-wb-5">
            {visibleItems.map((item) => {
              const isSelected = selected?.id === item.id;
              const existing = getLinkedTask(item);
              return (
                <div
                  key={item.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedId(item.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedId(item.id);
                    }
                  }}
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    justifyContent: 'space-between',
                    gap: 12,
                    padding: '14px 14px',
                    borderRadius: 12,
                    background: isSelected ? 'var(--bg-selected-warm)' : 'var(--bg-main)',
                    border: isSelected ? '1px solid #EEDBD0' : '1px solid var(--border)',
                    cursor: 'pointer',
                  }}
                >
                  <div className="demo-wb-6">
                    <span
                      style={{
                        width: 36,
                        height: 36,
                        borderRadius: 9,
                        background:
                          item.sourceType === 'message'
                            ? '#E4DDF1'
                            : item.sourceType === 'assignment'
                            ? '#EBE3F5'
                            : '#FBEAE8',
                        color:
                          item.sourceType === 'message'
                            ? '#5E5377'
                            : item.sourceType === 'assignment'
                            ? '#6B4DA3'
                            : '#C94437',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                      }}
                    >
                      {item.sourceType === 'message' ? (
                        <MessageCircle size={17} />
                      ) : item.sourceType === 'assignment' ? (
                        <BookOpen size={17} />
                      ) : (
                        <Mail size={17} />
                      )}
                    </span>
                    <div className="demo-wb-7">
                      <div className="demo-wb-8">{item.title}</div>
                      <div className="demo-wb-9">
                        {item.subtitle}
                        {existing && (
                          <span className="pill pill-accent demo-wb-10">
                            已关联待办
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <span className="tabular demo-wb-11">
                    {item.timeLabel}
                  </span>
                </div>
              );
            })}
          </div>

          {/* Right Detail */}
          {selected && (
            <div className="demo-wb-12">
              <div>
                <h2 className="demo-wb-13">{selected.title}</h2>
                <div className="demo-wb-14"
                >
                  <span>{selected.subtitle}</span>
                  <span className="tabular">今天 {selected.timeLabel}</span>
                </div>
              </div>

              <p className="demo-wb-15">{selected.body}</p>

              {selected.attachmentLabel && (
                <button
                  type="button"
                  className="card demo-wb-16"
                  onClick={() => navigate(getSourceRoute(selected))}
                >
                  <span className="demo-wb-17">
                    <Paperclip size={15} color="var(--text-secondary)" />
                    <span>{selected.attachmentLabel}</span>
                  </span>
                  <ChevronRight size={16} color="var(--text-muted)" />
                </button>
              )}

              <div className="demo-wb-18">
                <button
                  type="button"
                  className="btn btn-soft"
                  onClick={() => navigate(getSourceRoute(selected))}
                >
                  <span>查看原文</span>
                  <ArrowUpRight size={15} />
                </button>
                <button type="button" className="btn" onClick={() => handleConvert(selected)}>
                  <CheckSquare size={15} />
                  <span>{linkedTask ? '打开已关联待办' : '转待办'}</span>
                </button>
              </div>

              {linkedTask && (
                <div>
                  <div className="demo-wb-19">关联任务</div>
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => navigate(`/tasks/${linkedTask.id}/edit`)}
                    className="card-accent demo-wb-20"
                  >
                    <span className="demo-wb-21">{linkedTask.title}</span>
                    <ArrowUpRight size={15} color="var(--accent-text)" />
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

/* =========================================================
   03 全局搜索 & 49 搜索无结果
========================================================= */
export const SearchPage: React.FC = () => {
  const [searchParams] = useSearchParams();
  const initialQ = searchParams.get('q') ?? '数据库';

  return (
    <div>
      <div className="page-header demo-wb-22">
        <div className="page-header-left">
          <div className="page-title-row">
            <div className="page-icon-box">
              <Search size={22} strokeWidth={1.7} />
            </div>
            <h1 className="page-title">全局搜索</h1>
          </div>
        </div>
      </div>

      <SearchWorkbench initialQuery={initialQ} />
    </div>
  );
};

/* =========================================================
   04 待办
========================================================= */
export const TasksPage: React.FC = () => useLive() ? <LiveTasks /> : <PrototypeTasksPage />;

const PrototypeTasksPage: React.FC = () => {
  const navigate = useNavigate();
  const { tasks, toggleTaskComplete, viewFilters, setViewFilter } = useAppStore();

  const tab = (viewFilters['tasks'] as 'today' | 'upcoming' | 'completed') || 'today';
  const [selectedId, setSelectedId] = useState<string>(tasks[0]?.id ?? '');

  const visibleTasks = useMemo(() => {
    if (tab === 'completed') return tasks.filter((t) => t.completed);
    if (tab === 'upcoming') return tasks.filter((t) => !t.completed && t.dueBucket === 'upcoming');
    return tasks.filter((t) => t.dueBucket === 'today');
  }, [tasks, tab]);

  const selected = visibleTasks.find((t) => t.id === selectedId) ?? visibleTasks[0];

  return (
    <div>
      <div className="page-header">
        <div className="page-header-left">
          <div className="page-title-row">
            <div className="page-icon-box">
              <CheckSquare size={22} strokeWidth={1.7} />
            </div>
            <h1 className="page-title">待办</h1>
          </div>

          <div className="filter-bar demo-wb-1">
            {(
              [
                ['today', '今天'],
                ['upcoming', '即将到期'],
                ['completed', '已完成'],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                className={`filter-chip ${tab === k ? 'active-soft' : ''}`}
                onClick={() => setViewFilter('tasks', k)}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        <div className="page-header-actions">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => navigate('/tasks/new')}
          >
            <Plus size={16} />
            <span>新建待办</span>
          </button>
        </div>
      </div>

      <div className="two-col-divided">
        {/* Task List */}
        <div className="demo-wb-5">
          {visibleTasks.length === 0 ? (
            <div className="card-subtle demo-wb-23">
              当前分组暂无待办
            </div>
          ) : (
            visibleTasks.map((task) => {
              const isSelected = selected?.id === task.id;
              return (
                <div
                  key={task.id}
                  onClick={() => setSelectedId(task.id)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                    padding: '13px 14px',
                    borderRadius: 12,
                    background: isSelected ? 'var(--bg-selected-warm)' : 'transparent',
                    border: isSelected ? '1px solid #EEDBD0' : '1px solid var(--border)',
                    cursor: 'pointer',
                  }}
                >
                  <div className="demo-wb-24">
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={task.completed}
                      aria-label={`切换完成状态：${task.title}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleTaskComplete(task.id);
                      }}
                      style={{
                        width: 20,
                        height: 20,
                        marginTop: 2,
                        borderRadius: 6,
                        border: task.completed
                          ? '1.5px solid var(--text-muted)'
                          : '1.5px solid var(--text-secondary)',
                        background: task.completed ? 'var(--text-muted)' : 'transparent',
                        color: '#FFFFFF',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                        padding: 0,
                      }}
                    >
                      {task.completed && <Check size={13} strokeWidth={2.5} />}
                    </button>
                    <div className="demo-wb-7">
                      <div
                        style={{
                          fontWeight: 600,
                          fontSize: 15,
                          color: task.completed ? 'var(--text-muted)' : 'var(--text-primary)',
                          textDecoration: task.completed ? 'line-through' : 'none',
                        }}
                      >
                        {task.title}
                      </div>
                      <div
                        className="tabular demo-wb-9"
                      >
                        {task.dueLabel}
                        {task.sourceRef ? ` · 来源：${task.sourceRef.label}` : ''}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="link-muted"
                    onClick={(e) => {
                      e.stopPropagation();
                      navigate(`/tasks/${task.id}/edit`);
                    }}
                    aria-label="编辑待办"
                  >
                    <ChevronRight size={16} />
                  </button>
                </div>
              );
            })
          )}
        </div>

        {/* Selected Task Detail */}
        {selected && (
          <div className="demo-wb-25">
            <div className="demo-wb-26">
              <h2 className="demo-wb-27">{selected.title}</h2>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => navigate(`/tasks/${selected.id}/edit`)}
              >
                编辑待办
              </button>
            </div>

            <div className="tabular demo-wb-28">
              截止时间：{selected.dueLabel} · 提醒：{selected.reminder}
            </div>

            {selected.sourceRef && (
              <div>
                <button
                  type="button"
                  className="pill pill-accent demo-wb-29"
                  onClick={() => navigate(selected.sourceRef!.route)}
                >
                  <span>来源：{selected.sourceRef.label}</span>
                  <ArrowUpRight size={14} />
                </button>
              </div>
            )}

            {selected.notes && (
              <div className="card-subtle demo-wb-28">
                {selected.notes}
              </div>
            )}

            <div>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => toggleTaskComplete(selected.id)}
              >
                {selected.completed ? '撤销完成' : '标记已完成'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

/* =========================================================
   05 待办详情与编辑 (复用新建空表单 & 编辑已有待办)
========================================================= */
export const TaskEditPage: React.FC = () => useLive() ? <LiveTaskEditor /> : <PrototypeTaskEditPage />;

const PrototypeTaskEditPage: React.FC = () => {
  const { taskId } = useParams<{ taskId?: string }>();
  const navigate = useNavigate();
  const { tasks, saveTask, deleteTask } = useAppStore();

  const existing = taskId ? tasks.find((t) => t.id === taskId) : undefined;
  const isNew = !existing;

  const [title, setTitle] = useState(existing?.title ?? '');
  const [dueLabel, setDueLabel] = useState(existing?.dueLabel ?? '11 月 19 日 17:00');
  const [dueBucket, setDueBucket] = useState<'today' | 'upcoming'>(existing?.dueBucket ?? 'today');
  const [reminder, setReminder] = useState(existing?.reminder ?? '提前 30 分钟');
  const [notes, setNotes] = useState(existing?.notes ?? '');

  if (taskId && !existing) return <div className="card-subtle"><p>待办不存在</p><button className="btn" onClick={() => navigate('/tasks')}>返回待办</button></div>;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    saveTask({
      id: existing?.id,
      title: title.trim(),
      dueLabel: dueLabel.trim() || '今天',
      dueBucket,
      reminder,
      completed: existing?.completed ?? false,
      notes: notes.trim() || undefined,
      sourceRef: existing?.sourceRef,
    });
    navigate('/tasks');
  };

  return (
    <div className="demo-wb-30">
      <div className="page-header">
        <div className="page-header-left">
          <button
            type="button"
            className="link-muted demo-wb-31"
            onClick={() => navigate('/tasks')}
          >
            <ArrowLeft size={15} />
            <span>返回待办</span>
          </button>
          <h1 className="page-title demo-wb-32">
            {isNew ? '新建待办' : '编辑待办'}
          </h1>
        </div>

        {!isNew && existing && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              deleteTask(existing.id);
              navigate('/tasks');
            }}
          >
            <Trash2 size={14} />
            <span>删除</span>
          </button>
        )}
      </div>

      <form onSubmit={handleSubmit} className="card">
        <div className="field">
          <label className="field-label" htmlFor="task-title">
            待办标题
          </label>
          <input
            id="task-title"
            className="input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="例如：看新版首页稿"
            required
          />
        </div>

        <div className="demo-wb-33">
          <div className="field">
            <label className="field-label" htmlFor="task-due">
              截止时间
            </label>
            <input
              id="task-due"
              className="input tabular"
              value={dueLabel}
              onChange={(e) => setDueLabel(e.target.value)}
            />
          </div>

          <div className="field">
            <label className="field-label" htmlFor="task-bucket">
              所属分组
            </label>
            <select
              id="task-bucket"
              className="select"
              value={dueBucket}
              onChange={(e) => setDueBucket(e.target.value as 'today' | 'upcoming')}
            >
              <option value="today">今天</option>
              <option value="upcoming">即将到期</option>
            </select>
          </div>
        </div>

        <div className="field">
          <label className="field-label" htmlFor="task-reminder">
            提醒
          </label>
          <select
            id="task-reminder"
            className="select"
            value={reminder}
            onChange={(e) => setReminder(e.target.value)}
          >
            <option value="提前 15 分钟">提前 15 分钟</option>
            <option value="提前 30 分钟">提前 30 分钟</option>
            <option value="提前 1 小时">提前 1 小时</option>
            <option value="提前 2 小时">提前 2 小时</option>
            <option value="不提醒">不提醒</option>
          </select>
        </div>

        {existing?.sourceRef && (
          <div className="field">
            <span className="field-label">来源消息 / 原文</span>
            <button
              type="button"
              className="card-accent demo-wb-34"
              onClick={() => navigate(existing.sourceRef!.route)}
            >
              <div>
                <div className="demo-wb-2">{existing.sourceRef.label}</div>
                <div className="demo-wb-35">
                  点击直接返回原文位置
                </div>
              </div>
              <ArrowUpRight size={16} color="var(--accent-text)" />
            </button>
          </div>
        )}

        <div className="field">
          <label className="field-label" htmlFor="task-notes">
            备注
          </label>
          <textarea
            id="task-notes"
            className="textarea"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="补充说明（选填）"
          />
        </div>

        <div className="demo-wb-36">
          <button type="button" className="btn" onClick={() => navigate('/tasks')}>
            取消
          </button>
          <button type="submit" className="btn btn-primary" disabled={!title.trim()}>
            保存
          </button>
        </div>
      </form>
    </div>
  );
};
