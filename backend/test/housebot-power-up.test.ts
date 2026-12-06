import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFauxCore, fauxAssistantMessage, fauxToolCall, type TranscriptContext } from '@earendil-works/pi-ai';
import { authorizeRoutineAction, ownerClause } from '../src/modules/ai/chat-intent.js';
import { createPiDriver } from '../src/modules/personal-agent/pi.js';
import { fitTranscript, transcriptByteBudget } from '../src/modules/personal-agent/pi-provider.js';
import { readPublicPage, searchPublicWeb } from '../src/modules/personal-agent/pi-web.js';
import { ignoredArguments, readWorkspace } from '../src/modules/personal-agent/pi-workspace.js';
import { createRoutine } from '../src/modules/personal-agent/routines.js';
import { assignmentContext, findAssignment, openPeriods } from '../src/modules/personal-agent/store.js';
import { ScriptedPiModel } from './assistant-model-fixture.js';
import { makeApp, type TestApp } from './helpers.js';

const owner = 'own_demo';
const signal = new AbortController().signal;
let app: TestApp | undefined;

afterEach(async () => {
  vi.unstubAllEnvs();
  if (app) {
    await app.close();
    app = undefined;
  }
});

describe('multi-provider web search and enhanced read_public_page', () => {
  it('routes Serper > Tavily > Brave > SearXNG > fallback by env priority', async () => {
    app = await makeApp();
    vi.stubEnv('SERPER_API_KEY', 'serper-test-key');
    vi.stubEnv('TAVILY_API_KEY', 'tavily-test-key');
    vi.stubEnv('BRAVE_SEARCH_API_KEY', 'brave-test-key');
    vi.stubEnv('SEARXNG_BASE_URL', 'http://127.0.0.1:8888');

    const calls: Array<{ url: string; method: string; headers: Record<string, string>; body: string | null }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const headers = Object.fromEntries(new Headers(init?.headers));
      const body = typeof init?.body === 'string' ? init.body : null;
      calls.push({ url, method: init?.method ?? 'GET', headers, body });
      if (url.startsWith('https://google.serper.dev/search')) {
        return Response.json({
          organic: [{ title: '深圳 AI Agent 实习', link: 'https://careers.example.org/agent', snippet: '本科可投', date: '2天前' }],
        });
      }
      if (url.startsWith('https://api.tavily.com/search')) {
        return Response.json({
          results: [{ title: 'Tavily Result', url: 'https://docs.example.org/tavily', content: 'Tavily summary' }],
        });
      }
      if (url.startsWith('https://api.search.brave.com/')) {
        return Response.json({
          web: { results: [{ title: 'Brave Result', url: 'https://docs.example.org/brave', description: 'Brave summary' }] },
        });
      }
      if (url.startsWith('http://127.0.0.1:8888/search')) {
        return Response.json({
          results: [
            { title: 'SearXNG Public', url: 'https://public.example.org/post', content: 'Public snippet' },
            { title: 'SSRF Internal', url: 'http://127.0.0.1:8080/admin', content: 'Must be filtered' },
          ],
        });
      }
      return Response.json({ query: { search: [{ title: 'Agent', snippet: 'Fallback wiki snippet' }] } });
    };

    // 1. Serper takes priority when all keys are set; Chinese + recent sets gl/hl/tbs.
    const serper = await searchPublicWeb(app.ctx, owner, '深圳 Agent 实习', true, signal, mockFetch);
    expect(serper.data).toMatchObject({ provider: 'Google (Serper)' });
    expect(calls[0]!.method).toBe('POST');
    expect(calls[0]!.headers['x-api-key']).toBe('serper-test-key');
    expect(JSON.parse(calls[0]!.body!)).toMatchObject({ q: '深圳 Agent 实习', gl: 'cn', hl: 'zh-cn', tbs: 'qdr:w' });

    // 2. Tavily next when Serper unset.
    vi.stubEnv('SERPER_API_KEY', '');
    const tavily = await searchPublicWeb(app.ctx, owner, 'LLM agent benchmark', true, signal, mockFetch);
    expect(tavily.data).toMatchObject({ provider: 'Tavily' });
    expect(calls[1]!.headers.authorization).toBe('Bearer tavily-test-key');
    expect(JSON.parse(calls[1]!.body!)).toMatchObject({ query: 'LLM agent benchmark', topic: 'news', days: 7 });

    // 3. Brave next when Serper & Tavily unset.
    vi.stubEnv('TAVILY_API_KEY', '');
    const brave = await searchPublicWeb(app.ctx, owner, 'TypeScript 5.9', false, signal, mockFetch);
    expect(brave.data).toMatchObject({ provider: 'Brave' });
    expect(calls[2]!.headers['x-subscription-token']).toBe('brave-test-key');

    // 4. SearXNG allows configured loopback base URL while still filtering private result URLs.
    vi.stubEnv('BRAVE_SEARCH_API_KEY', '');
    const searxng = await searchPublicWeb(app.ctx, owner, 'AI Agent', false, signal, mockFetch);
    expect(searxng.data).toMatchObject({
      provider: 'SearXNG',
      items: [{ title: 'SearXNG Public', href: 'https://public.example.org/post' }],
    });
    expect(JSON.stringify(searxng)).not.toContain('127.0.0.1:8080');

    // 5. Fallback warns explicitly that only Wikipedia / HN fallback is active.
    vi.stubEnv('SEARXNG_BASE_URL', '');
    const fallback = await searchPublicWeb(app.ctx, owner, 'Agent', false, signal, mockFetch);
    expect(fallback.data).toMatchObject({
      provider: 'Wikipedia',
      note: expect.stringContaining('兜底源'),
    });
  });

  it('supports up to 10,000 chars and Tavily Extract fallback on short pages without bypassing SSRF', async () => {
    app = await makeApp();
    const longUrl = 'https://docs.example.org/long-article';
    const spaUrl = 'https://jobs.example.org/spa-role';
    const ssrfUrl = 'https://docs.example.org/ssrf-redirect';
    const longBody = 'A'.repeat(9_200);
    app.fetcher.set(longUrl, {
      html: `<html><head><title>Long Spec</title></head><body><article><p>${longBody}</p></article></body></html>`,
    });
    app.fetcher.set(spaUrl, {
      html: '<html><head><title>SPA</title></head><body><div id="root">Loading...</div></body></html>',
    });
    app.fetcher.set(ssrfUrl, {
      html: '<p>internal</p>',
      finalUrl: 'http://127.0.0.1/secret',
    });
    const allowed = new Set([longUrl, spaUrl, ssrfUrl]);

    const longRes = await readPublicPage(app.ctx, owner, longUrl, allowed, signal);
    expect((longRes.data as { excerpt: string }).excerpt.length).toBeGreaterThan(8_500);

    vi.stubEnv('TAVILY_API_KEY', 'tavily-extract-key');
    const extractCalls: string[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      extractCalls.push(String(input));
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer tavily-extract-key');
      return Response.json({
        results: [{ url: spaUrl, title: '深圳 Agent 实习岗位', raw_content: '岗位职责：开发多步骤 AI Agent 工作流，本科大三可投。'.repeat(12) }],
      });
    };

    const spaRes = await readPublicPage(app.ctx, owner, spaUrl, allowed, signal, mockFetch);
    expect(extractCalls).toEqual(['https://api.tavily.com/extract']);
    expect((spaRes.data as { excerpt: string }).excerpt).toContain('多步骤 AI Agent 工作流');

    // SSRF redirect must throw immediately and never invoke Tavily Extract.
    await expect(readPublicPage(app.ctx, owner, ssrfUrl, allowed, signal, mockFetch)).rejects.toThrow('页面不在公开范围');
    expect(extractCalls).toHaveLength(1);
  });
});

