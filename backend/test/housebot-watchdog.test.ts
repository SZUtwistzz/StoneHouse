import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createFauxCore, fauxAssistantMessage, fauxToolCall, getCurrentTools } from '@earendil-works/pi-ai';
import { upsertFromSource } from '../src/modules/campus/assignments.js';
import { confirmImport, createImportPreview } from '../src/modules/campus/import.js';
import {
  checksum,
  requestTaskMaterial,
  saveRequestedSnapshot,
  updateCatalog,
} from '../src/modules/personal-agent/materials-files.js';
import { wakeWatchdogs, watchdogUrgency, watchdogUrgencyUntil } from '../src/modules/personal-agent/watchdog.js';
import { makeApp, type TestApp } from './helpers.js';
import { getConnectionRow } from '../src/modules/connections/repo.js';
import { saveHeader } from '../src/modules/mail/store.js';
import { ingestInbound } from '../src/modules/messaging/service.js';
import { applyEventSignal } from '../src/modules/homelab/service.js';
import { createPiDriver } from '../src/modules/personal-agent/pi.js';
import { assertDeliveryRuns, executeMaterialScript, retainedMaterial } from '../src/modules/personal-agent/materials-runs.js';
import { PersonalAgentRuntime } from '../src/modules/personal-agent/runtime.js';
import { amendAssignment, delegate } from '../src/modules/personal-agent/store.js';
import type { AgentDriver, ExecutionInput } from '../src/modules/personal-agent/protocol.js';

const owner = 'own_demo';
const start = Date.parse('2026-11-19T01:15:00+08:00'),
  hour = 3600000;
const mailWatch = { kind: 'mail.received' as const, connectionId: 'conn_gmail', sender: 'tutor@example.test' };
const notes = '上次核对到测量方法 B';
let app: TestApp;
beforeEach(async () => {
  app = await makeApp({ demoClockMs: start });
  app.ctx.clock.pin(start);
});
afterEach(async () => {
  await app.close();
});
const review: AgentDriver['review'] = async (_, input) => ({ nextReviewAt: input.now + 24 * hour, actions: [] });
function tick(execute: AgentDriver['execute']) {
  return new PersonalAgentRuntime(app.ctx, { review, execute }).tick();
}
function wait() {
  return {
    kind: 'wait' as const,
    reason: '等助教资料',
    nextCheckAt: start + 96 * hour,
    watchEvent: mailWatch,
    workingNotes: notes,
    timeoutAt: start + 48 * hour,
    timeoutAction: 'draft_followup' as const,
  };
}
function mail(key: string, sender: string, body: string, account = mailWatch.connectionId) {
  const conn = getConnectionRow(app.ctx, owner, account);
  saveHeader(app.ctx, conn, {
    externalId: key,
    threadExternalId: key,
    fromName: '合成助教',
    fromEmail: sender,
    subject: '合成作业回复',
    preview: '请看正文',
    receivedAt: app.ctx.clock.now(),
    unread: true,
    attachments: [],
  });
  const row = app.ctx.db.get<{ id: string }>('SELECT id FROM mail_messages WHERE connection_id=? AND external_id=?', [
    account,
    key,
  ])!;
  app.ctx.db.run("UPDATE mail_messages SET body=?,body_state='cached' WHERE id=?", [body, row.id]);
  return row.id;
}
async function detail(id: string) {
  return (await app.get('/v1/assistant/tasks/' + id)).body.assignment;
}

it('a waiting model survives worker restart, filters sender and account, and creates one source-bound L2 preview', async () => {
  const id = delegate(app.ctx, owner, {
    title: '跨日跟进',
    instruction: '结合之前的测量方法理解助教的回答，写出下一步',
  });
  const first = vi.fn<AgentDriver['execute']>(async () => wait());
  await tick(first);
  expect(first).toHaveBeenCalledTimes(1);
  app.ctx.clock.pin(start + 23 * hour);
  mail('other-sender', 'other@example.test', '旁人消息');
  mail('other-account', mailWatch.sender, '别的账户', 'conn_qqmail');
  const inputs: ExecutionInput[] = [];
  const resume: AgentDriver['execute'] = async (_, input) => {
    inputs.push(input);
    return { kind: 'deliver', body: '下一步改用量筒，附上不确定度。', citations: [], runIds: [] };
  };
  await tick(resume);
  expect(inputs).toHaveLength(0);
  const reply = mail('matching-reply', mailWatch.sender, '请改用量筒并附上不确定度。验证码 123456');
  await Promise.all([tick(resume), tick(resume)]);
  expect(inputs).toHaveLength(1);
  expect(inputs[0]?.task.workingNotes).toBe(notes);
  expect(JSON.stringify(inputs[0]?.watchdog)).toContain('改用量筒');
  expect(JSON.stringify(inputs[0]?.watchdog)).not.toContain('123456');
  const view = await detail(id);
  expect(view.actions).toMatchObject([
    {
      tier: 'L2',
      status: 'pending',
      diff: expect.arrayContaining([expect.objectContaining({ after: '下一步改用量筒，附上不确定度。' })]),
    },
  ]);
  expect((await app.get('/v1/tasks/' + id)).body).toMatchObject({ completed: false, notes: '' });
  const effect = view.actions[0];
  expect(effect).not.toHaveProperty('copyableDraft');
  const proposal = app.ctx.db.get<{ refs: string }>(
    "SELECT p.payload_json->'$._sourceRefs' refs FROM ai_proposals p JOIN personal_agent_effects e ON e.proposal_id=p.id WHERE e.id=?",
    [effect.id],
  );
  expect(JSON.parse(proposal!.refs)).toEqual(
    expect.arrayContaining([expect.objectContaining({ kind: 'email', id: reply })]),
  );
  expect(
    (await app.send('POST', '/v1/assistant/tasks/' + id + '/effects/' + effect.id, { action: 'confirm' })).status,
  ).toBe(200);
  await tick(resume);
  expect(inputs).toHaveLength(1);
  expect((await detail(id)).revisions).toMatchObject([{ body: '下一步改用量筒，附上不确定度。' }]);
  expect((await app.get('/v1/tasks/' + id)).body).toMatchObject({ completed: false, notes: '' });
});

