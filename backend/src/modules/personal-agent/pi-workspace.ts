import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { aiCollectionById, aiCollectionRows } from '../ai/collection-privacy.js';
import { runReadTool } from '../ai/tools.js';
import { findListedAssignment, listAssignmentRows, toAssignmentSummary } from '../campus/assignments.js';
import { buildCalendar } from '../calendar/service.js';
import { resolveSearchHit } from '../search/routes.js';
import { privateSavedItem } from '../collections/saved-store.js';
import { monthRange, shiftMonth } from '../ledger/routes.js';
import { bjParts } from '../../platform/time.js';
import { hrefFor } from '../collections/service.js';
import { cityById } from '../footprints/gazetteer.js';
import { inboxAtTime } from '../inbox/query.js';
import { listSubscriptions } from '../ledger/subscriptions.js';
import { getCourseRow, meetingsOf } from '../campus/courses.js';
import { ContentBlockSchema } from '../collections/extract.js';
import { getTaskRow, listTasks } from '../tasks/service.js';
import { taskModelAccess } from '../tasks/model-privacy.js';
import { buildTodaySchedule } from '../today/today.js';
import { protectedText, publicPageUrl } from './pi-privacy.js';
import { canComparePrivateCommunications, protectedInput } from './pi-guard.js';

export const WorkspaceQuery = z.object({
  domain: z.enum([
    'today',
    'calendar',
    'search',
    'tasks',
    'campus',
    'inbox',
    'communications',
    'collections',
    'portfolio',
    'life',
    'ledger',
    'finance',
    'subscriptions',
    'homelab',
    'connections',
  ]),
  query: z.string().max(120).optional(),
  date: z.iso.date().optional(),
  view: z.enum(['day', '3day', 'week', 'month']).optional(),
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
    .optional(),
});

export interface Evidence {
  data: unknown;
  citations: { label: string; href: string }[];
  collectionIds?: string[];
  publicUrls?: string[];
}

export function collectionIsReadable(ctx: AppContext, ownerId: string, id: string): boolean {
  return !!ctx.db.get(
    `SELECT 1 FROM collection_items i WHERE i.owner_id=? AND i.id=? AND i.extraction_status='ok'
    AND NOT ${privateSavedItem}`,
    [ownerId, id],
  );
}
export function portfolioIsReadable(ctx: AppContext, ownerId: string, id: string): boolean {
  return !!ctx.db.get(
    `SELECT 1 FROM portfolio_items p LEFT JOIN github_repos r ON r.id=p.repo_id AND r.owner_id=p.owner_id
    WHERE p.owner_id=? AND p.id=? AND p.hidden=0 AND p.needs_review IS NULL
    AND (p.repo_id IS NULL OR (r.is_public=1 AND r.removed_at IS NULL))`,
    [ownerId, id],
  );
}

function ownerText(ctx: AppContext, ownerId: string, text: string, fallback: string): string {
  return canComparePrivateCommunications(ctx, ownerId) && !protectedInput(ctx, ownerId, text) ? text : fallback;
}

function transactionTitle(ctx: AppContext, ownerId: string, id: string, title: string): string {
  // The owner can replace the title of both imported and manual transactions.
  const originalImport = ctx.db.get(
    "SELECT 1 FROM transactions WHERE owner_id=? AND id=? AND source IN ('alipay','wechatpay') AND version=1",
    [ownerId, id],
  );
  return originalImport ? title : ownerText(ctx, ownerId, title, '账单记录');
}

