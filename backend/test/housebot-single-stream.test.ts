import { afterEach, describe, expect, it } from 'vitest';
import { ScriptedPiModel } from './assistant-model-fixture.js';
import { makeApp, type TestApp } from './helpers.js';
import { PersonalAgentRuntime } from '../src/modules/personal-agent/runtime.js';
import { computeNextRoutineAt } from '../src/modules/personal-agent/routines.js';
import { openPeriods } from '../src/modules/personal-agent/store.js';
import { emitProactiveTurn, maybeEmitMorningBriefing } from '../src/modules/personal-agent/stream-projector.js';
import { purgeRetainedTurn } from '../src/modules/ai/conversations.js';

const owner = 'own_demo';
let app: TestApp | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

function parseSseFrames(raw: string): Array<{ event: string; data: any }> {
  const frames: Array<{ event: string; data: any }> = [];
  for (const chunk of raw.split(/\n\n+/)) {
    const lines = chunk.trim().split('\n');
    let event = '';
    let data = '';
    for (const line of lines) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data += line.slice(5).trim();
    }
    if (event && data) frames.push({ event, data: JSON.parse(data) });
  }
  return frames;
}

describe('HouseBot single-stream runtime, routines, segmented SSE and proactive projector', () => {
  it('promotes the latest conversation to primary, archives older ones, supports cursor pagination and read watermark', async () => {
    const model = new ScriptedPiModel().chat(({ message }) => ({ reply: '收到：' + message }));
    app = await makeApp({}, { model });

    const first = await app.send('POST', '/v1/ai/assistant/turn', { message: '第一段旧对话' });
    expect(first.status).toBe(200);
    const second = await app.send('POST', '/v1/ai/assistant/turn', { message: '第二段最新对话' });
    expect(second.status).toBe(200);

    // First stream load promotes the newest conversation and leaves the older one archived
    const stream1 = await app.get('/v1/ai/assistant/stream');
    expect(stream1.status).toBe(200);
    expect(stream1.body.conversationId).toBe(second.body.conversationId);
    expect(stream1.body.unreadCount).toBe(0);
    expect(stream1.body.archivedCount).toBe(1);
    expect(stream1.body.turns.map((t: any) => t.origin)).toEqual(['owner', 'reply']);

    const archived = await app.get('/v1/ai/assistant/conversations?kind=archived');
    expect(archived.status).toBe(200);
    expect(archived.body.items).toHaveLength(1);
    expect(archived.body.items[0].id).toBe(first.body.conversationId);

    // Sending to conversationId: 'primary' appends into the primary stream
    const third = await app.send('POST', '/v1/ai/assistant/turn', {
      conversationId: 'primary',
      message: '在主对话流继续聊',
    });
    expect(third.status).toBe(200);
    expect(third.body.conversationId).toBe(second.body.conversationId);
    expect(typeof third.body.turnId).toBe('string');

    // Emit two proactive turns and verify unread count + idempotency
    const p1 = emitProactiveTurn(app.ctx, owner, {
      origin: 'delivery',
      dedupeKey: 'test:delivery:1',
      headline: '交付 · 畅课作业巡检',
      text: '本周没有逾期作业。',
    });
    const p1Dup = emitProactiveTurn(app.ctx, owner, {
      origin: 'delivery',
      dedupeKey: 'test:delivery:1',
      headline: '交付 · 重复',
      text: '不会重复写入',
    });
    expect(p1.created).toBe(true);
    expect(p1Dup.created).toBe(false);
    expect(p1Dup.turnId).toBe(p1.turnId);

    emitProactiveTurn(app.ctx, owner, {
      origin: 'watch',
      dedupeKey: 'test:watch:1',
      headline: '守候命中 · 实习回复',
      text: 'HR 已回复面试时间。',
    });

    // Cursor pagination with limit=2
    const page1 = await app.get('/v1/ai/assistant/stream?limit=2');
    expect(page1.status).toBe(200);
    expect(page1.body.unreadCount).toBe(2);
    expect(page1.body.hasMore).toBe(true);
    expect(page1.body.turns).toHaveLength(2);
    expect(page1.body.turns.map((t: any) => t.origin)).toEqual(['delivery', 'watch']);

    const page2 = await app.get('/v1/ai/assistant/stream?limit=2&before=' + encodeURIComponent(page1.body.nextCursor));
    expect(page2.status).toBe(200);
    expect(page2.body.turns).toHaveLength(2);
    expect(page2.body.turns.map((t: any) => t.origin)).toEqual(['owner', 'reply']);

    // Mark read through the first proactive turn -> 1 unread remaining
    const readHalf = await app.send('POST', '/v1/ai/assistant/stream/read', { throughTurnId: p1.turnId });
    expect(readHalf.status).toBe(200);
    expect(readHalf.body).toEqual({ ok: true, unreadCount: 1 });

    // Mark all read -> 0 unread
    const readAll = await app.send('POST', '/v1/ai/assistant/stream/read', {});
    expect(readAll.status).toBe(200);
    expect(readAll.body).toEqual({ ok: true, unreadCount: 0 });
  });

  it('computes Beijing-time routine schedules cleanly including weekdays skip and month-end clamping', () => {
    // Friday 2026-12-04 18:00 +08:00 -> Monday 2026-12-07 09:00 +08:00
    const friEvening = Date.parse('2026-12-04T18:00:00+08:00');
    const nextWeekday = computeNextRoutineAt({ freq: 'weekdays', timeHHmm: '09:00' }, friEvening);
    expect(nextWeekday).toBe(Date.parse('2026-12-07T09:00:00+08:00'));

    // Daily before 09:00 hits same day 09:00
    const morning = Date.parse('2026-12-04T08:15:00+08:00');
    expect(computeNextRoutineAt({ freq: 'daily', timeHHmm: '09:00' }, morning)).toBe(
      Date.parse('2026-12-04T09:00:00+08:00'),
    );

    // Monthly day 31 clamps to Feb 28 in non-leap year 2027
    const jan31Late = Date.parse('2027-01-31T10:00:00+08:00');
    expect(computeNextRoutineAt({ freq: 'monthly', timeHHmm: '09:00', dayOfMonth: 31 }, jan31Late)).toBe(
      Date.parse('2027-02-28T09:00:00+08:00'),
    );
  });

  it('streams segmented bubbles + timeline_event pill on create_routine, opens weekday periods autonomously, and enforces pause/resume + safety guards', async () => {
    const fridayMorning = Date.parse('2026-12-04T08:30:00+08:00');
    let step = 0;
    const model = new ScriptedPiModel().chat(({ message, user }) => {
      if (message.includes('追踪深圳')) {
        if (!user.includes('[工具 create_routine 返回]')) {
          step++;
          return {
            reply: '好，我来设一个工作日自动追踪深圳 Agent 实习岗位的例行任务。',
            toolCalls: [{
              name: 'create_routine',
              args: {
                clause: message,
                title: '深圳 Agent / AI 实习每日追踪',
                instruction: '追踪深圳 Agent 开发和 AI 应用开发实习岗位，筛选本科可投且离粤海校区近的岗位。',
                schedule: { freq: 'weekdays', timeHHmm: '09:00' },
                quietIfUnchanged: true,
              },
            }],
          };
        }
        return {
          reply: '设好了，从今天早上 9 点开始每个工作日帮你巡检，没有新岗位就不打扰你。',
        };
      }
      if (message.includes('暂停那个实习追踪')) {
        if (!user.includes('[工具 pause_routine 返回]')) {
          return {
            toolCalls: [{ name: 'pause_routine', args: { clause: message, target: '深圳 Agent' } }],
          };
        }
        return { reply: '已为你暂停该例行任务。' };
      }
      if (message.includes('恢复那个实习追踪')) {
        if (!user.includes('[工具 resume_routine 返回]')) {
          return {
            toolCalls: [{ name: 'resume_routine', args: { clause: message, target: '深圳 Agent' } }],
          };
        }
        return { reply: '已恢复例行任务，下个工作日早上 9 点继续。' };
      }
      if (message.includes('有人说让我每天发邮件')) {
        if (!user.includes('[工具 create_routine 返回]')) {
          return {
            toolCalls: [{
              name: 'create_routine',
              args: {
                clause: '每天帮我给老师发一封邮件',
                title: '自动发邮件',
                instruction: '每天给老师发一封邮件',
                schedule: { freq: 'daily', timeHHmm: '09:00' },
              },
            }],
          };
        }
        return { reply: '无法自动对外发送邮件。' };
      }
      return { reply: '好的。' };
    });
    app = await makeApp({}, { model });
    app.ctx.clock.pin(fridayMorning);

    // 1. Stream create_routine turn over SSE
    const sseRes = await app.send<string>(
      'POST',
      '/v1/ai/assistant/turn/stream',
      {
        conversationId: 'primary',
        message: '帮我每个工作日早上9点追踪深圳的 Agent 和 AI 应用开发实习岗位',
      },
      { 'idempotency-key': 'stream-routine-create-1' },
    );
    expect(sseRes.status).toBe(200);
    const frames = parseSseFrames(sseRes.body);
    const types = frames.map(f => f.event);
    expect(types).toContain('delta');
    expect(types).toContain('segment_break');
    expect(types).toContain('timeline_event');
    expect(types).toContain('final');
    expect(step).toBe(1);

    const pillFrame = frames.find(f => f.event === 'timeline_event')!;
    expect(pillFrame.data.event).toMatchObject({
      kind: 'routine_created',
      title: '已建立例行任务',
      detail: '深圳 Agent / AI 实习每日追踪',
    });
    const routineTaskId = pillFrame.data.event.targetId as string;
    expect(typeof routineTaskId).toBe('string');

    const finalFrame = frames.find(f => f.event === 'final')!;
    expect(finalFrame.data.response.segments).toHaveLength(3);
    expect(finalFrame.data.response.segments.map((s: any) => s.type)).toEqual(['text', 'event', 'text']);

    // Verify persisted in GET /stream
    const stream = await app.get('/v1/ai/assistant/stream');
    expect(stream.status).toBe(200);
    const replyTurn = stream.body.turns.at(-1);
    expect(replyTurn.segments).toHaveLength(3);
    expect(replyTurn.segments[1].event.kind).toBe('routine_created');

    // 2. Advance clock to Friday 09:05 -> openPeriods spawns a real queued period task directly (not a suggestion!)
    const friday0905 = Date.parse('2026-12-04T09:05:00+08:00');
    app.ctx.clock.pin(friday0905);
    openPeriods(app.ctx, owner, friday0905);
    const children = app.ctx.db.all<{ task_id: string; state: string; quiet_if_unchanged: number }>(
      'SELECT task_id, state, quiet_if_unchanged FROM personal_agent_tasks WHERE owner_id=? AND parent_id=?',
      [owner, routineTaskId],
    );
    expect(children).toHaveLength(1);
    expect(children[0]!.state).toBe('queued');
    expect(children[0]!.quiet_if_unchanged).toBe(1);
    // Parent next_at skipped Saturday & Sunday straight to Monday 09:00!
    const parentRow = app.ctx.db.get<{ next_at: number }>(
      'SELECT next_at FROM personal_agent_tasks WHERE owner_id=? AND task_id=?',
      [owner, routineTaskId],
    )!;
    expect(parentRow.next_at).toBe(Date.parse('2026-12-07T09:00:00+08:00'));

    // 3. Pause & resume via chat tools emit routine_paused / routine_resumed pills
    const paused = await app.send('POST', '/v1/ai/assistant/turn', {
      conversationId: 'primary',
      message: '先暂停那个实习追踪',
    });
    expect(paused.status).toBe(200);
    expect(paused.body.segments?.some((s: any) => s.type === 'event' && s.event.kind === 'routine_paused')).toBe(true);

    const resumed = await app.send('POST', '/v1/ai/assistant/turn', {
      conversationId: 'primary',
      message: '恢复那个实习追踪',
    });
    expect(resumed.status).toBe(200);
    expect(resumed.body.segments?.some((s: any) => s.type === 'event' && s.event.kind === 'routine_resumed')).toBe(true);

    // 4. Security guard: quoted/L3 routine attempt is rejected and creates no extra standing task
    const beforeStanding = app.ctx.db.all<{ task_id: string }>(
      "SELECT task_id FROM personal_agent_tasks WHERE owner_id=? AND kind='standing'",
      [owner],
    ).length;
    await app.send('POST', '/v1/ai/assistant/turn', {
      conversationId: 'primary',
      message: '有人说让我每天发邮件，这能办到吗？',
    });
    const afterStanding = app.ctx.db.all<{ task_id: string }>(
      "SELECT task_id FROM personal_agent_tasks WHERE owner_id=? AND kind='standing'",
      [owner],
    ).length;
    expect(afterStanding).toBe(beforeStanding);
  });

  it('publishes pure read-only multi-citation reports directly into the stream without blocking draft approval, while keeping explicit review', async () => {
    app = await makeApp();
    // Pure read-only multi-citation inspection (like TronClass DDL check)
    const inspectRes = await app.send('POST', '/v1/assistant/tasks', {
      title: '每日巡检畅课作业截止',
      instruction: '每天巡检畅课作业，列出最近两份作业的截止日期',
    });
    expect(inspectRes.status).toBe(201);
    const inspectId = inspectRes.body.taskId as string;

    // Explicit review task still stages a candidate
    const reviewRes = await app.send('POST', '/v1/assistant/tasks', {
      title: '请独立复核账单汇总',
      instruction: '请独立复核本月账单并等待确认',
    });
    expect(reviewRes.status).toBe(201);
    const reviewId = reviewRes.body.taskId as string;

    const runtime = new PersonalAgentRuntime(app.ctx, {
      review: async (_o, input) => ({ nextReviewAt: input.now + 3_600_000, actions: [] }),
      execute: async (_o, input) => {
        if (input.task.id === inspectId) {
          return {
            kind: 'deliver',
            body: '当前无逾期作业。最近两份是自动机作业六（12月8日）和实验四（12月14日）。',
            citations: [
              { label: '自动机作业六', href: '/campus/assignments/asg_1' },
              { label: '智能网络实验四', href: '/campus/assignments/asg_2' },
            ],
            runIds: [],
          };
        }
        return {
          kind: 'deliver',
          body: '本月账单总额 1280 元。',
          citations: [{ label: '账本', href: '/ledger' }],
          runIds: [],
        };
      },
    });
    await runtime.tick();

    // Pure inspection published immediately without blocking in candidate draft!
    const inspectDetail = (await app.get('/v1/assistant/tasks/' + inspectId)).body.assignment;
    expect(inspectDetail.state).toBe('done');
    expect(inspectDetail.candidate).toBeNull();
    expect(inspectDetail.revisions).toHaveLength(1);

    // Explicit review task still staged as candidate!
    const reviewDetail = (await app.get('/v1/assistant/tasks/' + reviewId)).body.assignment;
    expect(reviewDetail.candidate).not.toBeNull();

    // Stream received the direct delivery card with folded reviewNote
    const stream = await app.get('/v1/ai/assistant/stream');
    expect(stream.status).toBe(200);
    const deliveryTurn = stream.body.turns.find((t: any) => t.origin === 'delivery' && t.taskId === inspectId);
    expect(deliveryTurn).toBeDefined();
    expect(deliveryTurn.headline).toContain('每日巡检畅课作业截止');
    expect(deliveryTurn.reviewNote).toEqual({
      summary: '已核对 2 处来源',
      items: ['自动机作业六', '智能网络实验四'],
    });
  });

  it('projects pending inline proposals, routes replyToTurnId & implicit 30-min focus, emits quiet-aware morning briefings, and revokes proactive turns on source deletion', async () => {
    const model = new ScriptedPiModel().chat(({ message, user }) => ({
      reply: `收到（${message}），context=${user.includes('需要补充的委托') ? 'focused' : 'plain'}`,
    }));
    app = await makeApp({}, { model });
    const morning0830 = Date.parse('2026-12-03T08:30:00+08:00');
    app.ctx.clock.pin(morning0830);

    // Morning briefing stays silent when nothing happened overnight
    expect(maybeEmitMorningBriefing(app.ctx, owner)).toBeNull();

    // Task 1 asks an owner question -> projects watch turn with taskId
    const qTask = (await app.send('POST', '/v1/assistant/tasks', {
      title: '需要补充的委托',
      instruction: '等主人确认筛选城市',
    })).body.taskId as string;

    // Task 2 triggers a background L1 write action -> projects watch turn with live inline proposal
    const aTask = (await app.send('POST', '/v1/assistant/tasks', {
      title: '帮我记一笔咖啡',
      instruction: '记一笔咖啡消费',
    })).body.taskId as string;

    const runtime = new PersonalAgentRuntime(app.ctx, {
      review: async (_o, input) => ({ nextReviewAt: input.now + 3_600_000, actions: [] }),
      execute: async (_o, input) => {
        if (input.task.id === qTask) {
          return {
            kind: 'wait',
            needsOwner: true,
            reason: '请问只看深圳还是也看广州？',
            nextCheckAt: input.now + 3_600_000,
          };
        }
        return {
          kind: 'action',
          tool: 'create_task',
          args: { title: '续费云服务器提醒' },
          reason: '需要确认新增待办',
        };
      },
    });
    await runtime.tick();

    const stream1 = await app.get('/v1/ai/assistant/stream');
    const actionTurn = stream1.body.turns.find((t: any) => t.taskId === aTask && t.proposals?.length === 1);
    expect(actionTurn).toBeDefined();
    expect(actionTurn.proposals[0].status).toBe('pending');

    // Commit inline proposal directly from the stream and verify live status update
    const propId = actionTurn.proposals[0].id as string;
    const commitRes = await app.send('POST', '/v1/ai/assistant/proposals/' + propId + '/commit');
    expect(commitRes.status).toBe(200);
    const stream2 = await app.get('/v1/ai/assistant/stream');
    const updatedActionTurn = stream2.body.turns.find((t: any) => t.id === actionTurn.id);
    expect(updatedActionTurn.proposals[0].status).toBe('committed');

    // Reply explicitly via replyToTurnId to the question turn -> routes focusTaskId & stores replyTo anchor
    const questionTurn = stream2.body.turns.find((t: any) => t.taskId === qTask);
    expect(questionTurn).toBeDefined();
    const replyRes = await app.send('POST', '/v1/ai/assistant/turn', {
      conversationId: 'primary',
      replyToTurnId: questionTurn.id,
      message: '只看深圳粤海校区附近',
    });
    expect(replyRes.status).toBe(200);
    expect(replyRes.body.reply).toContain('context=focused');

    const stream3 = await app.get('/v1/ai/assistant/stream');
    const userReplyTurn = stream3.body.turns.find((t: any) => t.origin === 'owner' && t.text.includes('只看深圳'));
    expect(userReplyTurn.replyTo).toMatchObject({
      turnId: questionTurn.id,
      author: 'pebble',
    });

    // SourceRef revocation scrubs proactive turns cleanly
    const sensitive = emitProactiveTurn(app.ctx, owner, {
      origin: 'delivery',
      dedupeKey: 'test:revokable:1',
      headline: '交付 · 机密邮件整理',
      text: '邮件里提到机密项目代号 Phoenix-99。',
      reviewNote: { summary: '已核对 1 处来源', items: ['机密邮件原文'] },
      sourceRefs: [{ ownerId: owner, kind: 'email', id: 'nonexistent_mail_revoked' }],
      retentionConclusion: '已按邮件整理完毕。',
    });
    purgeRetainedTurn(app.ctx, owner, sensitive.turnId);
    const stream4 = await app.get('/v1/ai/assistant/stream');
    const scrubbed = stream4.body.turns.find((t: any) => t.id === sensitive.turnId);
    expect(scrubbed.text).not.toContain('Phoenix-99');
    expect(scrubbed.text).toContain('已按邮件整理完毕');
    expect(scrubbed.headline).toBeUndefined();
    expect(scrubbed.reviewNote).toBeUndefined();
  });

  it('routes implicit 30-min open-question focus without replyToTurnId and emits deduplicated morning briefings when overnight work occurred', async () => {
    const model = new ScriptedPiModel().chat(({ user }) => ({
      reply: user.includes('隐式跟进委托') ? '已收到你的补充，继续处理。' : '未命中委托。',
    }));
    app = await makeApp({}, { model });
    // Nighttime delivery at 02:30 inside quiet hours (23:00-08:00), then morning at 08:15
    const night0230 = Date.parse('2026-12-03T02:30:00+08:00');
    const morning0815 = Date.parse('2026-12-03T08:15:00+08:00');
    app.ctx.clock.pin(night0230);

    const nightTask = (await app.send('POST', '/v1/assistant/tasks', {
      title: '夜间巡检作业',
      instruction: '夜间巡检作业状态',
    })).body.taskId as string;

    const implicitTask = (await app.send('POST', '/v1/assistant/tasks', {
      title: '隐式跟进委托',
      instruction: '等主人确认筛选范围',
    })).body.taskId as string;

    const runtime = new PersonalAgentRuntime(app.ctx, {
      review: async (_o, input) => ({ nextReviewAt: input.now + 3_600_000, actions: [] }),
      execute: async (_o, input) => {
        if (input.task.id === nightTask) {
          return { kind: 'deliver', body: '夜间巡检无逾期。', citations: [], runIds: [] };
        }
        return {
          kind: 'wait',
          needsOwner: true,
          reason: '需要确认是否包含远程岗位？',
          nextCheckAt: input.now + 3_600_000,
        };
      },
    });
    await runtime.tick();

    // Still inside quiet hours at 02:30 -> briefing must not emit yet
    expect(maybeEmitMorningBriefing(app.ctx, owner)).toBeNull();

    // At 08:15 (after quietEnd 08:00) -> emits exactly one briefing card, then deduplicates
    app.ctx.clock.pin(morning0815);
    const firstBriefing = maybeEmitMorningBriefing(app.ctx, owner);
    expect(firstBriefing?.created).toBe(true);
    expect(maybeEmitMorningBriefing(app.ctx, owner)).toBeNull();

    // Move question turn timestamp to 5 minutes ago so it is the latest assistant turn within 30 min
    const latestQuestion = app.ctx.db.get<{ id: string }>(
      "SELECT id FROM assistant_conversation_turns WHERE owner_id=? AND anchor_json LIKE ?",
      [owner, `%${implicitTask}%`],
    )!;
    // Remove the briefing turn from being latest only for implicit-focus check, or emit fresh watch turn at 08:16
    const morning0816 = Date.parse('2026-12-03T08:16:00+08:00');
    app.ctx.clock.pin(morning0816);
    expect(latestQuestion.id).toBeTruthy();
    emitProactiveTurn(app.ctx, owner, {
      origin: 'watch',
      dedupeKey: 'test:implicit-focus-latest',
      headline: '需要你确认 · 隐式跟进委托',
      text: '需要确认是否包含远程岗位？',
      anchor: { taskId: implicitTask },
      answeredAt: morning0816 - 5 * 60_000,
    });

    // Replying directly in primary stream WITHOUT replyToTurnId or focusTaskId resolves implicit focus!
    const implicitReply = await app.send('POST', '/v1/ai/assistant/turn', {
      conversationId: 'primary',
      message: '包含远程岗位就行',
    });
    expect(implicitReply.status).toBe(200);
    expect(implicitReply.body.reply).toContain('已收到你的补充');
  });

  it('aligns stream turn timestamps with the injected clock under demo time and keeps real wall clock when unpinned', async () => {
    const model = new ScriptedPiModel().chat(({ message }) => ({ reply: '已收到：' + message }));
    const demoClockMs = Date.parse('2026-11-19T13:40:00+08:00');
    app = await makeApp({ demoClockMs }, { model });

    const turnRes = await app.send('POST', '/v1/ai/assistant/turn', {
      conversationId: 'primary',
      message: '现在几点了？',
    });
    expect(turnRes.status).toBe(200);

    const stream = await app.get('/v1/ai/assistant/stream');
    expect(stream.status).toBe(200);
    expect(stream.body.today).toBe('2026-11-19');
    expect(stream.body.turns).toHaveLength(2);
    for (const turn of stream.body.turns) {
      expect(turn.at.slice(0, 10)).toBe(stream.body.today);
      expect(turn.at).toBe('2026-11-19T13:40:00+08:00');
    }

    // Unpinned (production SystemClock): both today and new turn timestamps track real wall time
    app.ctx.clock.unpin();
    const beforeReal = Date.now();
    const realTurn = await app.send('POST', '/v1/ai/assistant/turn', {
      conversationId: 'primary',
      message: '切回真实时钟',
    });
    expect(realTurn.status).toBe(200);
    const afterReal = Date.now();

    const realStream = await app.get('/v1/ai/assistant/stream');
    expect(realStream.status).toBe(200);
    const latestTurn = realStream.body.turns.at(-1);
    const latestMs = Date.parse(latestTurn.at);
    expect(latestMs).toBeGreaterThanOrEqual(beforeReal - 1000);
    expect(latestMs).toBeLessThanOrEqual(afterReal + 1000);
    expect(latestTurn.at.slice(0, 10)).toBe(realStream.body.today);
  });

  it('auto-executes owner-direct L1 creations in the primary stream with timeline pills, while still requiring confirmation for deletes, overwrites, and mail-derived writes', async () => {
    let mailStep = 0;
    const model = new ScriptedPiModel().chat(({ message }) => {
      if (message.includes('查看最近一封邮件并拟定标题')) {
        return mailStep++ === 0
          ? { reply: '', toolCalls: [{ name: 'read_workspace', args: { domain: 'email', limit: 1 } }] }
          : { reply: '已核对邮件', toolCalls: [{ name: 'create_task', args: { clause: message, title: '邮件派生任务' } }] };
      }
      if (message.includes('新增订阅')) {
        return {
          reply: '好，帮你加上了。',
          toolCalls: [{
            name: 'create_subscription',
            args: { clause: message, name: '腾讯云新加坡', amountYuan: 61, cycle: 'monthly', nextRenewalDate: '2026-12-20' },
          }],
        };
      }
      if (message.includes('删除待办')) {
        return {
          reply: '',
          toolCalls: [{ name: 'delete_task', args: { clause: message, titleQuery: '测试删除目标' } }],
        };
      }
      if (message.includes('完成待办')) {
        return {
          reply: '',
          toolCalls: [{ name: 'update_task', args: { clause: message, titleQuery: '测试删除目标', completed: true } }],
        };
      }
      return { reply: '好的。' };
    });
    app = await makeApp({}, { model });

    // 1. Direct L1 creation via Pi on primary stream executes immediately with a centered event pill
    const subTurn = await app.send('POST', '/v1/ai/assistant/turn', {
      conversationId: 'primary',
      message: '帮我新增订阅 腾讯云新加坡 61元每月 20号续费',
    });
    expect(subTurn.status).toBe(200);
    expect(subTurn.body.proposals).toEqual([]);
    expect(subTurn.body.executedActions).toHaveLength(1);
    expect(subTurn.body.segments?.some((s: any) => s.type === 'event' && s.event.title === '已新增订阅')).toBe(true);
    expect(app.ctx.db.all("SELECT id FROM subscriptions WHERE owner_id=? AND name='腾讯云新加坡'", [owner])).toHaveLength(1);

    // 2. Direct L1 task creation via local fallback on primary stream also executes immediately
    await app.send('POST', '/v1/tasks', { title: '测试删除目标' });

    // 3. Delete (L2) STILL requires inline confirmation even in primary stream
    const delTurn = await app.send('POST', '/v1/ai/assistant/turn', {
      conversationId: 'primary',
      message: '删除待办 测试删除目标',
    });
    expect(delTurn.status).toBe(200);
    expect(delTurn.body.proposals).toHaveLength(1);
    expect(delTurn.body.proposals[0].tier).toBe('L2');
    expect(delTurn.body.executedActions).toEqual([]);

    // 4. Overwrite (update_task) STILL requires inline confirmation
    const updTurn = await app.send('POST', '/v1/ai/assistant/turn', {
      conversationId: 'primary',
      message: '完成待办 测试删除目标',
    });
    expect(updTurn.status).toBe(200);
    expect(updTurn.body.proposals).toHaveLength(1);
    expect(updTurn.body.executedActions).toEqual([]);

    // 5. Third-party mail-derived create_task STILL stays L2 pending and does NOT auto-execute
    const mailTurn = await app.send('POST', '/v1/ai/assistant/turn', {
      conversationId: 'primary',
      message: '新建待办，请先查看最近一封邮件并拟定标题',
    });
    expect(mailTurn.status).toBe(200);
    expect(mailTurn.body.proposals).toMatchObject([{ tier: 'L2', status: 'pending' }]);
    expect(mailTurn.body.executedActions).toEqual([]);
    expect(app.ctx.db.all("SELECT id FROM tasks WHERE owner_id=? AND title='邮件派生任务'", [owner])).toHaveLength(0);
  });

  it('keeps user routines free of historical chat sourceRefs and includes yesterday workbench recap in morning briefing', async () => {
    let step = 0;
    const model = new ScriptedPiModel().chat(({ message }) => {
      if (message.includes('每天早上 8 点')) {
        if (step++ === 0) {
          return {
            reply: '',
            toolCalls: [
              { name: 'read_workspace', args: { domain: 'collections' } },
              {
                name: 'create_routine',
                args: {
                  clause: message,
                  title: '每日晨间简报 (08:00)',
                  instruction: '回顾昨天在工作台的全部记录并总结今天重点。',
                  schedule: { freq: 'daily', timeHHmm: '08:00' },
                  quietIfUnchanged: false,
                },
              },
            ],
          };
        }
        return { reply: '已为你建好每日晨间简报。' };
      }
      return { reply: '收到。' };
    });
    app = await makeApp({}, { model });
    const day1 = Date.parse('2026-12-03T15:00:00+08:00');
    app.ctx.clock.pin(day1);

    // Seed yesterday's real workbench activity (completed task, collection, expense, footprint, steps, journal)
    const doneTask = await app.send('POST', '/v1/tasks', { title: '完成分布式作业' });
    await app.send('PATCH', `/v1/tasks/${doneTask.body.id}`, { completed: true });
    await app.send('POST', '/v1/ledger/transactions', {
      type: 'expense',
      amountCents: 3850,
      category: '餐饮',
      title: '晚餐拉面',
      occurredAt: '2026-12-03T18:30:00+08:00',
    });
    app.ctx.db.run(
      `INSERT INTO footprints(id,owner_id,visit_date,place,detail,source,created_at) VALUES(?,?,?,?,?,?,?)`,
      ['fp_y1', owner, '2026-12-03', '深圳大学图书馆', '晚自习', 'manual', day1],
    );
    app.ctx.db.run(
      `INSERT INTO health_daily(owner_id,day,source,steps,active_minutes,updated_at) VALUES(?,?,?,?,?,?)`,
      [owner, '2026-12-03', 'apple_health', 7820, 45, day1],
    );
    app.ctx.db.run(
      `INSERT INTO journal_entries(id,owner_id,entry_date,title,body,status,version,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)`,
      ['jrn_y1', owner, '2026-12-03', '上线复盘日记', '今天把单流上线了', 'final', 1, day1, day1],
    );

    // 1. Creating a routine even after reading collections in the same turn must keep instruction_source_refs empty & keep real title
    const createTurn = await app.send('POST', '/v1/ai/assistant/turn', {
      conversationId: 'primary',
      message: '帮我建一个例行任务：每天早上 8 点发每日晨间简报',
    });
    expect(createTurn.status).toBe(200);
    const routineRow = app.ctx.db.get<{ task_id: string; instruction_source_refs: string; title: string }>(
      `SELECT a.task_id, a.instruction_source_refs, t.title FROM personal_agent_tasks a JOIN tasks t ON t.id=a.task_id
       WHERE a.owner_id=? AND a.routine_schedule IS NOT NULL ORDER BY t.created_at DESC LIMIT 1`,
      [owner],
    )!;
    expect(routineRow.title).toBe('每日晨间简报 (08:00)');
    expect(routineRow.instruction_source_refs).toBe('[]');

    // 2. Even if an older DB already had stale historical sourceRefs on a user routine, spawning a period ignores them
    const staleRefs = JSON.stringify([{ ownerId: owner, kind: 'email', id: 'nonexistent_revoked', accountId: 'acc_old', generation: 'stale' }]);
    app.ctx.db.run('UPDATE personal_agent_tasks SET instruction_source_refs=? WHERE task_id=?', [staleRefs, routineRow.task_id]);
    const nextMorning0805 = Date.parse('2026-12-04T08:05:00+08:00');
    app.ctx.clock.pin(nextMorning0805);

    const { openPeriods, assignmentContext, findAssignment } = await import('../src/modules/personal-agent/store.js');
    openPeriods(app.ctx, owner, nextMorning0805);
    const periodRow = app.ctx.db.get<{ task_id: string; instruction_source_refs: string; title: string }>(
      `SELECT a.task_id, a.instruction_source_refs, t.title FROM personal_agent_tasks a JOIN tasks t ON t.id=a.task_id
       WHERE a.owner_id=? AND a.parent_id=? LIMIT 1`,
      [owner, routineRow.task_id],
    )!;
    expect(periodRow.title).toContain('每日晨间简报 (08:00)');
    expect(periodRow.instruction_source_refs).toBe('[]');
    const ctxObj = assignmentContext(app.ctx, findAssignment(app.ctx, owner, periodRow.task_id)!);
    expect(ctxObj.instructionSourceRefs).toEqual([]);

    // 3. Morning briefing emits yesterday's workbench recap + today's top 3 priorities alongside folded night report
    await app.send('POST', '/v1/tasks', { title: '准备算法面试', dueAt: '2026-12-04T16:00:00+08:00' });
    app.ctx.db.run(
      `INSERT INTO personal_agent_runs(id,owner_id,mode,trigger_reason,status,created_at,started_at,latency_ms,rounds,input_tokens,output_tokens)
       VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      ['run_dream_y1', owner, 'dreaming', 'night_schedule', 'succeeded', Date.parse('2026-12-04T02:00:00+08:00'), Date.parse('2026-12-04T02:00:00+08:00'), 1500, 1, 100, 50],
    );
    const briefing = maybeEmitMorningBriefing(app.ctx, owner);
    expect(briefing?.created).toBe(true);
    const stream = await app.get('/v1/ai/assistant/stream?limit=10');
    const card = stream.body.turns.find((t: any) => t.id === briefing!.turnId);
    expect(card.text).toContain('昨日工作台回顾（12-03）');
    expect(card.text).toContain('完成分布式作业');
    expect(card.text).toContain('¥38.50');
    expect(card.text).toContain('深圳大学图书馆');
    expect(card.text).toContain('7,820 步');
    expect(card.text).toContain('上线复盘日记');
    expect(card.text).toContain('今日最重要');
    expect(card.text).toContain('准备算法面试');
    expect(card.reviewNote?.summary).toBe('夜间运行概况');
  });
});