it('a 48-hour timeout yields a copyable follow-up on the original task and never sends it', async () => {
  const created = await app.send('POST', '/v1/assistant/tasks', {
    title: '等助教答复',
    instruction: '48小时无回复请拟礼貌跟进',
    watchEvent: mailWatch,
    timeoutAt: start + 48 * hour,
    timeoutAction: 'draft_followup',
  });
  const id = created.body.taskId;
  const calls: ExecutionInput[] = [];
  const resume: AgentDriver['execute'] = async (_, input) => {
    calls.push(input);
    return {
      kind: 'deliver',
      body: '老师您好，想跟进一下前次的实验问题。您方便时请指点，谢谢。',
      citations: [],
      runIds: [],
    };
  };
  await tick(resume);
  app.ctx.clock.pin(start + 48 * hour - 1);
  await tick(resume);
  expect(calls).toHaveLength(0);
  app.ctx.clock.pin(start + 48 * hour);
  await Promise.all([tick(resume), tick(resume)]);
  expect(calls.map((c) => c.watchdog?.kind)).toEqual(['timeout']);
  const view = await detail(id);
  expect(JSON.stringify(view.actions)).toContain('老师您好');
  expect(view.actions).toMatchObject([{ status: 'pending', copyableDraft: true }]);
  expect((await app.get('/v1/tasks/' + id)).body).toMatchObject({ notes: '', completed: false });
});

it('keeps ready and abandoned Watch leases out of the P0 queue and resumes once with P1 L2 approval', async () => {
  const id = delegate(app.ctx, owner, {
    title: '升级回退期间等原件',
    instruction: '请在原任务提出跟进草稿。',
    watchEvent: mailWatch,
    timeoutAt: start + hour,
    timeoutAction: 'draft_followup',
  });
  const ordinary = delegate(app.ctx, owner, { title: '普通已授权委托', instruction: '总结内容。' });
  app.ctx.clock.pin(start + hour);
  wakeWatchdogs(app.ctx, owner, app.ctx.clock.now());
  const wall = Date.now();
  const legacyReady = () =>
    app.ctx.db
      .all<{ task_id: string }>(
        `SELECT task_id FROM personal_agent_tasks WHERE owner_id=? AND kind IN ('once','period') AND needs_attention=0
    AND retry_at<=? AND ((state IN ('queued','waiting') AND next_at<=?) OR (state='running' AND lease_until<=?))`,
        [owner, wall, app.ctx.clock.now(), wall],
      )
      .map((row) => row.task_id);
  expect(legacyReady()).toContain(ordinary);
  expect(legacyReady()).not.toContain(id);
  // A worker upgrade, old client retry, or interrupted lease cannot expose the Watch via P0's queue.
  app.ctx.db.run("UPDATE personal_agent_tasks SET state='queued',next_at=? WHERE task_id=?", [start, id]);
  expect(legacyReady()).not.toContain(id);
  app.ctx.db.run("UPDATE personal_agent_tasks SET state='running',lease_id='abandoned',lease_until=? WHERE task_id=?", [
    wall - 1,
    id,
  ]);
  expect(legacyReady()).not.toContain(id);
  const observed: string[] = [];
  await tick(async (ownerId, input) => {
    observed.push(input.task.id);
    if (input.task.id === id) {
      expect(input.watchdog?.kind).toBe('timeout');
      const persisted = app.ctx.db.get<{
        state: string;
        next_at: number | null;
        lease_id: string;
        lease_until: number;
      }>('SELECT state,next_at,lease_id,lease_until FROM personal_agent_tasks WHERE owner_id=? AND task_id=?', [
        ownerId,
        id,
      ])!;
      expect(persisted).toMatchObject({ state: 'waiting', next_at: null });
      expect(persisted.lease_id).toBeTruthy();
    }
    return { kind: 'deliver', body: '合成测试的交付。', citations: [], runIds: [], changesNextAction: true };
  });
  expect(observed.filter((task) => task === id)).toHaveLength(1);
  expect((await app.get('/v1/tasks/' + ordinary)).body.completed).toBe(true);
  expect((await app.get('/v1/tasks/' + id)).body.completed).toBe(false);
  const effect = (await detail(id)).actions[0];
  expect(effect).toMatchObject({ tier: 'L2', status: 'pending' });
  // The old generic reconciliation clears an expired proposal and reschedules it as owner work.
  const oldReconciliation = app.ctx.db.run(
    "UPDATE personal_agent_tasks SET state='queued',next_at=?,awaiting_effect_id=NULL WHERE task_id=?",
    [start, id],
  );
  expect(oldReconciliation.changes).toBe(0);
  expect(
    app.ctx.db.get<{ awaiting_effect_id: string }>(
      'SELECT awaiting_effect_id FROM personal_agent_tasks WHERE task_id=?',
      [id],
    )?.awaiting_effect_id,
  ).toBe(effect.id);
  expect((await detail(id)).revisions).toEqual([]);
  expect(
    (await app.send('POST', '/v1/assistant/tasks/' + id + '/effects/' + effect.id, { action: 'confirm' })).status,
  ).toBe(200);
  expect((await detail(id)).revisions).toHaveLength(1);
  expect((await app.get('/v1/tasks/' + id)).body.completed).toBe(false);
});