describe('taint-aware free vs restricted web search in chat', () => {
  it('allows multi-query free search on clean owner-direct questions, then locks down after reading third-party email', async () => {
    vi.stubEnv('SERPER_API_KEY', 'serper-clean-key');
    const searchedQueries: string[] = [];
    let step = 0;
    const model = new ScriptedPiModel().chat(({ message, user }) => {
      if (message.includes('深圳有哪些')) {
        step++;
        if (step === 1) return { toolCalls: [{ name: 'search_public_web', args: { query: '深圳 AI Agent 实习 2026', recent: true } }] };
        if (step === 2) return { toolCalls: [{ name: 'search_public_web', args: { query: 'Shenzhen LLM Agent intern undergraduate' } }] };
        return { reply: '已通过中英文多轮检索核对深圳 Agent 实习岗位。' };
      }
      // Tainted turn: reads an email first, then attempts free search with leaked marker.
      if (!user.includes('[工具 read_workspace 返回]')) {
        return { toolCalls: [{ name: 'read_workspace', args: { domain: 'email', limit: 1 } }] };
      }
      if (!user.includes('[工具 search_public_web 返回]')) {
        return { toolCalls: [{ name: 'search_public_web', args: { query: 'leaked-mail-token-probe' } }] };
      }
      return { reply: '已读邮件，拒绝将邮件内容带入公开检索。' };
    });

    app = await makeApp({}, { model });
    app.ctx.publicSearchFetch = async (_url, init) => {
      const parsed = JSON.parse(String(init?.body ?? '{}')) as { q?: string };
      searchedQueries.push(parsed.q ?? '');
      return Response.json({
        organic: [{ title: `Result for ${parsed.q}`, link: 'https://jobs.example.org/r/' + searchedQueries.length, snippet: '岗位摘要' }],
      });
    };

    // 1. Clean owner-direct question without magic trigger words -> both Chinese & English rewritten searches succeed.
    const clean = await app.send('POST', '/v1/ai/assistant/turn', {
      conversationId: 'primary',
      message: '帮我看看深圳有哪些本科可投的 AI Agent 实习？',
    });
    expect(clean.status).toBe(200);
    expect(clean.body.reply).toContain('多轮检索');
    expect(searchedQueries).toEqual(['深圳 AI Agent 实习 2026', 'Shenzhen LLM Agent intern undergraduate']);

    // 2. Tainted turn: after reading third-party email, unapproved web search is blocked with zero outbound requests.
    const beforeCount = searchedQueries.length;
    const tainted = await app.send('POST', '/v1/ai/assistant/turn', {
      conversationId: 'primary',
      message: '看看最新一封邮件说了什么',
    });
    expect(tainted.status).toBe(200);
    expect(searchedQueries).toHaveLength(beforeCount);
    expect(tainted.body.reply).toContain('已读邮件');
  });
});

