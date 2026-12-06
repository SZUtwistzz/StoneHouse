import type { CrossSourceReceipt } from './cross-source.js';
import { z } from 'zod';
import type { SourceRef } from '../ai/source-access.js';
import { ChecklistItemId, DeliverableBlocks, type DeliverableBlock } from './deliverables.js';
import type { RunAudit } from './run-audit.js';

export const reviewEventLimit = 48;

export const Cadence = z.object({ unit: z.enum(['day', 'week', 'month']), every: z.number().int().min(1).max(365) });
export type Cadence = z.infer<typeof Cadence>;
const epoch = z.number().int().min(0).max(8_640_000_000_000_000);
export const taskId = z.string().min(1).max(100);
const title = z.string().trim().min(1).max(200);
const instruction = z.string().trim().min(1).max(5000);
const key = z.string().trim().min(1).max(120);
export const WatchEvent = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('mail.received'), connectionId: taskId,
    sender: z.email().max(254).optional(), threadId: taskId.optional() })
    .refine(w => !!w.sender || !!w.threadId, '请选择发件人或该邮件线程中的一封原邮件。'),
  z.strictObject({ kind: z.literal('message.received'), connectionId: taskId, conversationId: taskId,
    sender: z.string().trim().min(1).max(120).optional() }),
  z.strictObject({ kind: z.literal('assistant.material.ready'), fileId: taskId.optional() }),
  z.strictObject({ kind: z.literal('assignment.updated'), assignmentId: taskId }),
  z.strictObject({ kind: z.literal('timetable.imported'), courseId: taskId }),
  z.strictObject({ kind: z.literal('homelab.event'), fingerprint: z.string().trim().min(1).max(240) }),
]);
export type WatchEvent = z.infer<typeof WatchEvent>;
const TimeoutAction = z.enum(['draft_followup', 'notify']);
export type TimeoutAction = z.infer<typeof TimeoutAction>;
export const WatchOptions = z.strictObject({
  watchEvent: WatchEvent,
  timeoutAt: epoch.optional(),
  timeoutAction: TimeoutAction.optional(),
}).refine(w => (w.timeoutAt === undefined) === (w.timeoutAction === undefined));
const watchFields = { watchEvent: WatchEvent.optional(), timeoutAt: epoch.optional(), timeoutAction: TimeoutAction.optional() };
function validTimeout(w: {watchEvent?: WatchEvent; timeoutAt?: number; timeoutAction?: TimeoutAction}) {
  return (w.timeoutAt === undefined && w.timeoutAction === undefined) ||
    (w.watchEvent !== undefined && w.timeoutAt !== undefined && w.timeoutAction !== undefined);
}
export interface WatchWake {
  kind: 'event' | 'timeout';
  watchEvent: WatchEvent;
  eventSeq: number;
  sourceRefs: SourceRef[];
  timeoutAction?: TimeoutAction;
  evidence?: { data: unknown; citations: {label: string; href: string}[]; sourceRefs?: SourceRef[] };
}
export const State = z.enum(['queued', 'running', 'waiting', 'done', 'skipped', 'paused', 'suggested', 'dismissed']);
export const Kind = z.enum(['once', 'standing', 'period', 'suggestion']);
export type State = z.infer<typeof State>;
export type Kind = z.infer<typeof Kind>;
export const Origin = z.enum(['user', 'discovery', 'habit', 'period']);
export type Origin = z.infer<typeof Origin>;
export const Citation = z.object({
  label: z.string().trim().min(1).max(240),
  href: z
    .string()
    .max(2048)
    .refine((href) => {
      if (/[\\\u0000-\u0020]/.test(href)) return false;
      if (/^\/(?!\/)/.test(href)) return !href.startsWith('/v1/');
      try {
        const url = new URL(href);
        return url.protocol === 'https:' && !url.username && !url.password;
      } catch {
        return false;
      }
    }, '来源链接必须指向工作台或公开 HTTPS 页面'),
});
export const ReviewDecisionSchema = z.object({
  nextReviewAt: epoch,
  actions: z
    .array(
      z.discriminatedUnion('kind', [
        z.object({
          kind: z.literal('advance'),
          key,
          title,
          instruction,
          priority: z.number().int().min(0).max(100),
          taskId: taskId.optional(),
        }),
        z.object({ kind: z.literal('suggest'), key, title, instruction, cadence: Cadence, firstAt: epoch }),
        z.object({
          kind: z.literal('preference'),
          key,
          value: z.string().trim().min(1).max(400),
          evidence: z.array(z.number().int().positive()).min(2).max(12),
        }),
      ]),
    )
    .max(24),
});
/** Shift-change handoff for a delegation that waits or is revised. The next run resumes at nextStep. */
export const TaskCheckpointInput = z.strictObject({
  goal: z.string().trim().min(1).max(300),
  completedSteps: z.array(z.string().trim().min(1).max(200)).max(12),
  verifiedFacts: z.array(z.string().trim().min(1).max(300)).max(16),
  openBlockers: z.array(z.string().trim().min(1).max(300)).max(8),
  nextStep: z.string().trim().min(1).max(300),
});
export const TaskCheckpoint = TaskCheckpointInput.extend({ updatedAt: epoch });
export type TaskCheckpoint = z.infer<typeof TaskCheckpoint>;
export const ExecutionDecisionSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('deliver'),
    body: z.string().trim().min(1).max(40000),
    blocks: DeliverableBlocks.optional(),
    retentionConclusion:z.string().trim().max(320).optional().describe('供原件撤回后保留的独立结论，避免姓名、原句和摘录。'),
    citations: z.array(Citation).max(24),
    runIds: z.array(taskId).max(16),
    changesNextAction: z.boolean().optional().describe('这次修订是否改变主人接下来需要做的事'),
  }),
  z.object({
    kind: z.literal('wait'),
    reason: z.string().trim().min(1).max(600),
    nextCheckAt: epoch,
    needsOwner: z.boolean().optional(),
    workingNotes: z.string().trim().max(6000).optional(),
    checkpoint: TaskCheckpointInput.optional().describe('结构化交接：目标、已完成步骤、已核实事实、未决阻塞与下一步，下一轮从 nextStep 继续。'),
    ...watchFields,
  }).refine(validTimeout, '请同时指定关注的事件、超时时刻和超时动作。'),
  z.object({
    kind: z.literal('action'),
    tool: z.string().min(1).max(80),
    args: z.record(z.string(), z.unknown()),
    reason: z.string().trim().min(1).max(600),
  }),
  z.object({ kind: z.literal('skip'), reason: z.string().trim().min(1).max(600) }),
]);
export type ReviewDecision = z.infer<typeof ReviewDecisionSchema> & { sourceRefs?: SourceRef[]; evidence?: {href: string; excerpt: string}[] };
export type ExecutionDecision = z.infer<typeof ExecutionDecisionSchema> & { crossSource?: CrossSourceReceipt; sourceRefs?: SourceRef[]; evidence?: {href: string; excerpt: string}[] };
export interface AssignmentContext {
  id: string;
  title: string;
  instruction: string;
  kind: Kind;
  state: State;
  origin: Origin;
  priority: number;
  lastResult: string | null;
  lastBlocks?: DeliverableBlock[];
  priorCitations?: z.infer<typeof Citation>[];
  priorRunIds?: string[];
  priorEvidence?: { href: string; excerpt: string }[];
  workingNotes?: string;
  workingNoteRefs?: SourceRef[];
  checkpoint?: TaskCheckpoint;
  instructionSourceRefs?: SourceRef[];
  logicalKey?: string;
  priorSources?: string[];
  priorResultRefs?: SourceRef[];
  /** Owner-authored request, excluding retrieved context and questions generated by the assistant. */
  networkInstruction?: string;
  /** True for owner-authored tasks or clean period occurrences of owner-authored standing routines. */
  ownerDirect?: boolean;
}
export interface ReviewInput {
  now: number;
  assertActive?: () => void;
  audit?: RunAudit;
  previousSuggestions?: { key: string; state: State; sourceRefs?: SourceRef[] }[];
  events: { seq: number; type: string; entityType: string; entityId: string; createdAt: number }[];
  observations?: ReviewInput['events'];
  tasks: AssignmentContext[];
  preferences: { key: string; value: string; sourceRefs?: SourceRef[] }[];
  reason: 'events' | 'review';
}
export interface ExecutionInput {
  watchdog?: WatchWake;
  assertActive?: () => void;
  audit?: RunAudit;
  now: number;
  task: AssignmentContext;
  preferences: ReviewInput['preferences'];
  periodAt: number | null;
  reason: string;
}
export interface AgentDriver {
  review(ownerId: string, input: ReviewInput, signal: AbortSignal): Promise<ReviewDecision>;
  execute(ownerId: string, input: ExecutionInput, signal: AbortSignal): Promise<ExecutionDecision>;
}

