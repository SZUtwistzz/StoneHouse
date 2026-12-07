import { useLive, useResource, write, type Get } from '../live/api';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  INITIAL_APPS,
  INITIAL_ASSIGNMENTS,
  INITIAL_CATEGORIES,
  INITIAL_COLLECTIONS,
  INITIAL_CONNECTIONS,
  INITIAL_CONVERSATIONS,
  INITIAL_COURSES,
  INITIAL_DEVICES,
  INITIAL_DRAFTS,
  INITIAL_DRAFT_VERSIONS,
  INITIAL_EMAILS,
  INITIAL_EVENTS,
  INITIAL_FOOTPRINTS,
  INITIAL_HEALTH,
  INITIAL_IMPORT_SNAPSHOT,
  INITIAL_INBOX,
  INITIAL_JOURNALS,
  INITIAL_PORTFOLIO,
  INITIAL_SUBSCRIPTIONS,
  INITIAL_TASKS,
  INITIAL_TRANSACTIONS,
} from '../data/seedData';
import {
  formatAssignmentDeadlineBeijing,
  recoverLegacyTransactionDate,
} from '../utils/dateTime';
import type {
  Assignment,
  CampusImportSnapshot,
  ChatMessage,
  CollectionItem,
  ConnectionSource,
  Conversation,
  Course,
  EmailMessage,
  FootprintEntry,
  HealthRecord,
  HomelabApp,
  HomelabDevice,
  HomelabEvent,
  InboxItem,
  JournalEntry,
  MessageChannel,
  MobileTab,
  PortfolioItem,
  SubscriptionItem,
  TaskItem,
  TaskSourceRef,
  TransactionItem,
} from '../types/models';

export const STORAGE_KEY = 'stone_house_state_v1';
const ORIGIN_TAB_KEY = 'stone_house_mobile_origin_tab';

export interface PersistedState {
  courses: Course[];
  assignments: Assignment[];
  conversations: Conversation[];
  drafts: Record<string, string>;
  draftVersions: Record<string, number>;
  emails: EmailMessage[];
  inbox: InboxItem[];
  tasks: TaskItem[];
  categories: string[];
  collections: CollectionItem[];
  portfolio: PortfolioItem[];
  journals: JournalEntry[];
  footprints: FootprintEntry[];
  health: HealthRecord[];
  transactions: TransactionItem[];
  subscriptions: SubscriptionItem[];
  devices: HomelabDevice[];
  apps: HomelabApp[];
  events: HomelabEvent[];
  connections: ConnectionSource[];
  campusSyncedCount: number;
  campusTotalCount: number;
  campusFailedCourse: string | null;
  campusLastSync: string;
  campusSnapshotUpdatedAt: string;
  importSnapshot: CampusImportSnapshot;
  shortcutPlatform: 'auto' | 'mac' | 'win';
  readerFontSize: number;
  demoSimulateTimeout: boolean;
}

export type ToastTone = 'ok' | 'info' | 'warn' | 'danger';

export interface ToastMessage {
  id: string;
  text: string;
  tone: ToastTone;
  /** One short follow-up, such as 撤销; pressing it runs `run` and closes the toast. */
  action?: ToastAction;
  /** How long the toast stays, in ms; drawn as a thin bar that runs out when there is an action. */
  duration: number;
}

export interface ToastAction {
  label: string;
  run: () => void;
}

interface ConvertToTaskResult {
  task: TaskItem;
  alreadyExisted: boolean;
}

export interface CampusImportDiff {
  toAdd: Course[];
  duplicates: Course[];
}

export function computeCampusImportDiff(
  currentCourses: Course[],
  snapshotCourses: Course[]
): CampusImportDiff {
  const toAdd: Course[] = [];
  const duplicates: Course[] = [];
  for (const incoming of snapshotCourses) {
    const exists = currentCourses.some(
      (c) =>
        c.id === incoming.id ||
        (c.name === incoming.name &&
          c.dayOfWeek === incoming.dayOfWeek &&
          c.startTime === incoming.startTime)
    );
    if (exists) {
      duplicates.push(incoming);
    } else {
      toAdd.push(incoming);
    }
  }
  return { toAdd, duplicates };
}

export function channelToConnectionId(channel: MessageChannel): string {
  if (channel === 'wechat') return 'conn-wechat';
  if (channel === 'feishu') return 'conn-feishu';
  return 'conn-qq';
}

const CHANNEL_NAME_MAP: Record<MessageChannel, string> = {
  wechat: '微信',
  feishu: '飞书',
  qq: 'QQ',
};

/**
 * P0-D: Canonical composite source key including channel/account, thread, and message ID
 * so identical upstream message IDs across Feishu vs WeChat (or different threads) NEVER collide.
 */
export function buildTaskSourceKey(ref: TaskSourceRef): string {
  if (ref.type === 'message') {
    const acc = (ref.account ?? '').trim().toLowerCase();
    const tid = (ref.threadId ?? '').trim();
    const mid = (ref.messageId ?? ref.id).trim();
    return `message::${acc}::${tid}::${mid}`;
  }
  if (ref.type === 'email') {
    const acc = (ref.account ?? '').trim().toLowerCase();
    return `email::${acc}::${ref.id.trim()}`;
  }
  return `${ref.type}::${ref.id.trim()}`;
}

let pendingDemoSeq = 1;

interface AppContextValue extends PersistedState {
  // UI transient state
  toasts: ToastMessage[];
  /** Confirmation by default; pass a tone for waiting, partial or failed outcomes, and an action such as 撤销. */
  pushToast: (text: string, tone?: ToastTone, options?: { action?: ToastAction }) => string;
  dismissToast: (id: string) => void;
  searchModalOpen: boolean;
  setSearchModalOpen: (open: boolean) => void;
  pageIndexOpen: boolean;
  setPageIndexOpen: (open: boolean) => void;
  mobileOriginTab: MobileTab;
  setMobileOriginTab: (tab: MobileTab) => void;
  isMacDisplay: boolean;
  shortcutHint: string;
  recoveredInFlightOnBoot: number;

  // Scroll & filter restoration registry
  viewFilters: Record<string, string>;
  setViewFilter: (key: string, value: string) => void;
  collectionSelectedCategories: string[];
  setCollectionSelectedCategories: React.Dispatch<React.SetStateAction<string[]>>;
  collectionFormatFilter: 'all' | 'article' | 'video' | 'link-only';
  setCollectionFormatFilter: (format: 'all' | 'article' | 'video' | 'link-only') => void;
  selectedLedgerMonth: string;
  setSelectedLedgerMonth: (monthKey: string) => void;
  scrollPositions: React.MutableRefObject<Record<string, number>>;

