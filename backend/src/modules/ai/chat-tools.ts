import { z } from 'zod';
import { WatchOptions } from '../personal-agent/protocol.js';

const AssignmentArgs = z.strictObject({
  clause: z.string().min(1).max(4000),
  target: z.string().trim().min(1).max(200).optional(),
});
export const assignmentTools = {
  delegate_assignment: {
    kind: 'delegate', description: '交办一件新工作。title 为成品标题，useHistory 只在主人明确引用当前讨论时使用。',
    schema: AssignmentArgs.extend({ title: z.string().trim().min(1).max(200).optional(), useHistory: z.boolean().optional(),
      watch: WatchOptions.optional() }),
  },
  pause_assignment: { kind: 'pause', description: '暂停已有委托。target 须取自主人的指令，也可使用当前委托。', schema: AssignmentArgs },
  prioritize_assignment: { kind: 'prioritize', description: '把已有委托提到最高优先级。', schema: AssignmentArgs },
  amend_assignment: { kind: 'amend', description: '修订已有委托的成果，可用当前委托。', schema: AssignmentArgs },
  delete_assignment: { kind: 'delete', description: '删除已有委托或例行任务。原待办和已保存的改动保留，主人确认后才删除。', schema: AssignmentArgs },
  watch_assignment: { kind: 'watch', description: '为已有委托设置明确的守候条件。仅使用已核实的目标。', schema: AssignmentArgs.extend({ watch: WatchOptions }) },
} as const;

export type AssignmentCommand = {
  kind: (typeof assignmentTools)[keyof typeof assignmentTools]['kind'];
  text: string;
  target?: string;
  title?: string;
  useHistory?: boolean;
  watch?: z.infer<typeof WatchOptions>;
};


const text = z.string().min(1).max(200);
const target = text.optional();
const note = z.string().max(2000).optional();
const date = z.iso.date();
const time = z.iso.datetime({ offset: true });
const action = z.enum(['done', 'snooze']);
const incomeExpense = z.enum(['income', 'expense']);

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const recurrence = z.strictObject({
  freq: z.enum(['none', 'daily', 'weekdays', 'weekly', 'biweekly', 'monthly']),
  weekdays: z.array(z.int().min(1).max(7)).max(7).optional(),
  until: date.nullish(),
});