export function readWorkspace(ctx: AppContext, ownerId: string, args: z.infer<typeof WorkspaceQuery>): Evidence {
  const find = (s: string) => !args.query || s.toLowerCase().includes(args.query.trim().toLowerCase());
  const page = (label: string, href: string) => ({ label, href });
  const calendarTitle = (item: { kind: string; title: string }) =>
    item.kind === 'event' ? ownerText(ctx, ownerId, item.title, '个人日程') : item.title;
  switch (args.domain) {
    case 'today': {
      const schedule = buildTodaySchedule(ctx, ownerId);
      const items = schedule.timeline.slice(0, 28).map((i) => ({
        title: calendarTitle(i),
        kind: i.kind,
        at: i.at,
        endAt: i.endAt,
        state: i.state,
        href: i.href,
      }));
      return {
        data: { date: schedule.date, teachingWeek: schedule.teachingWeekLabel, items },
        citations: [page('今天', '/today'), ...items.map((i) => page(i.title, i.href))],
      };
    }
    case 'calendar': {
      const cal = buildCalendar(ctx, ownerId, args.view ?? 'day', args.date);
      const href = '/calendar/' + cal.view + '?date=' + cal.anchor;
      const items = cal.items
        .filter((i) => i.kind !== 'task' || taskModelAccess(ctx, ownerId, i.id) === 'public')
        .map((i) => ({
          id: i.id,
          kind: i.kind,
          date: i.date,
          endDate: i.endDate,
          title: calendarTitle(i),
          time: i.timeLabel,
          state: i.state,
          recurring: i.recurring,
          href: i.href ?? (i.kind === 'event' ? '/calendar/day?date=' + i.date + '&event=' + i.id : href),
        }))
        .filter((i) => find(i.title))
        .slice(0, 48);
      return {
        data: { range: cal.range, label: cal.label, items },
        citations: [page('日程', href), ...items.map((i) => page(i.title, i.href))],
      };
    }
    case 'search': {
      if (!args.query?.trim()) return { data: { items: [] }, citations: [page('搜索', '/search')] };
      // Never query the native email, private chat or journal content index through the model.
      const hits = ctx.search.query(
        ownerId,
        args.query,
        ['assignment', 'course', 'task', 'collection', 'portfolio', 'transaction'],
        64,
      );
      const items = hits
        .flatMap(({ entityType: t, entityId: id }) => {
          if (t === 'task' && taskModelAccess(ctx, ownerId, id) !== 'public') return [];
          if (t === 'collection' && !collectionIsReadable(ctx, ownerId, id)) return [];
          if (t === 'portfolio' && !portfolioIsReadable(ctx, ownerId, id)) return [];
          if (t === 'collection' && !canComparePrivateCommunications(ctx, ownerId)) {
            const row = aiCollectionById(ctx, ownerId, id);
            const url = publicPageUrl(row.canonical_url);
            return url ? [{ id, type: t, title: new URL(url).hostname, href: hrefFor(row) }] : [];
          }
          const h = resolveSearchHit(ctx, ownerId, t, id);
          if (t === 'transaction' && h) {
            const title = transactionTitle(ctx, ownerId, id, h.title);
            return (title !== h.title && !find(title)) || protectedText(ctx, ownerId, title)
              ? []
              : [{ id, type: t, title, href: h.href }];
          }
          return h && !protectedText(ctx, ownerId, h.title) ? [{ id, type: t, title: h.title, href: h.href }] : [];
        })
        .slice(0, 20);
      return {
        data: { items },
        citations: [page('搜索', '/search'), ...items.map((i) => page(i.title, i.href))],
        collectionIds: items.filter((i) => i.type === 'collection').map((i) => i.id),
      };
    }
    case 'tasks': {
      // A task derived from private mail/chat can retain a user-edited title and notes.
      const items = listTasks(ctx, ownerId)
        .filter(
          (t) =>
            (!t.source || t.source.type === 'assignment') &&
            find(t.title) &&
            taskModelAccess(ctx, ownerId, t.id) === 'public',
        )
        .slice(0, 24)
        .filter((t) => !protectedText(ctx, ownerId, t.title))
        .map((t) => ({
          id: t.id,
          title: t.title,
          due: t.due,
          completed: t.completed,
          version: t.version,
          href: t.href,
        }));
      return { data: { items }, citations: [page('个人待办', '/tasks'), ...items.map((t) => page(t.title, t.href))] };
    }
    case 'campus': {
      const items = listAssignmentRows(ctx, ownerId)
        .filter((a) => find(a.title + ' ' + a.course_name))
        .sort(
          (a, b) =>
            Number(a.platform_status === 'submitted') - Number(b.platform_status === 'submitted') ||
            Math.abs((a.deadline_at ?? Infinity) - ctx.clock.now()) -
              Math.abs((b.deadline_at ?? Infinity) - ctx.clock.now()),
        )
        .slice(0, 24)
        .map((row) => {
          const a = toAssignmentSummary(ctx, row);
          return {
            id: a.id,
            title: a.title,
            course: a.course.name,
            deadline: a.deadline,
            platformStatus: a.platformStatus,
            personal: a.personal,
            updatedAt: row.updated_at,
            requirements: row.description.slice(0, 600),
            href: a.href,
          };
        });
      const courses = ctx.db
        .all<{ id: string; name: string }>(
          `SELECT c.id,c.name FROM courses c JOIN terms t ON t.id=c.term_id
        WHERE c.owner_id=? AND t.is_current=1 ORDER BY c.name LIMIT 40`,
          [ownerId],
        )
        .filter((c) => find(c.name));
      return {
        data: { items, courses },
        citations: [
          page('校园作业', '/assignments'),
          page('课表', '/calendar'),
          ...items.map((a) => page(a.title, a.href)),
          ...courses.map((c) => page(c.name, '/courses/' + c.id)),
        ],
      };
    }
    case 'inbox':
      return {
        data: ctx.db.all(
          `SELECT effective_status AS status,COUNT(*) AS count FROM ${inboxAtTime}
        WHERE owner_id=? GROUP BY effective_status`,
          [ctx.clock.now(), ownerId],
        ),
        citations: [page('收件箱', '/inbox')],
      };
    case 'communications': {
      const mail = ctx.db.get(
        'SELECT COUNT(*) AS messages,COALESCE(SUM(unread),0) AS unread FROM mail_messages WHERE owner_id=? AND body_state<>?',
        [ownerId, 'removed'],
      );
      const messages = canComparePrivateCommunications(ctx, ownerId)
        ? ctx.db.all(
            'SELECT c.provider AS channel,COUNT(*) AS conversations,SUM(m.unread_count) AS unread FROM conversations m JOIN connections c ON c.id=m.connection_id WHERE m.owner_id=? GROUP BY c.provider',
            [ownerId],
          )
        : null;
      const recentIncoming = ctx.db.all(
        `SELECT c.provider AS channel,COUNT(*) AS received FROM domain_events e
        JOIN connections c ON c.owner_id=e.owner_id AND c.id=e.payload->>'connectionId'
        WHERE e.owner_id=? AND e.type='message.received' AND e.created_at>=? AND e.payload->>'newIncoming'=1
        GROUP BY c.provider`,
        [ownerId, Date.now() - 86400000],
      );
      return {
        data: { mail, messages, unreadAvailable: messages !== null, incomingLast24Hours: recentIncoming },
        citations: [page('邮箱', '/email'), page('消息', '/messages')],
      };
    }
    case 'collections': {
      const mayCompare = canComparePrivateCommunications(ctx, ownerId);
      const items = aiCollectionRows(ctx, ownerId)
        .filter((r) => r.extraction_status === 'ok')
        .flatMap((r) => {
          const url = publicPageUrl(r.canonical_url);
          if (!url) return [];
          const source = new URL(url).hostname;
          const title = mayCompare ? r.title : source;
          if (!find(title) || protectedText(ctx, ownerId, title + '\n' + url)) return [];
          return [{ id: r.id, title, format: r.format, source, url, href: hrefFor(r) }];
        })
        .slice(0, 18);
      return {
        data: items,
        collectionIds: items.map((i) => i.id),
        publicUrls: items.map((i) => i.url),
        citations: [page('收藏', '/collection'), ...items.map((i) => page(i.title, i.href))],
      };
    }
    case 'portfolio': {
      const items = ctx.db
        .all<{ id: string; name: string; summary: string; group_kind: string; updated_at: number }>(
          `SELECT p.id,p.name,p.summary,p.group_kind,p.updated_at FROM portfolio_items p
        LEFT JOIN github_repos r ON r.id=p.repo_id AND r.owner_id=p.owner_id WHERE p.owner_id=? AND p.hidden=0 AND p.needs_review IS NULL
        AND (p.repo_id IS NULL OR (r.is_public=1 AND r.removed_at IS NULL)) ORDER BY p.pinned DESC,p.sort_order LIMIT 24`,
          [ownerId],
        )
        .filter((p) => find(p.name))
        .map((p) => ({ ...p, summary: p.summary.slice(0, 300) }));
      return {
        data: items,
        citations: [page('作品集', '/portfolio'), ...items.map((p) => page(p.name, '/portfolio/' + p.id))],
      };
    }
    case 'life': {
      const trips = ctx.db
        .all<{ city_id: string; start_date: string; end_date: string }>(
          `SELECT city_id,start_date,end_date FROM footprint_trips
        WHERE owner_id=? AND hidden=0 ORDER BY start_date DESC LIMIT 12`,
          [ownerId],
        )
        .flatMap((t) => {
          const city = cityById(t.city_id);
          return city ? [{ city: city.name, from: t.start_date, to: t.end_date }] : [];
        });
      const journals = ctx.db.all(
        'SELECT entry_date AS day,status FROM journal_entries WHERE owner_id=? ORDER BY entry_date DESC LIMIT 14',
        [ownerId],
      );
      const health = ctx.db.all(
        'SELECT day,steps,active_minutes FROM health_daily WHERE owner_id=? ORDER BY day DESC LIMIT 14',
        [ownerId],
      );
      return {
        data: { trips, journals, health },
        citations: [page('足迹', '/footprints'), page('日记', '/journal'), page('健康', '/health')],
      };
    }
    case 'ledger': {
      const { data } = runReadTool(ctx, ownerId, 'get_ledger_summary', { month: args.month, query: args.query });
      const { month, expenseCents, incomeCents, categories, transactionCount, recentTransactions } = data as {
        month: string;
        expenseCents: number;
        incomeCents: number;
        categories: unknown;
        transactionCount: number;
        recentTransactions: {
          id: string;
          title: string;
          category: string;
          amountCents: number;
          date: string;
          type: string;
          href: string;
        }[];
      };
      const items = recentTransactions
        .map(({ id, title, category, amountCents, date, type, href }) => ({
          id,
          title: transactionTitle(ctx, ownerId, id, title),
          category,
          amountCents,
          date,
          type,
          href,
        }))
        .filter((t) => find(t.title + ' ' + t.category));
      return {
        data: { month, expenseCents, incomeCents, categories, transactionCount, items },
        citations: [page('账单汇总', '/ledger'), ...items.map((i) => page(i.title, i.href))],
      };
    }
    case 'finance': {
      const end = args.month ?? bjParts(ctx.clock.now()).date.slice(0, 7);
      const months = Array.from({ length: 6 }, (_, i) => {
        const month = shiftMonth(end, i - 5);
        const [from, to] = monthRange(month);
        const sums = ctx.db.get<{ expenseCents: number; incomeCents: number; count: number }>(
          `SELECT COALESCE(SUM(CASE WHEN type='expense' THEN amount_cents END),0) AS expenseCents,
          COALESCE(SUM(CASE WHEN type='income' THEN amount_cents END),0) AS incomeCents,COUNT(*) AS count FROM transactions
          WHERE owner_id=? AND occurred_at>=? AND occurred_at<?`,
          [ownerId, from, to],
        )!;
        return { month, ...sums };
      });
      return { data: { months }, citations: [page('财务概览', '/finance')] };
    }
    case 'subscriptions': {
      const items = listSubscriptions(ctx, ownerId)
        .map((s) => ({
          id: s.id,
          name: s.source === 'calends' ? s.name : ownerText(ctx, ownerId, s.name, '手工订阅'),
          active: s.active,
          nextRenewal: s.nextRenewalDate,
          monthlyEquivalentCents: s.monthlyEquivalentCents,
          daysUntilRenewal: s.daysUntilRenewal,
          reminderDays: s.reminder.offsetDays,
          href: s.href,
        }))
        .filter((s) => find(s.name))
        .slice(0, 25);
      return { data: items, citations: [page('订阅', '/subscriptions'), ...items.map((s) => page(s.name, s.href))] };
    }
    case 'homelab': {
      const out = runReadTool(ctx, ownerId, 'get_homelab_status', {});
      return { data: out.data, citations: out.citations.map((c) => page(c.label, c.href)) };
    }
    case 'connections':
      return {
        data: ctx.db.all(
          'SELECT provider,status,COUNT(*) AS count FROM connections WHERE owner_id=? GROUP BY provider,status',
          [ownerId],
        ),
        citations: [page('连接状态', '/connections')],
      };
  }
}

