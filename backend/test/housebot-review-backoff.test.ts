import { afterEach, beforeEach, expect, it } from 'vitest';
import { ModelUnavailableError } from '../src/connectors/ai/model.js';
import { migrate } from '../src/platform/db/db.js';
import { reviewBackoffMigration } from '../src/modules/personal-agent/dispatch.js';
import { reviewEventLimit, type AgentDriver } from '../src/modules/personal-agent/protocol.js';
import { PersonalAgentRuntime } from '../src/modules/personal-agent/runtime.js';
import { delegate, findAssignment, ownerState } from '../src/modules/personal-agent/store.js';
import { makeApp, type TestApp } from './helpers.js';

const hour = 3_600_000;
const start = Date.parse('2034-03-06T08:00:00+08:00');
const owner = 'synthetic-print-workshop';
let app: TestApp;

beforeEach(async () => {
  app = await makeApp({ devRoutesEnabled: false }, { seed: false });
  app.ctx.clock.pin(start);
  app.ctx.db.run('INSERT INTO owners(id,display_name,created_at) VALUES(?,?,?)', [owner, '装帧工作室', start]);
});
afterEach(() => app.close());

function invalidOutput(): never {
  throw new ModelUnavailableError('INVALID_OUTPUT', '本地脚本产生了不合格式的决定。');
}

function worker(review: AgentDriver['review'], execute: AgentDriver['execute'] = invalidOutput) {
  return new PersonalAgentRuntime(app.ctx, { review, execute }, { wallNow: () => app.ctx.clock.now() });
}

it('静默 72 小时内每半小时轮询，同批连续失败止于六小时，新来源当次即可唤醒一次', async () => {
  const attempts: number[] = [];
  const events: string[][] = [];
  const runtime = worker(async (_, input) => {
    attempts.push(input.now);
    events.push(input.events.map((event) => event.entityId));
    return invalidOutput();
  });
  app.ctx.events.record(owner, 'portfolio.updated', 'portfolio', 'wire-stitch-proof');
  for (let poll = 0; poll < 144; poll++) {
    app.ctx.clock.pin(start + poll * hour / 2);
    await runtime.tick();
  }
  const latestAttempt = attempts.at(-1)!;
  expect(attempts).toHaveLength(23);
  expect(attempts.slice(-3)).toEqual([latestAttempt - 12 * hour, latestAttempt - 6 * hour, latestAttempt]);
  expect(ownerState(app.ctx, owner)).toMatchObject({ event_seq: 0, failures: 23, retry_at: latestAttempt + 6 * hour });
  const now = start + 72 * hour;
  app.ctx.clock.pin(now);
  app.ctx.events.record(owner, 'assistant.updated', 'task', 'ui-invalidation');
  app.ctx.events.record(owner, 'task.updated', 'task', 'worker-delivery', { actor: 'personal_agent' });
  app.ctx.events.record(owner, 'assistant.periods', 'task', 'period-opened-by-worker');
  await runtime.tick();
  expect(attempts).toHaveLength(23);
  app.ctx.events.record(owner, 'collection.updated', 'collection', 'paper-specimen');
  await runtime.tick();
  await runtime.tick();
  expect(attempts).toHaveLength(24);
  expect(events.at(-1)).toContain('paper-specimen');
  expect(ownerState(app.ctx, owner)).toMatchObject({ event_seq: 0, failures: 1, retry_at: now + 5000 });
});