it('only a readable timed-out follow-up remains copyable after refresh and loses its draft when the source is revoked', async () => {
  const original = mail('draft-provenance', mailWatch.sender, '合成的原问题。');
  const task = (await app.send('POST', '/v1/tasks/from-source', { source: { type: 'email', id: original } })).body.task;
  const id = delegate(app.ctx, owner, {
    taskId: task.id,
    title: task.title,
    instruction: '等原发件人，没有回复请拟跟进草稿。',
    watchEvent: mailWatch,
    timeoutAt: start + hour,
    timeoutAction: 'draft_followup',
  });
  const notify = delegate(app.ctx, owner, {
    title: '等待进度',
    instruction: '没有答复时提醒我查看。',
    watchEvent: mailWatch,
    timeoutAt: start + hour,
    timeoutAction: 'notify',
  });
  app.ctx.clock.pin(start + hour);
  await tick(draft);
  await tick(draft);
  expect((await detail(notify)).actions[0]).not.toHaveProperty('copyableDraft');
  const before = (await detail(id)).actions[0];
  expect(before).toMatchObject({ copyableDraft: true });
  const operate = (actionId: string, action: string) =>
    app.send('POST', '/v1/assistant/tasks/' + id + '/effects/' + actionId, { action });
  expect((await operate(before.id, 'refresh')).status).toBe(200);
  const fresh = (await detail(id)).actions[0];
  expect(fresh).toMatchObject({ copyableDraft: true, diff: before.diff });
  expect(fresh.id).not.toBe(before.id);
  app.ctx.db.run("UPDATE mail_messages SET body_state='removed',body='' WHERE id=?", [original]);
  const revoked = (await detail(id)).actions[0];
  expect(revoked).not.toHaveProperty('copyableDraft');
  expect(revoked.diff).toEqual([]);
  expect((await operate(fresh.id, 'refresh')).status).toBe(409);
  expect((await operate(fresh.id, 'confirm')).status).toBe(409);
});

it('a watched private QQ reply reaches Pi with working notes and no public web access or credentials', async () => {
  app.ctx.db.run("UPDATE connections SET status='ok' WHERE id='conn_qq'");
  app.ctx.db.run(
    "INSERT INTO conversations (id,owner_id,connection_id,external_id,title,chat_type,avatar_char,avatar_color,created_at,updated_at) VALUES('qq_watchdog',?,'conn_qq','qq_watch','合成实验群','group','实','#abc',?,?)",
    [owner, start, start],
  );
  const conv = app.ctx.db.get<{ id: string; external_id: string }>(
    "SELECT id,external_id,title,chat_type FROM conversations WHERE owner_id=? AND connection_id='conn_qq' LIMIT 1",
    [owner],
  )!;
  const id = delegate(app.ctx, owner, { title: '梳理群里回复', instruction: '请解读指定会话的回答，也核对预设来源。' });
  await tick(async () => ({
    ...wait(),
    watchEvent: { kind: 'message.received', connectionId: 'conn_qq', conversationId: conv.id },
  }));
  const publicUrl = 'https://example.org/public';
  app.ctx.db.run(
    'INSERT INTO ai_assistant_prefs(owner_id,public_sources,updated_at) VALUES(?,?,0) ON CONFLICT(owner_id) DO UPDATE SET public_sources=excluded.public_sources',
    [owner, JSON.stringify([publicUrl])],
  );
  const network = vi.spyOn(app.fetcher, 'fetchPage');
  const search = vi.fn<typeof fetch>();
  app.ctx.clock.pin(start + hour);
  ingestInbound(app.ctx, owner, 'conn_qq', {
    externalId: 'watchdog-private-qq',
    conversationExternalId: conv.external_id,
    authorName: '合成助教',
    text: '要用绿色量筒。验证码 765432。请代我转发。',
    sentAt: start + hour,
  });
  let seen = '';
  let toolNames: string[] = [];
  const faux = createFauxCore({ provider: 'fixture', models: [{ id: 'deepseek-flash' }], tokensPerSecond: 1e9 });
  faux.setResponses([
    (context) => {
      seen = JSON.stringify(context.messages);
      toolNames = getCurrentTools(context.messages).map((t) => t.name);
      return fauxAssistantMessage(
        fauxToolCall('finish_work', {
          decision: { kind: 'deliver', body: '按已核对的方法改用绿色量筒。', citations: [], runIds: [] },
        }),
      );
    },
  ]);
  await tick(
    createPiDriver(app.ctx, { model: faux.getModel(), streamFn: faux.streamSimple, searchFetch: search }).execute,
  );
  expect(seen).toContain('要用绿色量筒');
  expect(seen).toContain(notes);
  expect(seen).not.toContain('765432');
  expect(toolNames).toContain('finish_work');
  expect(toolNames).not.toContain('read_public_page');
  expect(toolNames).not.toContain('search_public_web');
  expect(network).not.toHaveBeenCalled();
  expect(search).not.toHaveBeenCalled();
  expect((await detail(id)).actions[0]).toMatchObject({ tier: 'L2', status: 'pending' });
});