// The shared write tools independently validate the record, versions, amounts and permissions.
export const chatWriteArgs = {
  create_task: z.strictObject({ title: text, dueAt: time.optional(), notes: note, reminderOffsetMinutes: z.int().min(0).max(20160).nullish() }),
  update_task: z.strictObject({ taskId: target, titleQuery: target, title: target, dueAt: time.nullish(), notes: note, completed: z.boolean().optional() }),
  delete_task: z.strictObject({ taskId: target, titleQuery: target }),
  create_calendar_event: z.strictObject({
    title: text, date, endDate: date.nullish(), allDay: z.boolean().optional(), start: hhmm.nullish(), end: hhmm.nullish(),
    location: z.string().max(120).optional(), notes: note, categoryId: target.nullable(), recurrence: recurrence.optional(),
  }),
  update_calendar_event: z.strictObject({
    eventId: target, titleQuery: target, scope: z.enum(['all', 'this', 'following']).optional(), occurrence: date.optional(),
    title: target, date: date.optional(), endDate: date.nullish(), allDay: z.boolean().optional(), start: hhmm.nullish(), end: hhmm.nullish(),
    location: z.string().max(120).optional(), notes: note, categoryId: target.nullable(), recurrence: recurrence.optional(),
  }),
  delete_calendar_event: z.strictObject({
    eventId: target, titleQuery: target, scope: z.enum(['all', 'this', 'following']).optional(), occurrence: date.optional(),
  }),
  triage_inbox_item: z.strictObject({ inboxItemId: target, titleQuery: target, action: z.enum(['done', 'snooze', 'to_task']), snoozeHours: z.number().positive().optional(), taskTitle: target }),
  batch_triage_inbox: z.strictObject({ action, ids: z.array(text).max(30).optional() }),
  create_transaction: z.strictObject({ type: incomeExpense, amountYuan: z.number().positive(), title: text, category: target, occurredAt: time.optional(), account: target, note }),
  update_or_delete_transaction: z.strictObject({ op: z.enum(['update', 'delete']), transactionId: target, titleQuery: target, type: incomeExpense.optional(), amountYuan: z.number().positive().optional(), category: target, title: target, note }),
  create_subscription: z.strictObject({
    name: z.string().min(1).max(60), amountYuan: z.number().positive(), cycle: z.enum(['monthly', 'yearly']),
    nextRenewalDate: date, category: z.string().max(30).optional(), note, reminderDays: z.int().min(0).max(60).nullish(),
  }),
  update_subscription: z.strictObject({
    subscriptionId: target, nameQuery: target, name: z.string().min(1).max(60).optional(), amountYuan: z.number().positive().optional(),
    cycle: z.enum(['monthly', 'yearly']).optional(), nextRenewalDate: date.optional(), category: z.string().max(30).optional(), note, active: z.boolean().optional(),
  }),
  delete_subscription: z.strictObject({ subscriptionId: target, nameQuery: target }),
  correct_subscription: z.strictObject({ subscriptionId: target, nameQuery: target, amountCents: z.int().nonnegative().nullish(), nextRenewalDate: date.nullish() }),
  update_subscription_reminder: z.strictObject({ subscriptionId: target, nameQuery: target, offsetDays: z.int().nonnegative().nullable() }),
  update_assignment_personal: z.strictObject({
    assignmentId: target, titleQuery: target, handled: z.boolean().optional(), reminderOffsetMinutes: z.int().min(0).max(20160).nullish(),
  }),
  create_footprint: z.strictObject({ place: text, date: date.optional(), detail: note }),
  create_trip: z.strictObject({ city: z.string().min(1).max(60), startDate: date, endDate: date.optional(), title: z.string().max(60).optional() }),
  update_trip: z.strictObject({ tripId: target, titleQuery: target, title: z.string().min(1).max(60).optional(), hidden: z.boolean().optional() }),
  upsert_journal_draft: z.strictObject({ date: date.optional(), title: target, body: z.string().max(20_000) }),
  save_collection: z.strictObject({
    url: z.string().min(4).max(2000), title: z.string().max(300).optional(), format: z.enum(['article', 'blog', 'video', 'link']).optional(),
    categories: z.array(text).max(20).optional(), personalNote: note, description: note,
  }),
  update_collection_meta: z.strictObject({ itemId: target, titleQuery: target, categories: z.array(text).max(20).optional(), personalNote: note, description: note }),
  delete_collection: z.strictObject({ itemId: target, titleQuery: target }),
  draft_reply: z.strictObject({ conversationId: text, text: z.string().min(1).max(2000) }),
  resolve_homelab_event: z.strictObject({ eventId: target, note }),
};

export const chatReadArgs = {
  get_today_overview: z.strictObject({}),
  list_tasks: z.strictObject({ completed: z.enum(['open', 'done', 'all']).optional(), query: target }),
  list_inbox: z.strictObject({ status: z.enum(['pending', 'snoozed', 'done', 'all']).optional() }),
  get_ledger_summary: z.strictObject({ date: date.optional(), month: target, category: target, query: target }),
  list_subscriptions: z.strictObject({ month: target }),
  search_collections: z.strictObject({ query: target, category: target }),
  get_homelab_status: z.strictObject({}),
  get_life_recent: z.strictObject({}),
};

const writes = Object.entries(chatWriteArgs).map(([name, schema]) => [name, schema.extend({ clause: z.string().min(1).max(4000) })] as const);
export const chatWrites = new Map(writes);