it('新委托可插入退避，已排期的委托到时独立开始，派工重试保持自己的间隔', async () => {
  const reviews: number[] = [];
  const work: string[] = [];
  const runtime = worker(async (_, input) => {
    reviews.push(input.now);
    return invalidOutput();
  }, async (_, input) => {
    work.push(input.task.id);
    return invalidOutput();
  });
  const scheduled = delegate(app.ctx, owner, { title: '整理套色样', instruction: '按批次整理', firstAt: start + 60_000 });
  for (const seconds of [0, 5, 15, 35, 60]) {
    app.ctx.clock.pin(start + seconds * 1000);
    await runtime.tick();
  }
  expect(reviews.map((at) => (at - start) / 1000)).toEqual([0, 5, 15, 35]);
  expect(work).toEqual([scheduled]);
  app.ctx.clock.pin(start + 61_000);
  const immediate = delegate(app.ctx, owner, { title: '校对书封', instruction: '按新色样校对' });
  await runtime.tick();
  await runtime.tick();
  expect(reviews.map((at) => (at - start) / 1000)).toEqual([0, 5, 15, 35, 61]);
  expect(work).toEqual([scheduled, immediate]);
  expect(ownerState(app.ctx, owner)).toMatchObject({ failures: 1, retry_at: start + 66_000, event_seq: 0 });
  for (let i = 0; i < 10; i++) {
    const next = findAssignment(app.ctx, owner, scheduled)!.retry_at;
    app.ctx.clock.pin(next);
    await runtime.tick();
  }
  const task = findAssignment(app.ctx, owner, scheduled)!;
  expect(task.retry_at - app.ctx.clock.now()).toBe(15 * 60_000);
  expect(task.failures).toBe(11);
});

it('已有的多页证据不会反复解除退避，领取后到达的新来源能唤醒另一 worker，成功后逐页提交', async () => {
  const expected: number[] = [];
  const source = (id: string) => {
    app.ctx.events.record(owner, 'assignment.updated', 'assignment', id);
    expected.push(app.ctx.events.latestSeq(owner));
  };
  for (let i = 0; i < reviewEventLimit + 3; i++) source('proof-' + i);
  let rejectFirst!: (error: Error) => void;
  let initialCalls = 0;
  const inFlight = worker(() => {
    if (++initialCalls === 1) return new Promise((_, reject) => { rejectFirst = reject; });
    return invalidOutput();
  }).tick();
  source('new-edition');
  let attempts = 0;
  const resume = () => worker(async () => { attempts++; return invalidOutput(); }).tick();
  await resume();
  expect(attempts).toBe(0);
  rejectFirst(new Error('scripted failure'));
  await inFlight;
  // The first runtime drains the newly arrived event in the same tick.
  expect(initialCalls).toBe(2);
  expect(ownerState(app.ctx, owner)).toMatchObject({ event_seq: 0, failures: 1 });
  await Promise.all([resume(), resume()]);
  expect(attempts).toBe(0);
  source('new-cover');
  await Promise.all([resume(), resume()]);
  expect(attempts).toBe(1);
  const afterFailure = ownerState(app.ctx, owner);
  expect(afterFailure.review_retry_seen_seq).toBe(expected.at(-1));
  app.ctx.clock.pin(afterFailure.retry_at);
  const recovered: number[] = [];
  await worker(async (_, input) => {
    recovered.push(...input.events.map((event) => event.seq));
    return { nextReviewAt: input.now + hour, actions: [] };
  }).tick();
  expect(recovered).toEqual(expected);
  expect(ownerState(app.ctx, owner)).toMatchObject({ failures: 0, retry_at: 0, event_seq: expected.at(-1) });
});

it('升级已有失败记录保留原等待期限和消费游标，迁移后新证据可立即唤醒', async () => {
  ownerState(app.ctx, owner);
  app.ctx.events.record(owner, 'portfolio.updated', 'portfolio', 'before-upgrade');
  app.ctx.db.run('UPDATE personal_agent_owners SET failures=7,retry_at=? WHERE owner_id=?', [start + 320_000, owner]);
  app.ctx.db.exec('ALTER TABLE personal_agent_owners DROP COLUMN review_retry_seen_seq');
  app.ctx.db.run('DELETE FROM schema_migrations WHERE id=?', [reviewBackoffMigration.id]);
  expect(migrate(app.ctx.db, [reviewBackoffMigration])).toEqual([reviewBackoffMigration.id]);
  let reviews = 0;
  const runtime = worker(async () => {
    reviews++;
    return invalidOutput();
  });
  await runtime.tick();
  expect(reviews).toBe(0);
  expect(ownerState(app.ctx, owner)).toMatchObject({ failures: 7, retry_at: start + 320_000, event_seq: 0 });
  app.ctx.events.record(owner, 'portfolio.updated', 'portfolio', 'after-upgrade');
  await runtime.tick();
  expect(reviews).toBe(1);
  expect(ownerState(app.ctx, owner)).toMatchObject({ failures: 1, retry_at: start + 5000, event_seq: 0 });
});
