import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { GithubRateLimitedError, GithubUserNotFoundError } from '../../connectors/github/public.js';
import { AuthSourceError, TransientSourceError, type CodeProfile } from '../../connectors/types.js';
import { AppError, Errors } from '../../platform/errors.js';
import { errorResponses, ifMatchVersion, setEtag } from '../../platform/http.js';
import { newId } from '../../platform/ids.js';
import { toBjIso, toBjIsoOrNull } from '../../platform/time.js';
import { IdParams, IsoTime, agoLabel, parseJson } from '../shared.js';
import { connectionHandle, findConnectionByProvider, getConnectionRow, toConnectionView, updateConnectionState, ConnectionViewSchema, type ConnectionRow } from '../connections/repo.js';
import { enqueueSync, registerSyncer } from '../connections/routes.js';
import { getSetting, setSetting } from '../settings/routes.js';
import { registerSearchResolver } from '../search/routes.js';

interface ItemRow {
  id: string;
  owner_id: string;
  name: string;
  link: string;
  repo_id: string | null;
  role: string;
  summary: string;
  problem: string;
  contribution: string;
  outcome: string;
  group_kind: 'research' | 'course' | 'personal' | 'other';
  media: string;
  sort_order: number;
  pinned: number;
  hidden: number;
  needs_review: string | null;
  version: number;
  created_at: number;
  updated_at: number;
}

interface RepoRow {
  id: string;
  owner_id: string;
  connection_id: string;
  external_id: string;
  full_name: string;
  name: string;
  description: string;
  html_url: string;
  language: string | null;
  stars: number;
  pushed_at: number | null;
  is_public: number;
  is_fork: number;
  archived: number;
  removed_at: number | null;
  synced_at: number;
}

const GROUP_LABEL = { research: '研究', course: '课程', personal: '个人项目', other: '其他' } as const;
const REVIEW_MESSAGE: Record<string, string> = {
  REPO_PRIVATE: '关联仓库已转为私有，已停止展示仓库信息，请复核这件作品',
  REPO_REMOVED: '关联仓库已不可公开访问，已停止展示仓库信息，请复核这件作品',
  REPO_UNAVAILABLE: '关联仓库已不可公开访问，已停止展示仓库信息，请复核这件作品',
};

const MediaSchema = z.object({ kind: z.enum(['image', 'video', 'demo', 'link']), url: z.string().url().max(2000), caption: z.string().max(200).default('') });

const RepoSchema = z.object({
  id: z.string(),
  fullName: z.string(),
  name: z.string(),
  description: z.string(),
  htmlUrl: z.string().nullable().describe('null once the repo is private/removed'),
  language: z.string().nullable(),
  stars: z.number().int(),
  pushedAt: IsoTime.nullable(),
  isFork: z.boolean(),
  archived: z.boolean(),
  available: z.boolean(),
});

const ItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  link: z.string().nullable().describe('Hidden while needsReview is set for a repo-backed item'),
  role: z.string(),
  summary: z.string().describe('一句话说明'),
  problem: z.string().describe('解决了什么问题'),
  contribution: z.string().describe('我具体做了什么'),
  outcome: z.string().describe('有什么结果'),
  group: z.enum(['research', 'course', 'personal', 'other']),
  groupLabel: z.string(),
  media: z.array(MediaSchema),
  pinned: z.boolean(),
  hidden: z.boolean(),
  needsReview: z.object({ reason: z.string(), message: z.string() }).nullable(),
  repo: RepoSchema.nullable(),
  sortOrder: z.number().int(),
  version: z.number().int(),
  createdAt: IsoTime,
  href: z.string(),
});

function repoView(r: RepoRow): z.infer<typeof RepoSchema> {
  const available = r.is_public === 1 && r.removed_at == null;
  return {
    id: r.id,
    fullName: r.full_name,
    name: r.name,
    description: available ? r.description : '',
    htmlUrl: available ? r.html_url : null,
    language: available ? r.language : null,
    stars: available ? r.stars : 0,
    pushedAt: available ? toBjIsoOrNull(r.pushed_at) : null,
    isFork: r.is_fork === 1,
    archived: r.archived === 1,
    available,
  };
}

