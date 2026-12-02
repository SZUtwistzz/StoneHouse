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

// The shared write tools independently validate the record, versions, amounts and permissions.
export const chatWriteArgs = {
  create_task: z.strictObject({ title: text, dueAt: time.optional(), notes: note, reminderOffsetMinutes: z.int().min(0).max(20160).nullish() }),
  update_task: z.strictObject({ taskId: target, titleQuery: target, title: target, dueAt: time.nullish(), notes: note, completed: z.boolean().optional() }),
  delete_task: z.strictObject({ taskId: target, titleQuery: target }),
  triage_inbox_item: z.strictObject({ inboxItemId: target, titleQuery: target, action: z.enum(['done', 'snooze', 'to_task']), snoozeHours: z.number().positive().optional(), taskTitle: target }),
  batch_triage_inbox: z.strictObject({ action, ids: z.array(text).max(30).optional() }),
  create_transaction: z.strictObject({ type: incomeExpense, amountYuan: z.number().positive(), title: text, category: target, occurredAt: time.optional(), account: target, note }),
  update_or_delete_transaction: z.strictObject({ op: z.enum(['update', 'delete']), transactionId: target, titleQuery: target, type: incomeExpense.optional(), amountYuan: z.number().positive().optional(), category: target, title: target, note }),
  correct_subscription: z.strictObject({ subscriptionId: target, nameQuery: target, amountCents: z.int().nonnegative().nullish(), nextRenewalDate: date.nullish() }),
  update_subscription_reminder: z.strictObject({ subscriptionId: target, nameQuery: target, offsetDays: z.int().nonnegative().nullable() }),
  create_footprint: z.strictObject({ place: text, date: date.optional(), detail: note }),
  upsert_journal_draft: z.strictObject({ date: date.optional(), title: target, body: z.string().max(20_000) }),
  update_collection_meta: z.strictObject({ itemId: target, titleQuery: target, categories: z.array(text).max(20).optional(), personalNote: note, description: note }),
  draft_reply: z.strictObject({ conversationId: text, text: z.string().min(1).max(2000) }),
  resolve_homelab_event: z.strictObject({ eventId: target, note }),
};

export const chatReadArgs = {
  get_today_overview: z.strictObject({}),
  list_tasks: z.strictObject({ completed: z.enum(['open', 'done', 'all']).optional(), query: target }),
  list_inbox: z.strictObject({ status: z.enum(['pending', 'snoozed', 'done', 'all']).optional() }),
  get_ledger_summary: z.strictObject({ month: target, category: target, query: target }),
  list_subscriptions: z.strictObject({ month: target }),
  search_collections: z.strictObject({ query: target, category: target }),
  get_homelab_status: z.strictObject({}),
  get_life_recent: z.strictObject({}),
};

const writes = Object.entries(chatWriteArgs).map(([name, schema]) => [name, schema.extend({ clause: z.string().min(1).max(4000) })] as const);
export const chatWrites = new Map(writes);

const domains: Record<string, string> = {
  today: '正在核对今天的安排', calendar: '正在核对日程', campus: '正在核对课表',
  email: '正在查看近期邮件', messages: '正在查看消息', conversations: '正在查找会话',
  tasks: '正在查看待办', subscriptions: '正在核对订阅', ledger: '正在核对账单',
};
const labels: Record<string, string> = {
  read_record: '正在核对原件', search_public_web: '正在查找公开资料', read_public_page: '正在核对公开资料',
  search_assistant_history: '正在翻阅以往对话', list_authorized_files: '正在查看材料目录',
  list_materials: '正在查看材料目录', inspect_material: '正在核对材料', run_script: '正在计算',
  list_inbox: '正在查看收件箱', list_subscriptions: '正在核对订阅', get_today_overview: '正在核对今天的安排',
};

export function chatProgress(name: string, args: unknown) {
  if (name === 'retain_conclusion') return null;
  if (chatWrites.has(name) || name.endsWith('_assignment')) return '正在整理变更预览';
  const domain = name === 'read_workspace' && args && typeof args === 'object' && 'domain' in args && typeof args.domain === 'string' ? args.domain : '';
  return (Object.hasOwn(domains, domain) && domains[domain]) || (Object.hasOwn(labels, name) && labels[name]) || '正在核对相关资料';
}
