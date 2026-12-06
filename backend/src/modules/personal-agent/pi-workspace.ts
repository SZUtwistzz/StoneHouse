import type { SQLInputValue } from 'node:sqlite';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { authorizedTaskSource, pageFields, personalDomains, personalHref, personalRecord, readPersonal } from '../ai/personal-reads.js';
import { canReadAccount, collectionAuthorization, generationFor, readableCollection, type SourceRef } from '../ai/source-access.js';
import { hrefFor, UNCATEGORIZED } from '../collections/service.js';
import { eventDetail, eventSummary, getEventRow, type EventRow } from '../homelab/service.js';
import { readMailBody } from '../mail/sync.js';
import { redactSecrets, redactValues } from '../ai/redact-secrets.js';
import { chatRows } from '../ai/chat-reader.js';
import { runReadTool, type LedgerDayReceipt } from '../ai/tools.js';
import { findListedAssignment, listAssignmentRows, toAssignmentSummary } from '../campus/assignments.js';
import { buildCalendar } from '../calendar/service.js';
import { resolveSearchHit } from '../search/routes.js';
import type { SearchEntityType } from '../../platform/search.js';
import type { VectorHit } from '../../platform/vector-index.js';
import { monthRange, shiftMonth } from '../ledger/routes.js';
import { WEEKDAY_SHORT, bjParts, hhmm } from '../../platform/time.js';
import { inboxAtTime } from '../inbox/query.js';
import { listSubscriptions, subscriptionCharges } from '../ledger/subscriptions.js';
import { findCurrentTerm, getCourseRow, meetingsOf, teachingWeek } from '../campus/courses.js';
import { atlasView } from '../footprints/service.js';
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
    ...personalDomains,
    'portfolio',
    'life',
    'ledger',
    'finance',
    'subscriptions',
    'homelab',
    'connections',
  ]),
  ...pageFields,
  cursor:z.string().regex(/^(?:\d{1,9}:\d{1,9}|h\d{1,9})$/).optional(),
  query: z.string().max(120).optional(),
  date: z.iso.date().optional(),
  view: z.enum(['day', '3day', 'week', 'month']).optional(),
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
    .optional(),
  compact: z.boolean().optional(),
  summary: z.boolean().optional(),
});

export interface Evidence {
  ledgerDay?: LedgerDayReceipt;
  sourceRefs?: SourceRef[];
  data: unknown;
  citations: { label: string; href: string }[];
  collectionIds?: string[];
  publicUrls?: string[];
}