function itemView(ctx: AppContext, i: ItemRow): z.infer<typeof ItemSchema> {
  const repo = i.repo_id ? ctx.db.get<RepoRow>('SELECT * FROM github_repos WHERE id = ?', [i.repo_id]) : undefined;
  return {
    id: i.id,
    name: i.name,
    link: i.needs_review && i.repo_id ? null : i.link || null,
    role: i.role,
    summary: i.summary,
    problem: i.problem,
    contribution: i.contribution,
    outcome: i.outcome,
    group: i.group_kind,
    groupLabel: GROUP_LABEL[i.group_kind],
    media: parseJson(i.media, []),
    pinned: i.pinned === 1,
    hidden: i.hidden === 1,
    needsReview: i.needs_review ? { reason: i.needs_review, message: REVIEW_MESSAGE[i.needs_review] ?? '请复核这件作品' } : null,
    repo: repo ? repoView(repo) : null,
    sortOrder: i.sort_order,
    version: i.version,
    createdAt: toBjIso(i.created_at),
    href: `/portfolio/${i.id}`,
  };
}

function getItem(ctx: AppContext, ownerId: string, id: string): ItemRow {
  const row = ctx.db.get<ItemRow>('SELECT * FROM portfolio_items WHERE id = ? AND owner_id = ?', [id, ownerId]);
  if (!row) throw Errors.notFound('作品');
  return row;
}

function ordered(ctx: AppContext, ownerId: string): ItemRow[] {
  return ctx.db.all<ItemRow>('SELECT * FROM portfolio_items WHERE owner_id = ? ORDER BY pinned DESC, sort_order, created_at', [ownerId]);
}

