import { z } from 'zod';

/** Who opened a turn, and why. Matches frontend/src/live/housebot/stream/types.ts 1:1. */
export const StreamTurnOriginSchema = z.enum([
  'owner',
  'reply',
  'urgent',
  'delivery',
  'watch',
  'briefing',
  'reminder',
]);
export type StreamTurnOrigin = z.infer<typeof StreamTurnOriginSchema>;

/** Quiet centered event pills inside the stream timeline. */
export const TimelineEventKindSchema = z.enum([
  'routine_created',
  'routine_paused',
  'routine_resumed',
  'watch_set',
  'reminder_set',
  'records_added',
  'delegation_started',
  'delegation_done',
]);
export type TimelineEventKind = z.infer<typeof TimelineEventKindSchema>;

export const TimelineEventItemSchema = z.strictObject({
  id: z.string().min(1).max(80),
  kind: TimelineEventKindSchema,
  title: z.string().min(1).max(120),
  detail: z.string().max(240).optional(),
  at: z.string().max(40).optional(),
  targetId: z.string().max(120).optional(),
});
export type TimelineEventItem = z.infer<typeof TimelineEventItemSchema>;

export const StreamSegmentSchema = z.discriminatedUnion('type', [
  z.strictObject({
    id: z.string().min(1).max(80),
    type: z.literal('text'),
    text: z.string(),
  }),
  z.strictObject({
    id: z.string().min(1).max(80),
    type: z.literal('event'),
    event: TimelineEventItemSchema,
  }),
]);
export type StreamSegment = z.infer<typeof StreamSegmentSchema>;

export const StreamAnchorSchema = z.strictObject({
  turnId: z.string().min(1).max(100),
  segmentId: z.string().max(80).optional(),
  author: z.enum(['owner', 'pebble']),
  excerpt: z.string().max(240),
});
export type StreamAnchor = z.infer<typeof StreamAnchorSchema>;

export const ReviewNoteSchema = z.strictObject({
  summary: z.string().min(1).max(160),
  items: z.array(z.string().max(320)).max(12),
});
export type ReviewNote = z.infer<typeof ReviewNoteSchema>;

export const TurnMetadataAnchorSchema = z.object({
  taskId: z.string().optional(),
  revisionId: z.string().optional(),
  proposalId: z.string().optional(),
  candidateId: z.string().optional(),
  watchEventSeq: z.number().int().optional(),
  urgent: z.boolean().optional(),
  replyTo: StreamAnchorSchema.optional(),
});
export type TurnMetadataAnchor = z.infer<typeof TurnMetadataAnchorSchema>;
