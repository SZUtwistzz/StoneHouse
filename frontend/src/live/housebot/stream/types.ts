/**
 * View models for HouseBot's single, never-ending conversation stream.
 *
 * Everything here is presentation-only: the stream components render what they are given and report
 * intent back through callbacks. Statuses, counts and times come from the server as-is; nothing in
 * this folder recalculates a deadline, an amount or a proposal's outcome.
 */

/** Who opened a turn, and why. The last five are 小石 speaking first, without being asked. */
export type StreamTurnOrigin =
  | 'owner'     // the owner wrote
  | 'reply'     // 小石 answering the owner
  | 'urgent'    // 紧急插播: something needs attention now
  | 'delivery'  // 直发交付: a finished piece of delegated work
  | 'watch'     // 守候命中: a standing watch found what it was waiting for
  | 'briefing'  // 晨间简报
  | 'reminder'; // 到点提醒: a todo the owner asked to be reminded of

export const PROACTIVE_ORIGINS: ReadonlySet<StreamTurnOrigin> = new Set(['urgent', 'delivery', 'watch', 'briefing', 'reminder']);

/** Quiet things that happened in the stream, shown as a centred pill rather than a bubble. */
export type TimelineEventKind =
  | 'routine_created'
  | 'routine_paused'
  | 'routine_resumed'
  | 'watch_set'
  | 'reminder_set'
  | 'records_added'
  | 'delegation_started'
  | 'delegation_done';

export interface TimelineEventItem {
  id: string;
  kind: TimelineEventKind;
  /** What happened, as the owner would say it: 「已建立例行任务」「已新增 3 项订阅」. */
  title: string;
  /** The object it happened to: 「每日巡检畅课作业截止」. */
  detail?: string;
  /** ISO time of the event; shown as HH:mm in Beijing time. */
  at?: string;
  /** Id of the routine, watch or delegation the pill opens; when absent the pill is not clickable. */
  targetId?: string;
}

/** One piece of a reply. A reply streams as one or more bubbles, with event pills between them. */
export type StreamSegment =
  | { id: string; type: 'text'; text: string; streaming?: boolean }
  | { id: string; type: 'event'; event: TimelineEventItem };

/** A point in the stream another turn (or the composer) quotes. */
export interface StreamAnchor {
  turnId: string;
  segmentId?: string;
  author: 'owner' | 'pebble';
  /** A short, single-line excerpt of what is being quoted. */
  excerpt: string;
}

export type StreamProposalStatus = 'pending' | 'confirming' | 'confirmed' | 'skipped' | 'failed';

/** A workbench change 小石 has prepared and the owner has to approve, shown inline in the stream. */
export interface StreamProposal {
  id: string;
  /** One line: 「新增订阅 · Spotify 家庭版 · 每月 ¥15.00」. */
  summary: string;
  /** Optional second line with the before → after or the source. */
  detail?: string;
  /** Field-by-field preview of the change: what it was, what it becomes. */
  diff?: StreamProposalDiff[];
  /** Deletes or removes something: its 确定 reads as a warning. */
  destructive?: boolean;
  status: StreamProposalStatus;
  /** Plain-language reason, only when status is `failed`. */
  error?: string;
  /** The failed row's action, when it is not a plain 重试 (an expired preview asks to be previewed again). */
  retryLabel?: string;
}

export interface StreamProposalDiff {
  label: string;
  before?: string | null;
  after?: string | null;
}

/** A light note under a delivered piece of work: what was checked, folded away by default. */
export interface ReviewNote {
  /** The closed line: 「已核对 3 处来源」. */
  summary: string;
  items: string[];
}

export interface StreamTurnView {
  id: string;
  origin: StreamTurnOrigin;
  /** ISO time the turn began. */
  at: string;
  /** Headline for proactive turns (紧急插播 / 交付 / 守候 / 简报); ignored for owner and reply turns. */
  headline?: string;
  /** The reply split into bubbles and pills. When absent, `text` is rendered as one bubble. */
  segments?: StreamSegment[];
  /** Single-bubble Markdown fallback. */
  text?: string;
  /** True while the turn's last bubble is still being written. */
  streaming?: boolean;
  /** Changes waiting for the owner's 确定, confirmed in place. */
  proposals?: StreamProposal[];
  reviewNote?: ReviewNote;
  replyTo?: StreamAnchor;
}
