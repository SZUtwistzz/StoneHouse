import type { AppContext } from '../../context.js';
import { newId } from '../../platform/ids.js';
import { bjDateAt, bjParts, parseHHmm } from '../../platform/time.js';
import type { AssistantTurnResponse } from '../ai/assistant.js';
import { ensurePrimaryConversation } from '../ai/conversations.js';
import { redactSecrets, redactValues } from '../ai/redact-secrets.js';
import type { SourceRef } from '../ai/source-access.js';
import { indexSources, type Retention } from '../ai/source-retention.js';
import type { ReviewNote, StreamSegment, TurnMetadataAnchor } from '../ai/stream-schema.js';
import type { Citation } from '../ai/tools.js';
import { getDaySettings } from './day-settings.js';
import { morningReport } from './morning-report.js';

export type ProactiveOrigin = 'urgent' | 'delivery' | 'watch' | 'briefing';

export interface ProactiveTurnInput {
  origin: ProactiveOrigin;
  dedupeKey: string;
  headline: string;
  text: string;
  segments?: StreamSegment[];
  citations?: Citation[];
  reviewNote?: ReviewNote;
  sourceRefs?: SourceRef[];
  retentionConclusion?: string;
  anchor?: TurnMetadataAnchor;
  answeredAt?: number;
}

/**
 * Projects a proactive HouseBot event into the owner's single eternal conversation stream.
 * Idempotent per (ownerId, dedupeKey) and fully indexed for SourceRef revocation.
 */
export function emitProactiveTurn(
  ctx: AppContext,
  ownerId: string,
  input: ProactiveTurnInput,
): { turnId: string; created: boolean } {
  return ctx.db.tx(() => {
    const existing = ctx.db.get<{ id: string }>(
      'SELECT id FROM assistant_conversation_turns WHERE owner_id=? AND dedupe_key=?',
      [ownerId, input.dedupeKey],
    );
    if (existing) return { turnId: existing.id, created: false };

    const primary = ensurePrimaryConversation(ctx, ownerId);
    const turnId = newId('att');
    const now = input.answeredAt ?? ctx.clock.now();
    const safeText = redactSecrets(input.text).trim() || redactSecrets(input.headline).trim();
    const safeHeadline = redactSecrets(input.headline).trim().slice(0, 140);
    const safeCitations = redactValues(input.citations ?? []);
    const safeSegments = input.segments?.length ? redactValues(input.segments) : undefined;
    const safeReviewNote = input.reviewNote ? redactValues(input.reviewNote) : undefined;
    const refs = input.sourceRefs ?? [];
    const retained: Retention = {
      refs,
      conclusion: input.retentionConclusion ? redactSecrets(input.retentionConclusion) : null,
    };

    const response: AssistantTurnResponse = {
      conversationId: primary.id,
      turnId,
      reply: safeText,
      ...(safeSegments ? { segments: safeSegments } : {}),
      engine: 'local',
      model: null,
      tierUsed: input.anchor?.proposalId ? 'L1' : 'L0',
      citations: safeCitations,
      proposals: [],
      executedActions: [],
      blocked: null,
      usage: { inputTokens: null, outputTokens: null, latencyMs: 0 },
    };

    ctx.db.run(
      `INSERT INTO assistant_conversation_turns(
        id, owner_id, conversation_id, role, text, response_json, ordinary, answered_at,
        retention_json, origin, headline, segments_json, anchor_json, review_note_json, dedupe_key
      ) VALUES(?,?,?,'assistant',?,?,0,?,?,?,?,?,?,?,?)`,
      [
        turnId,
        ownerId,
        primary.id,
        safeText,
        JSON.stringify(response),
        now,
        JSON.stringify(retained),
        input.origin,
        safeHeadline || null,
        safeSegments ? JSON.stringify(safeSegments) : null,
        input.anchor ? JSON.stringify(input.anchor) : null,
        safeReviewNote ? JSON.stringify(safeReviewNote) : null,
        input.dedupeKey,
      ],
    );
    indexSources(ctx, ownerId, 'turn', turnId, refs);
    ctx.db.run('UPDATE assistant_conversations SET updated_at=? WHERE owner_id=? AND id=?', [now, ownerId, primary.id]);
    ctx.events.record(ownerId, 'assistant.stream.appended', 'assistant_conversation', primary.id);
    ctx.events.record(ownerId, 'assistant.conversation.updated', 'assistant_conversation', primary.id);
    return { turnId, created: true };
  });
}

function isQuietTime(now: number, quietStart: string, quietEnd: string): boolean {
  const { date } = bjParts(now);
  const start = parseHHmm(quietStart);
  const end = parseHHmm(quietEnd);
  const startMs = bjDateAt(date, start);
  const endMs = bjDateAt(date, end);
  if (startMs < endMs) return now >= startMs && now < endMs;
  return now >= startMs || now < endMs;
}

/**
 * Emits at most one morning briefing card per Beijing day after quiet hours end,
 * and stays completely silent (T0) if the night had zero deliveries, dreamings, or quieted notices.
 */
export function maybeEmitMorningBriefing(ctx: AppContext, ownerId: string): { turnId: string; created: boolean } | null {
  const now = ctx.clock.now();
  const { date } = bjParts(now);
  const dedupeKey = 'briefing:' + date;
  const existing = ctx.db.get<{ id: string }>(
    'SELECT id FROM assistant_conversation_turns WHERE owner_id=? AND dedupe_key=?',
    [ownerId, dedupeKey],
  );
  if (existing) return null;

  const settings = getDaySettings(ctx, ownerId);
  if (isQuietTime(now, settings.quietStart, settings.quietEnd)) return null;
  const morningEndMs = bjDateAt(date, parseHHmm(settings.quietEnd));
  if (now < morningEndMs) return null;

  const report = morningReport(ctx, ownerId, 'night');
  if (report.deliveredCount === 0 && report.dreamingCount === 0 && report.quietCount === 0) {
    return null;
  }

  return emitProactiveTurn(ctx, ownerId, {
    origin: 'briefing',
    dedupeKey,
    headline: `晨间简报 · ${date}`,
    text: `${report.summary}。夜间静默 ${report.sleepLabel}。`,
    reviewNote: {
      summary: '夜间运行概况',
      items: [
        `静默时长：${report.sleepLabel}`,
        `夜间开销：${report.costLabel}`,
        `完成交付：${report.deliveredCount} 份 · 整理记忆：${report.dreamingCount} 次 · 静音保留：${report.quietCount} 条`,
      ],
    },
    answeredAt: now,
  });
}