  // Actions — Demo controls
  setDemoSimulateTimeout: (enabled: boolean) => void;

  // Actions — Campus
  updateAssignmentPersonalReminder: (assignmentId: string, reminder: string) => void;
  toggleAssignmentPersonalHandled: (assignmentId: string) => void;
  simulateDeadlineShift: (assignmentId: string, earlier: boolean) => void;
  updateCourseReminder: (courseId: string, minutes: number) => void;
  reauthorizeCampus: () => void;
  confirmCampusImport: () => CampusImportDiff;

  // Actions — Messages (draft versioning, idempotent send, permission guard, timeout/confirm)
  getChannelConnection: (channel: MessageChannel) => ConnectionSource | undefined;
  setDraft: (threadId: string, text: string) => void;
  sendingThreads: Record<string, boolean>;
  sendReply: (
    threadId: string,
    options?: { simulateTimeout?: boolean; delayMs?: number }
  ) => Promise<{
    status: 'sent' | 'pending_confirmation' | 'ignored' | 'blocked';
    reason?: string;
    message?: ChatMessage;
  }>;
  confirmPendingMessage: (threadId: string, messageId: string, outcome: 'sent' | 'failed') => void;
  retryFailedMessage: (threadId: string, messageId: string) => Promise<void>;
  ensurePendingDemoMessage: (threadId: string) => void;
  markThreadRead: (threadId: string) => void;

  // Actions — Inbox & Tasks (message-level idempotent convert-to-task)
  convertToTask: (payload: {
    title: string;
    dueLabel?: string;
    sourceRef: TaskSourceRef;
  }) => ConvertToTaskResult;
  snoozeInboxItem: (inboxId: string) => void;
  toggleTaskComplete: (taskId: string) => void;
  saveTask: (task: Omit<TaskItem, 'id'> & { id?: string }) => TaskItem;
  deleteTask: (taskId: string) => void;

  // Actions — Collection & Categories
  saveCollectionItem: (item: Omit<CollectionItem, 'id' | 'savedAt'> & { id?: string }) => CollectionItem;
  updateCollectionProgress: (itemId: string, progress: number, sectionIndex?: number) => void;
  updateCollectionNote: (itemId: string, note: string) => void;
  retryExtractLink: (itemId: string) => void;
  addCategory: (name: string) => boolean;
  renameCategory: (oldName: string, newName: string) => boolean;
  setReaderFontSize: (size: number) => void;

  // Actions — Portfolio
  addPortfolioItem: (payload: { name: string; link: string; role?: string; summary?: string }) => PortfolioItem;
  updatePortfolioItem: (id: string, payload: Partial<PortfolioItem>) => void;
  deletePortfolioItem: (id: string) => void;
  movePortfolioItem: (id: string, direction: 'up' | 'down') => void;

  // Actions — Life & Assets
  saveJournalEntry: (entry: Omit<JournalEntry, 'id' | 'updatedAt'> & { id?: string }) => JournalEntry;
  addFootprint: (place: string, detail: string, dateLabel?: string) => void;
  addHealthRecord: (steps: number, activeMinutes: number) => void;
  saveTransaction: (tx: Omit<TransactionItem, 'id'> & { id?: string }) => TransactionItem;
  saveSubscription: (sub: Omit<SubscriptionItem, 'id'> & { id?: string }) => SubscriptionItem;
  updateSubscriptionReminder: (
    subId: string,
    cycle: '每月' | '每年',
    reminderRule: string,
    nextRenewalDate: string
  ) => void;

  // Actions — Homelab & Settings
  resolveEvent: (eventId: string) => void;
  reauthorizeConnection: (connId: string) => void;
  updateConnectionState: (
    connId: string,
    patch: Partial<Pick<ConnectionSource, 'canRead' | 'canReplyAsSelf' | 'status' | 'replyScope' | 'lastSyncAt' | 'note'>>
  ) => void;
  setShortcutPlatform: (platform: 'auto' | 'mac' | 'win') => void;
  resetDemoData: () => void;
}

function getDefaultState(): PersistedState {
  return {
    courses: INITIAL_COURSES,
    assignments: INITIAL_ASSIGNMENTS,
    conversations: INITIAL_CONVERSATIONS,
    drafts: INITIAL_DRAFTS,
    draftVersions: INITIAL_DRAFT_VERSIONS,
    emails: INITIAL_EMAILS,
    inbox: INITIAL_INBOX,
    tasks: INITIAL_TASKS,
    categories: INITIAL_CATEGORIES,
    collections: INITIAL_COLLECTIONS,
    portfolio: INITIAL_PORTFOLIO,
    journals: INITIAL_JOURNALS,
    footprints: INITIAL_FOOTPRINTS,
    health: INITIAL_HEALTH,
    transactions: INITIAL_TRANSACTIONS,
    subscriptions: INITIAL_SUBSCRIPTIONS,
    devices: INITIAL_DEVICES,
    apps: INITIAL_APPS,
    events: INITIAL_EVENTS,
    connections: INITIAL_CONNECTIONS,
    campusSyncedCount: 5,
    campusTotalCount: 6,
    campusFailedCourse: '机器学习',
    campusLastSync: '12:40',
    campusSnapshotUpdatedAt: '11 月 15 日（初始快照）',
    importSnapshot: INITIAL_IMPORT_SNAPSHOT,
    shortcutPlatform: 'auto',
    readerFontSize: 16,
    demoSimulateTimeout: false,
  };
}

