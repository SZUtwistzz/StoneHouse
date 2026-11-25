import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { errorResponses } from '../../platform/http.js';
import { bjParts } from '../../platform/time.js';
import type { ConnectionRow } from '../connections/repo.js';
import { ConversationSummarySchema, toConversationSummary } from '../messaging/routes.js';
import type { ConversationRow, MessageRow } from '../messaging/service.js';
import { TaskViewSchema, listTasks } from '../tasks/service.js';
import { TodayScheduleSchema, buildTodaySchedule } from './today.js';
import { SubscriptionSchema, listSubscriptions } from '../ledger/subscriptions.js';

const TodayPageSchema = TodayScheduleSchema.extend({
  replies: z
    .array(ConversationSummarySchema.extend({ waitingMessageId: z.string(), waitingText: z.string() }))
    .describe('需要回复: last message today is inbound and either mentions me or is a personal chat'),
  tasks: z.object({ open: z.array(TaskViewSchema), completed: z.array(TaskViewSchema).describe('Demote visually') }),
  renewals: z.array(SubscriptionSchema).describe('Subscriptions whose personal reminder window includes today'),
});

function repliesNeeded(ctx: AppContext, ownerId: string, now: number) {
  const today = bjParts(now).date;
  const rows = ctx.db.all<ConversationRow & { conn: string }>(
    `SELECT c.* FROM conversations c WHERE c.owner_id = ? AND c.needs_attention = 1 AND c.chat_type <> 'bot' ORDER BY c.mentions_me DESC, c.last_message_at DESC`,
    [ownerId],
  );
  const out = [];
  for (const c of rows) {
    const last = ctx.db.get<MessageRow>('SELECT * FROM messages WHERE conversation_id = ? ORDER BY sent_at DESC, created_at DESC LIMIT 1', [c.id]);
    if (!last || last.direction !== 'in' || bjParts(last.sent_at).date !== today) continue;
    if (!(c.mentions_me === 1 || c.chat_type === 'direct')) continue;
    const conn = ctx.db.get<ConnectionRow>('SELECT * FROM connections WHERE id = ?', [c.connection_id])!;
    out.push({ ...toConversationSummary(ctx, c, conn), waitingMessageId: last.id, waitingText: last.text });
    if (out.length === 3) break;
  }
  return out;
}

export function registerTodayRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.withTypeProvider<ZodTypeProvider>().get('/v1/today', {
    schema: {
      tags: ['today'],
      summary: '今天（01）：桌面与 iPhone 共用同一份按北京时间排好序的安排、待回复与今日待办',
      querystring: z.object({
        at: z.string().datetime({ offset: true }).optional().describe('Preview the page as of this moment (ISO 8601 with offset)'),
      }),
      response: { 200: TodayPageSchema, ...errorResponses },
    },
    handler: async (req) => {
      const at = req.query.at ? Date.parse(req.query.at) : undefined;
      const schedule = buildTodaySchedule(ctx, req.ownerId, at);
      const now = at ?? ctx.clock.now();
      const tasks = listTasks(ctx, req.ownerId);
      const today = bjParts(now).date;
      const dueToday = (t: (typeof tasks)[number]) => t.due.at !== null && t.due.at.slice(0, 10) <= today;
      return {
        ...schedule,
        replies: repliesNeeded(ctx, req.ownerId, now),
        tasks: {
          open: tasks.filter((t) => !t.completed && dueToday(t)),
          completed: tasks.filter((t) => t.completed && t.due.at?.slice(0, 10) === today),
        },
        renewals: listSubscriptions(ctx, req.ownerId).filter((s) => s.reminder.dueToday),
      };
    },
  });
}