function insertItem(ctx: AppContext, ownerId: string, f: { name: string; link: string; repoId?: string | null; summary?: string }): ItemRow {
  const max = ctx.db.get<{ m: number | null }>('SELECT MAX(sort_order) AS m FROM portfolio_items WHERE owner_id = ?', [ownerId])!.m ?? -1;
  const id = newId('pf');
  const now = Date.now();
  ctx.db.run(
    `INSERT INTO portfolio_items (id, owner_id, name, link, repo_id, summary, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, ownerId, f.name, f.link, f.repoId ?? null, f.summary ?? '', max + 1, now, now],
  );
  ctx.search.upsert(ownerId, 'portfolio', id, f.name, f.summary ?? '');
  ctx.events.record(ownerId, 'portfolio.created', 'portfolio', id);
  return getItem(ctx, ownerId, id);
}

registerSearchResolver('portfolio', (ctx, ownerId, id) => {
  const v = itemView(ctx, getItem(ctx, ownerId, id));
  return { type: 'portfolio', id, title: v.name, subtitle: `作品 · ${v.groupLabel}`, meta: v.summary || null, href: v.href };
});

const ACTIVE_GITHUB_SETTING = 'github.activeConnectionId';

function githubProfileKey(connectionId: string): string {
  return `github.profile:${connectionId}`;
}

function hasPickedPortfolioItems(ctx: AppContext, ownerId: string, connectionId: string): boolean {
  return !!ctx.db.get<{ ok: number }>(
    `SELECT 1 AS ok FROM portfolio_items p JOIN github_repos r ON r.id = p.repo_id
     WHERE p.owner_id = ? AND r.connection_id = ? LIMIT 1`,
    [ownerId, connectionId],
  );
}

function findActiveGithubConnection(ctx: AppContext, ownerId: string): ConnectionRow | undefined {
  const preferred = ctx.adapters.preferred.get('github') ?? 'mock-github';
  const realMode = preferred === 'github-public';
  const activeId = getSetting<string | null>(ctx, ownerId, ACTIVE_GITHUB_SETTING, null);
  if (activeId) {
    const row = ctx.db.get<ConnectionRow>(
      `SELECT * FROM connections WHERE id = ? AND owner_id = ? AND provider = 'github'`,
      [activeId, ownerId],
    );
    if (row && (!realMode || row.is_demo === 0)) return row;
  }
  if (realMode) {
    return ctx.db.get<ConnectionRow>(
      `SELECT * FROM connections WHERE owner_id = ? AND provider = 'github' AND is_demo = 0
       ORDER BY CASE WHEN status = 'disconnected' THEN 1 ELSE 0 END, updated_at DESC, created_at DESC LIMIT 1`,
      [ownerId],
    );
  }
  return findConnectionByProvider(ctx, ownerId, 'github');
}

function githubProfileFor(ctx: AppContext, ownerId: string, conn: ConnectionRow | undefined): CodeProfile | null {
  if (!conn || conn.status !== 'ok') return null;
  const scoped = getSetting<CodeProfile | null>(ctx, ownerId, githubProfileKey(conn.id), null);
  if (scoped) return scoped;
  const legacy = getSetting<CodeProfile | null>(ctx, ownerId, 'github.profile', null);
  if (legacy && legacy.login.toLowerCase() === conn.external_account_id.toLowerCase()) return legacy;
  return null;
}

const GITHUB_INTERVAL_MS = 6 * 60 * 60_000;

interface GithubRetry { failures: number; nextAttemptAt: number }

function githubRetry(conn: ConnectionRow) {
  return parseJson<{ githubRetry?: GithubRetry } | null>(conn.config, null)?.githubRetry;
}

function githubDue(conn: ConnectionRow, now: number): boolean {
  if (conn.adapter !== 'github-public' || conn.is_demo || conn.status === 'disconnected' || conn.status === 'needs_reauth'
    || conn.last_error_code === 'GITHUB_USER_NOT_FOUND' || (conn.status === 'ok' && !conn.can_read)) return false;
  const retry = githubRetry(conn);
  return now >= (retry?.nextAttemptAt ?? (conn.last_success_at == null ? 0 : conn.last_success_at + GITHUB_INTERVAL_MS));
}

export function maintainGithub(ctx: AppContext): void {
  if (ctx.adapters.preferred.get('github') !== 'github-public') return;
  const selected = ctx.db.all<ConnectionRow>(
    `SELECT c.* FROM owner_settings s JOIN connections c
       ON c.owner_id = s.owner_id AND s.value = json_quote(c.id)
     WHERE s.key = ? AND c.provider = 'github'`, [ACTIVE_GITHUB_SETTING],
  );
  for (const conn of selected) {
    if (githubDue(conn, ctx.clock.now())) enqueueSync(ctx, conn, 'scheduled');
  }
}

/** Pulls profile + public repos. Owner-written text and order are never touched. */
export async function syncGithub(ctx: AppContext, ownerId: string, connectionId: string, trigger = 'manual'): Promise<void> {
  let conn = getConnectionRow(ctx, ownerId, connectionId);
  const preferred = ctx.adapters.preferred.get('github') ?? 'mock-github';
  if (trigger === 'scheduled' && (preferred !== 'github-public' || !githubDue(conn, ctx.clock.now())
      || getSetting(ctx, ownerId, ACTIVE_GITHUB_SETTING, null) !== conn.id)) return;
  if (preferred === 'github-public' && (conn.adapter === 'mock-github' || conn.adapter === 'none') && conn.is_demo === 0) {
    ctx.db.tx(() => {
      ctx.db.run(
        `UPDATE connections SET adapter = 'github-public', config = '{}', version = version + 1, updated_at = ? WHERE id = ?`,
        [Date.now(), conn.id],
      );
    });
    conn = getConnectionRow(ctx, ownerId, connectionId);
  }
  const adapter = ctx.adapters.code(conn.adapter);
  const handle = connectionHandle(ctx, conn);
  let profile: CodeProfile;
  let repos;
  try {
    profile = await adapter.getProfile(handle);
    repos = await adapter.listPublicRepos(handle);
  } catch (err) {
    ctx.db.tx(() => {
      const latest = ctx.db.get<ConnectionRow>('SELECT * FROM connections WHERE id = ? AND owner_id = ?', [conn.id, ownerId]);
      if (!latest || latest.status === 'disconnected' || latest.external_account_id !== conn.external_account_id) return;
      if (err instanceof GithubUserNotFoundError) {
        updateConnectionState(
          ctx,
          latest,
          { status: 'error', can_read: 0, last_error_code: err.code, read_scope: '未找到该 GitHub 用户名' },
          'sync_failed',
        );
        return;
      }
      if (err instanceof AuthSourceError) {
        updateConnectionState(ctx, latest, { status: 'needs_reauth', last_error_code: err.code }, 'sync_failed');
        return;
      }
      const code = err instanceof TransientSourceError ? err.code : 'SOURCE_UNAVAILABLE';
      const status = latest.status === 'ok' ? 'ok' : 'error';
      if (latest.adapter === 'github-public' && !latest.is_demo) {
        const failures = Math.min(8, (githubRetry(latest)?.failures ?? 0) + 1);
        const backoff = Math.min(GITHUB_INTERVAL_MS, 5 * 60_000 * 2 ** (failures - 1));
        const limit = err instanceof GithubRateLimitedError ? Math.max(60 * 60_000, err.retryAfterMs) : 0;
        ctx.db.run("UPDATE connections SET config = json_set(config, '$.githubRetry', json(?)) WHERE id = ?",
          [JSON.stringify({ failures, nextAttemptAt: ctx.clock.now() + Math.max(backoff, limit) }), latest.id]);
      }
      updateConnectionState(ctx, latest, { status, last_error_code: code }, 'sync_failed');
    });
    return;
  }
  ctx.db.tx(() => {
    const latest = ctx.db.get<ConnectionRow>('SELECT * FROM connections WHERE id = ? AND owner_id = ?', [conn.id, ownerId]);
    if (!latest || latest.status === 'disconnected' || latest.external_account_id !== conn.external_account_id) return;
    const now = ctx.clock.now();
    setSetting(ctx, ownerId, githubProfileKey(conn.id), profile);
    const activeId = getSetting<string | null>(ctx, ownerId, ACTIVE_GITHUB_SETTING, null);
    if (!activeId || activeId === conn.id) setSetting(ctx, ownerId, 'github.profile', profile);
    const seen = new Set<string>();
    for (const r of repos) {
      seen.add(r.externalId);
      ctx.db.run(
        `INSERT INTO github_repos (id, owner_id, connection_id, external_id, full_name, name, description, html_url, language, stars, pushed_at, is_public, is_fork, archived, removed_at, synced_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, NULL, ?)
         ON CONFLICT(connection_id, external_id) DO UPDATE SET full_name = excluded.full_name, name = excluded.name, description = excluded.description,
           html_url = excluded.html_url, language = excluded.language, stars = excluded.stars, pushed_at = excluded.pushed_at, is_public = 1,
           is_fork = excluded.is_fork, archived = excluded.archived, removed_at = NULL, synced_at = excluded.synced_at`,
        [newId('repo'), ownerId, conn.id, r.externalId, r.fullName, r.name, r.description, r.htmlUrl, r.language, r.stars, r.pushedAt, r.isFork, r.archived, now],
      );
    }
    for (const gone of ctx.db.all<RepoRow>('SELECT * FROM github_repos WHERE connection_id = ? AND removed_at IS NULL', [conn.id])) {
      if (!seen.has(gone.external_id)) ctx.db.run('UPDATE github_repos SET removed_at = ?, is_public = 0 WHERE id = ?', [now, gone.id]);
    }
    // Flag (or clear) items linked to THIS connection whose repo is no longer publicly visible.
    for (const it of ctx.db.all<{ id: string; is_public: number; removed_at: number | null; needs_review: string | null }>(
      `SELECT p.id, r.is_public, r.removed_at, p.needs_review
       FROM portfolio_items p JOIN github_repos r ON r.id = p.repo_id
       WHERE p.owner_id = ? AND r.connection_id = ?`,
      [ownerId, conn.id],
    )) {
      const reason = it.is_public === 1 && it.removed_at == null ? null : 'REPO_REMOVED';
      if (reason !== it.needs_review) {
        ctx.db.run('UPDATE portfolio_items SET needs_review = ?, version = version + 1, updated_at = ? WHERE id = ?', [reason, Date.now(), it.id]);
        ctx.events.record(ownerId, 'portfolio.updated', 'portfolio', it.id, { needsReview: reason });
      }
    }
    ctx.db.run('UPDATE connections SET account_label = ? WHERE id = ?', [profile.login, conn.id]);
    if (githubRetry(latest)) {
      ctx.db.run("UPDATE connections SET config = json_remove(config, '$.githubRetry') WHERE id = ?", [conn.id]);
    }
    updateConnectionState(
      ctx,
      getConnectionRow(ctx, ownerId, conn.id),
      { status: 'ok', can_read: 1, last_success_at: now, last_verified_at: now, last_error_code: null, read_scope: `读取公开仓库（${repos.length} 个）` },
      'sync_finished',
    );
  });
}

export function registerPortfolioRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  registerSyncer('code', syncGithub);

  r.get('/v1/portfolio', {
    schema: {
      tags: ['portfolio'],
      summary: '作品集（24）。首次为空：只显示标题与「添加作品集」。view=preview 为展示预览（去掉隐藏与待复核）',
      querystring: z.object({ view: z.enum(['edit', 'preview']).default('edit') }),
      response: {
        200: z.object({
          items: z.array(ItemSchema),
          groups: z.array(z.object({ group: z.string(), label: z.string(), itemIds: z.array(z.string()) })),
          isEmpty: z.boolean(),
        }),
        ...errorResponses,
      },
    },
    handler: async (req) => {
      const items = ordered(ctx, req.ownerId)
        .map((i) => itemView(ctx, i))
        .filter((i) => req.query.view === 'edit' || (!i.hidden && !i.needsReview));
      const groups = (Object.keys(GROUP_LABEL) as Array<keyof typeof GROUP_LABEL>)
        .map((g) => ({ group: g, label: GROUP_LABEL[g], itemIds: items.filter((i) => i.group === g).map((i) => i.id) }))
        .filter((g) => g.itemIds.length);
      return { items, groups, isEmpty: items.length === 0 };
    },
  });

  r.post('/v1/portfolio', {
    schema: {
      tags: ['portfolio'],
      summary: '添加作品集（25）：名称必填，链接选填（GitHub 或其他作品地址）',
      body: z.object({ name: z.string().trim().min(1).max(100), link: z.union([z.string().trim().url().max(2000), z.literal('')]).default('') }),
      response: { 201: ItemSchema, ...errorResponses },
    },
    handler: async (req, reply) => reply.status(201).send(ctx.db.tx(() => itemView(ctx, insertItem(ctx, req.ownerId, req.body)))),
  });

  r.get('/v1/portfolio/:id', {
    schema: { tags: ['portfolio'], summary: '作品详情', params: IdParams, response: { 200: ItemSchema, ...errorResponses } },
    handler: async (req, reply) => {
      const v = itemView(ctx, getItem(ctx, req.ownerId, req.params.id));
      setEtag(reply, v.version);
      return v;
    },
  });

  r.patch('/v1/portfolio/:id', {
    schema: {
      tags: ['portfolio'],
      summary: '编辑作品（介绍、分组、置顶、隐藏、媒体）。If-Match',
      params: IdParams,
      body: z.object({
        name: z.string().trim().min(1).max(100).optional(),
        link: z.union([z.string().trim().url().max(2000), z.literal('')]).optional(),
        role: z.string().max(100).optional(),
        summary: z.string().max(300).optional(),
        problem: z.string().max(5000).optional(),
        contribution: z.string().max(5000).optional(),
        outcome: z.string().max(5000).optional(),
        group: z.enum(['research', 'course', 'personal', 'other']).optional(),
        media: z.array(MediaSchema).max(20).optional(),
        pinned: z.boolean().optional(),
        hidden: z.boolean().optional(),
        reviewed: z.literal(true).optional().describe('Owner has reviewed a needsReview item; clears the flag'),
      }),
      response: { 200: ItemSchema, ...errorResponses },
    },
    handler: async (req) =>
      ctx.db.tx(() => {
        const cur = getItem(ctx, req.ownerId, req.params.id);
        const expected = ifMatchVersion(req);
        if (expected !== null && expected !== cur.version) throw Errors.versionConflict(itemView(ctx, cur));
        const b = req.body;
        ctx.db.run(
          `UPDATE portfolio_items SET name = ?, link = ?, role = ?, summary = ?, problem = ?, contribution = ?, outcome = ?, group_kind = ?, media = ?,
             pinned = ?, hidden = ?, needs_review = ?, repo_id = ?, version = version + 1, updated_at = ? WHERE id = ?`,
          [b.name ?? cur.name, b.link ?? cur.link, b.role ?? cur.role, b.summary ?? cur.summary, b.problem ?? cur.problem, b.contribution ?? cur.contribution,
            b.outcome ?? cur.outcome, b.group ?? cur.group_kind, b.media ? JSON.stringify(b.media) : cur.media, b.pinned ?? cur.pinned === 1,
            b.hidden ?? cur.hidden === 1, b.reviewed ? null : cur.needs_review, b.reviewed && cur.needs_review ? null : cur.repo_id, Date.now(), cur.id],
        );
        const fresh = getItem(ctx, req.ownerId, cur.id);
        ctx.search.upsert(req.ownerId, 'portfolio', cur.id, fresh.name, `${fresh.summary} ${fresh.problem} ${fresh.contribution} ${fresh.outcome}`);
        ctx.events.record(req.ownerId, 'portfolio.updated', 'portfolio', cur.id);
        return itemView(ctx, fresh);
      }),
  });

  r.delete('/v1/portfolio/:id', {
    schema: { tags: ['portfolio'], params: IdParams, response: { 200: z.object({ ok: z.literal(true) }), ...errorResponses } },
    handler: async (req) =>
      ctx.db.tx(() => {
        getItem(ctx, req.ownerId, req.params.id);
        ctx.db.run('DELETE FROM portfolio_items WHERE id = ?', [req.params.id]);
        ctx.search.remove(req.ownerId, 'portfolio', req.params.id);
        ctx.events.record(req.ownerId, 'portfolio.deleted', 'portfolio', req.params.id);
        return { ok: true as const };
      }),
  });

  r.put('/v1/portfolio/order', {
    schema: {
      tags: ['portfolio'],
      summary: '调整顺序：桌面拖动后提交完整 id 列表；手机「上移/下移」用 move',
      body: z.object({ ids: z.array(z.string()).min(1) }),
      response: { 200: z.object({ ids: z.array(z.string()) }), ...errorResponses },
    },
    handler: async (req) =>
      ctx.db.tx(() => {
        const existing = ordered(ctx, req.ownerId).map((i) => i.id);
        if (existing.length !== req.body.ids.length || !existing.every((id) => req.body.ids.includes(id))) {
          throw Errors.conflict('ORDER_STALE', '作品列表已在其他设备变化，请刷新后再排序', { current: existing });
        }
        req.body.ids.forEach((id, i) => ctx.db.run('UPDATE portfolio_items SET sort_order = ?, updated_at = ? WHERE id = ?', [i, Date.now(), id]));
        ctx.events.record(req.ownerId, 'portfolio.reordered', 'portfolio', 'all');
        return { ids: ordered(ctx, req.ownerId).map((i) => i.id) };
      }),
  });

  r.post('/v1/portfolio/:id/move', {
    schema: { tags: ['portfolio'], params: IdParams, body: z.object({ direction: z.enum(['up', 'down']) }), response: { 200: z.object({ ids: z.array(z.string()) }), ...errorResponses } },
    handler: async (req) =>
      ctx.db.tx(() => {
        const list = ordered(ctx, req.ownerId);
        const idx = list.findIndex((i) => i.id === req.params.id);
        if (idx < 0) throw Errors.notFound('作品');
        const swap = req.body.direction === 'up' ? idx - 1 : idx + 1;
        if (swap >= 0 && swap < list.length) {
          [list[idx], list[swap]] = [list[swap]!, list[idx]!];
          list.forEach((it, i) => ctx.db.run('UPDATE portfolio_items SET sort_order = ? WHERE id = ?', [i, it.id]));
          ctx.events.record(req.ownerId, 'portfolio.reordered', 'portfolio', req.params.id);
        }
        return { ids: ordered(ctx, req.ownerId).map((i) => i.id) };
      }),
  });

  // ---------- GitHub ----------
  r.get('/v1/portfolio/github', {
    schema: {
      tags: ['portfolio'],
      summary: 'GitHub 主页与公开仓库候选（未加入作品集的）',
      response: {
        200: z.object({
          connection: ConnectionViewSchema.nullable(),
          profile: z.object({ login: z.string(), name: z.string().nullable(), avatarUrl: z.string().nullable(), bio: z.string().nullable(), htmlUrl: z.string() }).nullable(),
          lastSyncLabel: z.string().nullable(),
          candidates: z.array(RepoSchema),
        }),
        ...errorResponses,
      },
    },
    handler: async (req) => {
      const conn = findActiveGithubConnection(ctx, req.ownerId);
      const picked = new Set(ctx.db.all<{ repo_id: string }>('SELECT repo_id FROM portfolio_items WHERE owner_id = ? AND repo_id IS NOT NULL', [req.ownerId]).map((x) => x.repo_id));
      const repos = conn && conn.status !== 'disconnected'
        ? ctx.db.all<RepoRow>('SELECT * FROM github_repos WHERE connection_id = ? AND removed_at IS NULL AND is_public = 1 ORDER BY pushed_at DESC', [conn.id])
        : [];
      return {
        connection: conn ? toConnectionView(ctx, conn) : null,
        profile: githubProfileFor(ctx, req.ownerId, conn),
        lastSyncLabel: conn ? agoLabel(conn.last_success_at, ctx.clock.now()) : null,
        candidates: repos.filter((x) => !picked.has(x.id)).map(repoView),
      };
    },
  });

  r.post('/v1/portfolio/github/connect', {
    schema: {
      tags: ['portfolio'],
      summary: '填写并确认 GitHub 用户名，随后同步公开仓库（结果经 SSE sync 事件通知）',
      body: z.object({ username: z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/, 'GitHub 用户名格式不对') }),
      response: { 202: ConnectionViewSchema, ...errorResponses },
    },
    handler: async (req, reply) => {
      const view = ctx.db.tx(() => {
        const preferred = ctx.adapters.preferred.get('github') ?? 'mock-github';
        const now = Date.now();
        let conn: ConnectionRow;

        if (preferred === 'mock-github') {
          let existing = findActiveGithubConnection(ctx, req.ownerId);
          if (!existing) {
            const id = newId('conn');
            ctx.db.run(
              `INSERT INTO connections (id, owner_id, provider, category, display_name, account_label, external_account_id, adapter, status, can_read, can_send_as_self,
                 read_scope, reply_scope, note, is_demo, created_at, updated_at)
               VALUES (?, ?, 'github', 'code', 'GitHub', ?, ?, 'mock-github', 'unverified', 0, 0, '读取公开仓库', '只读来源', '', 1, ?, ?)`,
              [id, req.ownerId, req.body.username, req.body.username, now, now],
            );
            conn = getConnectionRow(ctx, req.ownerId, id);
          } else {
            ctx.db.run(
              `UPDATE connections SET account_label = ?, external_account_id = ?, adapter = CASE WHEN adapter = 'none' THEN 'mock-github' ELSE adapter END, status = 'unverified',
                 last_error_code = NULL, version = version + 1, updated_at = ? WHERE id = ?`,
              [req.body.username, req.body.username, now, existing.id],
            );
            conn = getConnectionRow(ctx, req.ownerId, existing.id);
          }
        } else {
          const normalized = req.body.username.toLowerCase();
          const allGithub = ctx.db.all<ConnectionRow>(
            `SELECT * FROM connections WHERE owner_id = ? AND provider = 'github' ORDER BY created_at`,
            [req.ownerId],
          );

          const retireOrDelete = (row: ConnectionRow, note: string, avoidAccountCollision: boolean) => {
            if (hasPickedPortfolioItems(ctx, req.ownerId, row.id)) {
              ctx.db.run(
                `DELETE FROM github_repos WHERE connection_id = ? AND id NOT IN (SELECT repo_id FROM portfolio_items WHERE owner_id = ? AND repo_id IS NOT NULL)`,
                [row.id, req.ownerId],
              );
              const nextExternal =
                avoidAccountCollision && row.external_account_id.toLowerCase() === normalized
                  ? `legacy:${row.id}`
                  : row.external_account_id;
              ctx.db.run(
                `UPDATE connections SET external_account_id = ?, status = 'disconnected', can_read = 0, note = ?, version = version + 1, updated_at = ? WHERE id = ?`,
                [nextExternal, note, now, row.id],
              );
            } else {
              ctx.db.run('DELETE FROM connections WHERE id = ?', [row.id]);
            }
          };

          // Retire or remove any legacy mock/demo GitHub rows so they never mix with real public repos.
          for (const row of allGithub) {
            if (row.adapter === 'mock-github' || row.adapter === 'none' || row.is_demo === 1) {
              retireOrDelete(row, '已切换至真实 GitHub 公开仓库；旧模拟来源仅保留历史作品归属', true);
            }
          }

          const realRows = ctx.db.all<ConnectionRow>(
            `SELECT * FROM connections WHERE owner_id = ? AND provider = 'github' AND adapter = 'github-public' AND is_demo = 0 ORDER BY created_at`,
            [req.ownerId],
          );
          const target = realRows.find((row) => row.external_account_id.toLowerCase() === normalized);

          for (const row of realRows) {
            if (target && row.id === target.id) continue;
            retireOrDelete(row, '已切换至其他 GitHub 用户名；此前选入作品集的项目仍保留原仓库归属', false);
          }

          if (target) {
            ctx.db.run(
              `UPDATE connections SET account_label = ?, external_account_id = ?, status = 'unverified', last_error_code = NULL,
                 read_scope = '读取公开仓库', note = '', version = version + 1, updated_at = ? WHERE id = ?`,
              [req.body.username, normalized, now, target.id],
            );
            conn = getConnectionRow(ctx, req.ownerId, target.id);
          } else {
            const id = newId('conn');
            ctx.db.run(
              `INSERT INTO connections (id, owner_id, provider, category, display_name, account_label, external_account_id, adapter, status, can_read, can_send_as_self,
                 read_scope, reply_scope, note, is_demo, created_at, updated_at)
               VALUES (?, ?, 'github', 'code', 'GitHub', ?, ?, 'github-public', 'unverified', 0, 0, '读取公开仓库', '只读来源', '', 0, ?, ?)`,
              [id, req.ownerId, req.body.username, normalized, now, now],
            );
            conn = getConnectionRow(ctx, req.ownerId, id);
          }
        }

        setSetting(ctx, req.ownerId, ACTIVE_GITHUB_SETTING, conn.id);
        enqueueSync(ctx, conn, 'connect');
        return toConnectionView(ctx, conn);
      });
      return reply.status(202).send(view);
    },
  });

  r.post('/v1/portfolio/from-repo', {
    schema: {
      tags: ['portfolio'],
      summary: '从仓库候选挑选为作品。同一仓库只会有一件作品（200 返回已有）',
      body: z.object({ repoId: z.string() }),
      response: { 200: ItemSchema, 201: ItemSchema, ...errorResponses },
    },
    handler: async (req, reply) => {
      const out = ctx.db.tx(() => {
        const repo = ctx.db.get<RepoRow>('SELECT * FROM github_repos WHERE id = ? AND owner_id = ?', [req.body.repoId, req.ownerId]);
        if (!repo) throw Errors.notFound('仓库');
        if (repo.is_public !== 1 || repo.removed_at) throw new AppError(409, 'REPO_UNAVAILABLE', '这个仓库已不是公开仓库', { nextAction: { kind: 'refresh' } });
        const existing = ctx.db.get<ItemRow>('SELECT * FROM portfolio_items WHERE owner_id = ? AND repo_id = ?', [req.ownerId, repo.id]);
        if (existing) return { item: itemView(ctx, existing), created: false };
        return { item: itemView(ctx, insertItem(ctx, req.ownerId, { name: repo.name, link: repo.html_url, repoId: repo.id, summary: repo.description })), created: true };
      });
      return reply.status(out.created ? 201 : 200).send(out.item);
    },
  });
}
