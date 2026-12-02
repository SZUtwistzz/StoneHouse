import { createHash } from 'node:crypto';
import type { AppContext } from '../../context.js';
import { newId } from '../../platform/ids.js';
import { chatRows, feishuConversationGrant } from '../ai/chat-reader.js';
import { readPersonal } from '../ai/personal-reads.js';
import { canReadAccount, readableAccount, readableCollection, visibleMessage, type SourceRef } from '../ai/source-access.js';
import { indexSources, retentionStatus } from '../ai/source-retention.js';
import { redactSecrets } from '../ai/redact-secrets.js';
import { getDaySettings } from './day-settings.js';
import { crossBatchLinks } from './dream-links.js';
import { taskOriginal } from './dream-task-source.js';

const labels = {
  x: 'X 收藏',
  youtube: 'YouTube 收藏',
  zhihu: '知乎收藏',
  collection: '收藏原文',
  github: 'GitHub 项目',
  portfolio: '作品',
  course: '课程及课表',
  campus: '畅课作业',
  journal: '日记',
  email: '邮件原文',
  qq: 'QQ 原消息',
  wechat: '微信原消息',
  feishu: '飞书原消息',
  message: '会话原消息',
  trip: '行程',
  place: '地点',
  track: '足迹日摘要',
  health: '每日健康',
  hour: '分时健康',
  ledger: '账本记录',
  revision: '本人修订',
  cancel: '本人取消',
  undo: '本人撤销',
  run: '运行记录',
};
export type DreamDomain = keyof typeof labels;
type Locator = { domain: DreamDomain; key: string };
export type MemoryEvidence = Locator & { href: string; digest: string; refs: SourceRef[]; account?: string };
export type DreamRecord = {
  id: string;
  domain: DreamDomain;
  label: string;
  excerpt: string;
  at: number;
  pointer: MemoryEvidence;
  needsBody?: boolean;
  sensitive: boolean;
};
type Projection = {
  text: unknown[];
  href: string;
  at: number;
  refs?: SourceRef[];
  account?: string;
  identity?: string;
  sensitive?: boolean;
  needsBody?: boolean;
};
export const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const dreamLabel = (domain: DreamDomain) => labels[domain];
const day = 86_400_000;

