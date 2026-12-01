import { z } from 'zod';
import type { ProgressLease } from './task-progress.js';

import { DeliveryRequirements } from './delivery-contract.js';

export const reviewEventLimit = 48;

export const Cadence = z.object({ unit: z.enum(['day', 'week', 'month']), every: z.number().int().min(1).max(365) });
export type Cadence = z.infer<typeof Cadence>;
const epoch = z.number().int().min(0).max(8_640_000_000_000_000);
export const taskId = z.string().min(1).max(100);
const title = z.string().trim().min(1).max(200);
const instruction = z.string().trim().min(1).max(5000);
const key = z.string().trim().min(1).max(120);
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
          evidence: z.array(z.number().int().positive()).max(12).optional().describe('触发这次推进的本批事件 seq；委托材料的变化归回原 taskId'),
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
export const Draft = z.object({
  body: z.string().trim().min(1).max(40000),
  citations: z.array(Citation).max(24),
  runIds: z.array(taskId).max(16),
});
export const ExecutionDecisionSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('deliver'),
    body: z.string().trim().min(1).max(40000),
    citations: z.array(Citation).max(24),
    runIds: z.array(taskId).max(16),
    changesNextAction: z.boolean().optional().describe('这次修订是否改变主人接下来需要做的事'),
  }),
  z.object({
    kind: z.literal('wait'),
    reason: z.string().trim().min(1).max(600),
    nextCheckAt: epoch,
    needsOwner: z.boolean().optional(),
    decisionKey: z.string().max(32).optional(),
    draft: Draft.optional(),
  }),
  z.object({
    kind: z.literal('action'),
    tool: z.string().min(1).max(80),
    args: z.record(z.string(), z.unknown()),
    reason: z.string().trim().min(1).max(600),
  }),
  z.object({ kind: z.literal('skip'), reason: z.string().trim().min(1).max(600) }),
]);
export type ReviewDecision = z.infer<typeof ReviewDecisionSchema>;
export type ExecutionDecision = z.infer<typeof ExecutionDecisionSchema>;
export interface AssignmentContext {
  id: string;
  title: string;
  instruction: string;
  kind: Kind;
  state: State;
  origin: Origin;
  priority: number;
  lastResult: string | null;
  logicalKey?: string;
  priorSources?: string[];
}
export interface ReviewInput {
  now: number;
  assertActive?: () => void;
  previousSuggestions?: { key: string; state: State }[];
  events: { seq: number; type: string; entityType: string; entityId: string; createdAt: number }[];
  observations?: ReviewInput['events'];
  tasks: AssignmentContext[];
  preferences: { key: string; value: string }[];
  reason: 'events' | 'review';
}
export interface ExecutionInput {
  progressLease?: ProgressLease;
  guardDecision?: (check: () => void) => void;
  assertActive?: () => void;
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
  requirements: DeliveryRequirements.optional(),
  firstAt: epoch.optional(),
});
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
export const Opened = z.object({ recorded: z.boolean() });
export const Revision = z.object({
  id: taskId,
  number: z.number().int(),
  body: z.string(),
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
  receivedRevisionNumber: z.int().nonnegative(),
  discoveryOpened: z.boolean(),
  parentId: taskId.nullable(),
  periodAt: epoch.nullable(),
  nextAt: epoch.nullable(),
  reason: z.string(),
  question: z.string().nullable(),
  deliveryVersion: z.int().positive().optional(),
  questionId: taskId.nullable().optional(),
  draft: Draft.nullable().optional(),
  cadence: Cadence.nullable(),
  children: z.array(z.object({ id: taskId, title, state: State, periodAt: epoch.nullable() })),
  actions: z.array(
    z.object({
      id: taskId,
      summary: z.string(),
      status: z.enum(['pending', 'committed', 'cancelled', 'expired', 'undone']),
      tier: z.enum(['L1', 'L2']),
      auditId: taskId.nullable(),
      diff: z.array(z.object({ label: z.string(), before: z.string().nullable(), after: z.string().nullable() })),
    }),
  ),
  revisions: z.array(Revision),
});
export const Status = z.object({
  enabled: z.boolean(),
  nextReviewAt: epoch.nullable(),
  lastReviewAt: epoch.nullable(),
  lastWorkerAt: epoch.nullable(),
  preferences: z.array(z.object({ key: z.string(), value: z.string() })),
  suggestions: z.array(z.object({ id: taskId, title })),
  state: z.enum(['ready', 'paused', 'unconfigured', 'budget', 'retrying']),
});