/** [progress line, step title, counted noun]. The title is what the owner reads in the process timeline. */
type Step = readonly [progress: string, title: string, noun?: string];
const domains: Record<string, Step> = {
  today: ['正在核对今天的安排', '查阅今天日程'], calendar: ['正在核对日程', '查阅日程'], campus: ['正在核对课表', '核对课表', '节课'],
  email: ['正在查看近期邮件', '检索已授权邮件', '封'], messages: ['正在查看消息', '查看近期消息', '条'],
  conversations: ['正在查找会话', '查找会话', '个'], tasks: ['正在查看待办', '查看待办'],
  subscriptions: ['正在核对订阅', '核对订阅'], ledger: ['正在核对账单', '读取近期账本', '笔'],
  finance: ['正在核对账单', '读取近期账本', '笔'], search: ['正在检索工作台', '检索工作台'],
  inbox: ['正在查看收件箱', '查看收件箱'], homelab: ['正在查看设备状态', '查看设备状态'],
  portfolio: ['正在查看作品集', '查看作品集'], life: ['正在查看生活记录', '查看近期生活记录'],
};
const labels: Record<string, Step> = {
  list_skills: ['正在查阅个人技能', '查阅个人技能', '项'],
  run_skill: ['正在运行个人技能', '运行个人技能'],
  promote_to_skill: ['正在准备个人技能预览', '准备个人技能预览'],
  read_record: ['正在核对原件', '核对原件'], search_public_web: ['正在查找公开资料', '查找公开资料', '条'],
  read_public_page: ['正在核对公开资料', '阅读公开网页'], search_assistant_history: ['正在翻阅以往对话', '翻阅以往对话', '段'],
  list_authorized_files: ['正在查看材料目录', '查看材料目录', '份'], list_materials: ['正在查看材料目录', '查看材料目录', '份'],
  inspect_material: ['正在核对材料', '核对材料'], run_script: ['正在计算', '运行沙箱计算'], rerun_script: ['正在计算', '运行沙箱计算'],
  list_inbox: ['正在查看收件箱', '查看收件箱'], list_subscriptions: ['正在核对订阅', '核对订阅'],
  get_today_overview: ['正在核对今天的安排', '查阅今天日程'], list_tasks: ['正在查看待办', '查看待办'],
  get_ledger_summary: ['正在核对账单', '读取近期账本', '笔'], search_collections: ['正在查找收藏', '检索收藏'],
  get_homelab_status: ['正在查看设备状态', '查看设备状态'], get_life_recent: ['正在查看生活记录', '查看近期生活记录'],
  create_routine: ['正在建立例行任务', '建立例行任务'],
  pause_routine: ['正在暂停例行任务', '暂停例行任务'],
  resume_routine: ['正在恢复例行任务', '恢复例行任务'],
  delete_assignment: ['正在整理删除预览', '准备删除委托预览'],
};
const preview: Step = ['正在整理变更预览', '准备修改预览'];
const fallback: Step = ['正在核对相关资料', '核对相关资料'];

function chatStep(name: string, args: unknown): Step | null {
  if (name === 'retain_conclusion' || name === 'update_plan') return null;
  if (Object.hasOwn(labels, name)) return labels[name]!;
  if (chatWrites.has(name) || name.endsWith('_assignment')) return preview;
  const domain = name === 'read_workspace' && args && typeof args === 'object' && 'domain' in args && typeof args.domain === 'string' ? args.domain : '';
  return (Object.hasOwn(domains, domain) && domains[domain]) || fallback;
}

export function chatProgress(name: string, args: unknown) {
  return chatStep(name, args)?.[0] ?? null;
}

/** The timeline title for a tool that just started. Workspace reads are told apart by the progress line
 * the same call produced, since only that line carries the domain. Hidden bookkeeping returns null. */
export function chatStepTitle(name: string, progress: string | null): { title: string; noun?: string } | null {
  const step = name === 'read_workspace'
    ? Object.values(domains).find(entry => entry[0] === progress) ?? fallback
    : chatStep(name, {});
  return step && { title: step[1], noun: step[2] };
}

export const isPreviewTool = (name: string) => chatWrites.has(name) || name === 'promote_to_skill' || name.endsWith('_assignment');