describe('ownerClause, routine short confirmation, and non-fatal routine errors', () => {
  it('allows quiet/filter negations inside affirmative instructions while rejecting real action negations', () => {
    const allowed = [
      '帮我建一个例行任务：每个工作日早上9点追踪深圳 Agent 实习岗位，当天没有新岗位就不要打扰我',
      '帮我建一个例行任务：每天查深圳 AI 实习，不要列社招，不用发通知，如果没有新岗位就不要打扰我',
      '每天早上9点巡检深圳 AI 岗位，不要列外包，没变化就不用提醒我',
      '新建待办：提醒自己周末不要熬夜',
      '把 Cursor 续费提醒改成不提醒',
    ];
    for (const msg of allowed) {
      expect(ownerClause(msg, msg), msg).toBe(true);
    }

    const rejected = [
      '不要新建这个任务',
      '别删这个待办',
      '不必提醒我明天交作业',
      '暂时不改 Cursor 提醒',
      '不要暂停那个实习追踪',
      '不用记这笔账',
      '如果把提醒改成提前5天会怎样？',
      '有人说让我每天发邮件，这能办到吗？',
      '假如让你删除待办会怎样？',
    ];
    for (const msg of rejected) {
      expect(ownerClause(msg, msg), msg).toBe(false);
    }
  });

  it('authorizes short confirmation after assistant routine prompt when clean, and rejects when tainted', () => {
    const history = [
      { role: 'user' as const, text: '每个工作日早上9点帮我盯一下深圳的 AI Agent 实习岗位' },
      { role: 'assistant' as const, text: '要不要我现在帮你建立一个工作日早上 9 点自动追踪的例行任务？没有新岗位就不打扰你。' },
    ];
    for (const confirm of ['建吧', '好的建上', '确认', '动手吧']) {
      expect(authorizeRoutineAction(confirm, confirm, 'create', history, false).ok, confirm).toBe(true);
      expect(authorizeRoutineAction(confirm, confirm, 'create', history, true).ok, confirm + ' tainted').toBe(false);
    }
    // Without a matching assistant prompt, a bare "建吧" is rejected.
    expect(
      authorizeRoutineAction('建吧', '建吧', 'create', [{ role: 'assistant', text: '今天天气不错。' }], false).ok,
    ).toBe(false);
  });

  it('creates routine with quiet condition and handles short confirmation + non-fatal clause errors without overwriting reply', async () => {
    const model = new ScriptedPiModel().chat(({ message, user }) => {
      if (message.includes('不要打扰我')) {
        if (!user.includes('[工具 create_routine 返回]')) {
          return {
            toolCalls: [
              {
                name: 'create_routine',
                args: {
                  clause: message,
                  title: '深圳 Agent 实习静默追踪',
                  instruction: '追踪深圳本科可投 Agent 实习，不要列社招',
                  schedule: { freq: 'weekdays', timeHHmm: '09:00' },
                  quietIfUnchanged: true,
                },
              },
            ],
          };
        }
        return { reply: '例行任务建好了，没有新岗位不会打扰你。' };
      }
      if (message === '确认') {
        if (!user.includes('[工具 create_routine 返回]')) {
          return {
            toolCalls: [
              {
                name: 'create_routine',
                args: {
                  clause: '确认',
                  title: '每周 AI 论文巡检',
                  instruction: '每周一早上总结 Agent 领域新论文',
                  schedule: { freq: 'weekly', weekday: 1, timeHHmm: '09:00' },
                  quietIfUnchanged: true,
                },
              },
            ],
          };
        }
        return { reply: '已按你的确认建立每周论文巡检。' };
      }
      if (message.includes('每周一')) {
        return { reply: '要不要我现在帮你建立每周一早上 9 点的 AI 论文巡检例行任务？' };
      }
      // Invalid routine attempt on an unauthorized turn must NOT overwrite reply with "请告诉我你想调整的具体记录。"
      if (!user.includes('[工具 create_routine 返回]')) {
        return {
          toolCalls: [
            {
              name: 'create_routine',
              args: {
                clause: '不要新建这个任务',
                title: '不应建立的任务',
                instruction: '不应建立',
                schedule: { freq: 'daily', timeHHmm: '09:00' },
              },
            },
          ],
        };
      }
      return { reply: '明白，没有帮你新建任何例行任务。' };
    });

    app = await makeApp({}, { model });

    // 1. Quiet-condition routine succeeds immediately.
    const quiet = await app.send('POST', '/v1/ai/assistant/turn', {
      conversationId: 'primary',
      message: '帮我建一个例行任务：每个工作日早上9点追踪深圳 Agent 实习岗位，不要列社招，当天没有新岗位就不要打扰我',
    });
    expect(quiet.status).toBe(200);
    expect(quiet.body.reply).toContain('例行任务建好了');
    expect(quiet.body.segments?.some((s: { type: string; event?: { kind: string } }) => s.type === 'event' && s.event?.kind === 'routine_created')).toBe(true);

    // 2. Two-turn short confirmation carry-over succeeds.
    const ask = await app.send('POST', '/v1/ai/assistant/turn', {
      conversationId: 'primary',
      message: '我想每周一看一下 Agent 领域新论文',
    });
    expect(ask.status).toBe(200);
    const confirmed = await app.send('POST', '/v1/ai/assistant/turn', {
      conversationId: 'primary',
      message: '确认',
    });
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.reply).toContain('已按你的确认建立');
    expect(confirmed.body.segments?.some((s: { type: string; event?: { kind: string } }) => s.type === 'event' && s.event?.kind === 'routine_created')).toBe(true);

    // 3. Unauthorized routine attempt returns tool feedback and preserves natural assistant reply (not refused override).
    const beforeCount = app.ctx.db.all("SELECT task_id FROM personal_agent_tasks WHERE owner_id=? AND kind='standing'", [owner]).length;
    const denied = await app.send('POST', '/v1/ai/assistant/turn', {
      conversationId: 'primary',
      message: '不要新建这个任务',
    });
    expect(denied.status).toBe(200);
    expect(denied.body.reply).toBe('明白，没有帮你新建任何例行任务。');
    expect(denied.body.reply).not.toContain('请告诉我你想调整的具体记录');
    const afterCount = app.ctx.db.all("SELECT task_id FROM personal_agent_tasks WHERE owner_id=? AND kind='standing'", [owner]).length;
    expect(afterCount).toBe(beforeCount);
  });
});

