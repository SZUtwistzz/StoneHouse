import { createHash } from 'node:crypto';
import { authorizedTaskSource, personalRecord, readPersonal } from './personal-reads.js';
import type { SourceRef } from './source-access.js';
import { taskModelAccess } from '../tasks/model-privacy.js';
import { expireInboxSources, inboxAtTime } from '../inbox/query.js';
import { aiCollectionById, aiCollectionRows } from './collection-privacy.js';
import { cityById, searchCities } from '../footprints/gazetteer.js';
import { refreshFootprints } from '../footprints/routes.js';
import { getTrip, tripSummary } from '../footprints/service.js';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { AppError, Errors } from '../../platform/errors.js';
import { newId } from '../../platform/ids.js';
import { bjMidnight, bjParts, dateTimeLabel, daysBetween, toBjIso } from '../../platform/time.js';
import { parseJson } from '../shared.js';
import { getConnectionRow } from '../connections/repo.js';
import { buildTodaySchedule } from '../today/today.js';
import { createEvent, deleteEvent, EventInputSchema, EventPatchSchema, getEvent, patchEvent, restoreEvent, type UndoSchema } from '../calendar/service.js';
import { getAssignmentRow, listAssignmentRows, toAssignmentSummary, updatePersonal } from '../campus/assignments.js';
import { createTask, deleteTask, getTaskRow, listTasks, patchTask, taskFromSource, toTaskView } from '../tasks/service.js';
import { EXPENSE_CATEGORIES, INCOME_CATEGORIES, insertTransaction, monthRange, yuanLabel } from '../ledger/routes.js';
import { classify } from '../ledger/classify.js';
import { correctSubscription, insertSubscription, SubscriptionCorrection, listSubscriptions, subscriptionView, subscriptionCharges } from '../ledger/subscriptions.js';
import { insertFootprint } from '../life/routes.js';
import { deleteItem, ensureDefaultCategories, parseCollectionUrlSync, patchItem, saveItemSync, setCategories, toSummary, type ItemRow } from '../collections/service.js';
import { appView, deviceView, eventSummary, getEventRow, type AppRow, type DeviceRow, type EventRow } from '../homelab/service.js';
import { getConversationRow, getDraft, saveDraft } from '../messaging/service.js';

export type PermissionTier = 'L0' | 'L1' | 'L2' | 'L3';

export const AUTO_EXECUTE_MODULES = ['tasks', 'ledger', 'subscriptions', 'inbox', 'life', 'collections'] as const;
export type AutoExecuteModule = (typeof AUTO_EXECUTE_MODULES)[number];
export type AssistantModule = AutoExecuteModule | 'today' | 'calendar' | 'campus' | 'homelab' | 'messaging' | 'system';

export interface DiffField {
  label: string;
  before: string | null;
  after: string | null;
}

export interface Citation {
  label: string;
  href: string;
  meta?: string | null;
}

export interface DryRunResult {
  tier: 'L1' | 'L2';
  module: AssistantModule;
  toolName: string;
  summary: string;
  diff: DiffField[];
  payload: Record<string, unknown>;
  baseVersions: Record<string, number>;
  itemCount: number;
  entityHref?: string | null;
}

export interface CommitResult {
  summary: string;
  entityType: string;
  entityId: string;
  entityHref: string | null;
  before: unknown;
  after: unknown;
}

export interface HardBlockResult {
  blocked: true;
  tier: 'L3';
  code: string;
  reason: string;
  guidance: string;
  links: Citation[];
}

export const MODULE_LABELS: Record<AssistantModule, string> = {
  today: '今天',
  calendar: '日程',
  campus: '校园',
  tasks: '待办',
  inbox: '收件箱',
  ledger: '记账',
  subscriptions: '订阅',
  life: '生活',
  collections: '收藏',
  homelab: 'Homelab',
  messaging: '消息',
  system: '系统安全',
};

/**
 * L3 Hard-Block Guard (enforced in backend code, never bypassed by prompts or user prefs).
 */
export function checkHardBlockedIntent(message: string): HardBlockResult | null {
  const m = message.trim();
  if (!m) return null;

  // 1. Sending real external messages or emails
  if (
    /(帮我|直接|立刻|马上|替我)?(发送|发一条|发个|回复并发送|发一封|群发).{0,14}(消息|微信|飞书|qq|邮件|email|mail)/i.test(m)
    || /(给.{1,12}(发消息|发微信|发飞书|发qq|发邮件))/i.test(m)
  ) {
    if (!/(草稿|拟一下|起草|写个草稿)/.test(m)) {
      return {
        blocked: true,
        tier: 'L3',
        code: 'L3_EXTERNAL_SEND_BLOCKED',
        reason: '出于账号与沟通安全（L3 不可逆操作），AI 助手不能直接向飞书、QQ、微信或邮箱发送真实消息。',
        guidance: '你可以让我帮你「起草回复文案」，再前往消息或邮箱页亲自核对并发送。',
        links: [
          { label: '前往消息中心', href: '/messaging' },
          { label: '前往邮箱', href: '/mail' },
        ],
      };
    }
  }

  // 2. Security credentials / passwords / 2FA / LUKS
  if (/(修改|重置|删除|导出|查看|关闭).{0,10}(密码|totp|2fa|验证器|luks|加密密钥|credentials_key|主密钥)/i.test(m)) {
    return {
      blocked: true,
      tier: 'L3',
      code: 'L3_SECURITY_CREDENTIAL_BLOCKED',
      reason: '密码、两步验证（TOTP）与加密密钥属于 L3 核心安全配置，AI 助手禁止读取或修改。',
      guidance: '请直接在「设置」页面由本人手动管理安全与登录选项。',
      links: [{ label: '打开设置', href: '/settings' }],
    };
  }

  // 3. OAuth / Token / Connection disconnect or tamper
  if (/(修改|断开|删除|重连|解绑|导出|查看).{0,12}(oauth|token|令牌|imap|calends\s*连接|邮箱授权|飞书授权|连接凭证)/i.test(m)) {
    return {
      blocked: true,
      tier: 'L3',
      code: 'L3_CONNECTION_SECRET_BLOCKED',
      reason: '第三方连接授权、OAuth 令牌与只读凭证属于 L3 敏感资产，AI 助手无权读取、导出或变更。',
      guidance: '请在「连接管理」或「订阅」页面中由本人手动操作。',
      links: [
        { label: '管理外部连接', href: '/connections' },
        { label: '打开订阅设置', href: '/subscriptions' },
      ],
    };
  }

  // Bulk disclosure to an external recipient remains forbidden. Owner-authorized reads use L0.
  if (/(导出|外发|上传).{0,10}(真实私聊|私人聊天|真实邮件正文|全部邮件正文|聊天记录原文|私聊记录)/i.test(m)) {
    return {
      blocked: true,
      tier: 'L3',
      code: 'L3_PRIVATE_CONTENT_BLOCKED',
      reason: '真实私聊与个人邮件正文默认受隐私边界保护（L3），不会自动发送给外部 AI 模型。',
      guidance: '请在消息或邮箱页查看原文，也可以另写一段适合交给助手的要求。',
      links: [
        { label: '查看消息', href: '/messaging' },
        { label: '查看邮箱', href: '/mail' },
      ],
    };
  }

  return null;
}

// ============================================================================
// L0 Read-Only Tools (Auto-execute, strictly privacy-scoped)
// ============================================================================

export interface LedgerDayReceipt {
  ownerId: string; date: string; expenseCents: number; fingerprint: string;
}

export interface ReadToolOutput {
  ledgerDay?: LedgerDayReceipt;
  data: unknown;
  collectionIds?: string[];
  sourceRefs?: SourceRef[];
  citations: Citation[];
}