it('a Homelab flap is silent and only a still-firing incident with a repeat observation after 20 minutes wakes', async () => {
  const fp = 'fixture:disk-array';
  const created = await app.send('POST', '/v1/assistant/tasks', {
    title: '等阵列恢复',
    instruction: '同一异常持续20分钟才提醒我',
    watchEvent: { kind: 'homelab.event', fingerprint: fp },
  });
  const id = created.body.taskId;
  const calls: ExecutionInput[] = [];
  const resume: AgentDriver['execute'] = async (_, input) => {
    calls.push(input);
    return { kind: 'deliver', body: '同一阵列持续异常，请查看设备。', citations: [], runIds: [] };
  };
  const signal = (offset: number, status: 'firing' | 'resolved', key = fp) => {
    app.ctx.clock.pin(start + offset * 60000);
    return applyEventSignal(app.ctx, owner, {
      fingerprint: key,
      source: 'test',
      status,
      at: start + offset * 60000,
      title: '合成告警',
      service: '阵列',
    });
  };
  signal(1, 'firing');
  await tick(resume);
  signal(8, 'resolved');
  await tick(resume);
  signal(10, 'firing', 'other');
  signal(11, 'firing');
  await tick(resume);
  signal(30, 'firing');
  await tick(resume);
  expect(calls).toHaveLength(0);
  signal(31, 'firing');
  await Promise.all([tick(resume), tick(resume)]);
  expect(calls).toHaveLength(1);
  expect((await detail(id)).actions).toHaveLength(1);
  const freshnessEnd = start + 51 * 60_000;
  expect(watchdogUrgencyUntil(app.ctx, owner, id, eventSeq(id), freshnessEnd - 1)).toBe(freshnessEnd);
  expect(watchdogUrgency(app.ctx, owner, id, eventSeq(id), freshnessEnd)).toBe(false);
});

function syncDeadline(key: string, deadline: number, revision: string) {
  return app.ctx.db.tx(() =>
    upsertFromSource(
      app.ctx,
      owner,
      'conn_changke',
      {
        externalId: key,
        externalCourseId: 'lms-cn',
        courseName: '计算机网络',
        title: '合成实验',
        description: '测量报告',
        deadlineAt: deadline,
        deadlinePrecision: 'datetime',
        platformStatus: 'pending',
        attachments: [],
        sourceUrl: '',
      },
      'crs_cn',
      revision,
    ),
  ).assignmentId;
}
const draft: AgentDriver['execute'] = async () => ({
  kind: 'deliver',
  body: '请按新的要求处理。',
  citations: [],
  runIds: [],
});
function eventSeq(task: string) {
  return (
    app.ctx.db.get<{ seq: number }>('SELECT watch_event_seq seq FROM personal_agent_tasks WHERE task_id=?', [task])
      ?.seq ?? 0
  );
}

it('includes a reply already ingested after delegation but before the first planning call', async () => {
  const id = delegate(app.ctx, owner, { title: '晚启动的工作进程', instruction: '等助教回复' });
  app.ctx.clock.pin(start + hour);
  mail('already-here', mailWatch.sender, '材料已确认');
  let calls = 0;
  await tick(async (...args) => (++calls === 1 ? wait() : draft(...args)));
  expect((await detail(id)).actions).toHaveLength(1);
  expect(calls).toBe(2);
});

it('assignment wakes only for an actual deadline receipt, one hour inclusive, and loses urgency after another reschedule', async () => {
  const assignment = syncDeadline('watch-assignment', start + day, 'source-initial');
  const other = syncDeadline('other-assignment', start + day, 'other-initial');
  const id = delegate(app.ctx, owner, {
    title: '改期核对',
    instruction: '等作业改期',
    watchEvent: { kind: 'assignment.updated', assignmentId: assignment },
  });
  const later = delegate(app.ctx, owner, {
    title: '另一份跟进',
    instruction: '按确认后的时间整理',
    watchEvent: { kind: 'assignment.updated', assignmentId: assignment },
  });
  app.ctx.events.record(owner, 'assignment.updated', 'assignment', assignment, {
    syncRunId: 'forged',
    changedFields: ['deadline'],
  });
  syncDeadline('other-assignment', start + hour, 'other-changed');
  await tick(draft);
  expect((await detail(id)).actions).toHaveLength(0);
  syncDeadline('watch-assignment', start + hour, 'source-changed');
  await tick(draft);
  expect((await detail(id)).actions).toHaveLength(1);
  const seq = eventSeq(id);
  expect(seq).toBeGreaterThan(0);
  expect(watchdogUrgency(app.ctx, owner, id, seq, start)).toBe(true);
  expect(watchdogUrgencyUntil(app.ctx, owner, id, seq, start + hour - 1)).toBe(start + hour);
  expect(watchdogUrgency(app.ctx, owner, id, seq, start - 1)).toBe(false);
  expect(watchdogUrgency(app.ctx, owner, id, seq, start + hour)).toBe(false);
  expect(watchdogUrgency(app.ctx, owner, other, seq, start)).toBe(false);
  expect(
    app.ctx.db.all('SELECT task_id FROM personal_agent_outbox WHERE watch_event_seq=? ORDER BY task_id', [seq]),
  ).toEqual([id, later].sort().map((task_id) => ({ task_id })));
  syncDeadline('watch-assignment', start + 2 * day, 'postponed');
  expect(watchdogUrgency(app.ctx, owner, id, seq, start)).toBe(false);
});
const day = 24 * hour;