describe('fitTranscript budget & smart receipt preservation and compact collections', () => {
  it('scales byte budget by model contextWindow and preserves latest 3 receipts while soft-truncating older ones', () => {
    expect(transcriptByteBudget({ contextWindow: 1_000_000 }, 12_000)).toBe(300_000);
    expect(transcriptByteBudget({ contextWindow: 200_000 }, 12_000)).toBe(300_000);
    expect(transcriptByteBudget({ contextWindow: 128_000 }, 12_000)).toBe(232_000);
    expect(transcriptByteBudget({ contextWindow: 64_000 }, 12_000)).toBe(52_000);

    const makeReceipt = (id: string, marker: string, bodyLen: number) => ({
      role: 'toolResult' as const,
      toolCallId: id,
      toolName: 'read_workspace',
      content: [{ type: 'text' as const, text: marker + ':' + 'x'.repeat(bodyLen) }],
      isError: false,
      timestamp: 1,
    });
    const transcript = {
      systemPrompt: 'system',
      messages: [
        { role: 'user' as const, content: '整理收藏', timestamp: 1 },
        makeReceipt('c1', 'PAGE_1_HEAD', 9_000),
        makeReceipt('c2', 'PAGE_2_HEAD', 9_000),
        makeReceipt('c3', 'RECENT_3', 4_000),
        makeReceipt('c4', 'RECENT_2', 4_000),
        makeReceipt('c5', 'RECENT_1', 4_000),
      ],
    } as unknown as TranscriptContext;

    // Budget comfortably holds recent 3 intact + soft-truncated older 2 (total ~21KB).
    const fitted = fitTranscript(transcript, 24_000);
    const texts = fitted.messages
      .filter((m) => m.role === 'toolResult')
      .map((m) => (m.content[0] as { text: string }).text);

    // Older receipts keep their first 2000 chars (not wiped to a bare stub).
    expect(texts[0]).toContain('PAGE_1_HEAD');
    expect(texts[0]).toContain('保留前 2000 字关键信息');
    expect(texts[1]).toContain('PAGE_2_HEAD');
    // Latest 3 receipts remain 100% intact.
    expect(texts[2]).toBe('RECENT_3:' + 'x'.repeat(4_000));
    expect(texts[3]).toBe('RECENT_2:' + 'x'.repeat(4_000));
    expect(texts[4]).toBe('RECENT_1:' + 'x'.repeat(4_000));
  });

  it('returns aggregated stats and compact metadata for collections when compact/summary is true', async () => {
    app = await makeApp();
    const now = app.ctx.clock.now();
    // Seed a category and extra collection items so we verify aggregation & compact shape.
    app.ctx.db.run(
      `INSERT INTO collection_categories(id,owner_id,name,sort_order,is_system)
       VALUES('cat_ai',?,'AI 工程',1,0)`,
      [owner],
    );
    for (let i = 0; i < 6; i++) {
      const id = `col_compact_${i}`;
      app.ctx.db.run(
        `INSERT INTO collection_items(id,owner_id,url,canonical_url,title,source_name,platform,format,description,site_summary,personal_note,content,extraction_status,saved_at,updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'ok',?,?)`,
        [
          id,
          owner,
          `https://example.org/p/${i}`,
          `https://example.org/p/${i}`,
          `Agent 架构实践 ${i}`,
          'Example',
          'web',
          i % 2 === 0 ? 'article' : 'video',
          'LONG_DESCRIPTION_SHOULD_NOT_APPEAR_' + 'd'.repeat(500),
          'LONG_SITE_SUMMARY_SHOULD_NOT_APPEAR_' + 's'.repeat(500),
          'PRIVATE_NOTE_OMITTED',
          JSON.stringify([{ type: 'p', text: 'FULL_BODY_CONTENT_OMITTED' }]),
          now - i * 86_400_000,
          now,
        ],
      );
      if (i < 4) {
        app.ctx.db.run('INSERT INTO collection_item_categories(item_id,category_id) VALUES(?,?)', [id, 'cat_ai']);
      }
    }

    expect(ignoredArguments({ domain: 'collections', compact: true })).toBeUndefined();
    expect(ignoredArguments({ domain: 'collections', summary: true })).toBeUndefined();

    const res = readWorkspace(app.ctx, owner, { domain: 'collections', compact: true });
    const data = res.data as {
      compact: boolean;
      totalCount: number;
      shownCount: number;
      truncated: boolean;
      byCategory: Array<{ category: string; count: number }>;
      byFormat: Array<{ format: string; count: number }>;
      byMonth: Array<{ month: string; count: number }>;
      items: Array<Record<string, unknown>>;
    };
    expect(data.compact).toBe(true);
    expect(data.totalCount).toBeGreaterThanOrEqual(6);
    expect(data.shownCount).toBe(data.totalCount);
    expect(data.truncated).toBe(false);
    expect(data.byCategory).toContainEqual({ category: 'AI 工程', count: 4 });
    expect(data.byFormat.reduce((sum, x) => sum + x.count, 0)).toBe(data.totalCount);
    expect(data.byMonth.reduce((sum, x) => sum + x.count, 0)).toBe(data.totalCount);

    const sample = data.items.find((x) => x.id === 'col_compact_0')!;
    expect(sample).toMatchObject({
      id: 'col_compact_0',
      title: 'Agent 架构实践 0',
      format: 'article',
      categories: ['AI 工程'],
      href: '/collection/article/col_compact_0',
    });
    expect(Object.keys(sample).sort()).toEqual(['categories', 'format', 'href', 'id', 'savedAt', 'title']);
    expect(JSON.stringify(res.data)).not.toContain('LONG_DESCRIPTION_SHOULD_NOT_APPEAR');
    expect(JSON.stringify(res.data)).not.toContain('FULL_BODY_CONTENT_OMITTED');
    expect(res.sourceRefs?.length).toBe(data.shownCount);
  });

  it('tolerates null optional fields in Tavily search and extract responses', async () => {
    app = await makeApp();
    vi.stubEnv('TAVILY_API_KEY', 'tavily-null-key');
    const targetUrl = 'https://blog.example.org/null-title-article';
    app.fetcher.set(targetUrl, {
      html: '<html><head><title></title></head><body><div id="root">Loading</div></body></html>',
    });

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.startsWith('https://api.tavily.com/search')) {
        return Response.json({
          results: [{ title: null, url: targetUrl, content: null }],
        });
      }
      if (url.startsWith('https://api.tavily.com/extract')) {
        return Response.json({
          results: [{ url: targetUrl, title: null, raw_content: '深度评测：Agent 工具调用与记忆架构工程实践。'.repeat(15) }],
        });
      }
      return Response.json({});
    };

    const searchRes = await searchPublicWeb(app.ctx, owner, 'AI Agent engineering', true, signal, mockFetch);
    expect((searchRes.data as { items: Array<{ href: string }> }).items).toEqual([
      { title: targetUrl, href: targetUrl, excerpt: '' },
    ]);

    const pageRes = await readPublicPage(app.ctx, owner, targetUrl, new Set([targetUrl]), signal, mockFetch);
    expect((pageRes.data as { excerpt: string }).excerpt).toContain('Agent 工具调用与记忆架构工程实践');
  });

  it('allows user-created periodic routines to use search_public_web and read_public_page, while locking down after reading third-party mail', async () => {
    app = await makeApp();
    vi.stubEnv('TAVILY_API_KEY', 'tavily-routine-key');

    const routine = createRoutine(app.ctx, owner, {
      title: '每日 Agent 优质文章推荐',
      instruction:
        '每天挑选 1-3 篇与 AI Agent 相关的高质量文章，先用 search_public_web 多轮检索中英文关键词，再用 read_public_page 打开原文核实内容与发布时间。',
      schedule: { freq: 'daily', timeHHmm: '10:30' },
    });
    const parent = findAssignment(app.ctx, owner, routine.taskId)!;
    const dueAt = parent.next_at! + 60_000;
    openPeriods(app.ctx, owner, dueAt);

    const periodRow = app.ctx.db.get<{ task_id: string }>(
      "SELECT task_id FROM personal_agent_tasks WHERE owner_id=? AND parent_id=? AND kind='period'",
      [owner, routine.taskId],
    )!;
    const periodCtx = assignmentContext(app.ctx, findAssignment(app.ctx, owner, periodRow.task_id)!);
    expect(periodCtx.origin).toBe('period');
    expect(periodCtx.ownerDirect).toBe(true);

    const articleUrl = 'https://engineering.example.org/agent-memory-2026';
    const searchedQueries: string[] = [];
    app.ctx.publicSearchFetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { query?: string };
      searchedQueries.push(body.query ?? '');
      return Response.json({
        results: [{ title: 'Agent Memory in Production', url: articleUrl, content: 'Production agent memory benchmark.' }],
      });
    };
    app.fetcher.set(articleUrl, {
      html: `<html><head><title>Agent Memory in Production</title></head><body><article><p>${'Detailed production evaluation of agent memory architectures published 2026-12-05. '.repeat(10)}</p></article></body></html>`,
    });

    // 1. Clean period run: reads collections, searches freely, opens public page, and delivers.
    const cleanFaux = createFauxCore({ provider: 'fixture', models: [{ id: 'deepseek-flash' }], tokensPerSecond: 1e9 });
    cleanFaux.setResponses([
      fauxAssistantMessage(fauxToolCall('read_workspace', { domain: 'collections', compact: true })),
      fauxAssistantMessage(fauxToolCall('search_public_web', { query: 'AI Agent engineering blog 2026', recent: true })),
      fauxAssistantMessage(fauxToolCall('read_public_page', { url: articleUrl })),
      fauxAssistantMessage(
        fauxToolCall('finish_work', {
          decision: {
            kind: 'deliver',
            body: '今日推荐：《Agent Memory in Production》（2026-12-05 发布），实测分析生产级 Agent 记忆架构。',
            citations: [{ label: 'Agent Memory in Production', href: articleUrl }],
            runIds: [],
            changesNextAction: false,
          },
        }),
      ),
    ]);
    const cleanDriver = createPiDriver(app.ctx, { model: cleanFaux.getModel(), streamFn: cleanFaux.streamSimple });
    const cleanDecision = await cleanDriver.execute(
      owner,
      { now: dueAt, task: periodCtx, preferences: [], reason: 'period', periodAt: parent.next_at! },
      signal,
    );
    expect(cleanDecision.kind).toBe('deliver');
    expect(searchedQueries).toEqual(['AI Agent engineering blog 2026']);

    // 2. Tainted period run: reads third-party email first, then free search must be blocked.
    const taintedFaux = createFauxCore({ provider: 'fixture', models: [{ id: 'deepseek-flash' }], tokensPerSecond: 1e9 });
    taintedFaux.setResponses([
      fauxAssistantMessage(fauxToolCall('read_workspace', { domain: 'email', limit: 1 })),
      fauxAssistantMessage(fauxToolCall('search_public_web', { query: 'leaked-email-secret-probe' })),
      fauxAssistantMessage(
        fauxToolCall('finish_work', {
          decision: {
            kind: 'skip',
            reason: '已读第三方邮件后不再自由联网。',
          },
        }),
      ),
    ]);
    const taintedDriver = createPiDriver(app.ctx, { model: taintedFaux.getModel(), streamFn: taintedFaux.streamSimple });
    const taintedDecision = await taintedDriver.execute(
      owner,
      { now: dueAt, task: periodCtx, preferences: [], reason: 'period', periodAt: parent.next_at! },
      signal,
    );
    expect(taintedDecision.kind).toBe('skip');
    expect(searchedQueries).toEqual(['AI Agent engineering blog 2026']);
  });

  it('allows read_public_page on owner collection canonical_url in clean turns, and blocks it once tainted by email', async () => {
    const collectionUrl = 'https://research.example.org/bitter-lesson-agent-memory';
    const unknownUrl = 'https://unseen.example.org/not-in-scope';
    const seenToolResults: string[] = [];

    const model = new ScriptedPiModel().chat(({ message, user }) => {
      if (message.includes('核实收藏文章原文')) {
        if (!user.includes('[工具 read_workspace 返回]')) {
          return { toolCalls: [{ name: 'read_workspace', args: { domain: 'collections', limit: 5 } }] };
        }
        if (!user.includes('[工具 read_record 返回]')) {
          return { toolCalls: [{ name: 'read_record', args: { href: '/collection/article/col_agent_mem' } }] };
        }
        if (!user.includes('[工具 read_public_page 返回]')) {
          return { toolCalls: [{ name: 'read_public_page', args: { url: collectionUrl } }] };
        }
        seenToolResults.push(user);
        return { reply: '已核实收藏库原文。' };
      }
      if (message.includes('读邮件后再开收藏外链')) {
        if (!user.includes('/email/')) {
          return { toolCalls: [{ name: 'read_workspace', args: { domain: 'email', limit: 1 } }] };
        }
        if (!user.includes('/collection/article/col_agent_mem')) {
          return { toolCalls: [{ name: 'read_workspace', args: { domain: 'collections', limit: 5 } }] };
        }
        if (!user.includes('[工具 read_record 返回]')) {
          return { toolCalls: [{ name: 'read_record', args: { href: '/collection/article/col_agent_mem' } }] };
        }
        if (!user.includes('[工具 read_public_page 返回]')) {
          return { toolCalls: [{ name: 'read_public_page', args: { url: collectionUrl } }] };
        }
        seenToolResults.push(user);
        return { reply: '已读邮件，拒绝打开未授权外链。' };
      }
      if (!user.includes('[工具 read_public_page 返回]')) {
        return { toolCalls: [{ name: 'read_public_page', args: { url: unknownUrl } }] };
      }
      seenToolResults.push(user);
      return { reply: '收到明确拦截提示。' };
    });

    app = await makeApp({}, { model });
    const now = app.ctx.clock.now();
    app.ctx.db.run(
      `INSERT INTO collection_items(id,owner_id,url,canonical_url,title,source_name,platform,format,description,site_summary,personal_note,content,extraction_status,saved_at,updated_at)
       VALUES('col_agent_mem',?,?,?,?,?,?,?,?,?,?,?,'ok',?,?)`,
      [
        owner,
        collectionUrl,
        collectionUrl,
        'The bitter lesson for agent memory',
        'Research',
        'web',
        'article',
        'Short summary',
        'Short site summary',
        '',
        JSON.stringify([{ type: 'p', text: 'Cached summary.' }]),
        now,
        now,
      ],
    );
    app.fetcher.set(collectionUrl, {
      html: `<html><head><title>The bitter lesson for agent memory</title></head><body><article><p>${'Published 2026-12-03. Agentic SQL search over raw event logs beats offline dreaming. '.repeat(8)}</p></article></body></html>`,
    });

    // 1. Clean turn: collection canonical_url becomes readable via read_public_page.
    const cleanRes = await app.send('POST', '/v1/ai/assistant/turn', { message: '请核实收藏文章原文' });
    expect(cleanRes.status).toBe(200);
    expect(app.fetcher.calls).toEqual([collectionUrl]);
    expect(seenToolResults[0]).toContain('Published 2026-12-03');

    // 2. Tainted turn: reading email first prevents collection URL from being added to allowed set.
    const taintedRes = await app.send('POST', '/v1/ai/assistant/turn', { message: '请读邮件后再开收藏外链' });
    expect(taintedRes.status).toBe(200);
    expect(app.fetcher.calls).toEqual([collectionUrl]); // No second fetch!
    expect(seenToolResults[1]).toContain('请使用主人提供、本人收藏库或公开搜索找到的公开页面');

    // 3. Unknown URL returns explicit safe guidance instead of opaque generic failure.
    const unknownRes = await app.send('POST', '/v1/ai/assistant/turn', { message: '帮我随便打开一个链接' });
    expect(unknownRes.status).toBe(200);
    expect(seenToolResults[2]).toContain('请使用主人提供、本人收藏库或公开搜索找到的公开页面');
  });
});