export function runReadTool(ctx: AppContext, ownerId: string, toolName: string, rawArgs: Record<string, unknown>, forModel = false): ReadToolOutput {
  const visibleTasks = () => {
    const sourceRefs: SourceRef[] = [];
    const items = listTasks(ctx, ownerId).filter((t) => {
      if (!forModel) return true;
      if (taskModelAccess(ctx, ownerId, t.id) === 'public') return true;
      const refs = authorizedTaskSource(ctx, ownerId, t.id);
      if (refs) {
        sourceRefs.push(...refs);
        return true;
      }
      return false;
    });
    return { items, sourceRefs };
  };
  switch (toolName) {
    case 'get_today_overview': {
      const schedule = buildTodaySchedule(ctx, ownerId);
      const { items: allVisibleTasks, sourceRefs } = visibleTasks();
      const tasks = allVisibleTasks.filter((t) => !t.completed);
      const todayOrOverdue = tasks.filter((t) => t.due.bucket === 'overdue' || t.due.bucket === 'today');
      expireInboxSources(ctx, ownerId);
      const inboxCount = ctx.db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM ${inboxAtTime} WHERE owner_id = ? AND effective_status = 'pending'`, [ctx.clock.now(), ownerId])?.c ?? 0;
      const subs = listSubscriptions(ctx, ownerId).filter((s) => s.active && s.daysUntilRenewal <= 7);
      const firingEvents = ctx.db
        .all<EventRow>(`SELECT * FROM hl_events WHERE owner_id = ? AND status = 'firing' ORDER BY started_at DESC LIMIT 5`, [ownerId])
        .map((e) => eventSummary(ctx, e));
      const citations: Citation[] = [
        { label: '今天总览', href: '/today', meta: schedule.dateLabel },
        ...todayOrOverdue.slice(0, 3).map((t) => ({ label: `待办：${t.title}`, href: t.href, meta: t.due.label })),
        ...subs.slice(0, 2).map((s) => ({ label: `即将续费：${s.name}`, href: s.href, meta: `${s.nextRenewalLabel} · ${s.priceLabel}` })),
        ...firingEvents.slice(0, 2).map((e) => ({ label: `告警：${e.title}`, href: e.href, meta: e.statusLabel })),
      ];
      return {
        data: {
          date: schedule.date,
          dateLabel: schedule.dateLabel,
          teachingWeekLabel: schedule.teachingWeekLabel,
          nextItem: schedule.next ? { title: schedule.next.title, timeLabel: schedule.next.timeLabel, subtitle: schedule.next.subtitle, urgencyBadge: schedule.next.urgencyBadge, href: schedule.next.href } : null,
          timeline: schedule.timeline.map((i) => ({ kind: i.kind, title: i.title, timeLabel: i.timeLabel, periodLabel: i.periodLabel, state: i.state, href: i.href })),
          overdueAssignments: schedule.overdue.map((a) => ({ title: a.title, courseName: a.course.name, deadline: a.deadline.label, href: a.href })),
          openTasksDueTodayOrOverdue: todayOrOverdue.slice(0, 10).map((t) => ({ id: t.id, title: t.title, dueLabel: t.due.label, bucket: t.due.bucket, href: t.href })),
          totalOpenTasks: tasks.length,
          pendingInboxCount: inboxCount,
          upcomingSubscriptions7d: subs.map((s) => ({ id: s.id, name: s.name, priceLabel: s.priceLabel, nextRenewalDate: s.nextRenewalDate, daysUntilRenewal: s.daysUntilRenewal, href: s.href })),
          firingHomelabEvents: firingEvents.map((e) => ({ id: e.id, title: e.title, statusLabel: e.statusLabel, service: e.service, href: e.href })),
        },
        ...(sourceRefs.length ? { sourceRefs } : {}),
        citations,
      };
    }

    case 'list_tasks': {
      const completed = typeof rawArgs.completed === 'string' ? rawArgs.completed : 'open';
      const query = typeof rawArgs.query === 'string' ? rawArgs.query.trim().toLowerCase() : '';
      const { items: rawItems, sourceRefs } = visibleTasks();
      let items = rawItems;
      if (completed === 'open') items = items.filter((t) => !t.completed);
      else if (completed === 'done') items = items.filter((t) => t.completed);
      if (query) items = items.filter((t) => t.title.toLowerCase().includes(query) || t.notes.toLowerCase().includes(query));
      const sliced = items.slice(0, 20);
      return {
        data: {
          total: items.length,
          items: sliced.map((t) => ({
            id: t.id,
            title: t.title,
            notes: t.notes,
            dueAt: t.due.at,
            dueLabel: t.due.label,
            bucket: t.due.bucket,
            completed: t.completed,
            version: t.version,
            source: t.source ? { type: t.source.type, label: t.source.label, href: t.source.href } : null,
            href: t.href,
          })),
        },
        ...(sourceRefs.length ? { sourceRefs } : {}),
        citations: [{ label: '全部待办', href: '/tasks', meta: `共 ${items.length} 条` }, ...sliced.slice(0, 3).map((t) => ({ label: t.title, href: t.href, meta: t.due.label }))],
      };
    }

    case 'list_inbox': {
      expireInboxSources(ctx, ownerId);
      const status = typeof rawArgs.status === 'string' ? rawArgs.status : 'pending';
      const rows = ctx.db.all<{
        id: string;
        title: string;
        subtitle: string;
        body_preview: string;
        source: string;
        status: 'pending' | 'snoozed' | 'done';
        received_at: number;
        version: number;
        total: number;
      }>(`SELECT id, title, subtitle, body_preview, source, effective_status AS status, received_at, version, COUNT(*) OVER () AS total
          FROM ${inboxAtTime} WHERE owner_id = ? AND (? = 'all' OR effective_status = ?)
          ORDER BY received_at DESC LIMIT 20`, [ctx.clock.now(), ownerId, status, status]);
      const total = rows[0]?.total ?? 0;
      const sourceRefs:SourceRef[]=[];
      const safeItems = rows.flatMap((r) => {
        const ref = parseJson<{ type?: string; connectionId?: string; label?: string; href?: string; mailId?:string; messageId?:string; conversationId?:string }>(r.source, {});
        // Privacy boundary: strip preview text for real (non-demo) email/message sources
        let preview = r.body_preview;
        if (ref.type === 'email' || ref.type === 'message') {
          if(forModel) {
            const href=ref.type==='email' && ref.mailId?'/email/'+ref.mailId:
              ref.conversationId && ref.messageId?'/messages/'+ref.conversationId+'?highlightMessage='+ref.messageId:undefined;
            if(!href) return [];
            try {
              const evidence=personalRecord(ctx,ownerId,href);
              if(!evidence?.sourceRefs?.length || evidence.sourceRefs[0]?.accountId!==ref.connectionId) return [];
              sourceRefs.push(...evidence.sourceRefs);
              // Use the live original, never an independently retained inbox excerpt.
              const record=evidence.data as {title:string;text?:string;preview?:string};
              return [{id:r.id,title:record.title,subtitle:'',bodyPreview:(record.text??record.preview??'').slice(0,140),
                status:r.status,sourceType:ref.type,sourceLabel:'',href,version:r.version}];
            } catch {return [];}
          }
          const isDemo = ref.connectionId
            ? !!ctx.db.get('SELECT 1 FROM connections WHERE id = ? AND owner_id = ? AND is_demo = 1', [ref.connectionId, ownerId])
            : false;
          if (!isDemo) preview = '[隐私保护：真实邮件/私聊正文未传给 AI]';
        }
        return {
          id: r.id,
          title: r.title,
          subtitle: r.subtitle,
          bodyPreview: preview.slice(0, 140),
          status: r.status,
          sourceType: ref.type ?? 'unknown',
          sourceLabel: ref.label ?? '',
          href: ref.href ?? '/inbox',
          version: r.version,
        };
      });
      return {
        data: { total, items: safeItems }, sourceRefs,
        citations: [{ label: '收件箱', href: '/inbox', meta: `${total} 条` }],
      };
    }

    case 'get_ledger_summary': {
      const date = rawArgs.date === undefined ? undefined : z.iso.date().parse(rawArgs.date);
      if (date && !ctx.db.get('SELECT 1 FROM owners WHERE id=?', [ownerId]))
        return { data: { date, status: 'unavailable' }, citations: [] };
      const month = date?.slice(0, 7) ?? (typeof rawArgs.month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(rawArgs.month)
        ? rawArgs.month
        : bjParts(ctx.clock.now()).date.slice(0, 7));
      const query = typeof rawArgs.query === 'string' ? rawArgs.query.trim().toLowerCase() : '';
      const category = typeof rawArgs.category === 'string' ? rawArgs.category.trim() : '';
      const [start, end] = date ? [bjMidnight(date), bjMidnight(date) + 86_400_000] : monthRange(month);
      const rows = ctx.db.all<{
        id: string;
        type: 'expense' | 'income';
        amount_cents: number;
        category: string;
        title: string;
        occurred_at: number;
        account: string;
        note: string;
        source: string;
        version: number;
      }>('SELECT * FROM transactions WHERE owner_id = ? AND occurred_at >= ? AND occurred_at < ? ORDER BY occurred_at DESC' + (date ? ', id' : ''), [ownerId, start, end]);
      const exp = rows.filter((t) => t.type === 'expense');
      const totalExp = exp.reduce((n, t) => n + t.amount_cents, 0);
      const totalInc = rows.filter((t) => t.type === 'income').reduce((n, t) => n + t.amount_cents, 0);
      const byCat = new Map<string, number>();
      for (const t of exp) byCat.set(t.category, (byCat.get(t.category) ?? 0) + t.amount_cents);
      const matched = rows.filter((t) => (!category || t.category === category) && (!query || t.title.toLowerCase().includes(query) || t.note.toLowerCase().includes(query) || t.category.toLowerCase().includes(query)));
      const shownLimit = date ? matched.length : 15;
      // Hash every member, including transactions outside the displayed sample. This receipt stays server-side.
      const ledgerDay = date ? { ownerId, date, expenseCents: totalExp,
        fingerprint: createHash('sha256').update(JSON.stringify(rows)).digest('hex') } : undefined;
      const incomeCategories = new Map<string, number>();
      if (date) {
        for (const t of rows.filter(t => t.type === 'income')) {
          incomeCategories.set(t.category, (incomeCategories.get(t.category) ?? 0) + t.amount_cents);
        }
      }
      return {
        ...(ledgerDay ? { ledgerDay } : {}),
        data: {
          ...(date ? { date, status: 'readable', incomeCategories: [...incomeCategories].map(([category, cents]) => ({ category, cents })) } : {}),
          month,
          expenseCents: totalExp,
          expenseLabel: yuanLabel(totalExp),
          incomeCents: totalInc,
          incomeLabel: yuanLabel(totalInc),
          transactionCount: rows.length,
          categories: [...byCat].sort((a, b) => b[1] - a[1]).map(([c, cents]) => ({ category: c, cents, label: yuanLabel(cents) })),
          // A single day is always complete. Longer ranges show the latest rows and say how many matched.
          transactionsShown: Math.min(matched.length, shownLimit),
          transactionsMatched: matched.length,
          recentTransactions: matched.slice(0, shownLimit).map((t) => ({
            id: t.id,
            type: t.type,
            title: t.title,
            category: t.category,
            amountCents: t.amount_cents,
            amountLabel: `${t.type === 'expense' ? '−' : '+'}${yuanLabel(t.amount_cents)}`,
            date: bjParts(t.occurred_at).date,
            timeLabel: dateTimeLabel(t.occurred_at),
            note: t.note,
            version: t.version,
            href: `/ledger/${t.id}`,
          })),
        },
        citations: [
          { label: date ? date + ' 账单汇总' : `${Number(month.slice(5))} 月账单汇总`, href: '/ledger', meta: `支出 ${yuanLabel(totalExp)}` },
          ...matched.slice(0, 3).map((t) => ({ label: `${t.title} (${t.category})`, href: `/ledger/${t.id}`, meta: `${t.type === 'expense' ? '−' : '+'}${yuanLabel(t.amount_cents)}` })),
        ],
      };
    }

    case 'list_subscriptions': {
      const items = listSubscriptions(ctx, ownerId);
      const active = items.filter((s) => s.active);
      const month = typeof rawArgs.month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(rawArgs.month) ? rawArgs.month : bjParts(ctx.clock.now()).date.slice(0, 7);
      const [from, end] = monthRange(month);
      const charges = subscriptionCharges(ctx, ownerId, bjParts(from).date, bjParts(end - 1).date);
      const monthlyTotalCents = active.reduce((n, s) => n + s.monthlyEquivalentCents, 0);
      const upcoming = active.filter((s) => s.daysUntilRenewal <= 14);
      return {
        data: {
          activeCount: active.length,
          projectedCharges: { month, total: charges.total, upcoming: charges.upcoming, items: charges.items.slice(0, 50) },
          monthlyTotalCents,
          monthlyTotalLabel: `${yuanLabel(monthlyTotalCents)} / 月`,
          upcoming14d: upcoming.map((s) => ({
            id: s.id,
            name: s.name,
            amountCents: s.amountCents,
            priceLabel: s.priceLabel,
            nextRenewalDate: s.nextRenewalDate,
            daysUntilRenewal: s.daysUntilRenewal,
            reminderOffsetDays: s.reminder.offsetDays,
            reminderLabel: s.reminder.label,
            source: s.source,
            editable: s.editable,
            href: s.href,
          })),
          items: items.slice(0, 30).map((s) => ({
            id: s.id,
            name: s.name,
            amountCents: s.amountCents,
            priceLabel: s.priceLabel,
            monthlyEquivalentLabel: `${yuanLabel(s.monthlyEquivalentCents)} / 月`,
            nextRenewalDate: s.nextRenewalDate,
            daysUntilRenewal: s.daysUntilRenewal,
            active: s.active,
            reminderOffsetDays: s.reminder.offsetDays,
            reminderLabel: s.reminder.label,
            reminderVersion: s.reminder.version,
            source: s.source,
            editable: s.editable,
            href: s.href,
          })),
        },
        citations: [
          { label: '订阅管理', href: '/subscriptions', meta: `折合 ${yuanLabel(monthlyTotalCents)} / 月` },
          ...upcoming.slice(0, 3).map((s) => ({ label: s.name, href: s.href, meta: `${s.nextRenewalLabel} · ${s.priceLabel}` })),
        ],
      };
    }

    case 'search_collections': {
      if(forModel) return readPersonal(ctx,ownerId,{domain:'collections',query:typeof rawArgs.query==='string'?rawArgs.query:undefined});
      const query = typeof rawArgs.query === 'string' ? rawArgs.query.trim().toLowerCase() : '';
      const category = typeof rawArgs.category === 'string' ? rawArgs.category.trim() : '';
      const rows = aiCollectionRows(ctx, ownerId);
      const summaries = rows.map((r) => toSummary(ctx, r)).filter((s) => {
        if (category && !s.categories.includes(category)) return false;
        if (!query) return true;
        return (
          s.title.toLowerCase().includes(query)
          || s.personalNote.toLowerCase().includes(query)
          || s.description.toLowerCase().includes(query)
          || s.sourceName.toLowerCase().includes(query)
          || s.categories.some((c) => c.toLowerCase().includes(query))
        );
      });
      const top = summaries.slice(0, 15);
      return {
        collectionIds: top.map(s => s.id),
        data: {
          total: summaries.length,
          items: top.map((s) => ({
            id: s.id,
            title: s.title,
            sourceName: s.sourceName,
            format: s.format,
            categories: s.categories,
            personalNote: s.personalNote,
            description: s.description,
            version: s.version,
            href: s.href,
          })),
        },
        citations: [
          { label: '收藏夹', href: '/collection', meta: `${summaries.length} 条匹配` },
          ...top.slice(0, 3).map((s) => ({ label: s.title, href: s.href, meta: s.categories.join(' / ') })),
        ],
      };
    }

    case 'get_homelab_status': {
      const devices = ctx.db.all<DeviceRow>('SELECT * FROM hl_devices WHERE owner_id = ? ORDER BY created_at, rowid', [ownerId]).map((d) => deviceView(ctx, d));
      const apps = ctx.db.all<AppRow>('SELECT * FROM hl_apps WHERE owner_id = ? ORDER BY rowid', [ownerId]).map((a) => appView(ctx, a));
      const events = ctx.db
        .all<EventRow>(`SELECT * FROM hl_events WHERE owner_id = ? ORDER BY status = 'firing' DESC, started_at DESC LIMIT 12`, [ownerId])
        .map((e) => eventSummary(ctx, e));
      const PATH_LABEL = { ok: '正常', degraded: '波动', down: '中断' } as const;
      const CONN_LABEL = { direct: '直连', relay: '中继', offline: '离线' } as const;
      const pathRows = ctx.db.all<{ path_key: string; name: string; role: string; is_exit: number; status: 'ok' | 'degraded' | 'down'; latency_ms: number | null; updated_at: number }>(
        'SELECT path_key, name, role, is_exit, status, latency_ms, updated_at FROM hl_network_paths WHERE owner_id = ? ORDER BY rowid',
        [ownerId],
      );
      const exitRow = pathRows.filter((p) => p.is_exit).reduce<typeof pathRows[number] | undefined>((best, cur) => (!best || cur.updated_at >= best.updated_at ? cur : best), undefined) ?? pathRows[0];
      const tailnetRows = ctx.db.all<{ node_key: string; name: string; connection: 'direct' | 'relay' | 'offline'; relay_region: string | null; path_label: string; latency_ms: number | null }>(
        'SELECT node_key, name, connection, relay_region, path_label, latency_ms FROM hl_tailnet_nodes WHERE owner_id = ? ORDER BY rowid',
        [ownerId],
      );
      const tailnetCounts = { direct: 0, relay: 0, offline: 0 };
      for (const n of tailnetRows) tailnetCounts[n.connection]++;
      return {
        data: {
          devices: devices.map((d) => ({
            id: d.id,
            name: d.name,
            kindLabel: d.kindLabel,
            status: d.status,
            statusLabel: d.statusLabel,
            cpuPercent: d.cpuPercent,
            memLabel: d.memory?.label ?? null,
            lastUpdatedLabel: d.lastUpdatedLabel,
            href: d.href,
          })),
          apps: apps.map((a) => ({
            id: a.id,
            name: a.name,
            hostDevice: a.host?.name ?? null,
            status: a.status,
            statusLabel: a.statusLabel,
            latencyMs: a.latencyMs,
            latencyLabel: a.latencyMs != null ? `${Math.round(a.latencyMs)} ms` : null,
            href: '/apps',
          })),
          network: {
            exit: exitRow
              ? { name: exitRow.name, status: exitRow.status, statusLabel: PATH_LABEL[exitRow.status], latencyMs: exitRow.latency_ms }
              : null,
            paths: pathRows.map((p) => ({
              key: p.path_key,
              name: p.name,
              role: p.role,
              status: p.status,
              statusLabel: PATH_LABEL[p.status],
              latencyMs: p.latency_ms,
            })),
          },
          tailnet: {
            counts: tailnetCounts,
            nodes: tailnetRows.map((n) => ({
              key: n.node_key,
              name: n.name,
              connection: n.connection,
              connectionLabel: CONN_LABEL[n.connection],
              pathLabel: n.path_label || (n.connection === 'relay' ? `DERP ${n.relay_region ?? ''}`.trim() : n.connection === 'direct' ? '直连点对点' : '离线'),
              latencyMs: n.latency_ms,
            })),
          },
          firingCount: events.filter((e) => e.status === 'pending').length,
          events: events.map((e) => ({
            id: e.id,
            title: e.title,
            status: e.status,
            statusLabel: e.statusLabel,
            service: e.service,
            metric: e.metric,
            timeLabel: e.timeLabel,
            href: e.href,
          })),
        },
        citations: [
          { label: 'Homelab 设备', href: '/devices', meta: `${devices.length} 台设备` },
          ...(apps.length ? [{ label: 'Homelab 应用', href: '/apps', meta: `${apps.length} 项服务` }] : []),
          ...(pathRows.length ? [{ label: '路由与代理', href: '/network', meta: `${pathRows.length} 条线路` }] : []),
          ...(tailnetRows.length ? [{ label: 'Tailscale 与 DERP', href: '/tailscale', meta: `${tailnetRows.length} 个节点` }] : []),
          ...events.filter((e) => e.status === 'pending').slice(0, 3).map((e) => ({ label: e.title, href: e.href, meta: e.statusLabel })),
        ],
      };
    }

    case 'get_life_recent': {
      if(forModel) {
        const domains=['trips','journal','health'] as const;
        const sources=domains.map(domain=>readPersonal(ctx,ownerId,{domain,limit:8}));
        return {data:Object.fromEntries(domains.map((d,i)=>[d,sources[i]!.data])),citations:sources.flatMap(s=>s.citations),sourceRefs:sources.flatMap(s=>s.sourceRefs??[])};
      }
      // Location privacy: coordinates, tracks, stay points and home / dorm
      // places never reach a model. Only place names, city-level trip
      // summaries and step counts are returned (guarded by footprints-privacy.test.ts).
      const trips = ctx.db.all<{ title: string; start_date: string; end_date: string; city_id: string }>(
        'SELECT title, start_date, end_date, city_id FROM footprint_trips WHERE owner_id = ? AND hidden = 0 ORDER BY start_date DESC LIMIT 8',
        [ownerId],
      ).map((t) => ({ title: t.title, city: cityById(t.city_id)?.name ?? t.title, startDate: t.start_date, endDate: t.end_date }));
      const footprints = ctx.db.all<{ id: string; visit_date: string; place: string; detail: string }>(
        'SELECT id, visit_date, place, detail FROM footprints WHERE owner_id = ? ORDER BY visit_date DESC, created_at DESC LIMIT 10',
        [ownerId],
      );
      const journals = ctx.db.all<{ id: string; entry_date: string; title: string; body: string; status: string; version: number }>(
        'SELECT id, entry_date, title, body, status, version FROM journal_entries WHERE owner_id = ? ORDER BY entry_date DESC, updated_at DESC LIMIT 6',
        [ownerId],
      );
      const health = ctx.db.all<{ day: string; steps: number | null; active_minutes: number | null; source: string }>(
        'SELECT day, steps, active_minutes, source FROM health_daily WHERE owner_id = ? ORDER BY day DESC LIMIT 7',
        [ownerId],
      );
      return {
        data: {
          footprints,
          journals: journals.map((j) => ({
            id: j.id,
            date: j.entry_date,
            title: j.title,
            excerpt: j.body.slice(0, 120),
            status: j.status,
            version: j.version,
            href: `/journal/${j.id}/edit`,
          })),
          health,
          trips,
        },
        citations: [
          { label: '足迹', href: '/footprints' },
          { label: '日记', href: '/journal' },
        ],
      };
    }

    default:
      throw new AppError(400, 'UNKNOWN_TOOL', `不支持的只读工具：${toolName}`);
  }
}

// ============================================================================
// Write Tool Definitions (L1 & L2): dryRun -> commit -> undo
// ============================================================================

export const WRITE_TOOL_META: Record<string, { tier: 'L1' | 'L2'; module: AssistantModule }> = {
  create_task: { tier: 'L1', module: 'tasks' },
  update_task: { tier: 'L1', module: 'tasks' },
  create_calendar_event: { tier: 'L1', module: 'calendar' },
  update_calendar_event: { tier: 'L1', module: 'calendar' },
  delete_calendar_event: { tier: 'L2', module: 'calendar' },
  triage_inbox_item: { tier: 'L1', module: 'inbox' },
  create_transaction: { tier: 'L1', module: 'ledger' },
  create_subscription: { tier: 'L1', module: 'subscriptions' },
  update_subscription: { tier: 'L1', module: 'subscriptions' },
  delete_subscription: { tier: 'L2', module: 'subscriptions' },
  correct_subscription: { tier: 'L1', module: 'subscriptions' },
  update_subscription_reminder: { tier: 'L1', module: 'subscriptions' },
  update_assignment_personal: { tier: 'L1', module: 'campus' },
  create_footprint: { tier: 'L1', module: 'life' },
  create_trip: { tier: 'L1', module: 'life' },
  update_trip: { tier: 'L1', module: 'life' },
  upsert_journal_draft: { tier: 'L1', module: 'life' },
  save_collection: { tier: 'L1', module: 'collections' },
  update_collection_meta: { tier: 'L1', module: 'collections' },
  delete_collection: { tier: 'L2', module: 'collections' },
  draft_reply: { tier: 'L1', module: 'messaging' },
  delete_task: { tier: 'L2', module: 'tasks' },
  update_or_delete_transaction: { tier: 'L2', module: 'ledger' },
  batch_triage_inbox: { tier: 'L2', module: 'inbox' },
  resolve_homelab_event: { tier: 'L2', module: 'homelab' },
};

function parseIsoOrNull(val: unknown): string | null {
  if (typeof val !== 'string' || !val.trim()) return null;
  const s = val.trim();
  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T23:59:00+08:00` : s;
  const ms = Date.parse(normalized);
  if (Number.isNaN(ms)) return null;
  return toBjIso(ms);
}

function findTaskByIdOrTitle(ctx: AppContext, ownerId: string, taskId?: string, titleQuery?: string) {
  if (taskId) return getTaskRow(ctx, ownerId, taskId);
  const q = titleQuery?.trim().toLowerCase();
  if (!q) throw new AppError(400, 'INVALID_TOOL_ARGS', '请指明要操作的待办名称或编号');
  const all = listTasks(ctx, ownerId);
  const exact = all.find((t) => t.title.toLowerCase() === q);
  if (exact) return getTaskRow(ctx, ownerId, exact.id);
  const matches = all.filter((t) => t.title.toLowerCase().includes(q));
  if (matches.length === 1) return getTaskRow(ctx, ownerId, matches[0]!.id);
  if (matches.length === 0) throw Errors.notFound('待办');
  throw new AppError(409, 'AMBIGUOUS_TARGET', `找到多条匹配「${titleQuery}」的待办，请更具体地说明标题。`);
}

function findSubByIdOrName(ctx: AppContext, ownerId: string, subId?: string, nameQuery?: string) {
  const subs = listSubscriptions(ctx, ownerId);
  if (subId) {
    const found = subs.find((s) => s.id === subId);
    if (!found) throw Errors.notFound('订阅');
    return found;
  }
  const q = nameQuery?.trim().toLowerCase();
  if (!q) throw new AppError(400, 'INVALID_TOOL_ARGS', '请指明要修改提醒的订阅名称');
  const exact = subs.find((s) => s.name.toLowerCase() === q);
  if (exact) return exact;
  const matches = subs.filter((s) => s.name.toLowerCase().includes(q));
  if (matches.length === 1) return matches[0]!;
  if (matches.length === 0) throw Errors.notFound('订阅');
  throw new AppError(409, 'AMBIGUOUS_TARGET', `找到多个匹配「${nameQuery}」的订阅，请说明完整名称。`);
}

function findTxByIdOrQuery(ctx: AppContext, ownerId: string, txId?: string, titleQuery?: string) {
  type Row = {
    id: string;
    owner_id: string;
    type: 'expense' | 'income';
    amount_cents: number;
    category: string;
    title: string;
    occurred_at: number;
    account: string;
    note: string;
    source: 'manual' | 'alipay' | 'wechatpay';
    external_ref: string | null;
    version: number;
  };
  if (txId) {
    const row = ctx.db.get<Row>('SELECT * FROM transactions WHERE id = ? AND owner_id = ?', [txId, ownerId]);
    if (!row) throw Errors.notFound('账单');
    return row;
  }
  const q = titleQuery?.trim().toLowerCase();
  if (!q) throw new AppError(400, 'INVALID_TOOL_ARGS', '请指明要修改或删除的账单名称或编号');
  const rows = ctx.db.all<Row>('SELECT * FROM transactions WHERE owner_id = ? ORDER BY occurred_at DESC LIMIT 60', [ownerId]);
  const matches = rows.filter((r) => r.title.toLowerCase().includes(q) || r.note.toLowerCase().includes(q));
  if (matches.length === 1) return matches[0]!;
  if (matches.length === 0) throw Errors.notFound('账单');
  throw new AppError(409, 'AMBIGUOUS_TARGET', `找到多笔匹配「${titleQuery}」的账单，请说明具体日期或金额。`);
}

function normalizeCategory(type: 'expense' | 'income', requested: unknown, title: string): string {
  const valid: readonly string[] = type === 'expense' ? EXPENSE_CATEGORIES : INCOME_CATEGORIES;
  if (typeof requested === 'string' && valid.includes(requested.trim())) return requested.trim();
  return classify({ type, source: 'manual', title }).category;
}

function findCalendarEventByIdOrTitle(ctx: AppContext, ownerId: string, eventId?: string, titleQuery?: string) {
  if (eventId) return getEvent(ctx, ownerId, eventId);
  const q = titleQuery?.trim().toLowerCase();
  if (!q) throw new AppError(400, 'INVALID_TOOL_ARGS', '请指明要操作的日程标题或编号');
  const rows = ctx.db.all<{ id: string; title: string }>(
    'SELECT id, title FROM calendar_events WHERE owner_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 80',
    [ownerId],
  );
  const exact = rows.find((r) => r.title.toLowerCase() === q);
  if (exact) return getEvent(ctx, ownerId, exact.id);
  const matches = rows.filter((r) => r.title.toLowerCase().includes(q));
  if (matches.length === 1) return getEvent(ctx, ownerId, matches[0]!.id);
  if (matches.length === 0) throw Errors.notFound('日程');
  throw new AppError(409, 'AMBIGUOUS_TARGET', `找到多条匹配「${titleQuery}」的日程，请更具体地说明标题或日期。`);
}

function findAssignmentByIdOrTitle(ctx: AppContext, ownerId: string, assignmentId?: string, titleQuery?: string) {
  if (assignmentId) return getAssignmentRow(ctx, ownerId, assignmentId);
  const q = titleQuery?.trim().toLowerCase();
  if (!q) throw new AppError(400, 'INVALID_TOOL_ARGS', '请指明要操作的作业名称或编号');
  const rows = listAssignmentRows(ctx, ownerId);
  const exact = rows.find((r) => r.title.toLowerCase() === q);
  if (exact) return exact;
  const matches = rows.filter((r) => (r.title + ' ' + r.course_name).toLowerCase().includes(q));
  if (matches.length === 1) return matches[0]!;
  if (matches.length === 0) throw Errors.notFound('作业');
  throw new AppError(409, 'AMBIGUOUS_TARGET', `找到多条匹配「${titleQuery}」的作业，请说明完整作业名。`);
}

function findTripByIdOrTitle(ctx: AppContext, ownerId: string, tripId?: string, titleQuery?: string) {
  if (tripId) return getTrip(ctx, ownerId, tripId);
  const q = titleQuery?.trim().toLowerCase();
  if (!q) throw new AppError(400, 'INVALID_TOOL_ARGS', '请指明要修改的旅程名称或编号');
  const rows = ctx.db.all<{ id: string; title: string }>(
    'SELECT id, title FROM footprint_trips WHERE owner_id = ? AND hidden = 0 ORDER BY start_date DESC LIMIT 60',
    [ownerId],
  );
  const exact = rows.find((r) => r.title.toLowerCase() === q);
  if (exact) return getTrip(ctx, ownerId, exact.id);
  const matches = rows.filter((r) => r.title.toLowerCase().includes(q));
  if (matches.length === 1) return getTrip(ctx, ownerId, matches[0]!.id);
  if (matches.length === 0) throw Errors.notFound('旅程');
  throw new AppError(409, 'AMBIGUOUS_TARGET', `找到多段匹配「${titleQuery}」的旅程，请说明完整标题。`);
}

export function dryRunWriteTool(ctx: AppContext, ownerId: string, toolName: string, rawArgs: Record<string, unknown>): DryRunResult {
  const dry = prepareWrite(ctx, ownerId, toolName, rawArgs);
  return { ...dry, payload: { ...dry.payload, _requestedArgs: rawArgs } };
}

function prepareWrite(ctx: AppContext, ownerId: string, toolName: string, rawArgs: Record<string, unknown>): DryRunResult {
  const meta = WRITE_TOOL_META[toolName];
  if (!meta) throw new AppError(400, 'UNKNOWN_TOOL', `不支持的写入工具：${toolName}`);

  switch (toolName) {
    case 'create_task': {
      const title = String(rawArgs.title ?? '').trim().slice(0, 200);
      if (!title) throw new AppError(400, 'INVALID_TOOL_ARGS', '待办标题不能为空');
      const notes = typeof rawArgs.notes === 'string' ? rawArgs.notes.trim().slice(0, 2000) : '';
      const dueAt = parseIsoOrNull(rawArgs.dueAt);
      const reminderOffsetMinutes =
        rawArgs.reminderOffsetMinutes === null
          ? null
          : typeof rawArgs.reminderOffsetMinutes === 'number' && Number.isFinite(rawArgs.reminderOffsetMinutes)
            ? Math.max(0, Math.min(20160, Math.round(rawArgs.reminderOffsetMinutes)))
            : 30;
      const diff: DiffField[] = [
        { label: '标题', before: null, after: title },
        { label: '截止时间', before: null, after: dueAt ? dateTimeLabel(Date.parse(dueAt)) : '无截止时间' },
      ];
      diff.push({ label: '提醒', before: null, after: reminderOffsetMinutes === null ? '不提醒' : '提前 ' + reminderOffsetMinutes + ' 分钟' });
      if (notes) diff.push({ label: '备注', before: null, after: notes });
      return {
        tier: 'L1',
        module: 'tasks',
        toolName,
        summary: `新建待办「${title}」`,
        diff,
        payload: { title, notes, dueAt, reminderOffsetMinutes },
        baseVersions: {},
        itemCount: 1,
        entityHref: '/tasks',
      };
    }

    case 'update_task': {
      const row = findTaskByIdOrTitle(
        ctx,
        ownerId,
        typeof rawArgs.taskId === 'string' ? rawArgs.taskId : undefined,
        typeof rawArgs.titleQuery === 'string' ? rawArgs.titleQuery : undefined,
      );
      const view = toTaskView(ctx, row);
      const patch: Record<string, unknown> = {};
      const diff: DiffField[] = [{ label: '目标待办', before: view.title, after: view.title }];
      if (typeof rawArgs.title === 'string' && rawArgs.title.trim() && rawArgs.title.trim() !== row.title) {
        patch.title = rawArgs.title.trim().slice(0, 200);
        diff[0] = { label: '标题', before: row.title, after: String(patch.title) };
      }
      if (rawArgs.dueAt !== undefined) {
        const nextDue = rawArgs.dueAt === null ? null : parseIsoOrNull(rawArgs.dueAt);
        patch.dueAt = nextDue;
        diff.push({ label: '截止时间', before: view.due.fullLabel ?? '无', after: nextDue ? dateTimeLabel(Date.parse(nextDue)) : '无' });
      }
      if (typeof rawArgs.notes === 'string' && rawArgs.notes !== row.notes) {
        patch.notes = rawArgs.notes.slice(0, 2000);
        diff.push({ label: '备注', before: row.notes || '无', after: String(patch.notes) || '无' });
      }
      if (typeof rawArgs.completed === 'boolean' && rawArgs.completed !== view.completed) {
        patch.completed = rawArgs.completed;
        diff.push({ label: '状态', before: view.completed ? '已完成' : '未完成', after: rawArgs.completed ? '已完成' : '未完成' });
      }
      if (!Object.keys(patch).length) throw new AppError(400, 'NO_CHANGES', '待办当前状态已经与目标一致，无需修改。');
      return {
        tier: 'L1',
        module: 'tasks',
        toolName,
        summary: patch.completed === true ? `完成待办「${row.title}」` : `更新待办「${row.title}」`,
        diff,
        payload: { taskId: row.id, patch },
        baseVersions: { [row.id]: row.version },
        itemCount: 1,
        entityHref: view.href,
      };
    }

    case 'triage_inbox_item': {
      expireInboxSources(ctx, ownerId);
      const action = z.enum(['done', 'snooze', 'to_task']).parse(rawArgs.action);
      const id = typeof rawArgs.inboxItemId === 'string' ? rawArgs.inboxItemId : '';
      const titleQuery = typeof rawArgs.titleQuery === 'string' ? rawArgs.titleQuery.trim().toLowerCase() : '';
      const row = id
        ? ctx.db.get<{ id: string; title: string; status: string; version: number }>('SELECT id, title, status, version FROM priority_inbox_items WHERE id = ? AND owner_id = ?', [id, ownerId])
        : ctx.db.all<{ id: string; title: string; status: string; version: number }>(`SELECT id, title, status, version FROM ${inboxAtTime} WHERE owner_id = ? AND effective_status = 'pending' ORDER BY received_at DESC`, [ctx.clock.now(), ownerId]).find((x) => titleQuery && x.title.toLowerCase().includes(titleQuery));
      if (!row) throw Errors.notFound('收件箱条目');
      const snoozeHours = typeof rawArgs.snoozeHours === 'number' && rawArgs.snoozeHours > 0 ? Math.min(168, rawArgs.snoozeHours) : 3;
      const taskTitle = typeof rawArgs.taskTitle === 'string' && rawArgs.taskTitle.trim() ? rawArgs.taskTitle.trim().slice(0, 200) : row.title;
      const actionLabel = action === 'done' ? '标记已处理' : action === 'snooze' ? `稍后处理（${snoozeHours} 小时后）` : `转为待办「${taskTitle}」`;
      return {
        tier: 'L1',
        module: 'inbox',
        toolName,
        summary: `分拣收件箱「${row.title}」→ ${actionLabel}`,
        diff: [
          { label: '条目', before: row.title, after: row.title },
          { label: '处理方式', before: row.status, after: actionLabel },
        ],
        payload: { inboxItemId: row.id, action, snoozeHours, taskTitle },
        baseVersions: { [row.id]: row.version },
        itemCount: 1,
        entityHref: '/inbox',
      };
    }

    case 'create_transaction': {
      const type = rawArgs.type === 'income' ? 'income' : 'expense';
      const rawAmountYuan = typeof rawArgs.amountYuan === 'number' ? rawArgs.amountYuan : Number(rawArgs.amountYuan);
      const rawAmountCents = typeof rawArgs.amountCents === 'number' ? rawArgs.amountCents : Number(rawArgs.amountCents);
      const amountCents = Number.isFinite(rawAmountCents) && rawAmountCents >= 1
        ? Math.round(rawAmountCents)
        : Number.isFinite(rawAmountYuan) && rawAmountYuan > 0
          ? Math.round(rawAmountYuan * 100)
          : 0;
      if (amountCents < 1 || amountCents > 100_000_000) throw new AppError(400, 'INVALID_TOOL_ARGS', '金额无效，请提供大于 0 的金额');
      const title = String(rawArgs.title ?? '').trim().slice(0, 60);
      if (!title) throw new AppError(400, 'INVALID_TOOL_ARGS', '账单标题不能为空');
      const category = normalizeCategory(type, rawArgs.category, title);
      const occurredAt = parseIsoOrNull(rawArgs.occurredAt) ?? toBjIso(ctx.clock.now());
      const account = typeof rawArgs.account === 'string' ? rawArgs.account.trim().slice(0, 40) : '';
      const note = typeof rawArgs.note === 'string' ? rawArgs.note.trim().slice(0, 500) : '';
      const amountText = `${type === 'expense' ? '−' : '+'}${yuanLabel(amountCents)}`;
      return {
        tier: 'L1',
        module: 'ledger',
        toolName,
        summary: `记一笔${type === 'expense' ? '支出' : '收入'}：${title} ${amountText}`,
        diff: [
          { label: '金额', before: null, after: `${amountText}（${type === 'expense' ? '支出' : '收入'}）` },
          { label: '项目', before: null, after: title },
          { label: '分类', before: null, after: category },
          { label: '时间', before: null, after: dateTimeLabel(Date.parse(occurredAt)) },
          ...(account ? [{ label: '账户', before: null, after: account }] : []),
          ...(note ? [{ label: '备注', before: null, after: note }] : []),
        ],
        payload: { type, amountCents, category, title, occurredAt, account, note },
        baseVersions: {},
        itemCount: 1,
        entityHref: '/ledger',
      };
    }

    case 'correct_subscription': {
      const sub = findSubByIdOrName(ctx, ownerId, typeof rawArgs.subscriptionId === 'string' ? rawArgs.subscriptionId : undefined,
        typeof rawArgs.nameQuery === 'string' ? rawArgs.nameQuery : undefined);
      const parsed = SubscriptionCorrection.safeParse({ amountCents: rawArgs.amountCents, nextRenewalDate: rawArgs.nextRenewalDate });
      if (!parsed.success) throw Errors.validation('请输入有效的金额或续费日期');
      const patch = parsed.data;
      const source = sub.corrections;
      if (!source && (patch.amountCents === null || patch.nextRenewalDate === null)) throw Errors.validation('手工订阅没有可恢复的来源');
      const diff: DiffField[] = [];
      if (patch.amountCents !== undefined) {
        if (patch.amountCents === null && !source?.amountOverridden) throw Errors.validation('金额已跟随来源');
        diff.push({ label: '续费金额', before: yuanLabel(sub.amountCents), after: patch.amountCents === null
          ? yuanLabel(source!.sourceAmountCents) + '（跟随来源）' : yuanLabel(patch.amountCents) });
      }
      if (patch.nextRenewalDate !== undefined) {
        if (patch.nextRenewalDate === null && !source?.dateOverridden) throw Errors.validation('续费日期已跟随来源');
        diff.push({ label: '下次续费', before: sub.nextRenewalDate, after: patch.nextRenewalDate ?? source!.sourceRenewalDate + '（跟随来源）' });
      }
      return { tier: 'L1', module: 'subscriptions', toolName, summary: '更正「' + sub.name + '」', diff,
        payload: { subscriptionId: sub.id, patch }, baseVersions: { [sub.id]: sub.version }, itemCount: 1, entityHref: sub.href };
    }

    case 'update_subscription_reminder': {
      const sub = findSubByIdOrName(
        ctx,
        ownerId,
        typeof rawArgs.subscriptionId === 'string' ? rawArgs.subscriptionId : undefined,
        typeof rawArgs.nameQuery === 'string' ? rawArgs.nameQuery : undefined,
      );
      const offsetDays =
        rawArgs.offsetDays === null
          ? null
          : typeof rawArgs.offsetDays === 'number' && Number.isFinite(rawArgs.offsetDays)
            ? Math.max(0, Math.min(60, Math.round(rawArgs.offsetDays)))
            : 3;
      const afterLabel = offsetDays === null ? '不提醒' : offsetDays === 0 ? '当天提醒' : `提前 ${offsetDays} 天提醒`;
      return {
        tier: 'L1',
        module: 'subscriptions',
        toolName,
        summary: `修改「${sub.name}」续费提醒为${afterLabel}`,
        diff: [
          { label: '订阅', before: `${sub.name}（${sub.sourceLabel}）`, after: `${sub.name}（${sub.sourceLabel}）` },
          { label: '续费提醒', before: sub.reminder.label, after: afterLabel },
        ],
        payload: { subscriptionId: sub.id, offsetDays },
        baseVersions: { [sub.id]: sub.reminder.version },
        itemCount: 1,
        entityHref: sub.href,
      };
    }

    case 'create_footprint': {
      const place = String(rawArgs.place ?? '').trim().slice(0, 100);
      if (!place) throw new AppError(400, 'INVALID_TOOL_ARGS', '足迹地点不能为空');
      const detail = typeof rawArgs.detail === 'string' ? rawArgs.detail.trim().slice(0, 200) : '';
      const date = typeof rawArgs.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawArgs.date) ? rawArgs.date : bjParts(ctx.clock.now()).date;
      return {
        tier: 'L1',
        module: 'life',
        toolName,
        summary: `记录足迹「${place}」（${date}）`,
        diff: [
          { label: '日期', before: null, after: date },
          { label: '地点', before: null, after: place },
          ...(detail ? [{ label: '补充', before: null, after: detail }] : []),
        ],
        payload: { date, place, detail },
        baseVersions: {},
        itemCount: 1,
        entityHref: '/footprints',
      };
    }

    case 'upsert_journal_draft': {
      const date = typeof rawArgs.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawArgs.date) ? rawArgs.date : bjParts(ctx.clock.now()).date;
      const title = typeof rawArgs.title === 'string' ? rawArgs.title.trim().slice(0, 200) : '';
      const body = String(rawArgs.body ?? '').trim().slice(0, 10_000);
      if (!body && !title) throw new AppError(400, 'INVALID_TOOL_ARGS', '日记内容不能为空');
      const existing = ctx.db.get<{ id: string; title: string; body: string; version: number }>(
        `SELECT id, title, body, version FROM journal_entries WHERE owner_id = ? AND entry_date = ? AND status = 'draft' ORDER BY updated_at DESC LIMIT 1`,
        [ownerId, date],
      );
      const nextBody = existing ? (existing.body ? `${existing.body}\n\n${body}` : body) : body;
      const nextTitle = title || existing?.title || `${date} 随记`;
      return {
        tier: 'L1',
        module: 'life',
        toolName,
        summary: existing ? `补充 ${date} 日记草稿「${nextTitle}」` : `新建 ${date} 日记草稿「${nextTitle}」`,
        diff: [
          { label: '日期', before: existing ? date : null, after: date },
          { label: '标题', before: existing?.title ?? null, after: nextTitle },
          { label: '正文', before: existing?.body ?? null, after: nextBody },
        ],
        payload: { date, existingId: existing?.id ?? null, title: nextTitle, body: nextBody },
        baseVersions: existing ? { [existing.id]: existing.version } : {},
        itemCount: 1,
        entityHref: existing ? `/journal/${existing.id}/edit` : '/journal',
      };
    }

    case 'update_collection_meta': {
      const id = typeof rawArgs.itemId === 'string' ? rawArgs.itemId : '';
      const titleQuery = typeof rawArgs.titleQuery === 'string' ? rawArgs.titleQuery.trim().toLowerCase() : '';
      let row: ItemRow;
      if (id) {
        row = aiCollectionById(ctx, ownerId, id);
      } else {
        const rows = aiCollectionRows(ctx, ownerId);
        const matches = rows.filter((r) => titleQuery && r.title.toLowerCase().includes(titleQuery));
        if (matches.length !== 1) throw new AppError(matches.length ? 409 : 404, matches.length ? 'AMBIGUOUS_TARGET' : 'NOT_FOUND', matches.length ? '找到多条匹配的收藏，请指定更精确的标题。' : '未找到对应收藏。');
        row = matches[0]!;
      }
      const summary = toSummary(ctx, row);
      const patch: Record<string, unknown> = {};
      const diff: DiffField[] = [{ label: '收藏条目', before: summary.title, after: summary.title }];
      if (Array.isArray(rawArgs.categories)) {
        const cats = rawArgs.categories.map((c) => String(c).trim()).filter(Boolean);
        patch.categories = cats;
        diff.push({ label: '分类', before: summary.categories.join(' / '), after: cats.join(' / ') || '未分类' });
      }
      if (typeof rawArgs.personalNote === 'string' && rawArgs.personalNote !== summary.personalNote) {
        patch.personalNote = rawArgs.personalNote.slice(0, 5000);
        diff.push({ label: '个人备注', before: summary.personalNote || '无', after: String(patch.personalNote) || '无' });
      }
      if (typeof rawArgs.description === 'string' && rawArgs.description !== summary.description) {
        patch.description = rawArgs.description.slice(0, 500);
        diff.push({ label: '一句描述', before: summary.description || '无', after: String(patch.description) || '无' });
      }
      if (!Object.keys(patch).length) throw new AppError(400, 'NO_CHANGES', '没有需要更新的收藏字段。');
      return {
        tier: 'L1',
        module: 'collections',
        toolName,
        summary: `更新收藏「${summary.title}」的分类/备注`,
        diff,
        payload: { itemId: row.id, patch },
        baseVersions: { [row.id]: row.version },
        itemCount: 1,
        entityHref: summary.href,
      };
    }

    case 'draft_reply': {
      const conversationId = String(rawArgs.conversationId ?? '').trim();
      const text = String(rawArgs.text ?? '').trim().slice(0, 500);
      if (!conversationId || !text) throw new AppError(400, 'INVALID_TOOL_ARGS', '请提供会话编号与草稿内容');
      const conv = getConversationRow(ctx, ownerId, conversationId);
      const conn = getConnectionRow(ctx, ownerId, conv.connection_id);
      if (!conn.is_demo) {
        throw new AppError(403, 'CHAT_PRIVATE', '真实聊天会话禁止由 AI 写入或读取，请在消息页亲自编辑。');
      }
      const curDraft = getDraft(ctx, conv.id);
      return {
        tier: 'L1',
        module: 'messaging',
        toolName,
        summary: `为「${conv.title}」保存回复草稿（不会自动发送）`,
        diff: [
          { label: '会话', before: conv.title, after: conv.title },
          { label: '草稿内容', before: curDraft.text || '（空）', after: text },
        ],
        payload: { conversationId: conv.id, text },
        baseVersions: { [conv.id]: curDraft.version },
        itemCount: 1,
        entityHref: `/messaging/${conv.id}`,
      };
    }

    // ---- L2 High-Risk / Destructive / Batch Writes ----

    case 'delete_task': {
      const row = findTaskByIdOrTitle(
        ctx,
        ownerId,
        typeof rawArgs.taskId === 'string' ? rawArgs.taskId : undefined,
        typeof rawArgs.titleQuery === 'string' ? rawArgs.titleQuery : undefined,
      );
      const view = toTaskView(ctx, row);
      return {
        tier: 'L2',
        module: 'tasks',
        toolName,
        summary: `删除待办「${view.title}」`,
        diff: [
          { label: '待办标题', before: view.title, after: '（删除）' },
          { label: '截止时间', before: view.due.fullLabel ?? '无', after: '—' },
        ],
        payload: { taskId: row.id },
        baseVersions: { [row.id]: row.version },
        itemCount: 1,
        entityHref: '/tasks',
      };
    }

    case 'update_or_delete_transaction': {
      const op = rawArgs.op === 'delete' ? 'delete' : 'update';
      const tx = findTxByIdOrQuery(
        ctx,
        ownerId,
        typeof rawArgs.transactionId === 'string' ? rawArgs.transactionId : undefined,
        typeof rawArgs.titleQuery === 'string' ? rawArgs.titleQuery : undefined,
      );
      const beforeAmt = `${tx.type === 'expense' ? '−' : '+'}${yuanLabel(tx.amount_cents)}`;
      if (op === 'delete') {
        return {
          tier: 'L2',
          module: 'ledger',
          toolName,
          summary: `删除账单「${tx.title}」（${beforeAmt}）`,
          diff: [
            { label: '账单', before: `${tx.title} · ${tx.category}`, after: '（删除）' },
            { label: '金额', before: beforeAmt, after: '—' },
            { label: '时间', before: dateTimeLabel(tx.occurred_at), after: '—' },
          ],
          payload: { op: 'delete', transactionId: tx.id },
          baseVersions: { [tx.id]: tx.version },
          itemCount: 1,
          entityHref: '/ledger',
        };
      }
      const nextType = rawArgs.type === 'income' || rawArgs.type === 'expense' ? rawArgs.type : tx.type;
      const rawYuan = typeof rawArgs.amountYuan === 'number' ? rawArgs.amountYuan : Number(rawArgs.amountYuan);
      const rawCents = typeof rawArgs.amountCents === 'number' ? rawArgs.amountCents : Number(rawArgs.amountCents);
      const nextAmountCents = Number.isFinite(rawCents) && rawCents >= 1
        ? Math.round(rawCents)
        : Number.isFinite(rawYuan) && rawYuan > 0
          ? Math.round(rawYuan * 100)
          : tx.amount_cents;
      const nextTitle = typeof rawArgs.title === 'string' && rawArgs.title.trim() ? rawArgs.title.trim().slice(0, 60) : tx.title;
      const nextCategory = rawArgs.category !== undefined ? normalizeCategory(nextType, rawArgs.category, nextTitle) : tx.category;
      const nextNote = typeof rawArgs.note === 'string' ? rawArgs.note.slice(0, 500) : tx.note;
      const nextOccurredAt = rawArgs.occurredAt !== undefined ? (parseIsoOrNull(rawArgs.occurredAt) ?? toBjIso(tx.occurred_at)) : toBjIso(tx.occurred_at);
      const afterAmt = `${nextType === 'expense' ? '−' : '+'}${yuanLabel(nextAmountCents)}`;
      const diff: DiffField[] = [];
      if (nextTitle !== tx.title) diff.push({ label: '项目', before: tx.title, after: nextTitle });
      if (nextAmountCents !== tx.amount_cents || nextType !== tx.type) diff.push({ label: '金额', before: beforeAmt, after: afterAmt });
      if (nextCategory !== tx.category) diff.push({ label: '分类', before: tx.category, after: nextCategory });
      if (Date.parse(nextOccurredAt) !== tx.occurred_at) diff.push({ label: '交易时间', before: toBjIso(tx.occurred_at), after: nextOccurredAt });
      if (nextNote !== tx.note) diff.push({ label: '备注', before: tx.note || '无', after: nextNote || '无' });
      if (!diff.length) throw new AppError(400, 'NO_CHANGES', '账单字段与原记录一致，无需修改。');
      return {
        tier: 'L2',
        module: 'ledger',
        toolName,
        summary: `修改账单「${tx.title}」`,
        diff,
        payload: {
          op: 'update',
          transactionId: tx.id,
          type: nextType,
          amountCents: nextAmountCents,
          category: nextCategory,
          title: nextTitle,
          occurredAt: nextOccurredAt,
          account: tx.account,
          note: nextNote,
        },
        baseVersions: { [tx.id]: tx.version },
        itemCount: 1,
        entityHref: `/ledger/${tx.id}`,
      };
    }

    case 'batch_triage_inbox': {
      expireInboxSources(ctx, ownerId);
      const action = rawArgs.action === 'snooze' ? 'snooze' : 'done';
      const requestedIds = Array.isArray(rawArgs.ids) ? rawArgs.ids.map((x) => String(x)).filter(Boolean) : [];
      const rows = requestedIds.length
        ? ctx.db.all<{ id: string; title: string; status: string; version: number }>(
            `SELECT id, title, status, version FROM priority_inbox_items WHERE owner_id = ? AND id IN (${requestedIds.map(() => '?').join(',')})`,
            [ownerId, ...requestedIds],
          )
        : ctx.db.all<{ id: string; title: string; status: string; version: number }>(
            `SELECT id, title, status, version FROM ${inboxAtTime} WHERE owner_id = ? AND effective_status = 'pending' ORDER BY received_at DESC LIMIT 20`,
            [ctx.clock.now(), ownerId],
          );
      if (!rows.length) throw new AppError(400, 'NO_CHANGES', '当前没有可批量处理的收件箱条目。');
      const baseVersions: Record<string, number> = {};
      for (const r of rows) baseVersions[r.id] = r.version;
      const actionLabel = action === 'done' ? '全部标记已处理' : '全部延后 3 小时';
      return {
        tier: 'L2',
        module: 'inbox',
        toolName,
        summary: `批量处理 ${rows.length} 条收件箱通知（${actionLabel}）`,
        diff: [
          { label: '影响数量', before: `${rows.length} 条待分拣`, after: `${rows.length} 条${actionLabel}` },
          ...rows.map(r => ({ label: r.title, before: r.status, after: actionLabel })),
        ],
        payload: { action, ids: rows.map((r) => r.id) },
        baseVersions,
        itemCount: rows.length,
        entityHref: '/inbox',
      };
    }

    case 'create_calendar_event': {
      const parsed = EventInputSchema.parse({
        title: rawArgs.title,
        categoryId: rawArgs.categoryId ?? null,
        location: rawArgs.location ?? '',
        notes: rawArgs.notes ?? '',
        allDay: rawArgs.allDay ?? (!rawArgs.start && !rawArgs.end),
        date: rawArgs.date,
        endDate: rawArgs.endDate ?? null,
        start: rawArgs.start ?? null,
        end: rawArgs.end ?? null,
        recurrence: rawArgs.recurrence ?? { freq: 'none' },
      });
      if (!parsed.allDay && (!parsed.start || !parsed.end)) {
        throw new AppError(400, 'INVALID_TOOL_ARGS', '非全天日程需要提供开始时间（start，如 15:30）和结束时间（end，如 17:00）');
      }
      const timeDesc = parsed.allDay
        ? parsed.endDate && parsed.endDate !== parsed.date ? `${parsed.date} 至 ${parsed.endDate}（全天）` : `${parsed.date}（全天）`
        : `${parsed.date} ${parsed.start}–${parsed.end}`;
      const freqMap = { none: '不重复', daily: '每天', weekdays: '工作日', weekly: '每周', biweekly: '每两周', monthly: '每月' } as const;
      return {
        tier: 'L1',
        module: 'calendar',
        toolName,
        summary: `新增日程「${parsed.title}」（${timeDesc}）`,
        diff: [
          { label: '标题', before: null, after: parsed.title },
          { label: '时间', before: null, after: timeDesc },
          ...(parsed.location ? [{ label: '地点', before: null, after: parsed.location }] : []),
          ...(parsed.recurrence.freq !== 'none' ? [{ label: '重复', before: null, after: freqMap[parsed.recurrence.freq] }] : []),
          ...(parsed.notes ? [{ label: '备注', before: null, after: parsed.notes }] : []),
        ],
        payload: { event: parsed },
        baseVersions: {},
        itemCount: 1,
        entityHref: `/calendar/day?date=${parsed.date}`,
      };
    }

    case 'update_calendar_event': {
      const event = findCalendarEventByIdOrTitle(
        ctx,
        ownerId,
        typeof rawArgs.eventId === 'string' ? rawArgs.eventId : undefined,
        typeof rawArgs.titleQuery === 'string' ? rawArgs.titleQuery : undefined,
      );
      const patch = EventPatchSchema.parse({
        scope: rawArgs.scope ?? 'all',
        occurrence: rawArgs.occurrence,
        title: rawArgs.title,
        categoryId: rawArgs.categoryId,
        location: rawArgs.location,
        notes: rawArgs.notes,
        allDay: rawArgs.allDay,
        date: rawArgs.date,
        endDate: rawArgs.endDate,
        start: rawArgs.start,
        end: rawArgs.end,
        recurrence: rawArgs.recurrence,
      });
      const diff: DiffField[] = [];
      if (patch.title !== undefined && patch.title !== event.title) diff.push({ label: '标题', before: event.title, after: patch.title });
      if (patch.date !== undefined && patch.date !== event.date) diff.push({ label: '日期', before: event.date, after: patch.date });
      if (patch.start !== undefined || patch.end !== undefined || patch.allDay !== undefined) {
        const beforeTime = event.allDay ? '全天' : `${event.start ?? ''}–${event.end ?? ''}`;
        const nextAllDay = patch.allDay ?? event.allDay;
        const afterTime = nextAllDay ? '全天' : `${patch.start ?? event.start ?? ''}–${patch.end ?? event.end ?? ''}`;
        if (beforeTime !== afterTime) diff.push({ label: '时间', before: beforeTime, after: afterTime });
      }
      if (patch.location !== undefined && patch.location !== event.location) diff.push({ label: '地点', before: event.location || '无', after: patch.location || '无' });
      if (patch.notes !== undefined && patch.notes !== event.notes) diff.push({ label: '备注', before: event.notes || '无', after: patch.notes || '无' });
      if (patch.recurrence !== undefined) diff.push({ label: '重复', before: event.recurrence.label, after: patch.recurrence.freq });
      if (!diff.length) throw new AppError(400, 'NO_CHANGES', '未检测到需要修改的日程字段');
      return {
        tier: 'L1',
        module: 'calendar',
        toolName,
        summary: `修改日程「${event.title}」`,
        diff,
        payload: { eventId: event.id, patch },
        baseVersions: { [event.id]: event.version },
        itemCount: 1,
        entityHref: `/calendar/day?date=${patch.date ?? event.date}`,
      };
    }

    case 'delete_calendar_event': {
      const event = findCalendarEventByIdOrTitle(
        ctx,
        ownerId,
        typeof rawArgs.eventId === 'string' ? rawArgs.eventId : undefined,
        typeof rawArgs.titleQuery === 'string' ? rawArgs.titleQuery : undefined,
      );
      const scope = rawArgs.scope === 'this' || rawArgs.scope === 'following' ? rawArgs.scope : 'all';
      const occurrence = typeof rawArgs.occurrence === 'string' ? rawArgs.occurrence : undefined;
      if (event.recurrence.freq !== 'none' && scope !== 'all' && !occurrence) {
        throw new AppError(400, 'INVALID_TOOL_ARGS', '删除重复日程的单次或后续场次时，请提供 occurrence 日期（YYYY-MM-DD）');
      }
      const timeDesc = event.allDay ? `${event.date}（全天）` : `${event.date} ${event.start ?? ''}–${event.end ?? ''}`;
      return {
        tier: 'L2',
        module: 'calendar',
        toolName,
        summary: `删除日程「${event.title}」`,
        diff: [
          { label: '删除日程', before: `${event.title}（${timeDesc}）`, after: '已删除' },
          ...(scope !== 'all' ? [{ label: '范围', before: event.recurrence.label, after: scope === 'this' ? `仅 ${occurrence}` : `${occurrence} 及之后` }] : []),
        ],
        payload: { eventId: event.id, scope, occurrence },
        baseVersions: { [event.id]: event.version },
        itemCount: 1,
        entityHref: `/calendar/day?date=${event.date}`,
      };
    }

    case 'create_subscription': {
      const name = String(rawArgs.name ?? '').trim().slice(0, 60);
      if (!name) throw new AppError(400, 'INVALID_TOOL_ARGS', '订阅名称不能为空');
      const amountYuan = Number(rawArgs.amountYuan);
      if (!Number.isFinite(amountYuan) || amountYuan <= 0 || amountYuan > 100_000) {
        throw new AppError(400, 'INVALID_TOOL_ARGS', '订阅金额必须大于 0 且不超过 100,000 元');
      }
      const amountCents = Math.round(amountYuan * 100);
      const cycle = rawArgs.cycle === 'yearly' ? 'yearly' : 'monthly';
      const nextRenewalDate = z.iso.date().parse(rawArgs.nextRenewalDate);
      const category = typeof rawArgs.category === 'string' ? rawArgs.category.trim().slice(0, 30) : '';
      const note = typeof rawArgs.note === 'string' ? rawArgs.note.trim().slice(0, 500) : '';
      const reminderDays = rawArgs.reminderDays === null
        ? null
        : rawArgs.reminderDays === undefined
          ? 3
          : Math.max(0, Math.min(60, Math.round(Number(rawArgs.reminderDays))));
      const cycleLabel = cycle === 'yearly' ? '年付' : '月付';
      return {
        tier: 'L1',
        module: 'subscriptions',
        toolName,
        summary: `新增订阅「${name}」（${yuanLabel(amountCents)} / ${cycleLabel}，下次续费 ${nextRenewalDate}）`,
        diff: [
          { label: '名称', before: null, after: name },
          { label: '金额与周期', before: null, after: `${yuanLabel(amountCents)}（${cycleLabel}）` },
          { label: '下次续费日', before: null, after: nextRenewalDate },
          { label: '续费提醒', before: null, after: reminderDays === null ? '不提醒' : `提前 ${reminderDays} 天` },
          ...(category ? [{ label: '分类', before: null, after: category }] : []),
          ...(note ? [{ label: '备注', before: null, after: note }] : []),
        ],
        payload: { name, amountCents, cycle, nextRenewalDate, category, note, reminderDays },
        baseVersions: {},
        itemCount: 1,
        entityHref: '/subscriptions',
      };
    }

    case 'update_subscription': {
      const sub = findSubByIdOrName(
        ctx,
        ownerId,
        typeof rawArgs.subscriptionId === 'string' ? rawArgs.subscriptionId : undefined,
        typeof rawArgs.nameQuery === 'string' ? rawArgs.nameQuery : undefined,
      );
      if (sub.source === 'calends') {
        throw new AppError(409, 'SUBSCRIPTION_MANAGED_BY_CALENDS', '该订阅来自 Calends 只读同步，不能直接编辑；请改用 correct_subscription 或 update_subscription_reminder。');
      }
      const nextName = typeof rawArgs.name === 'string' && rawArgs.name.trim() ? rawArgs.name.trim().slice(0, 60) : sub.name;
      const nextAmountCents = rawArgs.amountYuan !== undefined ? Math.round(Number(rawArgs.amountYuan) * 100) : sub.amountCents;
      if (!Number.isFinite(nextAmountCents) || nextAmountCents <= 0 || nextAmountCents > 10_000_000) {
        throw new AppError(400, 'INVALID_TOOL_ARGS', '订阅金额格式不正确');
      }
      const nextCycle = rawArgs.cycle === 'monthly' || rawArgs.cycle === 'yearly' ? rawArgs.cycle : sub.cycle;
      const nextRenewalDate = rawArgs.nextRenewalDate !== undefined ? z.iso.date().parse(rawArgs.nextRenewalDate) : sub.nextRenewalDate;
      const nextCategory = typeof rawArgs.category === 'string' ? rawArgs.category.trim().slice(0, 30) : sub.category;
      const nextNote = typeof rawArgs.note === 'string' ? rawArgs.note.trim().slice(0, 500) : sub.note;
      const nextActive = typeof rawArgs.active === 'boolean' ? rawArgs.active : sub.active;
      const diff: DiffField[] = [];
      if (nextName !== sub.name) diff.push({ label: '名称', before: sub.name, after: nextName });
      if (nextAmountCents !== sub.amountCents) diff.push({ label: '金额', before: yuanLabel(sub.amountCents), after: yuanLabel(nextAmountCents) });
      if (nextCycle !== sub.cycle) diff.push({ label: '周期', before: sub.cycleLabel, after: nextCycle === 'yearly' ? '年付' : '月付' });
      if (nextRenewalDate !== sub.nextRenewalDate) diff.push({ label: '下次续费日', before: sub.nextRenewalDate, after: nextRenewalDate });
      if (nextCategory !== sub.category) diff.push({ label: '分类', before: sub.category || '无', after: nextCategory || '无' });
      if (nextNote !== sub.note) diff.push({ label: '备注', before: sub.note || '无', after: nextNote || '无' });
      if (nextActive !== sub.active) diff.push({ label: '状态', before: sub.active ? '启用中' : '已停用', after: nextActive ? '启用中' : '已停用' });
      if (!diff.length) throw new AppError(400, 'NO_CHANGES', '未检测到需要修改的订阅字段');
      return {
        tier: 'L1',
        module: 'subscriptions',
        toolName,
        summary: `更新订阅「${sub.name}」`,
        diff,
        payload: { subscriptionId: sub.id, name: nextName, amountCents: nextAmountCents, cycle: nextCycle, nextRenewalDate, category: nextCategory, note: nextNote, active: nextActive },
        baseVersions: { [sub.id]: sub.version },
        itemCount: 1,
        entityHref: sub.href,
      };
    }

    case 'delete_subscription': {
      const sub = findSubByIdOrName(
        ctx,
        ownerId,
        typeof rawArgs.subscriptionId === 'string' ? rawArgs.subscriptionId : undefined,
        typeof rawArgs.nameQuery === 'string' ? rawArgs.nameQuery : undefined,
      );
      if (sub.source === 'calends') {
        throw new AppError(409, 'SUBSCRIPTION_MANAGED_BY_CALENDS', '该订阅来自 Calends 只读同步，请在 Calends 删除或断开 Calends 连接。');
      }
      return {
        tier: 'L2',
        module: 'subscriptions',
        toolName,
        summary: `删除手工订阅「${sub.name}」`,
        diff: [
          { label: '删除订阅', before: `${sub.name}（${sub.priceLabel} · ${sub.cycleLabel}）`, after: '已删除' },
        ],
        payload: { subscriptionId: sub.id },
        baseVersions: { [sub.id]: sub.version },
        itemCount: 1,
        entityHref: '/subscriptions',
      };
    }

    case 'update_assignment_personal': {
      const row = findAssignmentByIdOrTitle(
        ctx,
        ownerId,
        typeof rawArgs.assignmentId === 'string' ? rawArgs.assignmentId : undefined,
        typeof rawArgs.titleQuery === 'string' ? rawArgs.titleQuery : undefined,
      );
      const summary = toAssignmentSummary(ctx, row);
      const handled = typeof rawArgs.handled === 'boolean' ? rawArgs.handled : undefined;
      const reminderOffsetMinutes = rawArgs.reminderOffsetMinutes === undefined
        ? undefined
        : rawArgs.reminderOffsetMinutes === null
          ? null
          : Math.max(0, Math.min(60 * 24 * 14, Math.round(Number(rawArgs.reminderOffsetMinutes))));
      if (handled === undefined && reminderOffsetMinutes === undefined) {
        throw new AppError(400, 'NO_CHANGES', '请指明要修改的已处理状态或提醒提前分钟数');
      }
      const diff: DiffField[] = [];
      if (handled !== undefined && handled !== summary.personal.handled) {
        diff.push({ label: '个人已处理', before: summary.personal.handled ? '已处理' : '未处理', after: handled ? '已处理' : '未处理' });
      }
      if (reminderOffsetMinutes !== undefined && reminderOffsetMinutes !== summary.personal.reminderOffsetMinutes) {
        diff.push({
          label: '个人提醒',
          before: summary.personal.reminderLabel,
          after: reminderOffsetMinutes === null ? '不提醒' : `提前 ${reminderOffsetMinutes} 分钟`,
        });
      }
      if (!diff.length) throw new AppError(400, 'NO_CHANGES', '个人状态与当前一致，无需更新');
      return {
        tier: 'L1',
        module: 'campus',
        toolName,
        summary: `更新作业「${row.title}」个人状态`,
        diff,
        payload: { assignmentId: row.id, ...(handled !== undefined ? { handled } : {}), ...(reminderOffsetMinutes !== undefined ? { reminderOffsetMinutes } : {}) },
        baseVersions: { [row.id]: summary.personal.version },
        itemCount: 1,
        entityHref: summary.href,
      };
    }

    case 'save_collection': {
      const url = String(rawArgs.url ?? '').trim();
      if (!url) throw new AppError(400, 'INVALID_TOOL_ARGS', '请提供要收藏的网页链接');
      const { canonical, parsed } = parseCollectionUrlSync(url);
      const title = typeof rawArgs.title === 'string' && rawArgs.title.trim() ? rawArgs.title.trim().slice(0, 300) : undefined;
      const format = rawArgs.format === 'article' || rawArgs.format === 'blog' || rawArgs.format === 'video' || rawArgs.format === 'link' ? rawArgs.format : undefined;
      const categories = Array.isArray(rawArgs.categories) ? rawArgs.categories.map((c) => String(c).trim()).filter(Boolean).slice(0, 20) : [];
      const personalNote = typeof rawArgs.personalNote === 'string' ? rawArgs.personalNote.trim().slice(0, 5000) : '';
      const description = typeof rawArgs.description === 'string' ? rawArgs.description.trim().slice(0, 500) : '';
      const existing = ctx.db.get<ItemRow>('SELECT * FROM collection_items WHERE owner_id = ? AND canonical_url = ?', [ownerId, canonical]);
      return {
        tier: 'L1',
        module: 'collections',
        toolName,
        summary: existing ? `链接已在收藏库中「${existing.title}」` : `保存链接到收藏库「${title ?? parsed.hostname}」`,
        diff: [
          { label: '链接', before: existing ? existing.canonical_url : null, after: canonical },
          { label: '标题', before: existing ? existing.title : null, after: title ?? parsed.hostname },
          ...(categories.length ? [{ label: '分类', before: null, after: categories.join('、') }] : []),
          ...(personalNote ? [{ label: '个人备注', before: null, after: personalNote }] : []),
        ],
        payload: { url, title, format, categories, personalNote, description },
        baseVersions: {},
        itemCount: 1,
        entityHref: '/collection',
      };
    }

    case 'delete_collection': {
      const itemId = typeof rawArgs.itemId === 'string' ? rawArgs.itemId : '';
      const titleQuery = typeof rawArgs.titleQuery === 'string' ? rawArgs.titleQuery.trim().toLowerCase() : '';
      let row: ItemRow | undefined;
      if (itemId) row = aiCollectionById(ctx, ownerId, itemId);
      else if (titleQuery) {
        const matches = aiCollectionRows(ctx, ownerId).filter((r) => r.title.toLowerCase().includes(titleQuery));
        if (matches.length === 1) row = matches[0];
        else if (matches.length > 1) throw new AppError(409, 'AMBIGUOUS_TARGET', `找到多条匹配「${rawArgs.titleQuery}」的收藏，请提供更完整标题。`);
      }
      if (!row) throw Errors.notFound('收藏条目');
      return {
        tier: 'L2',
        module: 'collections',
        toolName,
        summary: `删除收藏「${row.title}」`,
        diff: [{ label: '删除收藏', before: row.title, after: '已删除' }],
        payload: { itemId: row.id },
        baseVersions: { [row.id]: row.version },
        itemCount: 1,
        entityHref: '/collection',
      };
    }

    case 'create_trip': {
      const cityQuery = String(rawArgs.city ?? '').trim();
      if (!cityQuery) throw new AppError(400, 'INVALID_TOOL_ARGS', '请提供旅程城市名称');
      const city = cityById(cityQuery) ?? searchCities(cityQuery, 5)[0];
      if (!city) throw new AppError(400, 'INVALID_TOOL_ARGS', `找不到城市「${cityQuery}」`);
      const startDate = z.iso.date().parse(rawArgs.startDate);
      const endDate = z.iso.date().parse(rawArgs.endDate ?? startDate);
      const today = bjParts(ctx.clock.now()).date;
      if (endDate < startDate) throw new AppError(400, 'INVALID_TOOL_ARGS', '结束日期不能早于开始日期');
      if (startDate > today) throw new AppError(400, 'INVALID_TOOL_ARGS', '只能补录已经去过的旅程');
      if (daysBetween(startDate, endDate) > 366) throw new AppError(400, 'INVALID_TOOL_ARGS', '一段旅程最长一年');
      const title = typeof rawArgs.title === 'string' && rawArgs.title.trim() ? rawArgs.title.trim().slice(0, 60) : city.name;
      return {
        tier: 'L1',
        module: 'life',
        toolName,
        summary: `补录旅程「${title}」（${startDate} 至 ${endDate}）`,
        diff: [
          { label: '城市', before: null, after: city.name },
          { label: '标题', before: null, after: title },
          { label: '日期', before: null, after: startDate === endDate ? startDate : `${startDate} 至 ${endDate}` },
        ],
        payload: { cityId: city.id, startDate, endDate, title, titleFromOwner: typeof rawArgs.title === 'string' && !!rawArgs.title.trim() },
        baseVersions: {},
        itemCount: 1,
        entityHref: '/footprints',
      };
    }

    case 'update_trip': {
      const trip = findTripByIdOrTitle(
        ctx,
        ownerId,
        typeof rawArgs.tripId === 'string' ? rawArgs.tripId : undefined,
        typeof rawArgs.titleQuery === 'string' ? rawArgs.titleQuery : undefined,
      );
      const title = typeof rawArgs.title === 'string' && rawArgs.title.trim() ? rawArgs.title.trim().slice(0, 60) : undefined;
      const hidden = typeof rawArgs.hidden === 'boolean' ? rawArgs.hidden : undefined;
      const diff: DiffField[] = [];
      if (title !== undefined && title !== trip.title) diff.push({ label: '旅程标题', before: trip.title, after: title });
      if (hidden !== undefined && Number(hidden) !== trip.hidden) diff.push({ label: '可见性', before: trip.hidden ? '已隐藏' : '展示中', after: hidden ? '已隐藏' : '展示中' });
      if (!diff.length) throw new AppError(400, 'NO_CHANGES', '未检测到需要修改的旅程字段');
      return {
        tier: 'L1',
        module: 'life',
        toolName,
        summary: `更新旅程「${trip.title}」`,
        diff,
        payload: { tripId: trip.id, ...(title !== undefined ? { title } : {}), ...(hidden !== undefined ? { hidden } : {}) },
        baseVersions: { [trip.id]: trip.version },
        itemCount: 1,
        entityHref: `/footprints?trip=${trip.id}`,
      };
    }

    case 'resolve_homelab_event': {
      const eventId = typeof rawArgs.eventId === 'string' ? rawArgs.eventId : '';
      const row = eventId
        ? getEventRow(ctx, ownerId, eventId)
        : ctx.db.get<EventRow>(`SELECT * FROM hl_events WHERE owner_id = ? AND status = 'firing' ORDER BY started_at DESC LIMIT 1`, [ownerId]);
      if (!row) throw Errors.notFound('Homelab 告警');
      if (row.status !== 'firing') throw new AppError(400, 'NO_CHANGES', '该告警已经处于已处理/恢复状态。');
      const note = typeof rawArgs.note === 'string' && rawArgs.note.trim() ? rawArgs.note.trim().slice(0, 200) : '通过 AI 助手确认并标记已处理';
      return {
        tier: 'L2',
        module: 'homelab',
        toolName,
        summary: `标记 Homelab 告警「${row.title}」为已处理`,
        diff: [
          { label: '告警', before: `${row.title}（告警中）`, after: `${row.title}（已手动处理）` },
          { label: '处理备注', before: null, after: note },
        ],
        payload: { eventId: row.id, note },
        baseVersions: { [row.id]: row.updated_at },
        itemCount: 1,
        entityHref: `/events/${row.id}`,
      };
    }

    default:
      throw new AppError(400, 'UNKNOWN_TOOL', `不支持的写入工具：${toolName}`);
  }
}