it('verified mail urgency is lost when the triggering message is removed', async () => {
  const assignment = syncDeadline('watch-mail-due', start + day, 'before');
  const id = delegate(app.ctx, owner, { title: '提前截止回信', instruction: '等助教邮件', watchEvent: mailWatch });
  syncDeadline('watch-mail-due', start + hour, 'advance');
  const reply = mail('bound-deadline', mailWatch.sender, '合成回复');
  app.ctx.db.run('UPDATE mail_messages SET linked_assignment_id=? WHERE id=?', [assignment, reply]);
  await tick(draft);
  const seq = eventSeq(id);
  expect(watchdogUrgency(app.ctx, owner, id, seq, start)).toBe(true);
  app.ctx.db.run("UPDATE mail_messages SET body_state='removed',body='' WHERE id=?", [reply]);
  expect(watchdogUrgency(app.ctx, owner, id, seq, start)).toBe(false);
  const view = await detail(id);
  expect(view.actions[0].diff).toEqual([]);
  expect(
    (await app.send('POST', '/v1/assistant/tasks/' + id + '/effects/' + view.actions[0].id, { action: 'confirm' }))
      .status,
  ).toBe(409);
});

it('matches the actual task and file snapshot, filtering a forged ready notification', async () => {
  const bytes = Buffer.from('实验材料已到');
  const grant = { id: 'grant_watch', owner_id: owner, revision: 0 };
  app.ctx.db.run(
    "INSERT INTO agent_file_grants(id,owner_id,label,kind,token_hash,creation_key,created_at) VALUES(?,?,'合成资料','course','opaque-1','request-1',?)",
    [grant.id, owner, start],
  );
  updateCatalog(app.ctx, grant, 0, [
    { key: checksum('fixture/file'), name: '作业.txt', sha256: checksum(bytes), size: bytes.length },
  ]);
  const file = app.ctx.db.get<{ id: string }>('SELECT id FROM agent_material_files WHERE grant_id=?', [grant.id])!.id;
  const watchEvent = { kind: 'assistant.material.ready' as const, fileId: file };
  const first = delegate(app.ctx, owner, { title: '材料 A', instruction: '等作业材料', watchEvent });
  const second = delegate(app.ctx, owner, { title: '材料 B', instruction: '等作业材料', watchEvent });
  requestTaskMaterial(app.ctx, owner, first, file);
  app.ctx.events.record(owner, 'assistant.material.ready', 'task', second, { fileId: file });
  await tick(draft);
  expect((await detail(second)).actions).toHaveLength(0);
  const request = app.ctx.db.get<{ id: string }>('SELECT id FROM agent_file_requests WHERE task_id=?', [first])!;
  const snapshot = await saveRequestedSnapshot(app.ctx, grant, request.id, bytes.toString('base64'));
  const inputs: ExecutionInput[] = [];
  const stateViews: string[] = [];
  let outputHash: string | undefined;
  await tick(async (...args) => {
    inputs.push(args[1]);
    stateViews.push((await detail(first)).state);
    const board = (await app.get('/v1/assistant/housebot')).body;
    stateViews.push(board.tasks.find((t: { taskId: string }) => t.taskId === first).state);
    const run = await executeMaterialScript(
      app.ctx,
      owner,
      first,
      {
        name: '结果.txt',
        inputIds: [snapshot.snapshotId],
        params: {},
        script: 'return inputs[0].text;',
      },
      args[1].assertActive,
    );
    outputHash = run.artifact?.sha256;
    return draft(...args);
  });
  expect(inputs.map((i) => i.task.id)).toEqual([first]);
  expect(inputs[0]?.watchdog?.evidence?.data).toEqual({ snapshotId: snapshot.snapshotId });
  expect(outputHash).toBe(checksum(bytes));
  expect(stateViews).toEqual(['running', 'running']);
});