function loadStateWithRecovery(): { state: PersistedState; recoveredInFlight: number } {
  const defaults = getDefaultState();
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { state: defaults, recoveredInFlight: 0 };
    const parsed = JSON.parse(raw) as Partial<PersistedState>;

    // P0-1: Any persisted message left in 'sending' across page reload MUST transition to 'pending_confirmation'
    let recoveredInFlight = 0;
    const conversations = (parsed.conversations ?? defaults.conversations).map((conv) => ({
      ...conv,
      messages: conv.messages.map((m) => {
        if (m.status === 'sending') {
          recoveredInFlight += 1;
          return { ...m, status: 'pending_confirmation' as const };
        }
        return {
          ...m,
          clientMessageId: m.clientMessageId || `migrated-${m.id}`,
        };
      }),
    }));

    // P0-E: Recover original date & time from legacy v1 transactions without hardcoded 11-19 fallback
    const transactions = (parsed.transactions ?? defaults.transactions).map((tx) => {
      if (tx.dateIso && tx.monthKey) {
        return tx;
      }
      const recovered = recoverLegacyTransactionDate(tx.dateGroup, tx.timeLabel);
      return {
        ...tx,
        dateIso: tx.dateIso || recovered?.dateIso || '',
        monthKey: tx.monthKey || recovered?.monthKey || '2026-11',
      };
    });

    // P0-D: Backward-compatible migration for legacy v1 message-linked tasks
    const tasks = (parsed.tasks ?? defaults.tasks).map((task) => {
      if (!task.sourceRef || task.sourceRef.type !== 'message') return task;
      const ref = task.sourceRef;
      if (ref.messageId && ref.threadId && ref.account) return task;

      const candidateThreadId = ref.threadId || ref.id;
      const conv = conversations.find((c) => c.id === candidateThreadId);
      if (!conv) {
        // Cannot deterministically locate original thread: preserve original record untouched
        return task;
      }
      const receivedMsgs = conv.messages.filter((m) => m.sender === 'other');
      if (receivedMsgs.length === 1) {
        const orig = receivedMsgs[0];
        return {
          ...task,
          sourceRef: {
            ...ref,
            id: orig.id,
            account: ref.account || CHANNEL_NAME_MAP[conv.channel],
            threadId: conv.id,
            messageId: orig.id,
            route: `/messages/${conv.id}?highlightMessage=${orig.id}`,
          },
        };
      }
      // Ambiguous multi-message legacy task: enrich account/threadId if determinable without fabricating messageId
      return {
        ...task,
        sourceRef: {
          ...ref,
          account: ref.account || CHANNEL_NAME_MAP[conv.channel],
          threadId: ref.threadId || conv.id,
        },
      };
    });

    // P1-A: Normalize assignment display labels from ISO using Asia/Shanghai
    const assignments = (parsed.assignments ?? defaults.assignments).map((asg) => {
      if (!asg.sourceDeadlineIso) return asg;
      const formatted = formatAssignmentDeadlineBeijing(asg.sourceDeadlineIso);
      return {
        ...asg,
        sourceDeadlineDisplay: formatted.full,
        sourceDeadlineShort: formatted.short,
      };
    });

    return {
      state: {
        ...defaults,
        ...parsed,
        assignments,
        conversations,
        tasks,
        transactions,
        draftVersions: parsed.draftVersions ?? defaults.draftVersions,
        importSnapshot: parsed.importSnapshot ?? defaults.importSnapshot,
      },
      recoveredInFlight,
    };
  } catch {
    return { state: defaults, recoveredInFlight: 0 };
  }
}

function detectIsMac(): boolean {
  if (typeof navigator === 'undefined') return true;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
}

function loadOriginTab(): MobileTab {
  try {
    const v = window.sessionStorage.getItem(ORIGIN_TAB_KEY);
    if (v === 'today' || v === 'inbox' || v === 'housebot' || v === 'messages' || v === 'more') return v;
  } catch {
    // ignore
  }
  return 'today';
}