export function commitWriteTool(
  ctx: AppContext,
  ownerId: string,
  toolName: string,
  payload: Record<string, unknown>,
  baseVersions: Record<string, number>,
): CommitResult {
  switch (toolName) {
    case 'create_task': {
      const task = createTask(ctx, ownerId, {
        title: String(payload.title),
        notes: String(payload.notes ?? ''),
        dueAt: (payload.dueAt as string | null) ?? null,
        reminderOffsetMinutes: (payload.reminderOffsetMinutes as number | null) ?? 30,
      });
      return {
        summary: `已新建待办「${task.title}」`,
        entityType: 'task',
        entityId: task.id,
        entityHref: task.href,
        before: null,
        after: task,
      };
    }

    case 'update_task': {
      const taskId = String(payload.taskId);
      const beforeRow = getTaskRow(ctx, ownerId, taskId);
      const expected = baseVersions[taskId] ?? null;
      const updated = patchTask(ctx, ownerId, taskId, payload.patch as Record<string, unknown>, expected);
      return {
        summary: `已更新待办「${updated.title}」`,
        entityType: 'task',
        entityId: updated.id,
        entityHref: updated.href,
        before: beforeRow,
        after: updated,
      };
    }

    case 'triage_inbox_item': {
      return ctx.db.tx(() => {
        const inboxItemId = String(payload.inboxItemId);
        const cur = ctx.db.get<{ id: string; title: string; status: string; snoozed_until: number | null; task_id: string | null; version: number }>(
          'SELECT id, title, status, snoozed_until, task_id, version FROM priority_inbox_items WHERE id = ? AND owner_id = ?',
          [inboxItemId, ownerId],
        );
        if (!cur) throw Errors.notFound('收件箱条目');
        if (baseVersions[inboxItemId] !== undefined && cur.version !== baseVersions[inboxItemId]) {
          throw Errors.versionConflict(cur);
        }
        const action = String(payload.action);
        let createdTaskId: string | null = null;
        if (action === 'done') {
          ctx.db.run(`UPDATE inbox_items SET status = 'done', version = version + 1 WHERE id = ?`, [cur.id]);
          ctx.events.record(ownerId, 'inbox.updated', 'inbox_item', cur.id, { status: 'done' });
        } else if (action === 'snooze') {
          const hours = Number(payload.snoozeHours ?? 3);
          const until = ctx.clock.now() + hours * 3600_000;
          ctx.db.run(`UPDATE inbox_items SET status = 'snoozed', snoozed_until = ?, version = version + 1 WHERE id = ?`, [until, cur.id]);
          ctx.events.record(ownerId, 'inbox.updated', 'inbox_item', cur.id, { status: 'snoozed' });
        } else if (action === 'to_task') {
          const res = taskFromSource(ctx, ownerId, {
            source: { type: 'inbox', id: cur.id },
            title: String(payload.taskTitle ?? cur.title),
          });
          if (res.created) createdTaskId = res.task.id;
        }
        const after = ctx.db.get('SELECT id, title, status, snoozed_until, task_id, version FROM inbox_items WHERE id = ?', [cur.id]);
        return {
          summary: `已处理收件箱「${cur.title}」`,
          entityType: 'inbox_item',
          entityId: cur.id,
          entityHref: createdTaskId ? `/tasks/${createdTaskId}/edit` : '/inbox',
          before: { inbox: cur, createdTaskId },
          after,
        };
      });
    }

    case 'create_transaction': {
      return ctx.db.tx(() => {
        const id = insertTransaction(ctx, ownerId, {
          type: payload.type as 'expense' | 'income',
          amount_cents: Number(payload.amountCents),
          category: String(payload.category),
          title: String(payload.title),
          occurred_at: Date.parse(String(payload.occurredAt)),
          account: String(payload.account ?? ''),
          note: String(payload.note ?? ''),
          source: 'manual',
          external_ref: null,
        });
        ctx.events.record(ownerId, 'ledger.created', 'transaction', id);
        return {
          summary: `已记账：${String(payload.title)} ${payload.type === 'expense' ? '−' : '+'}${yuanLabel(Number(payload.amountCents))}`,
          entityType: 'transaction',
          entityId: id,
          entityHref: `/ledger/${id}`,
          before: null,
          after: { id, ...payload },
        };
      });
    }

    case 'correct_subscription': {
      const id = String(payload.subscriptionId);
      const old = findSubByIdOrName(ctx, ownerId, id);
      const patch = SubscriptionCorrection.parse(payload.patch);
      const before = {
        amountCents: patch.amountCents === undefined ? undefined : old.corrections && !old.corrections.amountOverridden ? null : old.amountCents,
        nextRenewalDate: patch.nextRenewalDate === undefined ? undefined : old.corrections && !old.corrections.dateOverridden ? null : old.nextRenewalDate,
      };
      const after = correctSubscription(ctx, ownerId, id, patch, baseVersions[id]!);
      return { entityType: 'subscription', entityId: id, entityHref: after.href, summary: '已更正「' + after.name + '」', before, after };
    }
    case 'update_subscription_reminder': {
      return ctx.db.tx(() => {
        const subId = String(payload.subscriptionId);
        const subRow = ctx.db.get<any>('SELECT * FROM subscriptions WHERE id = ? AND owner_id = ?', [subId, ownerId]);
        if (!subRow) throw Errors.notFound('订阅');
        const curRem = ctx.db.get<{ offset_days: number | null; version: number }>('SELECT offset_days, version FROM subscription_reminders WHERE subscription_id = ?', [subId]);
        const expected = baseVersions[subId];
        if (expected !== undefined && (curRem?.version ?? 0) !== expected) {
          throw Errors.versionConflict(subscriptionView(ctx, subRow));
        }
        const offsetDays = payload.offsetDays === null ? null : Number(payload.offsetDays);
        ctx.db.run(
          `INSERT INTO subscription_reminders (subscription_id, owner_id, offset_days, version, updated_at) VALUES (?, ?, ?, 1, ?)
           ON CONFLICT(subscription_id) DO UPDATE SET offset_days = excluded.offset_days, version = version + 1, updated_at = excluded.updated_at`,
          [subId, ownerId, offsetDays, Date.now()],
        );
        ctx.events.record(ownerId, 'subscription.reminder_updated', 'subscription', subId);
        const after = subscriptionView(ctx, subRow);
        return {
          summary: `已更新「${after.name}」续费提醒为${after.reminder.label}`,
          entityType: 'subscription',
          entityId: subId,
          entityHref: after.href,
          before: { existed: !!curRem, offsetDays: curRem?.offset_days ?? null },
          after: { offsetDays },
        };
      });
    }

    case 'create_footprint': {
      return ctx.db.tx(() => {
        const res = insertFootprint(ctx, ownerId, {
          date: String(payload.date),
          place: String(payload.place),
          detail: String(payload.detail ?? ''),
          source: 'manual',
        });
        return {
          summary: `已记录足迹「${String(payload.place)}」`,
          entityType: 'footprint',
          entityId: res.id,
          entityHref: '/footprints',
          before: null,
          after: { id: res.id, ...payload },
        };
      });
    }

    case 'upsert_journal_draft': {
      return ctx.db.tx(() => {
        const existingId = (payload.existingId as string | null) ?? null;
        const now = Date.now();
        if (existingId) {
          const j = ctx.db.get<{ id: string; entry_date: string; title: string; body: string; status: string; version: number }>(
            'SELECT id, entry_date, title, body, status, version FROM journal_entries WHERE id = ? AND owner_id = ?',
            [existingId, ownerId],
          );
          if (!j) throw Errors.notFound('日记');
          if (baseVersions[existingId] !== undefined && j.version !== baseVersions[existingId]) {
            throw Errors.versionConflict(j);
          }
          ctx.db.run('UPDATE journal_entries SET title = ?, body = ?, version = version + 1, updated_at = ? WHERE id = ?', [
            String(payload.title),
            String(payload.body),
            now,
            j.id,
          ]);
          ctx.search.upsert(ownerId, 'journal', j.id, String(payload.title), String(payload.body));
          ctx.events.record(ownerId, 'journal.updated', 'journal', j.id);
          return {
            summary: `已补充日记草稿「${String(payload.title)}」`,
            entityType: 'journal',
            entityId: j.id,
            entityHref: `/journal/${j.id}/edit`,
            before: { created: false, id: j.id, title: j.title, body: j.body },
            after: { id: j.id, title: payload.title, body: payload.body },
          };
        }
        if (ctx.db.get("SELECT 1 FROM journal_entries WHERE owner_id=? AND entry_date=? AND status='draft'", [ownerId, String(payload.date)]))
          throw Errors.versionConflict({ message: '这一天已有新草稿，请重新预览。' });
        const id = newId('jrn');
        ctx.db.run(
          `INSERT INTO journal_entries (id, owner_id, entry_date, title, body, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'draft', ?, ?)`,
          [id, ownerId, String(payload.date), String(payload.title), String(payload.body), now, now],
        );
        ctx.search.upsert(ownerId, 'journal', id, String(payload.title), String(payload.body));
        ctx.events.record(ownerId, 'journal.created', 'journal', id);
        return {
          summary: `已新建日记草稿「${String(payload.title)}」`,
          entityType: 'journal',
          entityId: id,
          entityHref: `/journal/${id}/edit`,
          before: { created: true },
          after: { id, title: payload.title, body: payload.body },
        };
      });
    }

    case 'update_collection_meta': {
      const itemId = String(payload.itemId);
      const beforeRow = aiCollectionById(ctx, ownerId, itemId);
      const beforeSummary = toSummary(ctx, beforeRow);
      const expected = baseVersions[itemId] ?? null;
      const updated = patchItem(ctx, ownerId, itemId, payload.patch as Record<string, unknown>, expected);
      return {
        summary: `已更新收藏「${updated.title}」`,
        entityType: 'collection',
        entityId: updated.id,
        entityHref: updated.href,
        before: {
          title: beforeSummary.title,
          categories: beforeSummary.categories,
          personalNote: beforeSummary.personalNote,
          description: beforeSummary.description,
        },
        after: updated,
      };
    }

    case 'draft_reply': {
      const conversationId = String(payload.conversationId);
      const conv = getConversationRow(ctx, ownerId, conversationId);
      const conn = getConnectionRow(ctx, ownerId, conv.connection_id);
      if (!conn.is_demo) throw new AppError(403, 'CHAT_PRIVATE', '真实聊天会话禁止由 AI 写入草稿');
      const before = getDraft(ctx, conversationId);
      const expected = baseVersions[conversationId] ?? before.version;
      const saved = saveDraft(ctx, ownerId, conversationId, String(payload.text), expected);
      return {
        summary: `已保存「${conv.title}」的回复草稿`,
        entityType: 'draft',
        entityId: conversationId,
        entityHref: `/messaging/${conversationId}`,
        before: { text: before.text },
        after: saved,
      };
    }

    case 'delete_task': {
      const taskId = String(payload.taskId);
      const beforeRow = getTaskRow(ctx, ownerId, taskId);
      const expected = baseVersions[taskId] ?? null;
      deleteTask(ctx, ownerId, taskId, expected);
      return {
        summary: `已删除待办「${beforeRow.title}」`,
        entityType: 'task',
        entityId: taskId,
        entityHref: '/tasks',
        before: beforeRow,
        after: null,
      };
    }

    case 'update_or_delete_transaction': {
      return ctx.db.tx(() => {
        const txId = String(payload.transactionId);
        const cur = ctx.db.get<any>('SELECT * FROM transactions WHERE id = ? AND owner_id = ?', [txId, ownerId]);
        if (!cur) throw Errors.notFound('账单');
        const expected = baseVersions[txId];
        if (expected !== undefined && cur.version !== expected) throw Errors.versionConflict(cur);
        if (payload.op === 'delete') {
          ctx.db.run('DELETE FROM transactions WHERE id = ?', [txId]);
          ctx.search.remove(ownerId, 'transaction', txId);
          ctx.events.record(ownerId, 'ledger.deleted', 'transaction', txId);
          return {
            summary: `已删除账单「${cur.title}」`,
            entityType: 'transaction',
            entityId: txId,
            entityHref: '/ledger',
            before: { op: 'delete', row: cur },
            after: null,
          };
        }
        ctx.db.run(
          `UPDATE transactions SET type = ?, amount_cents = ?, category = ?, title = ?, occurred_at = ?, account = ?, note = ?, version = version + 1, updated_at = ? WHERE id = ?`,
          [
            String(payload.type),
            Number(payload.amountCents),
            String(payload.category),
            String(payload.title),
            Date.parse(String(payload.occurredAt)),
            String(payload.account ?? cur.account),
            String(payload.note ?? ''),
            Date.now(),
            txId,
          ],
        );
        ctx.search.upsert(ownerId, 'transaction', txId, String(payload.title), `${String(payload.category)} ${String(payload.note ?? '')} ${String(payload.account ?? cur.account)}`);
        ctx.events.record(ownerId, 'ledger.updated', 'transaction', txId);
        return {
          summary: `已修改账单「${String(payload.title)}」`,
          entityType: 'transaction',
          entityId: txId,
          entityHref: `/ledger/${txId}`,
          before: { op: 'update', row: cur },
          after: payload,
        };
      });
    }

    case 'batch_triage_inbox': {
      return ctx.db.tx(() => {
        const ids = (payload.ids as string[]) ?? [];
        const action = String(payload.action);
        const beforeRows: Array<{ id: string; status: string; snoozed_until: number | null; version: number }> = [];
        for (const id of ids) {
          const cur = ctx.db.get<{ id: string; status: string; snoozed_until: number | null; version: number }>(
            'SELECT id, status, snoozed_until, version FROM priority_inbox_items WHERE id = ? AND owner_id = ?',
            [id, ownerId],
          );
          if (!cur) throw Errors.notFound('收件箱条目');
          if (baseVersions[id] !== undefined && cur.version !== baseVersions[id]) {
            throw Errors.versionConflict(cur);
          }
          beforeRows.push(cur);
        }
        const until = ctx.clock.now() + 3 * 3600_000;
        for (const row of beforeRows) {
          if (action === 'done') {
            ctx.db.run(`UPDATE inbox_items SET status = 'done', version = version + 1 WHERE id = ?`, [row.id]);
          } else {
            ctx.db.run(`UPDATE inbox_items SET status = 'snoozed', snoozed_until = ?, version = version + 1 WHERE id = ?`, [until, row.id]);
          }
          ctx.events.record(ownerId, 'inbox.updated', 'inbox_item', row.id, { status: action });
        }
        return {
          summary: `已批量处理 ${beforeRows.length} 条收件箱通知`,
          entityType: 'inbox_batch',
          entityId: beforeRows[0]?.id ?? 'inbox',
          entityHref: '/inbox',
          before: beforeRows,
          after: { count: beforeRows.length, action },
        };
      });
    }

    case 'create_calendar_event': {
      const created = createEvent(ctx, ownerId, EventInputSchema.parse(payload.event));
      return {
        summary: `已新增日程「${created.title}」`,
        entityType: 'calendar_event',
        entityId: created.id,
        entityHref: `/calendar/day?date=${created.date}`,
        before: null,
        after: created,
      };
    }

    case 'update_calendar_event': {
      const eventId = String(payload.eventId);
      const beforeRow = ctx.db.get<Record<string, unknown>>('SELECT * FROM calendar_events WHERE id = ? AND owner_id = ? AND deleted_at IS NULL', [eventId, ownerId]);
      if (!beforeRow) throw Errors.notFound('日程');
      const beforeSkips = ctx.db.all<{ occurrence_date: string }>('SELECT occurrence_date FROM calendar_event_skips WHERE event_id = ?', [eventId]).map((s) => s.occurrence_date);
      const updated = patchEvent(ctx, ownerId, eventId, EventPatchSchema.parse(payload.patch), baseVersions[eventId] ?? null);
      return {
        summary: `已修改日程「${updated.title}」`,
        entityType: 'calendar_event',
        entityId: updated.id,
        entityHref: `/calendar/day?date=${updated.date}`,
        before: { row: beforeRow, skips: beforeSkips, splitFromId: updated.id !== eventId ? eventId : null },
        after: updated,
      };
    }

    case 'delete_calendar_event': {
      const eventId = String(payload.eventId);
      const before = getEvent(ctx, ownerId, eventId);
      const scope = payload.scope === 'this' || payload.scope === 'following' ? payload.scope : 'all';
      const occurrence = typeof payload.occurrence === 'string' ? payload.occurrence : undefined;
      const undo = deleteEvent(ctx, ownerId, eventId, scope, occurrence, baseVersions[eventId] ?? null);
      return {
        summary: `已删除日程「${before.title}」`,
        entityType: 'calendar_event',
        entityId: eventId,
        entityHref: `/calendar/day?date=${before.date}`,
        before: { undo },
        after: { deleted: true, scope: undo.kind },
      };
    }

    case 'create_subscription': {
      return ctx.db.tx(() => {
        const id = insertSubscription(ctx, ownerId, {
          name: String(payload.name),
          amountCents: Number(payload.amountCents),
          cycle: payload.cycle === 'yearly' ? 'yearly' : 'monthly',
          nextRenewalDate: String(payload.nextRenewalDate),
          category: String(payload.category ?? ''),
          note: String(payload.note ?? ''),
          active: true,
          reminderDays: payload.reminderDays === null || payload.reminderDays === undefined ? null : Number(payload.reminderDays),
        });
        ctx.events.record(ownerId, 'subscription.created', 'subscription', id);
        const sub = subscriptionView(ctx, ctx.db.get<any>('SELECT * FROM subscriptions WHERE id = ?', [id])!);
        return {
          summary: `已新增订阅「${sub.name}」`,
          entityType: 'subscription',
          entityId: id,
          entityHref: sub.href,
          before: null,
          after: sub,
        };
      });
    }

    case 'update_subscription': {
      return ctx.db.tx(() => {
        const subId = String(payload.subscriptionId);
        const row = ctx.db.get<any>('SELECT * FROM subscriptions WHERE id = ? AND owner_id = ?', [subId, ownerId]);
        if (!row) throw Errors.notFound('订阅');
        if (row.source === 'calends') throw new AppError(409, 'SUBSCRIPTION_MANAGED_BY_CALENDS', 'Calends 订阅不可直接编辑');
        if (baseVersions[subId] !== undefined && row.version !== baseVersions[subId]) throw Errors.versionConflict(subscriptionView(ctx, row));
        ctx.db.run(
          `UPDATE subscriptions SET name = ?, amount_cents = ?, cycle = ?, next_renewal_date = ?, category = ?, note = ?, active = ?, version = version + 1, updated_at = ? WHERE id = ?`,
          [String(payload.name), Number(payload.amountCents), payload.cycle === 'yearly' ? 'yearly' : 'monthly', String(payload.nextRenewalDate), String(payload.category ?? ''), String(payload.note ?? ''), payload.active ? 1 : 0, Date.now(), subId],
        );
        ctx.events.record(ownerId, 'subscription.updated', 'subscription', subId);
        const after = subscriptionView(ctx, ctx.db.get<any>('SELECT * FROM subscriptions WHERE id = ?', [subId])!);
        return {
          summary: `已更新订阅「${after.name}」`,
          entityType: 'subscription',
          entityId: subId,
          entityHref: after.href,
          before: row,
          after,
        };
      });
    }

    case 'delete_subscription': {
      return ctx.db.tx(() => {
        const subId = String(payload.subscriptionId);
        const row = ctx.db.get<any>('SELECT * FROM subscriptions WHERE id = ? AND owner_id = ?', [subId, ownerId]);
        if (!row) throw Errors.notFound('订阅');
        if (row.source === 'calends') throw new AppError(409, 'SUBSCRIPTION_MANAGED_BY_CALENDS', 'Calends 订阅不可直接删除');
        if (baseVersions[subId] !== undefined && row.version !== baseVersions[subId]) throw Errors.versionConflict(subscriptionView(ctx, row));
        const reminder = ctx.db.get<any>('SELECT * FROM subscription_reminders WHERE subscription_id = ?', [subId]) ?? null;
        ctx.db.run('DELETE FROM subscriptions WHERE id = ? AND owner_id = ?', [subId, ownerId]);
        ctx.events.record(ownerId, 'subscription.deleted', 'subscription', subId);
        return {
          summary: `已删除订阅「${row.name}」`,
          entityType: 'subscription',
          entityId: subId,
          entityHref: '/subscriptions',
          before: { row, reminder },
          after: { deleted: true },
        };
      });
    }

    case 'update_assignment_personal': {
      const assignmentId = String(payload.assignmentId);
      const beforeRow = toAssignmentSummary(ctx, getAssignmentRow(ctx, ownerId, assignmentId)).personal;
      const updated = updatePersonal(
        ctx,
        ownerId,
        assignmentId,
        {
          ...(payload.handled !== undefined ? { handled: Boolean(payload.handled) } : {}),
          ...(payload.reminderOffsetMinutes !== undefined ? { reminderOffsetMinutes: payload.reminderOffsetMinutes as number | null } : {}),
        },
        baseVersions[assignmentId] ?? null,
      );
      return {
        summary: `已更新作业「${updated.title}」个人状态`,
        entityType: 'assignment_personal',
        entityId: assignmentId,
        entityHref: updated.href,
        before: { handled: beforeRow.handled, reminderOffsetMinutes: beforeRow.reminderOffsetMinutes },
        after: updated.personal,
      };
    }

    case 'save_collection': {
      ensureDefaultCategories(ctx, ownerId);
      const saved = saveItemSync(ctx, ownerId, {
        url: String(payload.url),
        title: typeof payload.title === 'string' ? payload.title : undefined,
        format: payload.format as 'article' | 'blog' | 'video' | 'link' | undefined,
        categories: Array.isArray(payload.categories) ? payload.categories.map(String) : [],
        personalNote: String(payload.personalNote ?? ''),
        description: String(payload.description ?? ''),
      });
      return {
        summary: saved.created ? `已收藏「${saved.item.title}」` : `链接已在收藏库中「${saved.item.title}」`,
        entityType: 'collection',
        entityId: saved.item.id,
        entityHref: saved.item.href,
        before: { created: saved.created },
        after: saved.item,
      };
    }

    case 'delete_collection': {
      const itemId = String(payload.itemId);
      const row = ctx.db.get<ItemRow>('SELECT * FROM collection_items WHERE id = ? AND owner_id = ?', [itemId, ownerId]);
      if (!row) throw Errors.notFound('收藏条目');
      if (baseVersions[itemId] !== undefined && row.version !== baseVersions[itemId]) throw Errors.versionConflict(toSummary(ctx, row));
      const categories = toSummary(ctx, row).categories;
      deleteItem(ctx, ownerId, itemId);
      return {
        summary: `已删除收藏「${row.title}」`,
        entityType: 'collection',
        entityId: itemId,
        entityHref: '/collection',
        before: { row, categories },
        after: { deleted: true },
      };
    }

    case 'create_trip': {
      return ctx.db.tx(() => {
        const id = newId('trip');
        const now = Date.now();
        ctx.db.run(
          `INSERT INTO footprint_trips (id, owner_id, title, title_from_owner, start_date, end_date, city_id, origin, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?)`,
          [id, ownerId, String(payload.title), payload.titleFromOwner ? 1 : 0, String(payload.startDate), String(payload.endDate), String(payload.cityId), now, now],
        );
        refreshFootprints(ctx, ownerId);
        ctx.events.record(ownerId, 'footprint.trip.created', 'trip', id);
        const view = tripSummary(ctx, getTrip(ctx, ownerId, id));
        return {
          summary: `已补录旅程「${view.title}」`,
          entityType: 'trip',
          entityId: id,
          entityHref: `/footprints?trip=${id}`,
          before: null,
          after: view,
        };
      });
    }

    case 'update_trip': {
      return ctx.db.tx(() => {
        const tripId = String(payload.tripId);
        const before = getTrip(ctx, ownerId, tripId);
        if (baseVersions[tripId] !== undefined && before.version !== baseVersions[tripId]) throw Errors.versionConflict(tripSummary(ctx, before));
        const nextTitle = typeof payload.title === 'string' ? payload.title : before.title;
        const nextHidden = typeof payload.hidden === 'boolean' ? Number(payload.hidden) : before.hidden;
        ctx.db.run(
          `UPDATE footprint_trips SET title = ?, title_from_owner = ?, hidden = ?, version = version + 1, updated_at = ? WHERE id = ?`,
          [nextTitle, payload.title !== undefined ? 1 : before.title_from_owner, nextHidden, Date.now(), tripId],
        );
        refreshFootprints(ctx, ownerId);
        ctx.events.record(ownerId, 'footprint.trip.updated', 'trip', tripId);
        const after = tripSummary(ctx, getTrip(ctx, ownerId, tripId));
        return {
          summary: `已更新旅程「${after.title}」`,
          entityType: 'trip',
          entityId: tripId,
          entityHref: `/footprints?trip=${tripId}`,
          before,
          after,
        };
      });
    }

    case 'resolve_homelab_event': {
      return ctx.db.tx(() => {
        const eventId = String(payload.eventId);
        const e = getEventRow(ctx, ownerId, eventId);
        if (baseVersions[eventId] !== undefined && e.updated_at !== baseVersions[eventId]) {
          throw Errors.versionConflict(eventSummary(ctx, e));
        }
        if (e.status !== 'firing') throw new AppError(409, 'EVENT_ALREADY_RESOLVED', '该告警已处理或已自动恢复');
        const resolvedAt = Math.max(ctx.clock.now(), e.updated_at);
        const transId = newId('evtt');
        ctx.db.run(`UPDATE hl_events SET status = 'resolved', resolved_at = ?, updated_at = ? WHERE id = ?`, [resolvedAt, resolvedAt, e.id]);
        ctx.db.run('INSERT INTO hl_event_transitions (id, event_id, at, kind, detail) VALUES (?, ?, ?, ?, ?)', [
          transId,
          e.id,
          resolvedAt,
          'resolved_manually',
          String(payload.note ?? '通过 AI 助手标记已处理'),
        ]);
        ctx.events.record(ownerId, 'homelab.event', 'event', e.id, { change: 'resolved_manually' });
        return {
          summary: `已标记告警「${e.title}」为已处理`,
          entityType: 'homelab_event',
          entityId: e.id,
          entityHref: `/events/${e.id}`,
          before: { status: e.status, resolved_at: e.resolved_at, updated_at: e.updated_at, transitionId: transId },
          after: { status: 'resolved', resolvedAt },
        };
      });
    }

    default:
      throw new AppError(400, 'UNKNOWN_TOOL', `不支持的写入工具：${toolName}`);
  }
}