export function readEvidenceRecord(ctx: AppContext, ownerId: string, href: string): Evidence {
  const match =
    /^\/(?:assignments|courses|tasks|collection\/(?:article|video)|portfolio|ledger)\/([\w-]+)(?:\/edit)?$/.exec(href);
  if (!match) throw Error('该来源没有更多可向模型展示的资料');
  const id = match[1]!;
  let title: string;
  let data: unknown;
  let collectionIds: string[] | undefined;
  let publicUrls: string[] | undefined;
  if (href.startsWith('/collection/')) {
    const row = aiCollectionById(ctx, ownerId, id);
    const url = publicPageUrl(row.canonical_url);
    if (!url || row.extraction_status !== 'ok') throw Error('原文受限');
    const mayCompare = canComparePrivateCommunications(ctx, ownerId);
    const blocks = z.array(ContentBlockSchema).safeParse(JSON.parse(mayCompare ? row.content || '[]' : '[]'));
    const excerpt = blocks.success
      ? blocks.data.flatMap((b) => ('text' in b ? [b.text] : b.type === 'list' ? b.items : [])).join('\n')
      : '';
    title = mayCompare ? row.title : new URL(url).hostname;
    data = {
      title,
      source: new URL(url).hostname,
      excerpt: excerpt && !protectedInput(ctx, ownerId, excerpt) ? excerpt.slice(0, 6500) : null,
      url,
      extractedAt: row.extracted_at,
    };
    collectionIds = [id];
    publicUrls = [url];
  } else if (href.startsWith('/tasks/')) {
    if (taskModelAccess(ctx, ownerId, id) !== 'public') throw Error('此任务仅可在工作台处理');
    const t = getTaskRow(ctx, ownerId, id);
    title = t.title;
    data = {
      title,
      notes: protectedText(ctx, ownerId, t.notes) ? null : t.notes.slice(0, 4000),
      completed: !!t.completed,
      dueAt: t.due_at,
      version: t.version,
    };
  } else if (href.startsWith('/assignments/')) {
    const a = findListedAssignment(ctx, ownerId, id);
    if (!a) throw Error('原作业不可用');
    const summary = toAssignmentSummary(ctx, a);
    title = a.title;
    data = {
      title,
      sourceVersion: a.source_version,
      course: a.course_name,
      requirements: a.description.slice(0, 6500),
      deadline: summary.deadline,
      platformStatus: a.platform_status,
      personal: summary.personal,
    };
  } else if (href.startsWith('/courses/')) {
    const c = getCourseRow(ctx, ownerId, id);
    title = c.name;
    data = {
      title,
      meetings: meetingsOf(ctx, id)
        .slice(0, 28)
        .map((m) => ({
          weekday: m.weekday,
          startMinute: m.start_min,
          endMinute: m.end_min,
          weekFrom: m.week_from,
          weekTo: m.week_to,
          parity: m.parity,
        })),
    };
  } else if (href.startsWith('/portfolio/')) {
    const item = ctx.db.get<{
      name: string;
      summary: string;
      role: string;
      problem: string;
      contribution: string;
      outcome: string;
    }>(
      `SELECT p.name,p.summary,p.role,p.problem,p.contribution,p.outcome
      FROM portfolio_items p LEFT JOIN github_repos r ON r.id=p.repo_id WHERE p.owner_id=? AND p.id=? AND p.hidden=0 AND p.needs_review IS NULL
      AND (p.repo_id IS NULL OR (r.is_public=1 AND r.removed_at IS NULL))`,
      [ownerId, id],
    );
    if (!item) throw Error('作品不可用');
    title = item.name;
    data = item;
  } else {
    const t = ctx.db.get<{
      title: string;
      type: string;
      amountCents: number;
      category: string;
      occurredAt: number;
      version: number;
    }>(
      `SELECT title,type,amount_cents AS amountCents,
      category,occurred_at AS occurredAt,version FROM transactions WHERE owner_id=? AND id=?`,
      [ownerId, id],
    );
    if (!t) throw Error('账单不可用');
    title = transactionTitle(ctx, ownerId, id, t.title);
    data = { ...t, title };
  }
  return { data, citations: [{ label: title, href }], collectionIds, publicUrls };
}