const AppContext = createContext<AppContextValue | null>(null);

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const live = useLive();
  const settings = useResource<Get<'/v1/settings'>>(live ? '/v1/settings' : null);
  const bootRef = useRef<{ state: PersistedState; recoveredInFlight: number } | null>(null);
  if (!bootRef.current) {
    bootRef.current = live ? { state: getDefaultState(), recoveredInFlight: 0 } : loadStateWithRecovery();
  }

  const [state, setState] = useState<PersistedState>(bootRef.current.state);
  const stateRef = useRef<PersistedState>(state);
  stateRef.current = state;

  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [searchModalOpen, setSearchModalOpen] = useState(false);
  const [pageIndexOpen, setPageIndexOpen] = useState(false);
  const [mobileOriginTabState, setMobileOriginTabState] = useState<MobileTab>(() => loadOriginTab());
  const [sendingThreads, setSendingThreads] = useState<Record<string, boolean>>({});
  const [viewFilters, setViewFiltersState] = useState<Record<string, string>>({});
  const [collectionSelectedCategories, setCollectionSelectedCategories] = useState<string[]>([]);
  const [collectionFormatFilter, setCollectionFormatFilter] = useState<
    'all' | 'article' | 'video' | 'link-only'
  >('all');
  const [selectedLedgerMonth, setSelectedLedgerMonth] = useState<string>('2026-11');

  const sendingLocksRef = useRef<Set<string>>(new Set());
  const scrollPositions = useRef<Record<string, number>>({});

  const setMobileOriginTab = useCallback((tab: MobileTab) => {
    setMobileOriginTabState(tab);
    try {
      window.sessionStorage.setItem(ORIGIN_TAB_KEY, tab);
    } catch {
      // ignore
    }
  }, []);

  // Persist to localStorage on every state change
  useEffect(() => {
    if (live) return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // ignore storage quota errors
    }
  }, [state, live]);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback((text: string, tone: ToastTone = 'ok', options: { action?: ToastAction } = {}) => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    // Warnings, failures and toasts that offer an action stay long enough to be read and used.
    const duration = options.action || (tone !== 'ok' && tone !== 'info') ? 5200 : 3200;
    setToasts((prev) => [...prev.slice(-2), { id, text, tone, action: options.action, duration }]);
    window.setTimeout(() => dismissToast(id), duration);
    return id;
  }, [dismissToast]);

  // Notify if an in-flight message was recovered into pending_confirmation on page reload
  useEffect(() => {
    if (bootRef.current && bootRef.current.recoveredInFlight > 0) {
      pushToast('检测到上次刷新前有在途消息，已自动转为「结果待确认」，请先核对原会话', 'warn');
    }
  }, [pushToast]);

  const setViewFilter = useCallback((key: string, value: string) => {
    setViewFiltersState((prev) => ({ ...prev, [key]: value }));
  }, []);

  const setDemoSimulateTimeout = useCallback((enabled: boolean) => {
    setState((prev) => ({ ...prev, demoSimulateTimeout: enabled }));
  }, []);

  const shortcutPlatform = live ? (settings.data?.shortcutPlatform ?? 'auto') : state.shortcutPlatform;
  const isMacDisplay = useMemo(() => {
    if (shortcutPlatform === 'mac') return true;
    if (shortcutPlatform === 'win') return false;
    return detectIsMac();
  }, [shortcutPlatform]);

  const shortcutHint = isMacDisplay ? '⌘ K' : 'Ctrl+K';

  // --- Campus actions ---
  const updateAssignmentPersonalReminder = useCallback(
    (assignmentId: string, reminder: string) => {
      setState((prev) => ({
        ...prev,
        assignments: prev.assignments.map((a) =>
          a.id === assignmentId
            ? {
                ...a,
                personalReminder: reminder,
              }
            : a
        ),
      }));
      pushToast(`已更新个人提醒：${reminder}（课程源截止时间不变）`);
    },
    [pushToast]
  );

  const toggleAssignmentPersonalHandled = useCallback(
    (assignmentId: string) => {
      setState((prev) => ({
        ...prev,
        assignments: prev.assignments.map((a) =>
          a.id === assignmentId ? { ...a, personalHandled: !a.personalHandled } : a
        ),
      }));
      pushToast('已更新个人标记，畅课提交状态以平台同步为准');
    },
    [pushToast]
  );

  const simulateDeadlineShift = useCallback(
    (assignmentId: string, earlier: boolean) => {
      setState((prev) => ({
        ...prev,
        assignments: prev.assignments.map((a) => {
          if (a.id !== assignmentId) return a;
          if (earlier) {
            return {
              ...a,
              sourceDeadlineIso: '2026-11-19T13:50:00+08:00',
              sourceDeadlineDisplay: '11 月 19 日 13:50',
              sourceDeadlineShort: '今天 13:50',
              previousDeadlineDisplay: '11 月 19 日 23:59',
              deadlineAdjusted: true,
            };
          }
          return {
            ...a,
            sourceDeadlineIso: '2026-11-19T23:59:00+08:00',
            sourceDeadlineDisplay: '11 月 19 日 23:59',
            sourceDeadlineShort: '今晚 23:59',
            previousDeadlineDisplay: '11 月 17 日 23:59',
            deadlineAdjusted: true,
          };
        }),
      }));
      pushToast(
        earlier
          ? '已模拟教师改期至 13:50，双端首页与搜索将同步更新'
          : '已恢复源截止时间为北京时间 11 月 19 日 23:59'
      );
    },
    [pushToast]
  );

  const updateCourseReminder = useCallback(
    (courseId: string, minutes: number) => {
      setState((prev) => ({
        ...prev,
        courses: prev.courses.map((c) =>
          c.id === courseId ? { ...c, reminderMinutes: minutes } : c
        ),
      }));
      pushToast(`已设置上课提醒：提前 ${minutes} 分钟`);
    },
    [pushToast]
  );

  const reauthorizeCampus = useCallback(() => {
    setState((prev) => ({
      ...prev,
      campusSyncedCount: 6,
      campusFailedCourse: null,
      campusLastSync: '刚刚',
      connections: prev.connections.map((c) =>
        c.id === 'conn-changke'
          ? {
              ...c,
              status: '正常',
              readScope: '读取课程与作业（6/6 门课已同步）',
              lastSyncAt: '刚刚',
              note: '全部 6 门课程作业已同步完成（演示环境）。',
            }
          : c
      ),
    }));
    pushToast('畅课授权已更新，6/6 门课同步完成');
  }, [pushToast]);

  // P0-5: Real diff calculation & writing imported courses into timetable, independent of Changke sync time
  const confirmCampusImport = useCallback((): CampusImportDiff => {
    const current = stateRef.current;
    const diff = computeCampusImportDiff(current.courses, current.importSnapshot.courses);

    setState((prev) => {
      const innerDiff = computeCampusImportDiff(prev.courses, prev.importSnapshot.courses);
      return {
        ...prev,
        courses: [...prev.courses, ...innerDiff.toAdd],
        campusSnapshotUpdatedAt: '刚刚（秋季学期.ics 文件快照）',
        importSnapshot: {
          ...prev.importSnapshot,
          lastImportedAt: '刚刚',
        },
      };
    });

    if (diff.toAdd.length > 0) {
      pushToast(`已导入课表快照：新增 ${diff.toAdd.length} 门课，合并 ${diff.duplicates.length} 项重复`);
    } else {
      pushToast(`课表已是最新快照：新增 0 门课，合并 ${diff.duplicates.length} 项重复`);
    }
    return diff;
  }, [pushToast]);

  // --- Messages actions ---
  const getChannelConnection = useCallback((channel: MessageChannel) => {
    const cid = channelToConnectionId(channel);
    return stateRef.current.connections.find((c) => c.id === cid);
  }, []);

  const setDraft = useCallback((threadId: string, text: string) => {
    setState((prev) => ({
      ...prev,
      drafts: {
        ...prev.drafts,
        [threadId]: text,
      },
      draftVersions: {
        ...prev.draftVersions,
        [threadId]: (prev.draftVersions[threadId] ?? 0) + 1,
      },
    }));
  }, []);

  const markThreadRead = useCallback((threadId: string) => {
    setState((prev) => ({
      ...prev,
      conversations: prev.conversations.map((c) =>
        c.id === threadId ? { ...c, unreadCount: 0 } : c
      ),
    }));
  }, []);

  const sendReply = useCallback(
    async (threadId: string, options?: { simulateTimeout?: boolean; delayMs?: number }) => {
      const snapshot = stateRef.current;
      const conv = snapshot.conversations.find((c) => c.id === threadId);
      if (!conv) {
        return { status: 'ignored' as const, reason: 'thread_not_found' };
      }

      // P0-2: Strictly verify channel permission & connection health at send time
      const conn = snapshot.connections.find((c) => c.id === channelToConnectionId(conv.channel));
      if (!conn || !conn.canReplyAsSelf || conn.status !== '正常') {
        const reason =
          !conn || conn.status !== '正常'
            ? `${conn?.name ?? '渠道'}授权状态异常（${conn?.status ?? '未连接'}），无法发送，草稿已保留`
            : `${conn.name}当前仅授予只读权限，未开放本人回复，草稿已保留`;
        pushToast(reason, 'warn');
        return { status: 'blocked' as const, reason };
      }

      // P0-1: In-flight idempotency lock
      if (sendingLocksRef.current.has(threadId)) {
        return { status: 'ignored' as const, reason: 'in_flight' };
      }

      const draftText = (snapshot.drafts[threadId] ?? '').trim();
      const draftVersionAtSend = snapshot.draftVersions[threadId] ?? 0;
      if (!draftText) {
        return { status: 'ignored' as const, reason: 'empty_draft' };
      }

      // P0-1: Block duplicate resend of a message that is already pending_confirmation or sending
      const duplicatePending = conv.messages.find(
        (m) =>
          m.sender === 'me' &&
          (m.status === 'pending_confirmation' || m.status === 'sending') &&
          (m.draftVersion === draftVersionAtSend || m.content.trim() === draftText)
      );
      if (duplicatePending) {
        pushToast('该条回复正在等待平台确认结果，请先核对原会话，不重复发送', 'warn');
        return { status: 'ignored' as const, reason: 'duplicate_pending', message: duplicatePending };
      }

      // P0-B: If a failed message already exists for this exact draft version/content, retry THAT SAME message in place!
      const matchingFailed = conv.messages.find(
        (m) =>
          m.sender === 'me' &&
          m.status === 'failed' &&
          (m.draftVersion === draftVersionAtSend || m.content.trim() === draftText)
      );

      sendingLocksRef.current.add(threadId);
      setSendingThreads((prev) => ({ ...prev, [threadId]: true }));

      let msgId: string;
      let activeMessage: ChatMessage;

      if (matchingFailed) {
        // Reuse original id & clientMessageId — zero duplicate bubbles!
        msgId = matchingFailed.id;
        activeMessage = {
          ...matchingFailed,
          status: 'sending',
          draftVersion: draftVersionAtSend,
        };
        setState((prev) => ({
          ...prev,
          conversations: prev.conversations.map((c) =>
            c.id === threadId
              ? {
                  ...c,
                  messages: c.messages.map((m) => (m.id === msgId ? activeMessage : m)),
                }
              : c
          ),
        }));
      } else {
        const clientMessageId = `cmsg-${threadId}-${draftVersionAtSend}-${Date.now()}`;
        msgId = `msg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        activeMessage = {
          id: msgId,
          clientMessageId,
          threadId,
          sender: 'me',
          senderName: '我',
          content: draftText,
          timestamp: '14:32',
          status: 'sending',
          draftVersion: draftVersionAtSend,
        };

        setState((prev) => ({
          ...prev,
          conversations: prev.conversations.map((c) => {
            if (c.id !== threadId) return c;
            if (c.messages.some((m) => m.clientMessageId === clientMessageId)) return c;
            return {
              ...c,
              preview: draftText,
              timeLabel: '14:32',
              unreadCount: 0,
              messages: [...c.messages, activeMessage],
            };
          }),
        }));
      }

      const waitMs = options?.delayMs ?? 280;
      await new Promise((resolve) => window.setTimeout(resolve, waitMs));

      const shouldTimeout = options?.simulateTimeout ?? stateRef.current.demoSimulateTimeout;
      const finalStatus: 'pending_confirmation' | 'sent' = shouldTimeout
        ? 'pending_confirmation'
        : 'sent';

      setState((prev) => {
        const shouldClearDraft =
          finalStatus === 'sent' && (prev.draftVersions[threadId] ?? 0) === draftVersionAtSend;
        return {
          ...prev,
          drafts: shouldClearDraft ? { ...prev.drafts, [threadId]: '' } : prev.drafts,
          conversations: prev.conversations.map((c) => {
            if (c.id !== threadId) return c;
            return {
              ...c,
              messages: c.messages.map((m) =>
                m.id === msgId ? { ...m, status: finalStatus } : m
              ),
            };
          }),
        };
      });

      sendingLocksRef.current.delete(threadId);
      setSendingThreads((prev) => ({ ...prev, [threadId]: false }));

      if (shouldTimeout) {
        pushToast('请求超时：发送结果待确认，草稿已保留，请先核对原会话', 'warn');
      } else {
        pushToast(matchingFailed ? '重试成功，原消息已更新为「已发送」' : '平台已确认，消息已发送');
      }

      return {
        status: finalStatus,
        message: { ...activeMessage, status: finalStatus },
      };
    },
    [pushToast]
  );

  // P0-1: Per-message confirmation & draft-version-safe cleanup
  const confirmPendingMessage = useCallback(
    (threadId: string, messageId: string, outcome: 'sent' | 'failed') => {
      setState((prev) => {
        const conv = prev.conversations.find((c) => c.id === threadId);
        const target = conv?.messages.find((m) => m.id === messageId);
        if (!target || target.status !== 'pending_confirmation') return prev;

        // Only clear draft if outcome is 'sent' AND draft hasn't been edited to a newer message B
        const currentVersion = prev.draftVersions[threadId] ?? 0;
        const shouldClearDraft =
          outcome === 'sent' &&
          target.draftVersion !== undefined &&
          currentVersion === target.draftVersion;

        return {
          ...prev,
          drafts: shouldClearDraft ? { ...prev.drafts, [threadId]: '' } : prev.drafts,
          conversations: prev.conversations.map((c) =>
            c.id === threadId
              ? {
                  ...c,
                  messages: c.messages.map((m) =>
                    m.id === messageId ? { ...m, status: outcome } : m
                  ),
                }
              : c
          ),
        };
      });
      pushToast(
        outcome === 'sent'
          ? '已核对原会话：平台确认该条消息已发送'
          : '已核对原会话：确认该条消息发送失败，可安全重试'
      );
    },
    [pushToast]
  );

  // P0-1 & P0-2: Only explicitly failed messages can retry, preserving clientMessageId & checking permissions
  const retryFailedMessage = useCallback(
    async (threadId: string, messageId: string) => {
      if (sendingLocksRef.current.has(threadId)) return;
      const snapshot = stateRef.current;
      const conv = snapshot.conversations.find((c) => c.id === threadId);
      const target = conv?.messages.find((m) => m.id === messageId);
      if (!conv || !target || target.status !== 'failed') return;

      const conn = snapshot.connections.find((c) => c.id === channelToConnectionId(conv.channel));
      if (!conn || !conn.canReplyAsSelf || conn.status !== '正常') {
        pushToast(`${conn?.name ?? '渠道'}当前无法本人发送，请先前往连接管理检查权限`, 'warn');
        return;
      }

      sendingLocksRef.current.add(threadId);
      setSendingThreads((prev) => ({ ...prev, [threadId]: true }));

      setState((prev) => ({
        ...prev,
        conversations: prev.conversations.map((c) =>
          c.id === threadId
            ? {
                ...c,
                messages: c.messages.map((m) =>
                  m.id === messageId ? { ...m, status: 'sending' } : m
                ),
              }
            : c
        ),
      }));

      await new Promise((resolve) => window.setTimeout(resolve, 240));

      setState((prev) => {
        const currentVersion = prev.draftVersions[threadId] ?? 0;
        const shouldClearDraft =
          target.draftVersion !== undefined && currentVersion === target.draftVersion;
        return {
          ...prev,
          drafts: shouldClearDraft ? { ...prev.drafts, [threadId]: '' } : prev.drafts,
          conversations: prev.conversations.map((c) =>
            c.id === threadId
              ? {
                  ...c,
                  messages: c.messages.map((m) =>
                    m.id === messageId ? { ...m, status: 'sent' } : m
                  ),
                }
              : c
          ),
        };
      });

      sendingLocksRef.current.delete(threadId);
      setSendingThreads((prev) => ({ ...prev, [threadId]: false }));
      pushToast('重试成功，原消息已更新为「已发送」');
    },
    [pushToast]
  );

  // P0-C: Demo pending message is strictly isolated from user's draft and uses unique IDs across multiple entries
  const ensurePendingDemoMessage = useCallback((threadId: string) => {
    setState((prev) => {
      const conv = prev.conversations.find((c) => c.id === threadId);
      if (!conv) return prev;
      const alreadyPending = conv.messages.some((m) => m.status === 'pending_confirmation');
      if (alreadyPending) return prev;
      const seq = pendingDemoSeq++;
      const demoContent = '我会在下午五点前给你反馈。（待确认演示样例）';
      const demoMsg: ChatMessage = {
        id: `msg-pending-demo-${threadId}-${seq}-${Date.now()}`,
        clientMessageId: `cmsg-pending-demo-${threadId}-${seq}-${Date.now()}`,
        threadId,
        sender: 'me',
        senderName: '我',
        content: demoContent,
        timestamp: '14:32',
        status: 'pending_confirmation',
        // Explicitly undefined draftVersion so confirming/retrying demo NEVER touches user's real draft!
        draftVersion: undefined,
      };
      return {
        ...prev,
        // Never overwrite prev.drafts or prev.draftVersions!
        conversations: prev.conversations.map((c) =>
          c.id === threadId
            ? { ...c, preview: demoContent, timeLabel: '14:32', messages: [...c.messages, demoMsg] }
            : c
        ),
      };
    });
  }, []);

  // --- P0-D: Composite source key dedup (account + threadId + messageId) ---
  const convertToTask = useCallback(
    (payload: { title: string; dueLabel?: string; sourceRef: TaskSourceRef }): ConvertToTaskResult => {
      const targetKey = buildTaskSourceKey(payload.sourceRef);
      const existing = stateRef.current.tasks.find((t) => {
        if (!t.sourceRef) return false;
        return buildTaskSourceKey(t.sourceRef) === targetKey;
      });
      if (existing) {
        pushToast(`已存在关联待办「${existing.title}」，直接为你打开`);
        return { task: existing, alreadyExisted: true };
      }

      const created: TaskItem = {
        id: `task-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        title: payload.title,
        dueLabel: payload.dueLabel ?? '11 月 19 日 17:00',
        dueBucket: 'today',
        reminder: '提前 30 分钟',
        completed: false,
        sourceRef: payload.sourceRef,
      };
      setState((prev) => ({
        ...prev,
        tasks: [created, ...prev.tasks],
      }));
      pushToast(`已转为待办「${created.title}」并定位原文来源`);
      return { task: created, alreadyExisted: false };
    },
    [pushToast]
  );

  const snoozeInboxItem = useCallback(
    (inboxId: string) => {
      setState((prev) => ({
        ...prev,
        inbox: prev.inbox.map((item) =>
          item.id === inboxId
            ? { ...item, status: item.status === 'snoozed' ? 'pending' : 'snoozed' }
            : item
        ),
      }));
      pushToast('已更新收件箱分拣状态');
    },
    [pushToast]
  );

  const toggleTaskComplete = useCallback((taskId: string) => {
    setState((prev) => ({
      ...prev,
      tasks: prev.tasks.map((t) => (t.id === taskId ? { ...t, completed: !t.completed } : t)),
    }));
  }, []);

  const saveTask = useCallback(
    (taskInput: Omit<TaskItem, 'id'> & { id?: string }): TaskItem => {
      if (taskInput.id) {
        const updated: TaskItem = { ...taskInput, id: taskInput.id };
        setState((prev) => ({
          ...prev,
          tasks: prev.tasks.map((t) => (t.id === updated.id ? updated : t)),
        }));
        pushToast('待办已保存');
        return updated;
      }
      const created: TaskItem = {
        ...taskInput,
        id: `task-${Date.now()}`,
      };
      setState((prev) => ({
        ...prev,
        tasks: [created, ...prev.tasks],
      }));
      pushToast('已新建待办');
      return created;
    },
    [pushToast]
  );

  const deleteTask = useCallback(
    (taskId: string) => {
      setState((prev) => ({
        ...prev,
        tasks: prev.tasks.filter((t) => t.id !== taskId),
      }));
      pushToast('已删除待办');
    },
    [pushToast]
  );

  // --- Collection actions ---
  const saveCollectionItem = useCallback(
    (itemInput: Omit<CollectionItem, 'id' | 'savedAt'> & { id?: string }): CollectionItem => {
      if (itemInput.id) {
        const existing = stateRef.current.collections.find((c) => c.id === itemInput.id);
        const updated: CollectionItem = {
          ...(existing ?? { savedAt: '今天' }),
          ...itemInput,
          id: itemInput.id,
          savedAt: existing?.savedAt ?? '今天',
        };
        setState((prev) => ({
          ...prev,
          collections: prev.collections.map((c) => (c.id === updated.id ? updated : c)),
        }));
        pushToast('收藏已更新');
        return updated;
      }

      const normUrl = itemInput.url.trim().replace(/\/+$/, '');
      const duplicate = stateRef.current.collections.find(
        (c) => c.url.trim().replace(/\/+$/, '') === normUrl && normUrl.length > 0
      );
      if (duplicate) {
        const merged: CollectionItem = {
          ...duplicate,
          title: itemInput.title || duplicate.title,
          categories: Array.from(new Set([...duplicate.categories, ...itemInput.categories])),
          personalNote: itemInput.personalNote || duplicate.personalNote,
        };
        setState((prev) => ({
          ...prev,
          collections: prev.collections.map((c) => (c.id === duplicate.id ? merged : c)),
        }));
        pushToast('检测到相同链接，已定位并更新原有收藏');
        return merged;
      }

      const created: CollectionItem = {
        ...itemInput,
        id: `col-${Date.now()}`,
        savedAt: '今天',
        readProgress: itemInput.format === 'article' ? 0 : undefined,
        readSectionIndex: itemInput.format === 'article' ? 0 : undefined,
        articleSections:
          itemInput.format === 'article'
            ? [
                {
                  heading: '正文摘要',
                  paragraphs: [
                    itemInput.summary || '已在 Stone House 内提取正文，支持调整字号并记住阅读位置。',
                  ],
                },
              ]
            : undefined,
      };
      setState((prev) => ({
        ...prev,
        collections: [created, ...prev.collections],
      }));
      pushToast(`已保存收藏「${created.title}」`);
      return created;
    },
    [pushToast]
  );

  const updateCollectionProgress = useCallback(
    (itemId: string, progress: number, sectionIndex?: number) => {
      setState((prev) => ({
        ...prev,
        collections: prev.collections.map((c) =>
          c.id === itemId
            ? {
                ...c,
                readProgress: Math.max(0, Math.min(100, Math.round(progress))),
                readSectionIndex: sectionIndex !== undefined ? sectionIndex : c.readSectionIndex,
              }
            : c
        ),
      }));
    },
    []
  );

  const updateCollectionNote = useCallback(
    (itemId: string, note: string) => {
      setState((prev) => ({
        ...prev,
        collections: prev.collections.map((c) => (c.id === itemId ? { ...c, personalNote: note } : c)),
      }));
      pushToast('个人备注已保存');
    },
    [pushToast]
  );

  const retryExtractLink = useCallback(
    (itemId: string) => {
      const target = stateRef.current.collections.find((c) => c.id === itemId);
      pushToast(`已重新尝试读取「${target?.title ?? '链接'}」：目标站点仍需登录，保留来源与备注`, 'warn');
    },
    [pushToast]
  );

  const addCategory = useCallback(
    (name: string) => {
      const trimmed = name.trim();
      if (!trimmed || stateRef.current.categories.includes(trimmed)) return false;
      setState((prev) => ({ ...prev, categories: [...prev.categories, trimmed] }));
      pushToast(`已新建分类「${trimmed}」`);
      return true;
    },
    [pushToast]
  );

  const renameCategory = useCallback(
    (oldName: string, newName: string) => {
      const trimmed = newName.trim();
      if (!trimmed || trimmed === oldName || stateRef.current.categories.includes(trimmed)) return false;
      setState((prev) => ({
        ...prev,
        categories: prev.categories.map((c) => (c === oldName ? trimmed : c)),
        collections: prev.collections.map((item) => ({
          ...item,
          categories: item.categories.map((cat) => (cat === oldName ? trimmed : cat)),
        })),
      }));
      pushToast(`已将分类「${oldName}」重命名为「${trimmed}」`);
      return true;
    },
    [pushToast]
  );

  const setReaderFontSize = useCallback((size: number) => {
    setState((prev) => ({ ...prev, readerFontSize: Math.max(13, Math.min(22, size)) }));
  }, []);

  // --- Portfolio actions ---
  const addPortfolioItem = useCallback(
    (payload: { name: string; link: string; role?: string; summary?: string }): PortfolioItem => {
      const created: PortfolioItem = {
        id: `proj-${Date.now()}`,
        name: payload.name.trim(),
        link: payload.link.trim(),
        role: payload.role?.trim() || undefined,
        summary: payload.summary?.trim() || undefined,
        createdAt: '11 月 19 日',
      };
      setState((prev) => ({
        ...prev,
        portfolio: [created, ...prev.portfolio],
      }));
      pushToast(`已保存作品「${created.name}」`);
      return created;
    },
    [pushToast]
  );

  const updatePortfolioItem = useCallback(
    (id: string, payload: Partial<PortfolioItem>) => {
      setState((prev) => ({
        ...prev,
        portfolio: prev.portfolio.map((p) => (p.id === id ? { ...p, ...payload } : p)),
      }));
      pushToast('作品记录已更新');
    },
    [pushToast]
  );

  const deletePortfolioItem = useCallback(
    (id: string) => {
      setState((prev) => ({
        ...prev,
        portfolio: prev.portfolio.filter((p) => p.id !== id),
      }));
      pushToast('已移除作品');
    },
    [pushToast]
  );

  const movePortfolioItem = useCallback((id: string, direction: 'up' | 'down') => {
    setState((prev) => {
      const idx = prev.portfolio.findIndex((p) => p.id === id);
      if (idx === -1) return prev;
      const target = direction === 'up' ? idx - 1 : idx + 1;
      if (target < 0 || target >= prev.portfolio.length) return prev;
      const next = [...prev.portfolio];
      const [moved] = next.splice(idx, 1);
      next.splice(target, 0, moved);
      return { ...prev, portfolio: next };
    });
  }, []);

  // --- Life & Assets actions ---
  const saveJournalEntry = useCallback(
    (entryInput: Omit<JournalEntry, 'id' | 'updatedAt'> & { id?: string }): JournalEntry => {
      const nowTime = '刚刚';
      if (entryInput.id) {
        const updated: JournalEntry = { ...entryInput, id: entryInput.id, updatedAt: nowTime };
        setState((prev) => ({
          ...prev,
          journals: prev.journals.map((j) => (j.id === updated.id ? updated : j)),
        }));
        return updated;
      }
      const created: JournalEntry = {
        ...entryInput,
        id: `jrn-${Date.now()}`,
        updatedAt: nowTime,
      };
      setState((prev) => ({
        ...prev,
        journals: [created, ...prev.journals],
      }));
      return created;
    },
    []
  );

  const addFootprint = useCallback(
    (place: string, detail: string, dateLabel = '11 月 19 日') => {
      const created: FootprintEntry = {
        id: `fp-${Date.now()}`,
        dateLabel,
        place: place.trim(),
        detail: detail.trim() || '个人记录',
        source: '手动记录',
      };
      setState((prev) => ({ ...prev, footprints: [created, ...prev.footprints] }));
      pushToast(`已添加足迹「${created.place}」`);
    },
    [pushToast]
  );

  const addHealthRecord = useCallback(
    (steps: number, activeMinutes: number) => {
      setState((prev) => ({
        ...prev,
        health: prev.health.map((h) =>
          h.id === 'h-thu' ? { ...h, steps, activeMinutes, source: '手动记录' } : h
        ),
      }));
      pushToast('已更新今日手动健康记录');
    },
    [pushToast]
  );

  const saveTransaction = useCallback(
    (txInput: Omit<TransactionItem, 'id'> & { id?: string }): TransactionItem => {
      if (txInput.id) {
        const updated: TransactionItem = { ...txInput, id: txInput.id };
        setState((prev) => ({
          ...prev,
          transactions: prev.transactions.map((t) => (t.id === updated.id ? updated : t)),
        }));
        pushToast('账单已更新');
        return updated;
      }
      const created: TransactionItem = {
        ...txInput,
        id: `tx-${Date.now()}`,
      };
      setState((prev) => ({
        ...prev,
        transactions: [created, ...prev.transactions],
      }));
      pushToast('已保存记账记录');
      return created;
    },
    [pushToast]
  );

  const saveSubscription = useCallback(
    (subInput: Omit<SubscriptionItem, 'id'> & { id?: string }): SubscriptionItem => {
      if (subInput.id) {
        const updated: SubscriptionItem = { ...subInput, id: subInput.id };
        setState((prev) => ({
          ...prev,
          subscriptions: prev.subscriptions.map((s) => (s.id === updated.id ? updated : s)),
        }));
        pushToast('订阅记录已更新（不触发扣款）');
        return updated;
      }
      const created: SubscriptionItem = {
        ...subInput,
        id: `sub-${Date.now()}`,
      };
      setState((prev) => ({
        ...prev,
        subscriptions: [...prev.subscriptions, created],
      }));
      pushToast('已添加订阅提醒记录（不触发扣款）');
      return created;
    },
    [pushToast]
  );

  const updateSubscriptionReminder = useCallback(
    (subId: string, cycle: '每月' | '每年', reminderRule: string, nextRenewalDate: string) => {
      setState((prev) => ({
        ...prev,
        subscriptions: prev.subscriptions.map((s) =>
          s.id === subId ? { ...s, cycle, reminderRule, nextRenewalDate } : s
        ),
      }));
      pushToast('已保存续费提醒（仅更新个人记录，不会产生扣款）');
    },
    [pushToast]
  );

  // --- Homelab & Settings actions ---
  const resolveEvent = useCallback(
    (eventId: string) => {
      setState((prev) => ({
        ...prev,
        events: prev.events.map((ev) =>
          ev.id === eventId
            ? {
                ...ev,
                status: 'recovered',
                recoveredAt: '14:35',
                timeline: [
                  ...ev.timeline,
                  { time: '14:35', label: '14:35 已恢复', detail: '手动确认告警已处理恢复' },
                ],
              }
            : ev
        ),
      }));
      pushToast('告警已移入已恢复历史，待处理计数已更新');
    },
    [pushToast]
  );

  const reauthorizeConnection = useCallback(
    (connId: string) => {
      if (connId === 'conn-changke') {
        reauthorizeCampus();
        return;
      }
      setState((prev) => ({
        ...prev,
        connections: prev.connections.map((c) =>
          c.id === connId
            ? {
                ...c,
                status: '正常',
                canRead: true,
                canReplyAsSelf: c.category === 'chat' || c.category === 'email' ? true : c.canReplyAsSelf,
                replyScope:
                  c.category === 'chat' ? '以本人身份回复' : c.replyScope,
                lastSyncAt: '刚刚',
              }
            : c
        ),
      }));
      pushToast('已恢复连接授权状态（演示模式）');
    },
    [reauthorizeCampus, pushToast]
  );

  const updateConnectionState = useCallback(
    (
      connId: string,
      patch: Partial<Pick<ConnectionSource, 'canRead' | 'canReplyAsSelf' | 'status' | 'replyScope' | 'lastSyncAt' | 'note'>>
    ) => {
      setState((prev) => ({
        ...prev,
        connections: prev.connections.map((c) => (c.id === connId ? { ...c, ...patch } : c)),
      }));
    },
    []
  );

  const setShortcutPlatform = useCallback((platform: 'auto' | 'mac' | 'win') => {
    if (live) {
      void write('PATCH', '/v1/settings', { shortcutPlatform: platform }).catch((error: Error) => pushToast(error.message, 'danger'));
    } else {
      setState((prev) => ({ ...prev, shortcutPlatform: platform }));
    }
  }, [live, pushToast]);

  const resetDemoData = useCallback(() => {
    window.localStorage.removeItem(STORAGE_KEY);
    setCollectionSelectedCategories([]);
    setCollectionFormatFilter('all');
    setSelectedLedgerMonth('2026-11');
    setViewFiltersState({});
    setState(getDefaultState());
    pushToast('已重置全部演示数据');
  }, [pushToast]);

  const value: AppContextValue = {
    ...state,
    shortcutPlatform,
    toasts,
    pushToast,
    dismissToast,
    searchModalOpen,
    setSearchModalOpen,
    pageIndexOpen,
    setPageIndexOpen,
    mobileOriginTab: mobileOriginTabState,
    setMobileOriginTab,
    isMacDisplay,
    shortcutHint,
    recoveredInFlightOnBoot: bootRef.current.recoveredInFlight,
    viewFilters,
    setViewFilter,
    collectionSelectedCategories,
    setCollectionSelectedCategories,
    collectionFormatFilter,
    setCollectionFormatFilter,
    selectedLedgerMonth,
    setSelectedLedgerMonth,
    scrollPositions,
    setDemoSimulateTimeout,
    updateAssignmentPersonalReminder,
    toggleAssignmentPersonalHandled,
    simulateDeadlineShift,
    updateCourseReminder,
    reauthorizeCampus,
    confirmCampusImport,
    getChannelConnection,
    setDraft,
    sendingThreads,
    sendReply,
    confirmPendingMessage,
    retryFailedMessage,
    ensurePendingDemoMessage,
    markThreadRead,
    convertToTask,
    snoozeInboxItem,
    toggleTaskComplete,
    saveTask,
    deleteTask,
    saveCollectionItem,
    updateCollectionProgress,
    updateCollectionNote,
    retryExtractLink,
    addCategory,
    renameCategory,
    setReaderFontSize,
    addPortfolioItem,
    updatePortfolioItem,
    deletePortfolioItem,
    movePortfolioItem,
    saveJournalEntry,
    addFootprint,
    addHealthRecord,
    saveTransaction,
    saveSubscription,
    updateSubscriptionReminder,
    resolveEvent,
    reauthorizeConnection,
    updateConnectionState,
    setShortcutPlatform,
    resetDemoData,
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
};

/** For live widgets that may also render without the app shell (embedded views, isolated tests): toasts become no-ops. */
export function useOptionalAppStore(): AppContextValue | null {
  return useContext(AppContext);
}

export function useAppStore(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useAppStore must be used inside AppProvider');
  return ctx;
}