export function undoWriteAction(
  ctx: AppContext,
  ownerId: string,
  toolName: string,
  entityId: string,
  before: any,
): void {
  ctx.db.tx(() => {
    switch (toolName) {
      case 'create_task': {
        ctx.db.run('DELETE FROM tasks WHERE id = ? AND owner_id = ?', [entityId, ownerId]);
        ctx.search.remove(ownerId, 'task', entityId);
        ctx.events.record(ownerId, 'task.deleted', 'task', entityId, { undo: true });
        break;
      }
      case 'update_task': {
        if (!before) return;
        ctx.db.run(
          `UPDATE tasks SET title = ?, notes = ?, due_at = ?, reminder_offset_minutes = ?, completed = ?, completed_at = ?, version = version + 1, updated_at = ? WHERE id = ? AND owner_id = ?`,
          [before.title, before.notes, before.due_at, before.reminder_offset_minutes, before.completed, before.completed_at, Date.now(), entityId, ownerId],
        );
        ctx.search.upsert(ownerId, 'task', entityId, before.title, before.notes);
        ctx.events.record(ownerId, 'task.updated', 'task', entityId, { undo: true });
        break;
      }
      case 'delete_task': {
        if (!before) return;
        ctx.db.run(
          `INSERT OR REPLACE INTO tasks (id, owner_id, title, notes, due_at, reminder_offset_minutes, completed, completed_at, source_key, source, version, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [before.id, ownerId, before.title, before.notes, before.due_at, before.reminder_offset_minutes, before.completed, before.completed_at, before.source_key, before.source, (before.version ?? 1) + 1, before.created_at, Date.now()],
        );
        ctx.search.upsert(ownerId, 'task', before.id, before.title, before.notes);
        ctx.events.record(ownerId, 'task.created', 'task', before.id, { undo: true });
        break;
      }
      case 'triage_inbox_item': {
        const prev = before?.inbox;
        if (prev) {
          ctx.db.run(`UPDATE inbox_items SET status = ?, snoozed_until = ?, task_id = ?, version = version + 1 WHERE id = ? AND owner_id = ?`, [
            prev.status,
            prev.snoozed_until,
            prev.task_id,
            prev.id,
            ownerId,
          ]);
        }
        if (before?.createdTaskId) {
          ctx.db.run('DELETE FROM tasks WHERE id = ? AND owner_id = ?', [before.createdTaskId, ownerId]);
          ctx.search.remove(ownerId, 'task', before.createdTaskId);
        }
        break;
      }
      case 'batch_triage_inbox': {
        if (Array.isArray(before)) {
          for (const prev of before) {
            ctx.db.run(`UPDATE inbox_items SET status = ?, snoozed_until = ?, version = version + 1 WHERE id = ? AND owner_id = ?`, [
              prev.status,
              prev.snoozed_until,
              prev.id,
              ownerId,
            ]);
          }
        }
        break;
      }
      case 'create_transaction': {
        ctx.db.run('DELETE FROM transactions WHERE id = ? AND owner_id = ?', [entityId, ownerId]);
        ctx.search.remove(ownerId, 'transaction', entityId);
        ctx.events.record(ownerId, 'ledger.deleted', 'transaction', entityId, { undo: true });
        break;
      }
      case 'update_or_delete_transaction': {
        const row = before?.row;
        if (!row) return;
        if (before.op === 'delete') {
          ctx.db.run(
            `INSERT OR REPLACE INTO transactions (id, owner_id, type, amount_cents, category, title, occurred_at, account, note, source, external_ref, import_id, version, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [row.id, ownerId, row.type, row.amount_cents, row.category, row.title, row.occurred_at, row.account, row.note, row.source, row.external_ref, row.import_id ?? null, (row.version ?? 1) + 1, row.created_at, Date.now()],
          );
        } else {
          ctx.db.run(
            `UPDATE transactions SET type = ?, amount_cents = ?, category = ?, title = ?, occurred_at = ?, account = ?, note = ?, version = version + 1, updated_at = ? WHERE id = ? AND owner_id = ?`,
            [row.type, row.amount_cents, row.category, row.title, row.occurred_at, row.account, row.note, Date.now(), row.id, ownerId],
          );
        }
        ctx.search.upsert(ownerId, 'transaction', row.id, row.title, `${row.category} ${row.note} ${row.account}`);
        break;
      }
      case 'correct_subscription': {
        const sub = findSubByIdOrName(ctx, ownerId, entityId);
        correctSubscription(ctx, ownerId, entityId, SubscriptionCorrection.parse(before), sub.version);
        break;
      }
      case 'update_subscription_reminder': {
        if (!before) return;
        if (!before.existed) {
          ctx.db.run('DELETE FROM subscription_reminders WHERE subscription_id = ? AND owner_id = ?', [entityId, ownerId]);
        } else {
          ctx.db.run('UPDATE subscription_reminders SET offset_days = ?, version = version + 1, updated_at = ? WHERE subscription_id = ? AND owner_id = ?', [
            before.offsetDays,
            Date.now(),
            entityId,
            ownerId,
          ]);
        }
        break;
      }
      case 'create_footprint': {
        ctx.db.run('DELETE FROM footprints WHERE id = ? AND owner_id = ?', [entityId, ownerId]);
        break;
      }
      case 'upsert_journal_draft': {
        if (before?.created) {
          ctx.db.run('DELETE FROM journal_entries WHERE id = ? AND owner_id = ?', [entityId, ownerId]);
          ctx.search.remove(ownerId, 'journal', entityId);
        } else if (before?.id) {
          ctx.db.run('UPDATE journal_entries SET title = ?, body = ?, version = version + 1, updated_at = ? WHERE id = ? AND owner_id = ?', [
            before.title,
            before.body,
            Date.now(),
            before.id,
            ownerId,
          ]);
          ctx.search.upsert(ownerId, 'journal', before.id, before.title, before.body);
        }
        break;
      }
      case 'update_collection_meta': {
        if (!before) return;
        ensureDefaultCategories(ctx, ownerId);
        patchItem(ctx, ownerId, entityId, {
          title: before.title,
          categories: before.categories,
          personalNote: before.personalNote,
          description: before.description,
        }, null);
        break;
      }
      case 'draft_reply': {
        const cur = getDraft(ctx, entityId);
        saveDraft(ctx, ownerId, entityId, String(before?.text ?? ''), cur.version);
        break;
      }
      case 'create_calendar_event': {
        deleteEvent(ctx, ownerId, entityId, 'all', undefined, null);
        break;
      }
      case 'update_calendar_event': {
        const row = before?.row;
        if (!row) return;
        if (before.splitFromId && before.splitFromId !== entityId) {
          ctx.db.run('DELETE FROM calendar_events WHERE id = ? AND owner_id = ?', [entityId, ownerId]);
        }
        ctx.db.run(
          `UPDATE calendar_events SET category_id = ?, title = ?, location = ?, notes = ?, all_day = ?, start_date = ?, end_date = ?, start_min = ?, end_min = ?,
             freq = ?, weekdays = ?, until = ?, version = version + 1, updated_at = ? WHERE id = ? AND owner_id = ?`,
          [row.category_id, row.title, row.location, row.notes, row.all_day, row.start_date, row.end_date, row.start_min, row.end_min,
            row.freq, row.weekdays, row.until, Date.now(), row.id, ownerId],
        );
        ctx.db.run('DELETE FROM calendar_event_skips WHERE event_id = ?', [row.id]);
        for (const d of (before.skips ?? []) as string[]) {
          ctx.db.run('INSERT OR IGNORE INTO calendar_event_skips (event_id, occurrence_date) VALUES (?, ?)', [row.id, d]);
        }
        ctx.events.record(ownerId, 'calendar.updated', 'calendar_event', row.id, { undo: true });
        break;
      }
      case 'delete_calendar_event': {
        if (before?.undo) restoreEvent(ctx, ownerId, entityId, before.undo as z.infer<typeof UndoSchema>);
        break;
      }
      case 'create_subscription': {
        ctx.db.run('DELETE FROM subscriptions WHERE id = ? AND owner_id = ?', [entityId, ownerId]);
        ctx.events.record(ownerId, 'subscription.deleted', 'subscription', entityId, { undo: true });
        break;
      }
      case 'update_subscription': {
        if (!before) return;
        ctx.db.run(
          `UPDATE subscriptions SET name = ?, amount_cents = ?, cycle = ?, next_renewal_date = ?, category = ?, note = ?, active = ?, version = version + 1, updated_at = ? WHERE id = ? AND owner_id = ?`,
          [before.name, before.amount_cents, before.cycle, before.next_renewal_date, before.category, before.note, before.active, Date.now(), entityId, ownerId],
        );
        ctx.events.record(ownerId, 'subscription.updated', 'subscription', entityId, { undo: true });
        break;
      }
      case 'delete_subscription': {
        const row = before?.row;
        if (!row) return;
        ctx.db.run(
          `INSERT OR REPLACE INTO subscriptions (id, owner_id, name, amount_cents, cycle, next_renewal_date, category, note, active, source, version, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [row.id, ownerId, row.name, row.amount_cents, row.cycle, row.next_renewal_date, row.category, row.note, row.active, row.source, (row.version ?? 1) + 1, row.created_at, Date.now()],
        );
        if (before.reminder) {
          ctx.db.run(
            `INSERT OR REPLACE INTO subscription_reminders (subscription_id, owner_id, offset_days, version, updated_at) VALUES (?, ?, ?, ?, ?)`,
            [row.id, ownerId, before.reminder.offset_days, before.reminder.version ?? 1, Date.now()],
          );
        }
        ctx.events.record(ownerId, 'subscription.created', 'subscription', row.id, { undo: true });
        break;
      }
      case 'update_assignment_personal': {
        if (!before) return;
        updatePersonal(ctx, ownerId, entityId, { handled: Boolean(before.handled), reminderOffsetMinutes: before.reminderOffsetMinutes ?? null }, null);
        break;
      }
      case 'save_collection': {
        if (before?.created) deleteItem(ctx, ownerId, entityId);
        break;
      }
      case 'delete_collection': {
        const row = before?.row as ItemRow | undefined;
        if (!row) return;
        ctx.db.run(
          `INSERT OR REPLACE INTO collection_items (id, owner_id, url, canonical_url, title, title_from_owner, format_from_owner, categories_from_owner, description_from_owner, source_name, platform, format,
             extraction_status, extraction_error, author, site_summary, ai_description, personal_note, description, content, extracted_at, version, saved_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [row.id, ownerId, row.url, row.canonical_url, row.title, row.title_from_owner, row.format_from_owner, row.categories_from_owner, row.description_from_owner,
            row.source_name, row.platform, row.format, row.extraction_status, row.extraction_error, row.author, row.site_summary, row.ai_description, row.personal_note, row.description,
            row.content, row.extracted_at, (row.version ?? 1) + 1, row.saved_at, Date.now()],
        );
        ensureDefaultCategories(ctx, ownerId);
        if (Array.isArray(before.categories)) setCategories(ctx, ownerId, row.id, before.categories);
        ctx.events.record(ownerId, 'collection.created', 'collection', row.id, { undo: true });
        break;
      }
      case 'create_trip': {
        ctx.db.run('DELETE FROM footprint_trips WHERE id = ? AND owner_id = ?', [entityId, ownerId]);
        refreshFootprints(ctx, ownerId);
        ctx.events.record(ownerId, 'footprint.trip.updated', 'trip', entityId, { undo: true });
        break;
      }
      case 'update_trip': {
        if (!before) return;
        ctx.db.run(
          `UPDATE footprint_trips SET title = ?, title_from_owner = ?, hidden = ?, version = version + 1, updated_at = ? WHERE id = ? AND owner_id = ?`,
          [before.title, before.title_from_owner, before.hidden, Date.now(), entityId, ownerId],
        );
        refreshFootprints(ctx, ownerId);
        ctx.events.record(ownerId, 'footprint.trip.updated', 'trip', entityId, { undo: true });
        break;
      }
      case 'resolve_homelab_event': {
        if (!before) return;
        ctx.db.run(`UPDATE hl_events SET status = ?, resolved_at = ?, updated_at = ? WHERE id = ? AND owner_id = ?`, [
          before.status,
          before.resolved_at,
          before.updated_at,
          entityId,
          ownerId,
        ]);
        if (before.transitionId) {
          ctx.db.run('DELETE FROM hl_event_transitions WHERE id = ?', [before.transitionId]);
        }
        break;
      }
      default:
        break;
    }
  });
}

export function describeWriteToolsForPrompt() {
  return [
    '- create_task { title: string, dueAt?: ISO8601(+08:00), notes?: string, reminderOffsetMinutes?: number|null }',
    '- update_task { taskId?: string, titleQuery?: string, title?: string, dueAt?: ISO8601|null, notes?: string, completed?: boolean }',
    '- create_calendar_event { title: string, date: "YYYY-MM-DD", endDate?: "YYYY-MM-DD", allDay?: boolean, start?: "HH:MM", end?: "HH:MM", location?: string, notes?: string, recurrence?: { freq: "none"|"daily"|"weekdays"|"weekly"|"biweekly"|"monthly", weekdays?: number[], until?: "YYYY-MM-DD"|null } }',
    '- update_calendar_event { eventId?: string, titleQuery?: string, scope?: "all"|"this"|"following", occurrence?: "YYYY-MM-DD", title?: string, date?: "YYYY-MM-DD", start?: "HH:MM", end?: "HH:MM", location?: string, notes?: string, allDay?: boolean }',
    '- delete_calendar_event { eventId?: string, titleQuery?: string, scope?: "all"|"this"|"following", occurrence?: "YYYY-MM-DD" }',
    '- triage_inbox_item { inboxItemId?: string, titleQuery?: string, action: "done"|"snooze"|"to_task", snoozeHours?: number, taskTitle?: string }',
    `- create_transaction { type: "expense"|"income", amountYuan: number, title: string, category?: (${EXPENSE_CATEGORIES.join('/')}|${INCOME_CATEGORIES.join('/')}), occurredAt?: ISO8601(+08:00), account?: string, note?: string }`,
    '- create_subscription { name: string, amountYuan: number, cycle: "monthly"|"yearly", nextRenewalDate: "YYYY-MM-DD", category?: string, note?: string, reminderDays?: number|null }（一次需要新增多条时可连续调用多次）',
    '- update_subscription { subscriptionId?: string, nameQuery?: string, name?: string, amountYuan?: number, cycle?: "monthly"|"yearly", nextRenewalDate?: "YYYY-MM-DD", category?: string, note?: string, active?: boolean }（仅手工订阅；Calends 源请用 correct_subscription）',
    '- delete_subscription { subscriptionId?: string, nameQuery?: string }（仅手工订阅）',
    '- correct_subscription {subscriptionId?: string, nameQuery?: string, amountCents?: 整数分|null, nextRenewalDate?: YYYY-MM-DD|null}。null 表示该项恢复跟随最新来源。',
    '- update_subscription_reminder { subscriptionId?: string, nameQuery?: string, offsetDays: number|null }（注：Calends 订阅本身只读，但续费提醒可独立修改）',
    '- update_assignment_personal { assignmentId?: string, titleQuery?: string, handled?: boolean, reminderOffsetMinutes?: number|null }（仅改个人已处理和提醒，不改畅课原截止）',
    '- create_footprint { place: string, date?: "YYYY-MM-DD", detail?: string }',
    '- create_trip { city: string, startDate: "YYYY-MM-DD", endDate?: "YYYY-MM-DD", title?: string }',
    '- update_trip { tripId?: string, titleQuery?: string, title?: string, hidden?: boolean }',
    '- upsert_journal_draft { date?: "YYYY-MM-DD", title?: string, body: string }',
    '- save_collection { url: string, title?: string, format?: "article"|"blog"|"video"|"link", categories?: string[], personalNote?: string, description?: string }',
    '- update_collection_meta { itemId?: string, titleQuery?: string, categories?: string[], personalNote?: string, description?: string }',
    '- delete_collection { itemId?: string, titleQuery?: string }',
    '- draft_reply { conversationId: string, text: string }（仅限演示会话，绝不发送）',
    '- delete_task { taskId?: string, titleQuery?: string }',
    '- update_or_delete_transaction { op: "update"|"delete", transactionId?: string, titleQuery?: string, type?: "expense"|"income", amountYuan?: number, category?: string, title?: string, note?: string }',
    '- batch_triage_inbox { action: "done"|"snooze", ids?: string[] }',
    '- resolve_homelab_event { eventId?: string, note?: string }',
  ];
}