export function collectionIsReadable(ctx: AppContext, ownerId: string, id: string): boolean {
  return !!ctx.db.get(
    `SELECT 1 FROM collection_items i WHERE i.owner_id=? AND i.id=? AND ${readableCollection}`,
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
  return !protectedInput(ctx, ownerId, text) ? text : fallback;
}

function transactionTitle(ctx: AppContext, ownerId: string, id: string, title: string): string {
  // The owner can replace the title of both imported and manual transactions.
  const originalImport = ctx.db.get(
    "SELECT 1 FROM transactions WHERE owner_id=? AND id=? AND source IN ('alipay','wechatpay') AND version=1",
    [ownerId, id],
  );
  return originalImport ? title : ownerText(ctx, ownerId, title, '账单记录');
}

function readCompactCollections(
  ctx: AppContext,
  ownerId: string,
  args: z.infer<typeof WorkspaceQuery>,
): Evidence {
  const params: SQLInputValue[] = [];
  const predicates: string[] = [];
  const bind = (condition: string, ...values: SQLInputValue[]) => {
    predicates.push(condition);
    params.push(...values);
  };
  bind('i.owner_id=? AND ' + readableCollection, ownerId);
  if (args.from) bind('i.saved_at>=?', Date.parse(args.from + 'T00:00:00+08:00'));
  if (args.to) bind('i.saved_at<?', Date.parse(args.to + 'T00:00:00+08:00') + 86400000);
  if (args.date) {
    const start = Date.parse(args.date + 'T00:00:00+08:00');
    bind('i.saved_at>=? AND i.saved_at<?', start, start + 86400000);
  }
  if (args.query) bind('instr(lower(i.title||i.personal_note||i.description||i.site_summary),lower(?))', args.query);
  const rows = ctx.db.all<{
    id: string;
    title: string;
    format: string;
    extraction_status: string;
    savedDate: string;
    savedMonth: string;
    generation: string;
  }>(
    `SELECT i.id,i.title,i.format,i.extraction_status,
      date(i.saved_at/1000,'unixepoch','+8 hours') AS savedDate,
      substr(date(i.saved_at/1000,'unixepoch','+8 hours'),1,7) AS savedMonth,
      CAST(i.saved_at AS TEXT)||':'||${collectionAuthorization} AS generation
     FROM collection_items i WHERE ${predicates.join(' AND ')} ORDER BY i.saved_at DESC,i.id`,
    params,
  );
  const categoryMap = new Map<string, string[]>();
  for (const { item_id, name } of ctx.db.all<{ item_id: string; name: string }>(
    `SELECT ic.item_id, c.name FROM collection_categories c
     JOIN collection_item_categories ic ON ic.category_id = c.id
     WHERE c.owner_id = ? AND c.name <> ? ORDER BY ic.item_id, c.sort_order`,
    [ownerId, UNCATEGORIZED],
  )) {
    const existing = categoryMap.get(item_id);
    if (existing) existing.push(name);
    else categoryMap.set(item_id, [name]);
  }
  const byCategoryCounts = new Map<string, number>();
  const byFormatCounts = new Map<string, number>();
  const byMonthCounts = new Map<string, number>();
  for (const row of rows) {
    const cats = categoryMap.get(row.id) ?? [];
    if (cats.length === 0) byCategoryCounts.set(UNCATEGORIZED, (byCategoryCounts.get(UNCATEGORIZED) ?? 0) + 1);
    else for (const cat of cats) byCategoryCounts.set(cat, (byCategoryCounts.get(cat) ?? 0) + 1);
    byFormatCounts.set(row.format, (byFormatCounts.get(row.format) ?? 0) + 1);
    if (row.savedMonth) byMonthCounts.set(row.savedMonth, (byMonthCounts.get(row.savedMonth) ?? 0) + 1);
  }
  const sortCounts = (counts: Map<string, number>) =>
    [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'));
  const MAX_COMPACT_ITEMS = 200;
  const pageRows = rows.slice(0, MAX_COMPACT_ITEMS);
  const items = pageRows.map((r) => ({
    id: r.id,
    title: r.title.slice(0, 120),
    format: r.format,
    categories: categoryMap.get(r.id) ?? [],
    savedAt: r.savedDate,
    href: hrefFor(r as Parameters<typeof hrefFor>[0]),
  }));
  const sourceRefs: SourceRef[] = pageRows.map((r) => {
    const ref = { ownerId, kind: 'collection' as const, id: r.id };
    return { ...ref, generation: generationFor(ctx, ref, r.generation) };
  });
  return redactValues({
    data: {
      compact: true,
      totalCount: rows.length,
      shownCount: items.length,
      truncated: rows.length > MAX_COMPACT_ITEMS,
      byCategory: sortCounts(byCategoryCounts).map(([category, count]) => ({ category, count })),
      byFormat: sortCounts(byFormatCounts).map(([format, count]) => ({ format, count })),
      byMonth: [...byMonthCounts.entries()]
        .sort((a, b) => b[0].localeCompare(a[0]))
        .slice(0, 24)
        .map(([month, count]) => ({ month, count })),
      items,
    },
    citations: [{ label: '收藏库概览', href: '/collections' }, ...items.slice(0, 40).map((i) => ({ label: i.title || '原记录', href: i.href }))],
    collectionIds: pageRows.map((r) => r.id),
    sourceRefs,
  });
}

export const MAIN_SEARCH_TYPES: SearchEntityType[] = ['assignment','course','email','journal','task','collection','portfolio','transaction'];

/**
 * A HouseBot search query reaches an external embedding endpoint only from a clean turn and
 * only when it carries no protected text, the same rule outbound public research follows:
 * third-party mail or chat can be evidence, never the author of an outbound request.
 */
export function mayEmbedQuery(ctx: AppContext, ownerId: string, query: string, taintedByThirdParty: boolean): boolean {
  if (!ctx.hybrid.vectors?.provider.external) return true;
  return !taintedByThirdParty && !protectedText(ctx, ownerId, query);
}

/**
 * `semantic` is the pre-computed vector side for domain 'search' (see HybridSearch.semanticHits).
 * Omitted or null keeps the FTS5-only behaviour and its `main:chat` cursor.
 */
export function readWorkspace(ctx: AppContext, ownerId: string, args: z.infer<typeof WorkspaceQuery>, semantic?: VectorHit[] | null): Evidence {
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
      const sourceRefs: SourceRef[] = [];
      const items = cal.items
        .filter((i) => {
          if (i.kind !== 'task') return true;
          if (taskModelAccess(ctx, ownerId, i.id) === 'public') return true;
          const refs = authorizedTaskSource(ctx, ownerId, i.id);
          if (refs) {
            sourceRefs.push(...refs);
            return true;
          }
          return false;
        })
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
        ...(sourceRefs.length ? { sourceRefs } : {}),
        citations: [page('日程', href), ...items.map((i) => page(i.title, i.href))],
      };
    }
    case 'search': {
      if (!args.query?.trim()) return { data: { items: [] }, citations: [page('搜索', '/search')] };
      const limit = Math.min(40,args.limit ?? 20);
      if(args.offset && !args.cursor) throw Error('跨域搜索请使用上一页的 nextCursor');
      const text = args.query.trim();
      const match = [...text].length>=3;
      // Search the active chat index directly, including the worker's read-only disk.
      const chatSearch=(n:number,offset:number)=>chatRows<{entityId:string;rank:number}>(ctx,
        'SELECT entity_id AS entityId,' + (match?'bm25(search_index)':'0') + ' AS rank FROM '+(ctx.readonlyChatPath?'search_index':ctx.db.chatTable('search_index'))+
        " WHERE owner_id=? AND entity_type='message' AND "+(match?'search_index MATCH ?':'(instr(title,?) OR instr(body,?))')+' ORDER BY rank,entity_id LIMIT ? OFFSET ?',
        [ownerId,...(match?['"'+text.replaceAll('"','""')+'"']:[text,text]),n,offset]);
      const fused = !!semantic || !!args.cursor?.startsWith('h');
      let mainOffset=0,chatOffset=0,fusedOffset=0;
      let hits:Array<{entityType:SearchEntityType;entityId:string;rank:number}>;
      if (fused) {
        // Hybrid pages walk one RRF-fused list (FTS5 main + chat, then vectors); cursor `h<n>`.
        fusedOffset=Number(args.cursor?.startsWith('h')?args.cursor.slice(1):0);
        const pool=Math.max(60,fusedOffset+limit+1);
        const lexical=[...ctx.search.queryMainPage(ownerId,args.query,MAIN_SEARCH_TYPES,pool,0),
          ...(chatSearch(pool,0)??[]).map(hit=>({...hit,entityType:'message' as const}))].sort((a,b)=>a.rank-b.rank);
        hits=ctx.hybrid.fuse(lexical,semantic??[]).slice(fusedOffset);
      } else {
        [mainOffset=0,chatOffset=0]=(args.cursor??'0:0').split(':').map(Number);
        const mainHits = ctx.search.queryMainPage(ownerId,args.query,MAIN_SEARCH_TYPES,limit+1,mainOffset);
        const chatHits = chatSearch(limit+1,chatOffset);
        hits=[...mainHits,...(chatHits??[]).map(hit=>({...hit,entityType:'message' as const}))].sort((a,b)=>a.rank-b.rank);
      }
      const sourceRefs:SourceRef[]=[];
      const items:{id:string;type:string;title:string;href:string}[]=[];
      let consumed=0;
      for(const {entityType:t,entityId:id} of hits) {
        if(consumed>=limit) break;
        consumed++;
        if(fused) fusedOffset++; else if(t==='message') chatOffset++; else mainOffset++;
        if(t==='email'||t==='message'||t==='collection'||t==='journal') {
          try {
            const ev=readPersonal(ctx,ownerId,{domain:t==='message'?'messages':t==='collection'?'collections':t},id);
            if(ev.citations[0]){
              sourceRefs.push(...ev.sourceRefs??[]);
              items.push({id,type:t,title:ev.citations[0].label,href:ev.citations[0].href});
            }
          } catch { /* stale index entries have no readable original */ }
          continue;
        }
        if(t==='task' && taskModelAccess(ctx,ownerId,id)!=='public') {
          const refs = authorizedTaskSource(ctx, ownerId, id);
          if (!refs) continue;
          sourceRefs.push(...refs);
        }
        if(t==='portfolio' && !portfolioIsReadable(ctx,ownerId,id)) continue;
        const h=resolveSearchHit(ctx,ownerId,t,id);
        if(h) items.push({id,type:t,title:t==='transaction'?transactionTitle(ctx,ownerId,id,h.title):h.title,href:h.href});
      }
      return redactValues({data:{items,nextCursor:hits.length>consumed?(fused?'h'+fusedOffset:mainOffset+':'+chatOffset):null},citations:[page('搜索','/search'),...items.map(i=>page(i.title,i.href))],sourceRefs});
    }
    case 'tasks': {
      const sourceRefs: SourceRef[] = [];
      const items = listTasks(ctx, ownerId)
        .filter((t) => {
          if (!find(t.title + ' ' + t.notes)) return false;
          if (taskModelAccess(ctx, ownerId, t.id) === 'public') return !protectedText(ctx, ownerId, t.title);
          const refs = authorizedTaskSource(ctx, ownerId, t.id);
          if (refs) {
            sourceRefs.push(...refs);
            return true;
          }
          return false;
        })
        .slice(0, 24)
        .map((t) => ({
          id: t.id,
          title: t.title,
          due: t.due,
          completed: t.completed,
          version: t.version,
          source: t.source ? { type: t.source.type, label: t.source.label, href: t.source.href } : null,
          href: t.href,
        }));
      return {
        data: { items },
        ...(sourceRefs.length ? { sourceRefs } : {}),
        citations: [page('个人待办', '/tasks'), ...items.map((t) => page(t.title, t.href))],
      };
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
      const term = findCurrentTerm(ctx, ownerId);
      const todayDate = bjParts(ctx.clock.now()).date;
      const currentWeek = term ? teachingWeek(term, todayDate) : null;
      const courses = ctx.db
        .all<{ id: string; name: string; teacher: string }>(
          `SELECT c.id,c.name,c.teacher FROM courses c JOIN terms t ON t.id=c.term_id
        WHERE c.owner_id=? AND t.is_current=1 ORDER BY c.name LIMIT 40`,
          [ownerId],
        )
        .filter((c) => find(c.name + ' ' + c.teacher))
        .map((c) => ({
          id: c.id,
          name: c.name,
          teacher: c.teacher,
          meetings: meetingsOf(ctx, c.id).slice(0, 12).map((m) => ({
            weekday: m.weekday,
            weekdayLabel: WEEKDAY_SHORT[m.weekday] ?? `周${m.weekday}`,
            timeLabel: `${hhmm(m.start_min)}–${hhmm(m.end_min)}`,
            room: m.room,
            weekFrom: m.week_from,
            weekTo: m.week_to,
            parity: m.parity,
          })),
        }));
      return {
        data: { termName: term?.name ?? null, currentWeek, items, courses },
        citations: [
          page('校园作业', '/assignments'),
          page('课表', '/calendar'),
          ...items.map((a) => page(a.title, a.href)),
          ...courses.map((c) => page(c.name, '/courses/' + c.id)),
        ],
      };
    }
    case 'inbox': {
      const counts = ctx.db.all(
        `SELECT effective_status AS status,COUNT(*) AS count FROM ${inboxAtTime}
        WHERE owner_id=? GROUP BY effective_status`,
        [ctx.clock.now(), ownerId],
      );
      if (args.limit === undefined && !args.query) {
        return { data: counts, citations: [page('收件箱', '/inbox')] };
      }
      const listed = runReadTool(ctx, ownerId, 'list_inbox', { status: 'pending' }, true);
      const rawData = listed.data as { total: number; items: Array<{ title: string; subtitle: string; bodyPreview: string }> };
      const items = rawData.items
        .filter((i) => find(i.title + ' ' + i.subtitle + ' ' + i.bodyPreview))
        .slice(0, args.limit ?? 20);
      return {
        data: { counts, total: rawData.total, items },
        ...(listed.sourceRefs?.length ? { sourceRefs: listed.sourceRefs } : {}),
        citations: [page('收件箱', '/inbox'), ...listed.citations.filter((c) => c.href !== '/inbox')],
      };
    }
    case 'communications': {
      const mail = ctx.db.get(`SELECT COUNT(*) AS messages,COALESCE(SUM(unread),0) AS unread FROM mail_messages m
        JOIN connections c ON c.id=m.connection_id AND c.owner_id=m.owner_id
        WHERE m.owner_id=? AND m.body_state<>'removed' AND ${canReadAccount}`,[ownerId]);
      const accounts=ctx.db.all<{id:string;provider:string}>(`SELECT id,provider FROM connections WHERE owner_id=? AND category='chat' AND ${canReadAccount}`,[ownerId]);
      const messages=ctx.readonlyChatPath || canComparePrivateCommunications(ctx,ownerId)?chatRows(ctx,
        "SELECT a.value->>'provider' AS channel,COUNT(*) conversations,SUM(m.unread_count) unread FROM conversations m JOIN json_each(?) a ON a.value->>'id'=m.connection_id WHERE m.owner_id=? GROUP BY channel",
        [JSON.stringify(accounts),ownerId]):null;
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
    case 'collections':
      if (args.compact || args.summary) return readCompactCollections(ctx, ownerId, args);
      return readPersonal(ctx, ownerId, { ...args, domain: args.domain });
    case 'email':
    case 'conversations':
    case 'messages':
    case 'journal':
    case 'trips':
    case 'places':
    case 'tracks':
    case 'health':
    case 'hourly_health':
      return readPersonal(ctx, ownerId, { ...args, domain: args.domain });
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
      const domains=['trips','journal','health'] as const;
      const results=domains.map(domain=>readPersonal(ctx,ownerId,{domain,limit:14}));
      const visits = ctx.db.all<{ id: string; visit_date: string; place: string; detail: string }>(
        'SELECT id, visit_date, place, detail FROM footprints WHERE owner_id=? ORDER BY visit_date DESC, created_at DESC LIMIT 12',
        [ownerId],
      ).map((v) => ({ date: v.visit_date, place: v.place, detail: v.detail }));
      let atlasSummary: unknown = null;
      try {
        const atlas = atlasView(ctx, ownerId);
        atlasSummary = {
          homeCity: atlas.home.name,
          totals: atlas.totals,
          cities: atlas.cities.slice(0, 20).map((c) => ({ name: c.name, region: c.regionLabel, days: c.days, firstDate: c.firstDate, isHome: c.isHome })),
          topPlaces: atlas.topPlaces.slice(0, 10).map((p) => ({ name: p.name, minutesLabel: p.minutesLabel, visits: p.visits })),
        };
      } catch {
        // Ignore if atlas cannot be derived
      }
      return {
        data: { ...Object.fromEntries(domains.map((d,i)=>[d,results[i]!.data])), visits, atlasSummary },
        citations: [page('足迹', '/footprints'), ...results.flatMap(r=>r.citations)],
        sourceRefs: results.flatMap(r=>r.sourceRefs??[]),
      };
    }
    case 'ledger': {
      const { data, ledgerDay } = runReadTool(ctx, ownerId, 'get_ledger_summary', { date: args.date, month: args.month, query: args.query });
      if (args.date && !ledgerDay) return { data, citations: [] };
      const { month, expenseCents, incomeCents, categories, incomeCategories, transactionCount, transactionsMatched, recentTransactions } = data as {
        transactionsMatched: number;
        month: string;
        expenseCents: number;
        incomeCents: number;
        categories: unknown;
        incomeCategories?: unknown;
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
        ledgerDay,
        data: { ...(args.date ? { date: args.date, status: 'readable', incomeCategories } : {}),
          month, expenseCents, incomeCents, categories, transactionCount, transactionsShown: items.length, transactionsMatched, items },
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
      if (args.month) {
        const [from, end] = monthRange(args.month);
        const charges = subscriptionCharges(ctx, ownerId, bjParts(from).date, bjParts(end - 1).date);
        return { data: { month: args.month, projected: charges.total, items: charges.items.slice(0, 50) },
          citations: [page('续费月历', '/subscriptions'), ...charges.items.slice(0, 8).map(s => page(s.name, s.href))] };
      }
      const items = listSubscriptions(ctx, ownerId)
        .map((s) => ({
          id: s.id,
          name: s.source === 'calends' ? s.name : ownerText(ctx, ownerId, s.name, '手工订阅'),
          active: s.active,
          nextRenewal: s.nextRenewalDate,
          amountCents: s.amountCents,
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
      const summary = out.data as { devices: unknown; apps: unknown; network: unknown; tailnet: unknown; events: { title: string; href: string }[] };
      const { firingCount } = ctx.db.get<{ firingCount: number }>(
        "SELECT COUNT(*) AS firingCount FROM hl_events WHERE owner_id=? AND status='firing'", [ownerId],
      )!;
      const query = args.query?.trim();
      // A recovered incident can be outside the default list when many alerts are firing.
      const events = query ? ctx.db.all<EventRow>(
        `SELECT * FROM hl_events WHERE owner_id=? AND instr(lower(title||' '||service),lower(?))>0
         ORDER BY updated_at DESC, id LIMIT 12`, [ownerId, query],
      ).map(row => {
        const { id, title, service, metric, status, statusLabel, timeLabel, href } = eventSummary(ctx, row);
        return { id, title, service, metric, status, statusLabel, timeLabel, href };
      }) : summary.events;
      return {
        data: { devices: summary.devices, apps: summary.apps, network: summary.network, tailnet: summary.tailnet, firingCount, events, eventsShown: events.length },
        citations: [...out.citations.filter((c) => !c.href.startsWith('/events/')), ...events.map(e => page(e.title, e.href))],
      };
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

// One table decides which workbench links open as an original, for both the reader and the receipts that advertise them.
const RECORD = /^\/(?:assignments|courses|tasks|collection\/(?:article|video)|portfolio|ledger)\/([\w-]+)(?:\/edit)?$/;
const EVENT = /^\/events\/([\w-]+)$/;
export const opensRecord = (href: string) => RECORD.test(href) || EVENT.test(href) || personalHref(href);

/** Which arguments each domain applies. Others are accepted by the shared schema and reported back as ignored. */
const used: Partial<Record<z.infer<typeof WorkspaceQuery>['domain'], string[]>> = {
  today: [], calendar: ['date', 'view', 'query'], search: ['query', 'limit', 'offset', 'cursor'], tasks: ['query'], campus: ['query'],
  inbox: ['query', 'limit'], communications: [], portfolio: ['query'], life: [], ledger: ['date', 'month', 'query'], finance: ['month'],
  subscriptions: ['month', 'query'], homelab: ['query'], connections: [],
  email: ['accountId', 'threadId', 'unread', 'sender', 'from', 'to', 'date', 'query', 'limit', 'offset'],
  conversations: ['accountId', 'query', 'limit', 'offset'], messages: ['accountId', 'conversationId', 'date', 'from', 'to', 'query', 'limit', 'offset'],
  collections: ['date', 'from', 'to', 'query', 'limit', 'offset', 'compact', 'summary'], journal: ['date', 'from', 'to', 'query', 'limit', 'offset'],
  trips: ['date', 'query', 'limit', 'offset'], places: ['query', 'limit', 'offset'],
  tracks: ['date', 'limit', 'offset'], health: ['date', 'limit', 'offset'], hourly_health: ['date', 'limit', 'offset'],
};
export function ignoredArguments(args: z.infer<typeof WorkspaceQuery>) {
  const accepted = used[args.domain] ?? [];
  const ignored = Object.entries(args).flatMap(([k, v]) => k === 'domain' || v === undefined || accepted.includes(k) ? [] : [k]);
  return ignored.length ? { ignoredArgs: ignored, acceptedArgs: accepted } : undefined;
}

export function readEvidenceRecord(ctx: AppContext, ownerId: string, href: string): Evidence {
  const eventId = EVENT.exec(href)?.[1];
  if (eventId) {
    const event = eventDetail(ctx, getEventRow(ctx, ownerId, eventId));
    const { title, status, startedAt, recoveredAt, timeline, trend } = event;
    return { data: { title, status, startedAt, recoveredAt, timeline, trend }, citations: [{ label: title, href }] };
  }
  const personal = personalRecord(ctx, ownerId, href);
  if (personal) return personal;
  const match = RECORD.exec(href);
  if (!match) throw Error('该来源没有更多可向模型展示的资料');
  const id = match[1]!;
  let title: string;
  let data: unknown;
  let collectionIds: string[] | undefined;
  let publicUrls: string[] | undefined;
  let sourceRefs: SourceRef[] | undefined;
  if (href.startsWith('/tasks/')) {
    if (taskModelAccess(ctx, ownerId, id) !== 'public') {
      const refs = authorizedTaskSource(ctx, ownerId, id);
      if (!refs) throw Error('此任务仅可在工作台处理');
      sourceRefs = refs;
    }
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
      teacher: c.teacher,
      meetings: meetingsOf(ctx, id)
        .slice(0, 28)
        .map((m) => ({
          weekday: m.weekday,
          weekdayLabel: WEEKDAY_SHORT[m.weekday] ?? `周${m.weekday}`,
          startMinute: m.start_min,
          endMinute: m.end_min,
          timeLabel: `${hhmm(m.start_min)}–${hhmm(m.end_min)}`,
          room: m.room,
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
  return redactValues({ data, citations: [{ label: title, href }], collectionIds, publicUrls, ...(sourceRefs?.length ? { sourceRefs } : {}) });
}

// Only fetch a body already identified through an owner-scoped, currently authorized read.
export async function openEvidenceRecord(ctx:AppContext, ownerId:string, href:string):Promise<Evidence> {
  const evidence=readEvidenceRecord(ctx,ownerId,href);
  const record=evidence.data as {bodyState?:string};
  if(evidence.sourceRefs?.[0]?.kind==='email' && record?.bodyState==='unopened') {
    await readMailBody(ctx,ownerId,evidence.sourceRefs[0].id);
    return readEvidenceRecord(ctx,ownerId,href);
  }
  return evidence;
}