export const Delegation = z.object({
  title,
  instruction,
  taskId: taskId.optional(),
  cadence: Cadence.optional(),
  firstAt: epoch.optional(),
  ...watchFields,
}).refine(validTimeout, '请同时指定关注的事件、超时时刻和超时动作。')
  .refine(w => !w.cadence || !w.watchEvent, '请给具体的一次委托设置等待条件。');
export const AssignmentAction = z.enum(['accept', 'dismiss', 'pause', 'resume', 'retry', 'prioritize']);
const boardTask = z.object({ taskId, title, kind: Kind, state: State, origin: Origin, priority: z.int() });
const boardItem = z.object({ taskId, title, label: z.string() });
export const HousebotBoard = z.object({
  tasks: z.array(boardTask),
  deliveries: z.array(z.object({ taskId, title, revisionId: taskId, number: z.int().positive() })),
  decisions: z.array(boardItem.extend({ kind: z.enum(['question', 'suggestion', 'effect']) })),
  spotlight: boardItem.extend({ kind: z.enum(['discovery', 'decision']) }).nullable(),
});
export const RevisionReceipt = z.object({ revisionId: taskId });
export const ChecklistParams = z.object({ id: taskId, itemId: ChecklistItemId });
export const ChecklistChange = z.strictObject({ revisionId: taskId, checked: z.boolean() });
export const ChecklistChanged = z.object({ checked: z.boolean() });
export const Opened = z.object({ recorded: z.boolean() });
export const Revision = z.object({
  id: taskId,
  number: z.number().int(),
  body: z.string(),
  blocks: DeliverableBlocks.optional(),
  citations: z.array(Citation),
  runIds: z.array(taskId),
  createdAt: epoch,
});
export const AssignmentView = z.object({
  id: taskId,
  title,
  instruction,
  kind: Kind,
  state: State,
  origin: Origin,
  needsAttention: z.boolean(),
  receivedRevisionNumber: z.int().nonnegative(),
  discoveryOpened: z.boolean(),
  parentId: taskId.nullable(),
  periodAt: epoch.nullable(),
  nextAt: epoch.nullable(),
  reason: z.string(),
  question: z.string().nullable(),
  cadence: Cadence.nullable(),
  children: z.array(z.object({ id: taskId, title, state: State, periodAt: epoch.nullable() })),
  actions: z.array(
    z.object({
      id: taskId,
      summary: z.string(),
      status: z.enum(['pending', 'committed', 'cancelled', 'expired', 'undone']),
      tier: z.enum(['L1', 'L2']),
      auditId: taskId.nullable(),
      copyableDraft: z.boolean().optional(),
      diff: z.array(z.object({ label: z.string(), before: z.string().nullable(), after: z.string().nullable() })),
    }),
  ),
  candidate: z.object({
    id: taskId, version: z.int().positive(), kind: z.enum(['deliver','skip']),
    status: z.enum(['pending_review','reviewing','pending_repair','repairing','unreviewed','needs_repair','ready','published','cancelled']),
    before: z.string(), after: z.string(), previousBody: z.string().nullable(), body: z.string(),
    blocks: DeliverableBlocks.optional(),
    issues: z.array(z.string()), citations: z.array(Citation), runIds: z.array(taskId),
  }).nullable(),
  revisions: z.array(Revision),
  checkedItemIds: z.array(ChecklistItemId).optional(),
});
export const Status = z.object({
  enabled: z.boolean(),
  nextReviewAt: epoch.nullable(),
  lastReviewAt: epoch.nullable(),
  lastWorkerAt: epoch.nullable(),
  preferences: z.array(z.object({ key: z.string(), value: z.string() })),
  suggestions: z.array(z.object({ id: taskId, title })),
  state: z.enum(['ready', 'paused', 'unconfigured', 'budget', 'retrying', 'needs_attention']),
});
