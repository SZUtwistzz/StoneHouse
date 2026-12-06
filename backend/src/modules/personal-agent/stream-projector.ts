import type { AppContext } from '../../context.js';
import { newId } from '../../platform/ids.js';
import { bjDateAt, bjParts, parseHHmm } from '../../platform/time.js';
import type { AssistantTurnResponse } from '../ai/assistant.js';
import { ensurePrimaryConversation } from '../ai/conversations.js';
import { redactSecrets, redactValues } from '../ai/redact-secrets.js';
import { readableCollection, type SourceRef } from '../ai/source-access.js';
import { indexSources, type Retention } from '../ai/source-retention.js';
import type { ReviewNote, StreamSegment, TurnMetadataAnchor } from '../ai/stream-schema.js';
import type { Citation } from '../ai/tools.js';
import { getDaySettings } from './day-settings.js';
import { morningReport } from './morning-report.js';
import { buildTodaySchedule } from '../today/today.js';

export type ProactiveOrigin = 'urgent' | 'delivery' | 'watch' | 'briefing' | 'reminder';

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

function buildDailyBriefingBody(ctx: AppContext, ownerId: string, now: number, reportSummary: string, sleepLabel: string): string {
  const todayDate = bjParts(now).date;
  const todayStart = bjDateAt(todayDate, 0);
  const yesterdayStart = todayStart - 86_400_000;
  const yesterdayDate = bjParts(yesterdayStart).date;
  const tomorrowStart = todayStart + 86_400_000;

  const doneTasks = ctx.db.all<{ title: string }>(
    `SELECT title FROM tasks WHERE owner_id=? AND completed=1 AND completed_at>=? AND completed_at<?
     AND id NOT IN (SELECT task_id FROM personal_agent_tasks WHERE owner_id=?)
     ORDER BY completed_at DESC LIMIT 5`,
    [ownerId, yesterdayStart, todayStart, ownerId],
  );
  const savedItems = ctx.db.all<{ title: string }>(
    `SELECT i.title FROM collection_items i WHERE i.owner_id=? AND i.saved_at>=? AND i.saved_at<? AND ${readableCollection}
     ORDER BY i.saved_at DESC LIMIT 5`,
    [ownerId, yesterdayStart, todayStart],
  );
  const expense = ctx.db.get<{ cnt: number; total_cents: number }>(
    `SELECT COUNT(*) AS cnt, COALESCE(SUM(amount_cents),0) AS total_cents
     FROM transactions WHERE owner_id=? AND type='expense' AND occurred_at>=? AND occurred_at<?`,
    [ownerId, yesterdayStart, todayStart],
  )!;
  const footprints = ctx.db.all<{ place: string }>(
    'SELECT place FROM footprints WHERE owner_id=? AND visit_date=? ORDER BY created_at ASC LIMIT 5',
    [ownerId, yesterdayDate],
  );
  const health = ctx.db.get<{ steps: number | null }>(
    'SELECT MAX(steps) AS steps FROM health_daily WHERE owner_id=? AND day=?',
    [ownerId, yesterdayDate],
  );
  const journal = ctx.db.get<{ title: string }>(
    'SELECT title FROM journal_entries WHERE owner_id=? AND entry_date=? ORDER BY updated_at DESC LIMIT 1',
    [ownerId, yesterdayDate],
  );

  const yesterdayInbox = ctx.db.get<{ cnt: number }>(
    'SELECT COUNT(*) AS cnt FROM inbox_items WHERE owner_id=? AND received_at>=? AND received_at<?',
    [ownerId, yesterdayStart, todayStart],
  )!.cnt;
  const changedAssignments = ctx.db.all<{ title: string; course_name: string }>(
    `SELECT title, course_name FROM assignments WHERE owner_id=? AND updated_at>=? AND updated_at<?
     AND platform_status<>'submitted' ORDER BY updated_at DESC LIMIT 4`,
    [ownerId, yesterdayStart, todayStart],
  );
  const yesterdayCalendar = ctx.db.all<{ title: string }>(
    `SELECT title FROM calendar_events WHERE owner_id=? AND deleted_at IS NULL
     AND start_date<=? AND COALESCE(end_date,start_date)>=? ORDER BY COALESCE(start_min,0) ASC LIMIT 4`,
    [ownerId, yesterdayDate, yesterdayDate],
  );

  const yesterdayLines: string[] = [];
  if (doneTasks.length) {
    const names = doneTasks.slice(0, 3).map((t) => `「${redactSecrets(t.title).slice(0, 32)}」`).join('、');
    yesterdayLines.push(`- **完成待办**：${doneTasks.length} 项（${names}${doneTasks.length > 3 ? ' 等' : ''}）`);
  }
  if (yesterdayCalendar.length) {
    const names = yesterdayCalendar.slice(0, 3).map((e) => `「${redactSecrets(e.title).slice(0, 28)}」`).join('、');
    yesterdayLines.push(`- **昨日日程**：${yesterdayCalendar.length} 项（${names}${yesterdayCalendar.length > 3 ? ' 等' : ''}）`);
  }
  if (changedAssignments.length) {
    const names = changedAssignments
      .slice(0, 3)
      .map((a) => `「${redactSecrets(a.title).slice(0, 28)}」`)
      .join('、');
    yesterdayLines.push(`- **作业动态**：${changedAssignments.length} 项（${names}${changedAssignments.length > 3 ? ' 等' : ''}）`);
  }
  if (yesterdayInbox > 0) {
    yesterdayLines.push(`- **收件箱动态**：昨日新进 ${yesterdayInbox} 条待处理事项`);
  }
  if (savedItems.length) {
    const names = savedItems.slice(0, 3).map((c) => `「${redactSecrets(c.title).slice(0, 36)}」`).join('、');
    yesterdayLines.push(`- **新增收藏**：${savedItems.length} 篇（${names}${savedItems.length > 3 ? ' 等' : ''}）`);
  }
  if (expense.cnt > 0) {
    yesterdayLines.push(`- **消费记账**：${expense.cnt} 笔，合计 ¥${(expense.total_cents / 100).toFixed(2)}`);
  }
  if (footprints.length || (health?.steps && health.steps > 0)) {
    const parts: string[] = [];
    if (footprints.length) {
      parts.push(`到访 ${footprints.slice(0, 3).map((f) => redactSecrets(f.place).slice(0, 24)).join('、')}`);
    }
    if (health?.steps && health.steps > 0) {
      parts.push(`步数 ${health.steps.toLocaleString('en-US')} 步`);
    }
    yesterdayLines.push(`- **足迹与活动**：${parts.join(' · ')}`);
  }
  if (journal) {
    const title = redactSecrets(journal.title).trim();
    yesterdayLines.push(`- **日记记录**：${title ? `《${title.slice(0, 36)}》` : '已更新 1 篇日记'}`);
  }

  const openTasks = ctx.db.get<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM tasks WHERE owner_id=? AND completed=0
     AND id NOT IN (SELECT task_id FROM personal_agent_tasks WHERE owner_id=?)`,
    [ownerId, ownerId],
  )!.cnt;
  const dueToday = ctx.db.get<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM tasks WHERE owner_id=? AND completed=0 AND due_at>=? AND due_at<?
     AND id NOT IN (SELECT task_id FROM personal_agent_tasks WHERE owner_id=?)`,
    [ownerId, todayStart, tomorrowStart, ownerId],
  )!.cnt;
  const pendingInbox = ctx.db.get<{ cnt: number }>(
    "SELECT COUNT(*) AS cnt FROM inbox_items WHERE owner_id=? AND status='pending'",
    [ownerId],
  )!.cnt;
  const firingAlertRows = ctx.db.all<{ title: string }>(
    "SELECT title FROM hl_events WHERE owner_id=? AND status='firing' ORDER BY started_at DESC LIMIT 3",
    [ownerId],
  );
  const firingAlerts = firingAlertRows.length;

  // Build "今日最重要 3 件事" deterministically from firing alerts (at most 1 summary slot so alerts
  // don't crowd out today's schedule/tasks), overdue/today assignments, today's schedule/courses,
  // tasks due today, and remaining open tasks.
  const top3: string[] = [];
  const pushTop = (line: string) => {
    if (top3.length < 3 && !top3.includes(line)) top3.push(line);
  };
  if (firingAlertRows.length) {
    const first = redactSecrets(firingAlertRows[0]!.title).slice(0, 36);
    pushTop(`处理告警：${first}${firingAlerts > 1 ? ` 等 ${firingAlerts} 条` : ''}`);
  }
  try {
    const todayPlan = buildTodaySchedule(ctx, ownerId, now);
    for (const ov of todayPlan.overdue) {
      pushTop(`逾期作业：${redactSecrets(ov.title).slice(0, 36)}（${redactSecrets(ov.course.name).slice(0, 18)}）`);
    }
    const prioritized = [
      ...todayPlan.timeline.filter((it) => it.kind === 'assignment' && it.state !== 'past'),
      ...todayPlan.timeline.filter((it) => (it.kind === 'event' || it.kind === 'course') && it.state !== 'past'),
    ];
    for (const it of prioritized) {
      const when = it.urgencyBadge || it.periodLabel || it.timeLabel;
      pushTop(`${when ? `${when} · ` : ''}${redactSecrets(it.title).slice(0, 38)}`);
    }
  } catch {
    // Today schedule unavailable (e.g. minimal test DB): fall back to open tasks below.
  }
  if (top3.length < 3) {
    const upcomingTasks = ctx.db.all<{ title: string; due_at: number | null }>(
      `SELECT title, due_at FROM tasks WHERE owner_id=? AND completed=0
       AND id NOT IN (SELECT task_id FROM personal_agent_tasks WHERE owner_id=?)
       ORDER BY CASE WHEN due_at>=? AND due_at<? THEN 0 WHEN due_at IS NOT NULL THEN 1 ELSE 2 END,
                due_at ASC, created_at DESC LIMIT 3`,
      [ownerId, ownerId, todayStart, tomorrowStart],
    );
    for (const t of upcomingTasks) {
      const label = t.due_at != null && t.due_at >= todayStart && t.due_at < tomorrowStart ? '今日到期' : '推进待办';
      pushTop(`${label}：${redactSecrets(t.title).slice(0, 40)}`);
    }
  }

  const todayParts: string[] = [];
  if (openTasks > 0) todayParts.push(`未完成待办 ${openTasks} 项${dueToday > 0 ? `（今日到期 ${dueToday} 项）` : ''}`);
  if (pendingInbox > 0) todayParts.push(`收件箱待分拣 ${pendingInbox} 条`);
  if (firingAlerts > 0) todayParts.push(`活跃告警 ${firingAlerts} 条`);

  const sections: string[] = [];
  if (yesterdayLines.length) {
    sections.push(`**昨日工作台回顾（${yesterdayDate.slice(5)}）**\n${yesterdayLines.join('\n')}`);
  } else {
    sections.push(`${reportSummary}。夜间静默 ${sleepLabel}。`);
  }
  if (top3.length) {
    sections.push(`**今日最重要 ${top3.length} 件事（${todayDate.slice(5)}）**\n${top3.map((item, idx) => `${idx + 1}. ${item}`).join('\n')}`);
  }
  if (todayParts.length) {
    sections.push(`**工作台概况**：${todayParts.join(' · ')}。`);
  }
  return sections.join('\n\n');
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
    text: buildDailyBriefingBody(ctx, ownerId, now, report.summary, report.sleepLabel),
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
