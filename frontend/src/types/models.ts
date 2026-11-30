export type MobileTab = 'today' | 'inbox' | 'housebot' | 'messages' | 'more';

export type MessageChannel = 'wechat' | 'feishu' | 'qq';
export type EmailAccount = 'Gmail' | 'QQ 邮箱' | '网易邮箱';

export type DeliveryStatus =
  | 'draft'
  | 'sending'
  | 'sent'
  | 'pending_confirmation'
  | 'failed';

export interface Course {
  id: string;
  name: string;
  shortName: string;
  dayOfWeek: number; // 1=Mon ... 7=Sun
  dayLabel: string;
  startTime: string; // HH:mm
  endTime: string;
  room: string;
  teacher: string;
  weeks: string;
  frequency: string;
  section: string;
  reminderMinutes: number;
  statusNote?: string;
}

export interface Assignment {
  id: string;
  courseId: string;
  courseName: string;
  title: string;
  /** Source platform deadline in Beijing Time (UTC+8). null means 未设截止 */
  sourceDeadlineIso: string | null;
  sourceDeadlineDisplay: string;
  sourceDeadlineShort: string;
  previousDeadlineDisplay?: string;
  deadlineAdjusted?: boolean;
  /** Platform submission truth from Changke */
  platformStatus: 'pending' | 'submitted' | 'unknown';
  /** Independent personal handling flag & reminder (never mutates platform status or source DDL) */
  personalHandled: boolean;
  personalReminder: string;
  lastSyncAt: string;
  description: string;
  attachments: { name: string; size: string }[];
  sourceUrl: string;
}

export interface ChatMessage {
  id: string;
  clientMessageId: string;
  threadId: string;
  sender: 'other' | 'me' | 'system';
  senderName: string;
  content: string;
  timestamp: string;
  status?: DeliveryStatus;
  /** Captures the draft version at send time so later drafts are never wiped on late confirmation */
  draftVersion?: number;
  linkedEventId?: string;
}

export interface Conversation {
  id: string;
  title: string;
  avatarChar: string;
  avatarColor: string;
  avatarTextColor?: string;
  channel: MessageChannel;
  chatType: 'direct' | 'group' | 'bot';
  preview: string;
  timeLabel: string;
  unreadCount: number;
  mentionsMe: boolean;
  needsAttention: boolean;
  linkedEventId?: string;
  messages: ChatMessage[];
}

export interface EmailMessage {
  id: string;
  account: EmailAccount;
  sender: string;
  senderEmail: string;
  subject: string;
  preview: string;
  body: string;
  timeLabel: string;
  unread: boolean;
  attachments: { name: string; size: string }[];
  linkedAssignmentId?: string;
}

export interface InboxItem {
  id: string;
  title: string;
  subtitle: string;
  sourceType: 'message' | 'assignment' | 'email';
  sourceId: string;
  sourceMessageId?: string;
  sourceAccount?: string;
  sourceLabel: string;
  timeLabel: string;
  body: string;
  attachmentLabel?: string;
  status: 'pending' | 'snoozed' | 'done';
}

export interface TaskSourceRef {
  type: 'message' | 'email' | 'assignment' | 'inbox';
  /** Unique dedup key: for messages this is messageId; for emails mailId; for assignments assignmentId */
  id: string;
  account?: string;
  threadId?: string;
  messageId?: string;
  label: string;
  route: string;
}

export interface TaskItem {
  id: string;
  title: string;
  dueLabel: string;
  dueBucket: 'today' | 'upcoming';
  reminder: string;
  completed: boolean;
  notes?: string;
  sourceRef?: TaskSourceRef;
}

export interface CollectionItem {
  id: string;
  title: string;
  url: string;
  sourceName: string;
  format: 'article' | 'video' | 'link-only';
  categories: string[];
  savedAt: string;
  author?: string;
  readMinutes?: number;
  readProgress?: number; // 0-100
  readSectionIndex?: number;
  duration?: string;
  summary: string;
  personalNote: string;
  restrictedReason?: string;
  articleSections?: {
    heading: string;
    paragraphs: string[];
    code?: { lang: string; content: string };
  }[];
}

export interface PortfolioItem {
  id: string;
  name: string;
  link: string;
  role?: string;
  summary?: string;
  createdAt: string;
}

export interface JournalEntry {
  id: string;
  dateLabel: string;
  weekdayLabel: string;
  title: string;
  content: string;
  isDraft: boolean;
  updatedAt: string;
}

export interface FootprintEntry {
  id: string;
  dateLabel: string;
  place: string;
  detail: string;
  source: string;
}

export interface HealthRecord {
  id: string;
  dayLabel: string;
  steps: number;
  activeMinutes: number;
  source: string;
}

export interface TransactionItem {
  id: string;
  type: 'expense' | 'income';
  amount: number;
  category: '餐饮' | '交通' | '订阅' | '购物' | '日用' | '其他';
  title: string;
  /** Comparable YYYY-MM month key for accurate monthly filtering */
  monthKey: string;
  /** Comparable YYYY-MM-DD date string */
  dateIso: string;
  dateGroup: string;
  timeLabel: string;
  account: string;
  note: string;
  source: string;
}

export interface SubscriptionItem {
  id: string;
  name: string;
  monthlyPrice: number;
  cycle: '每月' | '每年';
  nextRenewalDate: string;
  reminderRule: string;
  category: string;
  source: string;
}

export interface HomelabDevice {
  id: string;
  name: string;
  kind: 'desktop' | 'laptop' | 'phone' | 'server';
  status: '在线' | '离线';
  lastUpdated: string;
  cpuPercent: number;
  memoryUsedGb: number;
  memoryTotalGb: number;
  cpuSeries: number[];
  dataSourceNote: string;
}

export interface HomelabApp {
  id: string;
  name: string;
  hostDeviceId: string;
  hostDeviceName: string;
  status: '运行中' | '延迟偏高' | '已停止';
  lastCheck: string;
  portLabel: string;
  uptime: string;
  description: string;
  linkedEventId?: string;
}

export interface HomelabEventTrend {
  title: string;
  points: { time: string; value: number; note?: string }[];
  yMax: number;
  unit: string;
}

export interface HomelabEvent {
  id: string;
  title: string;
  service: string;
  metric: string;
  status: 'pending' | 'recovered';
  timeLabel: string;
  summary: string;
  deviceId: string;
  deviceName: string;
  peakValue?: string;
  currentValue?: string;
  recoveredAt?: string;
  timeline: { time: string; label: string; detail: string }[];
  trend?: HomelabEventTrend;
}

export interface ConnectionSource {
  id: string;
  name: string;
  category: 'chat' | 'email' | 'campus' | 'code';
  status: '正常' | '授权待更新' | '待验证' | '未连接';
  canRead: boolean;
  readScope: string;
  canReplyAsSelf: boolean;
  replyScope: string;
  lastSyncAt: string;
  note: string;
}

export interface CampusImportSnapshot {
  fileName: string;
  term: string;
  snapshotNote: string;
  courses: Course[];
  lastImportedAt: string | null;
}