// Only the owner's configured model receives these bounded excerpts. Neither request contains a URL,
// provider ID, account name, coordinate, address, attachment, credential, or raw message envelope.
function excerpt(text: unknown[], limit = 750, includeActionLines = false): string {
  const joined = text.filter((x) => x != null && x !== '').join('\n');
  const clean = redactSecrets(joined)
    .replace(/(?:https?:\/\/|www\.)[^\s<>"「」『』，。；]+/gi, '[链接]')
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, '[地址]')
    .replace(/(?<!\d)(?:\+?86[ -]?)?1[3-9]\d{9}(?!\d)/g, '[号码]')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .trim();
  if (!includeActionLines || clean.length <= limit) return clean.slice(0, limit);
  // Long mail often puts the actual request below a forwarded thread or attachment index.
  // Keep bounded contexts around action-bearing lines in the complete authorized cached body.
  const cues = /截止|提交|改期|请确认|承诺|答复|开会|预约|到期|deadline|due by|please confirm|rescheduled/gi;
  const first: number[] = [];
  let last = -1;
  for (const match of clean.matchAll(cues)) {
    const at = match.index;
    if (last >= 0 && at - last < 140) continue;
    if (first.length < 2) first.push(at);
    last = at;
  }
  const positions = [...new Set([...first, ...(last >= 0 ? [last] : [])])];
  const sections = positions.map((at) => clean.slice(Math.max(0, at - 45), at + 120));
  return [clean.slice(0, 175), ...sections, clean.slice(-65)].join(' … ').slice(0, limit);
}

const personal = {
  x: 'collections',
  youtube: 'collections',
  zhihu: 'collections',
  collection: 'collections',
  journal: 'journal',
  email: 'email',
  qq: 'messages',
  wechat: 'messages',
  feishu: 'messages',
  message: 'messages',
  trip: 'trips',
  place: 'places',
  track: 'tracks',
  health: 'health',
  hour: 'hourly_health',
} as const;
type PersonalDomain = keyof typeof personal;

function projectPersonal(ctx: AppContext, owner: string, domain: PersonalDomain, key: string): Projection | undefined {
  const ev = readPersonal(ctx, owner, { domain: personal[domain] }, key);
  const ref = ev.sourceRefs?.[0];
  const href = ev.citations[0]?.href;
  if (!ref || !href) return;
  const r = ev.data as Record<string, unknown>;
  let text: unknown[];
  let identity: string | undefined;
  let at: number;
  switch (ref.kind) {
    case 'collection': {
      const row = ctx.db.get<{ at: number; platform: string }>(
        'SELECT MAX(saved_at,updated_at) AS at,platform FROM collection_items WHERE owner_id=? AND id=?',
        [owner, key],
      );
      if (!row || collectionDomain(row.platform) !== domain) return;
      const grants = ctx.db.all<{ provider: string; epoch: number }>(
        `SELECT DISTINCT s.provider,COALESCE(g.generation,0) AS epoch
        FROM saved_members s LEFT JOIN housebot_read_generations g ON g.owner_id=s.owner_id AND g.kind='dream-saved' AND g.source_id=s.provider
        WHERE s.owner_id=? AND s.item_id=? ORDER BY s.provider`,
        [owner, key],
      );
      if (grants.length) identity = digest(grants);
      text = [r.title, r.note, r.description, r.summary, r.excerpt];
      at = row.at;
      break;
    }
    case 'journal':
      text = [r.title, r.body];
      at = ctx.db.get<{ at: number }>('SELECT updated_at AS at FROM journal_entries WHERE id=? AND owner_id=?', [
        key,
        owner,
      ])!.at;
      break;
    case 'email': {
      const mail =
        r.bodyState === 'cached'
          ? ctx.db.get<{ body: string }>(
              `SELECT m.body FROM mail_messages m
        JOIN connections c ON c.id=m.connection_id AND c.owner_id=m.owner_id
        WHERE m.owner_id=? AND m.id=? AND m.connection_id=? AND m.body_state='cached' AND ${readableAccount('c')}`,
              [owner, key, ref.accountId],
            )
          : undefined;
      if (r.bodyState === 'cached' && !mail) return;
      text = [r.title, mail?.body || r.preview];
      at = Number(r.receivedAt);
      break;
    }
    case 'message': {
      const provider = ctx.db.get<{ provider: string }>('SELECT provider FROM connections WHERE owner_id=? AND id=?', [
        owner,
        ref.accountId,
      ])?.provider;
      if (chatDomain(provider ?? '') !== domain) return;
      text = [r.text];
      at = Number(r.sentAt);
      break;
    }
    case 'trip':
    case 'place': {
      const table = ref.kind === 'trip' ? 'footprint_trips' : 'footprint_places';
      at = ctx.db.get<{ at: number }>('SELECT updated_at AS at FROM ' + table + ' WHERE owner_id=? AND id=?', [
        owner,
        key,
      ])!.at;
      text = [r.title, r.startDate, r.endDate, r.cityId, r.kind];
      break;
    }
    case 'track':
      text = [r.title, `采样 ${r.samples} 次`, r.activities];
      at = Number(r.lastAt);
      break;
    case 'health':
    case 'hour':
      text = [
        r.day,
        r.hour == null ? '' : `${r.hour} 时`,
        r.steps == null ? '' : `步数 ${r.steps}`,
        r.activeMinutes == null ? '' : `活动 ${r.activeMinutes} 分钟`,
        r.distanceM == null ? '' : `距离 ${r.distanceM} 米`,
        r.floors == null ? '' : `楼层 ${r.floors}`,
      ];
      at = ctx.db.get<{ at: number }>(
        ref.kind === 'hour'
          ? 'SELECT updated_at AS at FROM health_hourly WHERE owner_id=? AND day=? AND source=? AND hour=?'
          : 'SELECT updated_at AS at FROM health_daily WHERE owner_id=? AND day=? AND source=?',
        [owner, String(r.day), String(r.source), ...(ref.kind === 'hour' ? [Number(r.hour)] : [])],
      )!.at;
      break;
    default:
      return;
  }
  return {
    text,
    href,
    at,
    refs: [ref],
    sensitive: true,
    identity,
    needsBody: ref.kind === 'email' && r.bodyState === 'unopened',
  };
}

export function recordDreamFeedback(ctx: AppContext, owner: string, taskId: string, kind: 'revision' | 'cancel', text = '') {
  if (!getDaySettings(ctx, owner).dreamingEnabled) return;
  const assignment = ctx.db.get<{ private_input: number; instruction_source_refs: string }>(
    'SELECT private_input,instruction_source_refs FROM personal_agent_tasks WHERE owner_id=? AND task_id=?',
    [owner, taskId],
  );
  if (!assignment || assignment.private_input) return;
  const original = taskOriginal(ctx, owner, taskId);
  if (original === null) return;
  const refs: SourceRef[] = [...JSON.parse(assignment.instruction_source_refs), ...(original?.sourceRefs ?? [])];
  if (
    refs.some((ref) => ref.kind === 'memory' || ref.kind === 'dream_source') ||
    retentionStatus(ctx, owner, refs) !== 'readable'
  )
    return;
  const id = newId('feedback');
  ctx.db.run('INSERT INTO personal_agent_dream_feedback VALUES(?,?,?,?,?,?,?)', [
    id,
    owner,
    taskId,
    kind,
    excerpt([text], 600),
    JSON.stringify(refs),
    ctx.clock.now(),
  ]);
  indexSources(ctx, owner, 'dream_feedback', id, refs);
}

function projectLocal(ctx: AppContext, owner: string, { domain, key }: Locator): Projection | undefined {
  const params = [owner, key];
  switch (domain) {
    case 'course': {
      const c = ctx.db.get<{ name: string; updated_at: number; created_at: number; account: string | null }>(
        `SELECT c.name,c.updated_at,c.created_at,(SELECT l.connection_id FROM course_links l JOIN connections a
          ON a.id=l.connection_id AND a.owner_id=l.owner_id WHERE l.owner_id=c.owner_id AND l.course_id=c.id AND ${readableAccount('a')} ORDER BY a.id LIMIT 1) AS account
         FROM courses c JOIN terms t ON t.id=c.term_id WHERE c.owner_id=? AND c.id=? AND t.is_current=1
         AND (c.origin<>'lms' OR account IS NOT NULL)`,
        params,
      );
      if (!c) return;
      const meetings = ctx.db.all<{
        weekday: number;
        start_min: number;
        end_min: number;
        week_from: number;
        week_to: number;
        parity: string;
      }>(
        `SELECT weekday,start_min,end_min,week_from,week_to,parity FROM course_meetings WHERE owner_id=? AND course_id=? ORDER BY weekday,start_min,id`,
        params,
      );
      return {
        text: [
          c.name,
          ...meetings.map(
            (m) => `星期${m.weekday} ${m.start_min}–${m.end_min} 分钟，第 ${m.week_from}–${m.week_to} 周 ${m.parity}`,
          ),
        ],
        at: c.updated_at,
        href: '/courses/' + key,
        sensitive: true,
        account: c.account ?? undefined,
        identity: String(c.created_at),
      };
    }
    case 'campus': {
      const a = ctx.db.get<{
        title: string;
        course_name: string;
        description: string;
        deadline_at: number | null;
        platform_status: string;
        updated_at: number;
        connection_id: string;
        source_hash: string;
      }>(
        `SELECT a.title,a.course_name,a.description,a.deadline_at,a.platform_status,a.updated_at,a.connection_id,a.source_hash
         FROM assignments a JOIN connections c ON c.id=a.connection_id AND c.owner_id=a.owner_id
         LEFT JOIN szu_profile p ON p.owner_id=a.owner_id WHERE a.owner_id=? AND a.id=? AND a.source_listed=1 AND ${readableAccount('c')}
         AND (c.provider<>'changke' OR p.connection_id IS NULL OR p.connection_id=a.connection_id)`,
        params,
      );
      if (!a) return;
      const due =
        a.deadline_at == null ? '' : new Date(a.deadline_at + 8 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ');
      return {
        text: [a.course_name, a.title, a.description, due && '北京时间截止 ' + due, a.platform_status],
        at: a.updated_at,
        href: '/assignments/' + key,
        sensitive: true,
        account: a.connection_id,
        identity: a.source_hash,
      };
    }
    case 'portfolio': {
      const p = ctx.db.get<{
        name: string;
        summary: string;
        problem: string;
        contribution: string;
        outcome: string;
        updated_at: number;
        created_at: number;
      }>(
        `SELECT name,summary,problem,contribution,outcome,updated_at,created_at FROM portfolio_items
        WHERE owner_id=? AND id=? AND hidden=0 AND needs_review IS NULL AND repo_id IS NULL`,
        params,
      );
      if (!p) return;
      return {
        text: [p.name, p.summary, p.problem, p.contribution, p.outcome],
        at: p.updated_at,
        href: '/portfolio/' + key,
        identity: String(p.created_at),
      };
    }
    case 'github': {
      const g = ctx.db.get<{
        name: string;
        description: string;
        language: string | null;
        pushed_at: number | null;
        synced_at: number;
        connection_id: string;
        picked: string | null;
        summary: string | null;
        html_url: string;
        external_id: string;
      }>(
        `SELECT r.name,r.description,r.language,r.pushed_at,r.synced_at,r.connection_id,r.html_url,r.external_id,p.id AS picked,p.summary
        FROM github_repos r JOIN connections c ON c.id=r.connection_id AND c.owner_id=r.owner_id
        LEFT JOIN portfolio_items p ON p.owner_id=r.owner_id AND p.repo_id=r.id
        WHERE r.owner_id=? AND r.id=? AND r.is_public=1 AND r.removed_at IS NULL AND ${readableAccount('c')}
        AND (p.id IS NULL OR (p.hidden=0 AND p.needs_review IS NULL))`,
        params,
      );
      if (!g) return;
      // A public repo already opened by the owner is a valid clickable receipt. No URL is requested.
      const githubUrl = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/?$/.test(g.html_url) ? g.html_url : '/portfolio/new';
      return {
        text: [g.name, g.description, g.language, g.summary],
        at: g.pushed_at ?? g.synced_at,
        href: g.picked ? '/portfolio/' + g.picked : githubUrl,
        account: g.connection_id,
        identity: g.external_id,
      };
    }
    case 'ledger': {
      const t = ctx.db.get<{
        title: string;
        type: string;
        category: string;
        amount_cents: number;
        occurred_at: number;
        updated_at: number;
        created_at: number;
        source: string;
      }>(
        'SELECT title,type,category,amount_cents,occurred_at,updated_at,created_at,source FROM transactions WHERE owner_id=? AND id=?',
        params,
      );
      if (!t) return;
      return {
        text: [t.title, t.category, t.type === 'expense' ? '支出' : '收入', `${t.amount_cents} 分`, t.source],
        at: t.updated_at,
        href: '/ledger/' + key,
        identity: String(t.created_at),
        sensitive: true,
      };
    }
    case 'run': {
      const r = ctx.db.get<{
        mode: string;
        decision_kind: string | null;
        status: string;
        error_code: string | null;
        rounds: number;
        task_id: string | null;
        created_at: number;
      }>(
        `SELECT mode,decision_kind,status,error_code,rounds,task_id,created_at FROM personal_agent_runs
          WHERE owner_id=? AND id=? AND mode IN ('execute','review') AND status<>'running'`,
        params,
      );
      if (!r) return;
      return {
        text: [r.mode, r.status, r.decision_kind, r.error_code, `模型轮次 ${r.rounds}`],
        at: r.created_at,
        href: r.task_id ? '/tasks/' + r.task_id + '/edit' : '/settings#ai',
      };
    }
    case 'revision':
    case 'cancel':
    case 'undo': {
      if (key.startsWith('proposal/') || key.startsWith('audit/')) {
        const undo = domain === 'undo';
        const p = ctx.db.get<{ tool_name: string; summary: string; at: number; refs: string | null }>(
          undo
            ? `SELECT a.tool_name,a.summary,a.undone_at AS at,p.payload_json->'$._sourceRefs' AS refs FROM ai_action_audit a LEFT JOIN ai_proposals p ON p.id=a.proposal_id AND p.owner_id=a.owner_id
             WHERE a.owner_id=? AND a.id=? AND a.undone_at IS NOT NULL`
            : `SELECT tool_name,summary,housebot_owner_cancelled_at AS at,payload_json->'$._sourceRefs' AS refs FROM ai_proposals WHERE owner_id=? AND id=? AND status='cancelled' AND housebot_owner_cancelled_at IS NOT NULL`,
          [owner, key.slice(key.indexOf('/') + 1)],
        );
        if (!p) return;
        const refs: SourceRef[] = JSON.parse(p.refs ?? '[]');
        if (
          refs.some((ref) => ref.kind === 'memory' || ref.kind === 'dream_source') ||
          retentionStatus(ctx, owner, refs) !== 'readable'
        )
          return;
        return {
          text: [undo ? '本人已确认撤销工作台操作' : '本人取消操作预览', p.tool_name, p.summary],
          at: p.at,
          href: '/settings#ai',
          refs,
          sensitive: true,
        };
      }
      const f = ctx.db.get<{ task_id: string; kind: string; detail: string; source_refs: string; created_at: number }>(
        'SELECT task_id,kind,detail,source_refs,created_at FROM personal_agent_dream_feedback WHERE owner_id=? AND id=?',
        params,
      );
      if (!f || f.kind !== domain) return;
      const refs: SourceRef[] = JSON.parse(f.source_refs);
      if (
        refs.some((ref) => ref.kind === 'memory' || ref.kind === 'dream_source') ||
        retentionStatus(ctx, owner, refs) !== 'readable'
      )
        return;
      return {
        text: [domain === 'revision' ? '本人要求修订委托成果' : '本人取消了委托草稿', f.detail],
        at: f.created_at,
        href: '/tasks/' + f.task_id + '/edit',
        refs,
        sensitive: true,
      };
    }
  }
}

function collectionDomain(platform: string): DreamDomain {
  return platform === 'x' || platform === 'youtube' || platform === 'zhihu' ? platform : 'collection';
}
function chatDomain(provider: string): DreamDomain {
  return provider === 'qq' || provider === 'wechat' || provider === 'feishu' ? provider : 'message';
}
export function resolveDreamRecord(ctx: AppContext, owner: string, locator: Locator): DreamRecord | undefined {
  const { domain, key } = locator;
  let p: Projection | undefined;
  if (Object.hasOwn(personal, domain)) {
    try {
      p = projectPersonal(ctx, owner, domain as PersonalDomain, key);
    } catch {
      return;
    } // A deleted, currently unavailable or out-of-grant original cannot support a memory.
  } else p = projectLocal(ctx, owner, locator);
  if (!p) return;
  const text = excerpt(p.text, 750, domain === 'email');
  if (!text) return;
  const grant =
    p.account &&
    ctx.db.get<{ generation: number }>(
      `SELECT generation FROM housebot_read_generations
    WHERE owner_id=? AND kind='account' AND source_id=?`,
      [owner, p.account],
    )?.generation;
  const refs = p.refs ?? [];
  const pointer: MemoryEvidence = {
    domain,
    key,
    href: p.href,
    refs,
    ...(p.account ? { account: p.account } : {}),
    digest: digest([text, p.href, p.identity, p.account, grant, refs]),
  };
  return {
    id: '',
    domain,
    label: labels[domain],
    excerpt: text,
    at: p.at,
    pointer,
    needsBody: !!p.needsBody,
    sensitive: !!p.sensitive || refs.length > 0,
  };
}

interface SourceQuery {
  domain: DreamDomain;
  sql: string;
  args: (string | number)[];
  chat?: boolean;
  background?: boolean;
}
type TimedKey = { id: string; stamp: number };
function* recentSource(
  ctx: AppContext,
  owner: string,
  now: number,
  q: SourceQuery,
  unavailable: (domain: DreamDomain) => void,
): Generator<DreamRecord> {
  const read = (suffix: string, params: (number | string)[]) => {
    const sql = 'SELECT id,stamp FROM (' + q.sql + ') WHERE ' + suffix + ' ORDER BY stamp DESC,id LIMIT 40';
    const args = [...q.args, ...params];
    if (!q.chat) return ctx.db.all<TimedKey>(sql, args);
    const page = chatRows<TimedKey>(ctx, sql, args);
    if (!page) unavailable(q.domain);
    return page ?? [];
  };
  let cursor: TimedKey = { id: '', stamp: now + 1 };
  for (;;) {
    const rows = read('stamp>=? AND stamp<=? AND (stamp<? OR (stamp=? AND id>?))', [
      now - day,
      now,
      cursor.stamp,
      cursor.stamp,
      cursor.id,
    ]);
    for (const row of rows) {
      const record = resolveDreamRecord(ctx, owner, { domain: q.domain, key: row.id });
      if (record && record.at >= now - day && record.at <= now) yield record;
    }
    if (rows.length < 40) break;
    cursor = rows[rows.length - 1]!;
  }
  // A quiet domain still supplies relevant historical context. Older runs and owner signals
  // never enter this window. The timestamp cursor above exhausts every current-day record.
  if (q.background !== false) {
    let count = 0;
    for (const row of read('stamp<?', [now - day])) {
      const record = resolveDreamRecord(ctx, owner, { domain: q.domain, key: row.id });
      if (record && record.at < now - day) {
        yield record;
        if (++count >= 2) break;
      }
    }
  }
}

function sourceQueries(ctx: AppContext, owner: string, unavailable: (domain: DreamDomain) => void): SourceQuery[] {
  const sources: SourceQuery[] = [];
  const add = (domain: DreamDomain, sql: string, args: (number | string)[] = [owner], background = true) => {
    sources.push({ domain, sql, args, background });
  };
  for (const domain of ['x', 'youtube', 'zhihu', 'collection'] as const)
    add(
      domain,
      `SELECT i.id,MAX(i.saved_at,i.updated_at) AS stamp FROM collection_items i WHERE i.owner_id=? AND ${readableCollection} AND ` +
        (domain === 'collection' ? "i.platform NOT IN ('x','youtube','zhihu')" : 'i.platform=?'),
      domain === 'collection' ? [owner] : [owner, domain],
    );
  const accounts = ctx.db.all<{
    id: string;
    provider: string;
    category: string;
    scoped: number;
    directRead: number;
    groupRead: number;
    is_demo: number;
  }>(
    `SELECT id,provider,category,is_demo,(adapter='feishu-user' AND is_demo=0) AS scoped,
       config->>'directRead' AS directRead,config->>'groupRead' AS groupRead FROM connections
      WHERE owner_id=? AND category IN ('email','chat') AND ${canReadAccount} ORDER BY category,provider,id`,
    [owner],
  );
  for (const a of accounts) {
    if (a.category === 'email') {
      add(
        'email',
        "SELECT id,received_at AS stamp FROM mail_messages WHERE owner_id=? AND connection_id=? AND body_state<>'removed'",
        [owner, a.id],
      );
    } else if (a.is_demo || ctx.readonlyChatPath || ctx.db.chatStorageReady) {
      const grant = a.scoped ? ' AND ' + feishuConversationGrant('m.conversation_id', '?', '?') : '';
      sources.push({
        domain: chatDomain(a.provider),
        chat: true,
        sql:
          `SELECT m.id,m.sent_at AS stamp FROM messages m
        WHERE m.owner_id=? AND m.connection_id=? AND ` +
          visibleMessage +
          grant,
        args: [owner, a.id, ...(a.scoped ? [a.directRead ?? 0, a.groupRead ?? 0] : [])],
      });
    } else unavailable(chatDomain(a.provider));
  }
  add('journal', 'SELECT id,updated_at AS stamp FROM journal_entries WHERE owner_id=?');
  add(
    'github',
    `SELECT r.id,COALESCE(r.pushed_at,r.synced_at) AS stamp FROM github_repos r JOIN connections c ON c.owner_id=r.owner_id AND c.id=r.connection_id
    WHERE r.owner_id=? AND r.removed_at IS NULL AND r.is_public=1 AND ${readableAccount('c')}`,
  );
  add(
    'portfolio',
    'SELECT id,updated_at AS stamp FROM portfolio_items WHERE owner_id=? AND hidden=0 AND needs_review IS NULL AND repo_id IS NULL',
  );
  add(
    'course',
    `SELECT c.id,c.updated_at AS stamp FROM courses c JOIN terms t ON t.id=c.term_id WHERE c.owner_id=? AND t.is_current=1`,
  );
  add(
    'campus',
    `SELECT a.id,a.updated_at AS stamp FROM assignments a JOIN connections c ON c.id=a.connection_id AND c.owner_id=a.owner_id
    WHERE a.owner_id=? AND a.source_listed=1 AND ${readableAccount('c')}`,
  );
  add('trip', 'SELECT id,updated_at AS stamp FROM footprint_trips WHERE owner_id=? AND hidden=0');
  add('place', 'SELECT id,updated_at AS stamp FROM footprint_places WHERE owner_id=?');
  add(
    'track',
    `SELECT date(ts/1000,'unixepoch','+8 hours') AS id,MAX(ts) AS stamp FROM footprint_points WHERE owner_id=? GROUP BY id`,
  );
  add('health', `SELECT day||'/'||source AS id,updated_at AS stamp FROM health_daily WHERE owner_id=?`);
  add('hour', `SELECT day||'/'||source||'/'||hour AS id,updated_at AS stamp FROM health_hourly WHERE owner_id=?`);
  add('ledger', 'SELECT id,updated_at AS stamp FROM transactions WHERE owner_id=?');
  for (const domain of ['revision', 'cancel'] as const)
    add(
      domain,
      'SELECT id,created_at AS stamp FROM personal_agent_dream_feedback WHERE owner_id=? AND kind=?',
      [owner, domain],
      false,
    );
  add(
    'cancel',
    `SELECT 'proposal/'||id AS id,housebot_owner_cancelled_at AS stamp FROM ai_proposals WHERE owner_id=? AND status='cancelled' AND housebot_owner_cancelled_at IS NOT NULL`,
    [owner],
    false,
  );
  add(
    'undo',
    `SELECT 'audit/'||id AS id,undone_at AS stamp FROM ai_action_audit WHERE owner_id=? AND undone_at IS NOT NULL`,
    [owner],
    false,
  );
  add(
    'run',
    `SELECT id,created_at AS stamp FROM personal_agent_runs WHERE owner_id=? AND mode IN ('execute','review') AND status<>'running'`,
    [owner],
    false,
  );
  return sources;
}

export function* dreamEvidenceBatches(
  ctx: AppContext,
  owner: string,
  now: number,
  unavailable: (domain: DreamDomain) => void,
) {
  const sources = sourceQueries(ctx, owner, unavailable).map((q) => recentSource(ctx, owner, now, q, unavailable));
  const anchors = new Map<DreamDomain, DreamRecord>();
  const pending: DreamRecord[] = [];
  let serial = 0;
  const linkEarlier = crossBatchLinks();
  // Interleave streams, keeping the latest readable record of each domain available as context
  // on later pages. Busy sources cannot push an entire quiet course, journal, or channel out.
  while (sources.length) {
    for (let index = 0; index < sources.length; ) {
      const next = sources[index]!.next();
      if (next.done) {
        sources.splice(index, 1);
        continue;
      }
      const record = next.value;
      record.id = 'r' + ++serial;
      pending.push(record);
      if (!anchors.has(record.domain)) anchors.set(record.domain, record);
      index++;
    }
    if (pending.length >= 32 || (!sources.length && pending.length)) {
      const fresh = pending.splice(0);
      const unique = new Map([...anchors.values(), ...fresh].map((r) => [r.id, r]));
      for (const before of linkEarlier(fresh, new Set(unique.keys()))) {
        const original = resolveDreamRecord(ctx, owner, before);
        if (original?.pointer.digest === before.digest) unique.set(before.id, { ...original, id: before.id });
      }
      yield { records: [...unique.values()], observed: fresh };
    }
  }
}

const inboundDomains = new Set<DreamDomain>(['email', 'qq', 'wechat', 'feishu', 'message']);
export const hasIncomingEvidence = (record: DreamRecord) =>
  inboundDomains.has(record.domain) ||
  record.pointer.refs.some((ref) => ref.kind === 'email' || ref.kind === 'message' || ref.kind === 'conversation');

export function ownerEndorses(kind: 'playbook' | 'knowledge_link' | 'lesson', records: DreamRecord[]) {
  if (records.some(hasIncomingEvidence)) return false;
  if (kind === 'knowledge_link')
    return records.some((r) =>
      ['x', 'youtube', 'zhihu', 'collection', 'journal', 'portfolio', 'github', 'course'].includes(r.domain),
    );
  return records.some((r) => ['journal', 'revision', 'cancel', 'undo'].includes(r.domain));
}
