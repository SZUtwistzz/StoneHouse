import { z } from 'zod';
import { TimelineEventItemSchema } from './stream-schema.js';

const StepId = z.string().min(1).max(40);
const StepTitle = z.string().min(1).max(40);
const StepSummary = z.string().max(60).nullable();

/** One visible step of a turn: a Chinese action title and a count-only summary. No tool names, arguments or source text. */
export const ActivityStepSchema = z.strictObject({
  id: StepId,
  title: StepTitle,
  status: z.enum(['done', 'error']),
  durationMs: z.number().int().nonnegative(),
  summary: StepSummary,
});

/** The redacted process kept with a reply so a reloaded conversation can fold it open again. */
export const AssistantActivitySchema = z.strictObject({
  /** From the start of the turn to the first answer text, or to the end when no text streamed. */
  thinkingMs: z.number().int().nonnegative(),
  /** Reasoning the model itself streamed, redacted and shortened. Never synthesized. */
  thinking: z.string().max(2000).nullable(),
  steps: z.array(ActivityStepSchema).max(24),
});
export type AssistantActivity = z.infer<typeof AssistantActivitySchema>;
export type ActivityStep = z.infer<typeof ActivityStepSchema>;

export const ChatUpdateSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('progress'), label: z.string() }),
  z.strictObject({ type: z.literal('delta'), text: z.string() }),
  // Marks the boundary between two streaming bubbles in one reply turn.
  z.strictObject({ type: z.literal('segment_break'), segmentId: z.string().min(1).max(80) }),
  // Emits a centered quiet event pill between bubbles (e.g. "已建立例行任务 · 每日巡检畅课作业").
  z.strictObject({ type: z.literal('timeline_event'), event: TimelineEventItemSchema }),
  // Planning starts with the stream itself. `compose` marks a later round that works from tool results;
  // `text` appends redacted reasoning only when the model really streams it.
  z.strictObject({ type: z.literal('thinking'), phase: z.enum(['plan', 'compose']), text: z.string().optional() }),
  z.strictObject({ type: z.literal('tool_start'), stepId: StepId, title: StepTitle, status: z.literal('running') }),
  z.strictObject({
    type: z.literal('tool_end'), stepId: StepId, title: StepTitle, status: z.enum(['done', 'error']),
    durationMs: z.number().int().nonnegative(), summary: StepSummary,
  }),
]);

export type ChatUpdate = z.infer<typeof ChatUpdateSchema>;