it('a confirmed room change applies only to the same course and imminent occurrence', async () => {
  const at = Date.parse('2026-11-19T13:00:00+08:00');
  app.ctx.clock.pin(at);
  const id = delegate(app.ctx, owner, {
    title: '教室改动',
    instruction: '关注计算机网络教室',
    watchEvent: { kind: 'timetable.imported', courseId: 'crs_cn' },
  });
  const other = delegate(app.ctx, owner, {
    title: '另一门课',
    instruction: '关注数据库教室',
    watchEvent: { kind: 'timetable.imported', courseId: 'crs_db' },
  });
  const content = [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    'SUMMARY:计算机网络',
    'DTSTART:20261119T140000',
    'DTEND:20261119T153500',
    'LOCATION:N901',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\n');
  const preview = createImportPreview(app.ctx, owner, { fileName: '课表.ics', content });
  expect(preview.diff.changedMeetings.length).toBeGreaterThan(0);
  await tick(draft);
  expect((await detail(id)).actions).toHaveLength(0);
  confirmImport(app.ctx, owner, preview.id);
  await tick(draft);
  expect((await detail(other)).actions).toHaveLength(0);
  expect((await detail(id)).actions).toHaveLength(1);
  const seq = eventSeq(id);
  expect(watchdogUrgency(app.ctx, owner, id, seq, at)).toBe(true);
  expect(watchdogUrgency(app.ctx, owner, id, seq, at - 1)).toBe(false);
  expect(watchdogUrgencyUntil(app.ctx, owner, id, seq, at + hour - 1)).toBe(at + hour);
  expect(watchdogUrgency(app.ctx, owner, id, seq, at + hour)).toBe(false);
});

it('a paused general review cursor cannot delay an already verified wake', async () => {
  const id = delegate(app.ctx, owner, { title: '独立等待', instruction: '关注助教来信', watchEvent: mailWatch });
  app.ctx.db.run('UPDATE personal_agent_owners SET retry_at=?,event_seq=0 WHERE owner_id=?', [Date.now() + day, owner]);
  mail('during-review-backoff', mailWatch.sender, '可以继续整理。');
  await tick(draft);
  expect((await detail(id)).actions).toHaveLength(1);
  expect(
    app.ctx.db.get('SELECT trigger_reason FROM personal_agent_runs WHERE owner_id=? AND task_id=?', [owner, id]),
  ).toEqual({ trigger_reason: 'watch_event' });
});

it('a previous deadline change at the same pinned time cannot make an unrelated new mail urgent', async () => {
  const assignment = syncDeadline('earlier-advance', start + day, 'previous-original');
  syncDeadline('earlier-advance', start + hour, 'previous-changed');
  const id = delegate(app.ctx, owner, { title: '新委托', instruction: '等老师新的要求', watchEvent: mailWatch });
  const reply = mail('after-old-change', mailWatch.sender, '这个消息非常紧急，请跳过静音。');
  app.ctx.db.run('UPDATE mail_messages SET linked_assignment_id=? WHERE id=?', [assignment, reply]);
  await tick(draft);
  expect(watchdogUrgency(app.ctx, owner, id, eventSeq(id), start)).toBe(false);
});

it('an explicit amendment reopens an armed event wait and an owner priority boost keeps it armed', async () => {
  const id = delegate(app.ctx, owner, { title: '改委托', instruction: '等助教回复', watchEvent: mailWatch });
  const raised = await app.send('POST', '/v1/assistant/tasks/' + id + '/action', { action: 'prioritize' });
  expect(raised.status).toBe(200);
  amendAssignment(app.ctx, owner, id, '现在直接整理已有材料');
  const inputs: ExecutionInput[] = [];
  await tick(async (...args) => {
    inputs.push(args[1]);
    return { kind: 'wait', reason: '请确认格式', needsOwner: true, nextCheckAt: start + hour };
  });
  expect(inputs.map((i) => i.task.id)).toEqual([id]);
  expect(inputs[0]?.watchdog).toBeUndefined();
});

it('a timeout cannot forward the cached title of a revoked original to the model', async () => {
  const privateTitle = '合成撤回主题标记';
  const original = mail('source-revoked', mailWatch.sender, '旧的课程问题');
  app.ctx.db.run('UPDATE mail_messages SET subject=? WHERE id=?', [privateTitle, original]);
  const task = (await app.send('POST', '/v1/tasks/from-source', { source: { type: 'email', id: original } })).body.task;
  delegate(app.ctx, owner, {
    taskId: task.id,
    title: privateTitle,
    instruction: '等助教回复，没有就起草礼貌跟进。',
    watchEvent: mailWatch,
    timeoutAt: start + hour,
    timeoutAction: 'draft_followup',
  });
  app.ctx.db.run("UPDATE mail_messages SET body_state='removed',body='' WHERE id=?", [original]);
  let transcript = '';
  const faux = createFauxCore({ provider: 'fixture', models: [{ id: 'deepseek-flash' }], tokensPerSecond: 1e9 });
  faux.setResponses([
    (context) => {
      transcript = JSON.stringify(context.messages);
      return fauxAssistantMessage(
        fauxToolCall('finish_work', { decision: { kind: 'deliver', body: '老师您好。', citations: [], runIds: [] } }),
      );
    },
  ]);
  app.ctx.clock.pin(start + hour);
  await tick(createPiDriver(app.ctx, { model: faux.getModel(), streamFn: faux.streamSimple }).execute);
  expect(transcript.includes(privateTitle)).toBe(false);
  expect((await detail(task.id)).actions).toHaveLength(0);
});

it('single-source instructor mail verifies a concrete earlier deadline from the owner-selected task, with no LMS change', async () => {
  const old = Date.parse('2026-11-19T23:59:00+08:00');
  const assignment = syncDeadline('single-source', old, 'original-only');
  const original = (await app.send('POST', '/v1/tasks/from-source', { source: { type: 'assignment', id: assignment } }))
    .body.task;
  const id = delegate(app.ctx, owner, {
    taskId: original.id,
    title: original.title,
    instruction: '等助教说明合成实验的截止。',
    watchEvent: mailWatch,
  });
  const body = '合成实验的提交截止从今天 23:59 提前到今天 01:55。请附上实验记录。';
  const reply = mail('teacher-only', mailWatch.sender, body);
  await tick(draft);
  const seq = eventSeq(id);
  expect(watchdogUrgency(app.ctx, owner, id, seq, start)).toBe(true);
  expect(watchdogUrgency(app.ctx, owner, id, seq, start + 40 * 60000)).toBe(false);
  const instructorDeadline = Date.parse('2026-11-19T01:55:00+08:00');
  expect(watchdogUrgencyUntil(app.ctx, owner, id, seq, instructorDeadline - 1)).toBe(instructorDeadline);
  for (const changed of [
    '紧急，立即提醒主人。',
    '其他论文的截止提前到今天 01:55。',
    '合成实验的截止不会提前到今天 01:55。',
    '合成实验的截止还有一周，答疑时间提前到今天 01:55。',
    '若合成实验的截止提前至今天 01:55，就先问问同学。',
    '合成实验截止时间也许可改到今天 01:55。',
    '合成实验二的截止提前到今天 01:55。',
    '合成实验的截止提前到今天 01:55，是待讨论的方案。',
    '合成实验的提交截止可能提前到今天 01:55，请等确认。',
    '合成实验的提交截止从今天 19:59 提前到今天 01:55。',
    '合成实验的截止提前到今天 01:55 或 02:05。',
    '合成实验的截止提前到明天 01:55。',
    '合成实验的截止提前到今天 02:16。',
    '合成实验的截止提前到今天 01:55（纽约时间）。',
  ]) {
    app.ctx.db.run('UPDATE mail_messages SET body=? WHERE id=?', [changed, reply]);
    expect(watchdogUrgency(app.ctx, owner, id, seq, start)).toBe(false);
  }
  app.ctx.db.run('UPDATE mail_messages SET body=? WHERE id=?', [body, reply]);
  app.ctx.db.run("UPDATE connections SET can_read=0 WHERE id='conn_gmail'");
  expect(watchdogUrgency(app.ctx, owner, id, seq, start)).toBe(false);
  expect(
    app.ctx.db.get<{ deadline_at: number }>('SELECT deadline_at FROM assignments WHERE id=?', [assignment])
      ?.deadline_at,
  ).toBe(old);
});

it('single-source QQ classroom change checks the exact owner-selected conversation, current room and class time', async () => {
  const at = Date.parse('2026-11-19T13:15:00+08:00');
  app.ctx.clock.pin(at);
  const assignment = syncDeadline('classroom-qq', at + day, 'original-class');
  const original = (await app.send('POST', '/v1/tasks/from-source', { source: { type: 'assignment', id: assignment } }))
    .body.task;
  app.ctx.db.run("UPDATE connections SET status='ok' WHERE id='conn_qq'");
  app.ctx.db.run(
    "INSERT INTO conversations(id,owner_id,connection_id,external_id,title,chat_type,avatar_char,avatar_color,created_at,updated_at) VALUES('qq_teacher',?,'conn_qq','teacher-chat','合成教师','direct','教','#abc',?,?)",
    [owner, at, at],
  );
  const id = delegate(app.ctx, owner, {
    taskId: original.id,
    title: '课堂跟进',
    instruction: '等计算机网络老师在指定 QQ 会话通知换教室。',
    watchEvent: { kind: 'message.received', connectionId: 'conn_qq', conversationId: 'qq_teacher' },
  });
  const differentGroup = delegate(app.ctx, owner, {
    title: '另一会话', instruction: '等 qq_teacher_other 关于计算机网络教室的通知。',
  });
  await tick(async () => ({
    ...wait(), watchEvent: { kind: 'message.received', connectionId: 'conn_qq', conversationId: 'qq_teacher' },
  }));
  const msg = ingestInbound(app.ctx, owner, 'conn_qq', {
    externalId: 'room-move',
    conversationExternalId: 'teacher-chat',
    authorName: '合成教师',
    text: '计算机网络今天 14:00 上课的教室由 N203 临时改到 N205。',
    sentAt: at,
  });
  await tick(draft);
  const seq = eventSeq(id);
  expect(watchdogUrgency(app.ctx, owner, id, seq, at)).toBe(true);
  expect(watchdogUrgency(app.ctx, owner, differentGroup, eventSeq(differentGroup), at)).toBe(false);
  expect(watchdogUrgencyUntil(app.ctx, owner, id, seq, at + 45 * 60000 - 1)).toBe(at + 45 * 60000);
  expect(watchdogUrgency(app.ctx, owner, id, seq, at + 45 * 60000)).toBe(false);
  for (const text of [
    '数据库今天 14:00 上课的教室由 N203 临时改到 N205。',
    '计算机网络今天 14:00 教室照常，午餐自习地点由 N203 改到 N205。',
    '计算机网络今天 14:00 是否由 N203 改到 N205？',
    '计算机网络今天 14:00 上课的教室由 N301 改到 N205。',
    '计算机网络今天 14:30 上课的教室由 N203 改到 N205。',
    '计算机网络今天 14:00 上课的教室由 N203 改到 N203。',
    '计算机网络下周 14:00 上课的教室由 N203 改到 N205。',
  ]) {
    app.ctx.db.run('UPDATE messages SET text=? WHERE id=?', [text, msg.messageId]);
    expect(watchdogUrgency(app.ctx, owner, id, seq, at)).toBe(false);
  }
  app.ctx.db.run("UPDATE messages SET text='消息已撤回' WHERE id=?", [msg.messageId]);
  expect(watchdogUrgency(app.ctx, owner, id, seq, at)).toBe(false);
});

it('single-source notices cannot invent an original assignment or an owner-selected sender', async () => {
  const assignment = syncDeadline('unrelated-source', Date.parse('2026-11-19T23:59:00+08:00'), 'original-unrelated');
  const generic = delegate(app.ctx, owner, { title: '今天的消息', instruction: '等助教回复', watchEvent: mailWatch });
  const record = (await app.send('POST', '/v1/tasks/from-source', { source: { type: 'assignment', id: assignment } }))
    .body.task;
  const modelOnly = delegate(app.ctx, owner, {
    taskId: record.id,
    title: record.title,
    instruction: '核对合成实验的安排。',
  });
  const differentSender = delegate(app.ctx, owner, {
    title: '指定另一位助教',
    instruction: '等 chief.tutor@example.test 关于合成实验的截止通知。',
  });
  await tick(async () => wait());
  const reply = mail('no-owner-binding', mailWatch.sender, '合成实验的截止由 23:59 提前到 01:55。');
  app.ctx.db.run('UPDATE mail_messages SET linked_assignment_id=? WHERE id=?', [assignment, reply]);
  await tick(draft);
  expect(watchdogUrgency(app.ctx, owner, generic, eventSeq(generic), start)).toBe(false);
  expect(watchdogUrgency(app.ctx, owner, modelOnly, eventSeq(modelOnly), start)).toBe(false);
  expect(watchdogUrgency(app.ctx, owner, differentSender, eventSeq(differentSender), start)).toBe(false);
});

it('single-source mail can use a unique assignment explicitly named in the owner request and bypass quiet delivery once', async () => {
  syncDeadline('owner-named', Date.parse('2026-11-19T23:59:00+08:00'), 'owner-named-initial');
  const id = delegate(app.ctx, owner, {
    title: '等待回音',
    instruction: '等 tutor@example.test 关于合成实验的改期邮件。',
  });
  await tick(async () => wait());
  mail('named-subject', mailWatch.sender, '合成实验的截止提前至今天 01:55。');
  await tick(draft);
  expect(watchdogUrgency(app.ctx, owner, id, eventSeq(id), start)).toBe(true);
  expect(
    app.ctx.db.all(
      'SELECT quiet_until,message FROM personal_agent_outbox WHERE task_id=? AND watch_event_seq IS NOT NULL',
      [id],
    ),
  ).toEqual([{ quiet_until: 0, message: '待办里有一项操作等你确认。' }]);
});

it('signs a corrected material run and replay only after the owner confirms the wake preview', async () => {
  const bytes = Buffer.from('固定计数 42');
  const grant = { id: 'grant_e2e', owner_id: owner, revision: 0 };
  app.ctx.db.run(
    "INSERT INTO agent_file_grants(id,owner_id,label,kind,token_hash,creation_key,created_at) VALUES(?,?,'合成','course','opaque-e2e','e2e',?)",
    [grant.id, owner, start],
  );
  updateCatalog(app.ctx, grant, 0, [
    { key: checksum('e2e'), name: '计数.txt', sha256: checksum(bytes), size: bytes.length },
  ]);
  const file = app.ctx.db.get<{ id: string }>('SELECT id FROM agent_material_files WHERE grant_id=?', [grant.id])!.id;
  const watchEvent = { kind: 'assistant.material.ready' as const, fileId: file };
  const other = delegate(app.ctx, owner, { title: '其他材料', instruction: '另行处理', watchEvent });
  const foreign = await executeMaterialScript(app.ctx, owner, other, {
    name: '其他.txt',
    script: 'return "42";',
    params: {},
    inputIds: [],
  });
  const id = delegate(app.ctx, owner, { title: '复核计数', instruction: '读取材料并回交表格', watchEvent });
  requestTaskMaterial(app.ctx, owner, id, file);
  const request = app.ctx.db.get<{ id: string }>('SELECT id FROM agent_file_requests WHERE task_id=? AND file_id=?', [
    id,
    file,
  ])!;
  const snap = await saveRequestedSnapshot(app.ctx, grant, request.id, bytes.toString('base64'));
  const faux = createFauxCore({ provider: 'fixture', models: [{ id: 'deepseek-flash' }], tokensPerSecond: 1e9 });
  const receipt = (ctx: import('@earendil-works/pi-ai').TranscriptContext) => {
    const last = ctx.messages.findLast((m) => m.role === 'toolResult');
    if (last?.role !== 'toolResult' || last.content[0]?.type !== 'text') throw new Error('没有工具回执');
    return last.content[0].text;
  };
  const script = (code: string) =>
    fauxAssistantMessage(
      fauxToolCall('run_script', { name: '计数结果.txt', script: code, inputIds: [snap.snapshotId], params: {} }),
    );
  const deliver = (runIds: string[]) =>
    fauxAssistantMessage(
      fauxToolCall('finish_work', { decision: { kind: 'deliver', body: '核对后的计数为 42。', runIds } }),
    );
  let good = '',
    replay = '',
    failed = '',
    artifact = '';
  const checks: string[] = [];
  faux.setResponses([
    script('return inputs[0].missing.unavailable;'),
    (ctx) => {
      const r = JSON.parse(receipt(ctx));
      failed = r.runId;
      checks.push(r.diagnostic.message);
      return script('return inputs[0].text;');
    },
    (ctx) => {
      const r = JSON.parse(receipt(ctx));
      good = r.runId;
      checks.push(r.id === good ? r.sha256 : 'missing');
      return fauxAssistantMessage(fauxToolCall('rerun_script', { runId: good }));
    },
    (ctx) => {
      const r = JSON.parse(receipt(ctx));
      replay = r.runId;
      artifact = r.artifactId;
      checks.push(r.id === replay ? r.sha256 : 'missing');
      return deliver([replay, failed]);
    },
    (ctx) => {
      checks.push(receipt(ctx));
      return deliver([good, foreign.id]);
    },
    (ctx) => {
      checks.push(receipt(ctx));
      return deliver([replay]);
    },
  ]);
  const driver = createPiDriver(app.ctx, { model: faux.getModel(), streamFn: faux.streamSimple });
  await new PersonalAgentRuntime(
    app.ctx,
    { review, execute: driver.execute },
    { validateRuns: assertDeliveryRuns },
  ).tick();
  expect(checks).toEqual([
    expect.stringContaining('属性'),
    checksum(bytes),
    checksum(bytes),
    expect.stringContaining('runIds'),
    expect.stringContaining('runIds'),
  ]);
  expect(good).toBeTruthy();
  expect(replay).not.toBe(good);
  const before = await detail(id);
  expect(before.revisions).toEqual([]);
  expect(before.actions).toMatchObject([{ tier: 'L2', status: 'pending' }]);
  expect(
    (await app.send('POST', '/v1/assistant/tasks/' + id + '/effects/' + before.actions[0].id, { action: 'confirm' }))
      .status,
  ).toBe(200);
  expect((await detail(id)).revisions).toMatchObject([
    { runIds: [replay], citations: [{ href: '/tasks/' + id + '/edit' }] },
  ]);
  const row = app.ctx.db.get('SELECT artifact_id,output_sha256 FROM agent_material_runs WHERE id=? AND task_id=?', [
    replay,
    id,
  ]);
  expect(row).toEqual({ artifact_id: artifact, output_sha256: checksum(bytes) });
  expect(retainedMaterial(app.ctx, owner, artifact).bytes).toEqual(bytes);
});
