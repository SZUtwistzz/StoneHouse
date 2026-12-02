import { createECDH, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFauxCore, fauxAssistantMessage, fauxToolCall, getCurrentTools } from '@earendil-works/pi-ai';
import { expect, it, onTestFinished, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import type { ModelClient } from '../src/connectors/ai/model.js';
import type { MailGateway, MailHeader } from '../src/connectors/mail/types.js';
import { StaticContentFetcher } from '../src/connectors/web/fetcher.js';
import { sha256 } from '../src/platform/crypto.js';
import { seedDemo1119 } from '../src/scenarios/demo-1119.js';
import { syncMailConnection } from '../src/modules/mail/sync.js';
import { ingestInbound } from '../src/modules/messaging/service.js';
import { upsertFromSource } from '../src/modules/campus/assignments.js';
import { readPersonal } from '../src/modules/ai/personal-reads.js';
import { ensureAssignment, amendAssignment } from '../src/modules/personal-agent/store.js';
import { createPiDriver } from '../src/modules/personal-agent/pi.js';
import type { AgentDriver } from '../src/modules/personal-agent/protocol.js';
import { PersonalAgentRuntime } from '../src/modules/personal-agent/runtime.js';
import { isNeutralAssistantNotice } from '../src/modules/ops/assistant-push.js';

const owner = 'own_demo',
  hour = 3_600_000;
const bj = (date: string, time: string) => Date.parse(date + 'T' + time + ':00+08:00');
const start = bj('2026-11-18', '08:00'),
  evening = bj('2026-11-19', '23:30'),
  urgent = bj('2026-11-20', '01:15');
const dream = bj('2026-11-20', '04:00'),
  morning = bj('2026-11-20', '07:30');
const bodyText = '本次实验截止已提前至 01:55，附录要有接线图。';
const syntheticSecret = 'p1-fixture-' + 'private-value';
const workNote = '上次已经列过器材清单';
const conclusion = '保留器材清单，01:55 前补上接线图再提交。';
const followup = '老师您好，想跟进上次咨询的实验要求。您方便时请指点，谢谢。';
type EvidenceRow = { id: string; domain: string; excerpt: string };
type Job = { id: string; lease: string; taskId?: string; target?: string; message: string; immediateOnly?: boolean; sendBefore?: number };

it('replays 48 Beijing hours through the inbound stores, worker, consent, device relay and morning report', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'housebot-p1-replay-'));
  const deviceKey = createECDH('prime256v1').generateKeys().toString('base64url');
  const relayToken = randomBytes(32).toString('base64url'),
    session = randomUUID();
  const headers: MailHeader[] = [];
  const readBody = vi.fn(async () => ({
    body: bodyText + ' 验证码 845921。api_key=' + syntheticSecret,
    attachments: [],
  }));
  const mail: MailGateway = {
    sync: async () => ({ snapshot: false, removed: [], messages: headers, cursor: 'replay' }),
    readBody,
    verifyImap: async () => {},
    exchangeGoogle: async () => {
      throw Error('unused');
    },
    revokeGoogle: async () => {
      throw Error('unused');
    },
  };
  const readDomains = new Set<string>(),
    secrets: string[] = [];
  // Only the external model transport is replaced. Both clients return usage through the normal owner budget.
  const model: ModelClient = {
    name: 'deepseek',
    available: true,
    async generate(req) {
      const { records } = JSON.parse(req.user) as { records: EvidenceRow[] };
      let output: unknown;
      if (req.task === 'housebot_dreaming_select') {
        records.forEach((r) => readDomains.add(r.domain));
        const left = records.find((r) => r.excerpt.includes('实验索引甲')),
          right = records.find((r) => r.excerpt.includes('实验索引乙'));
        output = { candidates: left && right ? [{ kind: 'knowledge_link', evidenceIds: [left.id, right.id] }] : [] };
      } else if (req.task === 'housebot_dreaming_extract') {
        output = {
          when: '准备实验附件时',
          action: '把私藏索引中的接线顺序和实验日志对照，再核对提交清单。',
          confidence: 0.94,
          support: records.map((r) => ({
            id: r.id,
            quote: r.excerpt.includes('实验索引甲') ? '实验索引甲' : '实验索引乙',
          })),
        };
      } else throw Error('Unexpected model task ' + req.task);
      if (/845921|639472/.test(req.user) || req.user.includes(syntheticSecret)) secrets.push(req.task);
      return {
        output: req.schema.parse(output),
        model: 'deepseek-flash',
        inputTokens: 4096,
        outputTokens: 96,
        latencyMs: 1,
      };
    },
  };
  const host = 'p1-replay.example.test';
  const cfg = loadConfig(
    { NODE_ENV: 'test', LOG_LEVEL: 'silent', CREDENTIALS_KEY: randomBytes(32).toString('base64') },
    {
      databasePath: join(dir, 'isolated.db'),
      ownerTotp: 'A'.repeat(32),
      cookieSecure: true,
      devRoutesEnabled: false,
      devAutoLogin: false,
    },
  );
  const fetcher = new StaticContentFetcher(),
    publicRead = vi.spyOn(fetcher, 'fetchPage'),
    publicSearch = vi.fn(async () => {
      throw Error('unexpected public search');
    });
  const inbox = await buildApp(cfg, { mail });
  const service = await buildApp(cfg, {
    model,
    assistantMailReader: { readBody },
    fetcher,
    assistantLabOrigin: 'https://' + host,
    pushConfig: () => ({ publicKey: deviceKey, tokenHash: sha256(relayToken) }),
  });
  onTestFinished(async () => {
    await service.close();
    await inbox.close();
    await rm(dir, { recursive: true, force: true });
  });
  const { ctx, app } = service,
    db = ctx.db;
  await seedDemo1119(ctx);
  const pin = (at: number) => {
    ctx.clock.pin(at);
    inbox.ctx.clock.pin(at);
  };
  pin(start);
  db.run(
    "INSERT INTO sessions(id,owner_id,token_hash,kind,device_name,created_at,last_seen_at,second_factor_verified) VALUES('p1_session',?,?,'device','test',0,0,1)",
    [owner, sha256(session)],
  );
  const api = async (method: 'GET' | 'PUT' | 'POST', url: string, payload?: object) => {
    const res = await app.inject({
      method,
      url,
      payload,
      headers: { host, authorization: 'Bearer ' + session, 'idempotency-key': randomUUID() },
    });
    if (res.statusCode >= 400) throw Error(method + ' ' + url + ' ' + res.statusCode + ' ' + res.json().error?.code);
    return res.json();
  };
  const machine = async (path: string, payload: object) => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/ops/push/assistant-' + path,
      payload,
      headers: { host: 'localhost:5175', authorization: 'Bearer ' + relayToken },
    });
    expect(res.statusCode).toBe(200);
    return res.json();
  };
  const claim = async (): Promise<Job[]> =>
    (await machine('claim', { challenge: 'p'.repeat(32), protocol: 2 })).deliveries;
  const receipt = (job: Job) => machine('receipt', { id: job.id, lease: job.lease, status: 201 });
  await api('PUT', '/v1/ops/push/assistant-subscription', {
    endpoint: 'https://web.push.apple.com/replay',
    keys: { p256dh: deviceKey, auth: randomBytes(16).toString('base64url') },
  });
  db.run(
    "UPDATE connections SET credentials_enc=?,is_demo=0,status='ok',can_read=1 WHERE id='conn_gmail' AND owner_id=?",
    [
      ctx.secrets.seal(
        JSON.stringify({ provider: 'gmail', email: 'fixture@example.test', refreshToken: randomUUID() }),
      ),
      owner,
    ],
  );
  const tutor = 'teacher@example.test',
    mailWatch = { kind: 'mail.received' as const, connectionId: 'conn_gmail', sender: tutor };
  const course = db.get<{ id: string; connection_id: string }>(
    'SELECT id,connection_id FROM assignments WHERE owner_id=? AND course_id IS NOT NULL LIMIT 1',
    [owner],
  )!;
  const lms = {
    externalId: 'replay-lab',
    externalCourseId: 'replay-course',
    courseName: '合成实验课',
    title: '实验附件',
    description: '准备实验附件',
    deadlineAt: urgent + 24 * hour,
    deadlinePrecision: 'datetime' as const,
    platformStatus: 'pending' as const,
    attachments: [],
    sourceUrl: 'https://lms.example.test/lab',
  };
  const assignment = upsertFromSource(ctx, owner, course.connection_id, lms, null, 'replay-first').assignmentId;
  const original = (await api('POST', '/v1/tasks/from-source', { source: { type: 'assignment', id: assignment } })).task
    .id;
  await api('POST', '/v1/assistant/tasks', {
    taskId: original,
    title: '核对实验要求',
    instruction: '等助教回复，结合器材清单更新下一步。',
  });
  const timeout = (
    await api('POST', '/v1/assistant/tasks', {
      title: '等指导答复',
      instruction: '请在48小时后起草跟进信。',
      watchEvent: { ...mailWatch, sender: 'absent@example.test' },
      timeoutAt: start + 48 * hour,
      timeoutAction: 'draft_followup',
    })
  ).taskId;
  db.run(
    `INSERT INTO conversations(id,owner_id,connection_id,external_id,title,chat_type,avatar_char,avatar_color,created_at,updated_at)
    VALUES('replay-qq-room',?,'conn_qq','p1-qq-group','合成实验群','group','实','#ccc',?,?)`,
    [owner, start, start],
  );
  const outgoing = vi.spyOn(ctx.adapters.chat('mock-chat'), 'send');
  const conv = db.get<{ id: string; connection_id: string; external_id: string }>(
    `SELECT c.id,c.connection_id,c.external_id FROM conversations c JOIN connections a ON a.id=c.connection_id
    WHERE a.owner_id=? AND a.provider='qq' LIMIT 1`,
    [owner],
  )!;
  db.run("UPDATE connections SET status='ok',can_read=1 WHERE owner_id=? AND id=?", [owner, conv.connection_id]);
  const qq = (
    await api('POST', '/v1/assistant/tasks', {
      title: '等群里确认材料',
      instruction: '核对原会话的新要求。',
      watchEvent: { kind: 'message.received', connectionId: conv.connection_id, conversationId: conv.id },
    })
  ).taskId;
  const observed: { notes: boolean; body: boolean; web: boolean; masked: boolean }[] = [];
  const core = createFauxCore({ provider: 'fixture', models: [{ id: 'deepseek-flash' }], tokensPerSecond: 1e9 });
  const pi = createPiDriver(ctx, { model: core.getModel(), streamFn: core.streamSimple, searchFetch: publicSearch });
  const driver: AgentDriver = {
    review: async (_, input) => ({ nextReviewAt: input.now + 4 * 24 * hour, actions: [] }),
    execute: async (o, input, signal) => {
      if (input.watchdog) {
        const wake = input.watchdog;
        core.setResponses([
          (transcript) => {
            const text = JSON.stringify(transcript.messages),
              tools = getCurrentTools(transcript.messages).map((t) => t.name);
            if (wake.kind === 'event')
              observed.push({
                notes: text.includes(workNote),
                body: text.includes(bodyText) || text.includes('材料加一张流程图'),
                web: tools.some((n) => n === 'search_public_web' || n === 'read_public_page'),
                masked: text.includes('[REDACTED]') && !text.includes('845921') && !text.includes(syntheticSecret),
              });
            const body =
              wake.kind === 'timeout'
                ? followup
                : text.includes(bodyText) && text.includes(workNote)
                  ? conclusion
                  : '材料清单还需附一张流程图。';
            return fauxAssistantMessage(
              fauxToolCall('finish_work', { decision: { kind: 'deliver', body, citations: [], runIds: [] } }),
            );
          },
        ]);
        return pi.execute(o, input, signal);
      }
      if (input.task.id === original)
        return {
          kind: 'wait',
          reason: '等助教答复',
          watchEvent: mailWatch,
          workingNotes: workNote,
          nextCheckAt: start + 96 * hour,
        };
      return {
        kind: 'deliver',
        body: '附件已按提交顺序列好。',
        citations: [{ label: '原待办', href: '/tasks' }],
        runIds: [],
      };
    },
  };
  // One slot per instance. A fresh worker can recover durable waits and contenders share SQLite claims.
  const worker = () => new PersonalAgentRuntime(ctx, driver, { concurrency: 1 });
  await worker().tick();
  pin(bj('2026-11-19', '04:00'));
  await worker().tick();
  readDomains.clear();
  const id = (
    await api('POST', '/v1/assistant/tasks', {
      title: '整理提交清单',
      instruction: '把项目附件整理成清单',
      firstAt: evening,
    })
  ).taskId;
  pin(evening - hour);
  amendAssignment(ctx, owner, id, '先列必交材料，再列选交材料。');
  const items = db.all<{ id: string }>('SELECT id FROM collection_items WHERE owner_id=? ORDER BY id LIMIT 3', [owner]);
  for (const [i, platform] of ['x', 'zhihu', 'youtube'].entries()) {
    db.run('UPDATE collection_items SET platform=?,description=?,saved_at=?,updated_at=? WHERE id=?', [
      platform,
      i === 0 ? '实验索引甲列出接线顺序。' : '实验资料索引',
      evening - hour,
      evening - hour,
      items[i]!.id,
    ]);
    db.run(
      'INSERT INTO saved_accounts(owner_id,provider,external_id,account_name,credentials_enc,targets_json) VALUES(?,?,?,?,?,?)',
      [owner, platform, 'demo-' + platform, '隔离样例', '', '[{"id":"private","name":"本人收藏"}]'],
    );
    db.run('INSERT INTO saved_members(owner_id,provider,target_id,entry_id,item_id) VALUES(?,?,?,?,?)', [
      owner,
      platform,
      'private',
      'demo-entry',
      items[i]!.id,
    ]);
  }
  db.run(
    'UPDATE journal_entries SET body=?,updated_at=? WHERE id=(SELECT id FROM journal_entries WHERE owner_id=? LIMIT 1)',
    ['实验索引乙记录了接线检查。验证码 639472。api_key=' + syntheticSecret, evening - hour, owner],
  );
  db.run(
    "INSERT OR REPLACE INTO health_daily(owner_id,day,source,steps,updated_at) VALUES(?,'2026-11-19','manual',8000,?)",
    [owner, evening - hour],
  );
  const github = db.get<{ id: string }>("SELECT id FROM connections WHERE owner_id=? AND provider='github'", [
    owner,
  ])!.id;
  db.run("UPDATE connections SET status='ok',can_read=1 WHERE owner_id=? AND id IN (?,?)", [
    owner,
    github,
    course.connection_id,
  ]);
  db.run(
    `INSERT INTO github_repos(id,owner_id,connection_id,external_id,full_name,name,description,html_url,pushed_at,is_public,synced_at)
    VALUES('replay-repo',?,?,'r-1','demo/course-notes','course-notes','实验附件核对','https://github.com/example/course-notes',?,1,?)`,
    [owner, github, evening - hour, evening - hour],
  );
  db.run('UPDATE courses SET updated_at=? WHERE owner_id=?', [evening - hour, owner]);
  db.run(
    `INSERT INTO transactions(id,owner_id,type,amount_cents,category,title,occurred_at,source,created_at,updated_at)
    VALUES('replay-expense',?,'expense',3800,'学习','合成材料支出',?,'manual',?,?)`,
    [owner, evening - hour, evening - hour, evening - hour],
  );
  db.run(
    "INSERT INTO footprint_places(id,owner_id,name,lat,lng,kind,created_at,updated_at) VALUES('replay-place',?,'合成地点',0,0,'custom',?,?)",
    [owner, evening - hour, evening - hour],
  );
  pin(evening);
  await worker().tick();
  const privateRef = readPersonal(ctx, owner, { domain: 'collections' }, items[0]!.id).sourceRefs!;
  expect(privateRef).toHaveLength(1);
  ensureAssignment(
    ctx,
    owner,
    { title: '实验参考资料', instruction: '收藏与实验相关，待核对附件', firstAt: morning + 72 * hour },
    { origin: 'discovery', kind: 'once', key: 'replay-saved', sourceRefs: privateRef },
  );
  expect((await api('GET', '/v1/assistant/housebot')).deliveries).toContainEqual(
    expect.objectContaining({ taskId: id }),
  );
  expect(await claim()).toEqual([]);
  expect(db.all('SELECT quiet_until FROM personal_agent_outbox WHERE created_at=?', [evening])).toEqual([
    { quiet_until: morning },
    { quiet_until: morning },
  ]);
  console.info('P1 REPLAY 23:30 ordinary delivery=1 private discovery=1 claimable=0 release=07:30');
  pin(urgent);
  upsertFromSource(
    ctx,
    owner,
    course.connection_id,
    { ...lms, deadlineAt: urgent + 40 * 60_000 },
    null,
    'replay-deadline',
  );
  headers.push({
    externalId: 'mail-reply',
    threadExternalId: 'thread',
    fromName: '合成助教',
    fromEmail: tutor,
    subject: '实验安排',
    preview: '请查看附件说明',
    receivedAt: urgent,
    unread: true,
    attachments: [],
  });
  await syncMailConnection(inbox.ctx, owner, 'conn_gmail', 'replay');
  expect(
    db.get<{ body_state: string }>("SELECT body_state FROM mail_messages WHERE external_id='mail-reply'")?.body_state,
  ).toBe('unopened');
  await worker().tick();
  const push = await claim();
  expect(push).toHaveLength(1);
  expect(push[0]!).toMatchObject({ taskId: original, immediateOnly: true });
  expect(push[0]!.sendBefore).toBeGreaterThan(Date.now());
  expect(push[0]!.sendBefore).toBeLessThanOrEqual(Date.now() + 90_000);
  expect(isNeutralAssistantNotice(push[0]!.message)).toBe(true);
  await receipt(push[0]!);
  const change = (await api('GET', '/v1/assistant/tasks/' + original)).assignment.actions;
  expect(change).toMatchObject([
    { tier: 'L2', status: 'pending', diff: expect.arrayContaining([expect.objectContaining({ after: conclusion })]) },
  ]);
  expect((await api('GET', '/v1/tasks/' + original)).completed).toBe(false);
  expect(readBody).toHaveBeenCalledTimes(1);
  expect(observed).toContainEqual({ notes: true, body: true, web: false, masked: true });
  const incoming = {
    conversationExternalId: conv.external_id,
    externalId: 'replay-qq',
    authorName: '合成助教',
    text: '材料加一张流程图。验证码 845921',
    sentAt: urgent,
  };
  db.tx(() => ingestInbound(ctx, owner, conv.connection_id, incoming));
  expect(db.tx(() => ingestInbound(ctx, owner, conv.connection_id, incoming)).created).toBe(false);
  await worker().tick();
  expect((await api('GET', '/v1/assistant/tasks/' + qq)).assignment.actions[0]).toMatchObject({
    tier: 'L2',
    status: 'pending',
  });
  expect(observed).toHaveLength(2);
  expect(observed.every((r) => r.body && !r.web && r.masked)).toBe(true);
  expect(await claim()).toEqual([]);
  console.info(
    'P1 REPLAY 01:15 email body fetched=1 QQ inserted=1 redelivery deduped=1 L2=2 private-round web tools=0 neutral urgent push=1 immediateOnly=true',
  );
  pin(dream);
  await Promise.all([worker().tick(), worker().tick()]);
  await worker().tick();
  const traces = db.all<{ status: string; tainted_private: number; tool_names: string }>(
    "SELECT status,tainted_private,tool_names FROM personal_agent_runs WHERE owner_id=? AND mode='dreaming' AND created_at>=?",
    [owner, bj('2026-11-20', '00:00')],
  );
  expect(traces).toMatchObject([{ status: 'succeeded', tainted_private: 1 }]);
  expect(db.all('SELECT local_day,COUNT(*) AS n FROM personal_agent_dream_days WHERE owner_id=? GROUP BY local_day ORDER BY local_day', [owner])).toEqual([
    { local_day: '2026-11-19', n: 1 }, { local_day: '2026-11-20', n: 1 },
  ]);
  const memories = (await api('GET', '/v1/assistant/memory')).items;
  expect(memories).toMatchObject([{ kind: 'knowledge_link', sources: expect.any(Array) }]);
  expect(memories[0].sources).toHaveLength(2);
  expect(secrets).toEqual([]);
  expect(JSON.stringify([memories, traces])).not.toMatch(/639472|845921/);
  expect(JSON.stringify([memories, traces])).not.toContain(syntheticSecret);
  console.info('P1 REPLAY Dreaming sources=' + [...readDomains].sort().join(','));
  for (const domain of [
    'x',
    'youtube',
    'zhihu',
    'github',
    'course',
    'campus',
    'journal',
    'place',
    'health',
    'ledger',
    'revision',
    'run',
    'email',
    'qq',
    'wechat',
    'feishu',
  ])
    expect(readDomains, domain).toContain(domain);
  expect(publicRead).not.toHaveBeenCalled();
  expect(publicSearch).not.toHaveBeenCalled();
  expect(await claim()).toEqual([]);
  console.info(
    'P1 REPLAY 04:00 runs=1 on each Beijing date memory=1 refs=2 private=true external fetch=0 credentials/OTP in model, trace and memory=0',
  );
  pin(morning);
  const digest = await claim();
  expect(digest).toHaveLength(1);
  expect(digest[0]!.message).toBe('夜间的更新已整理好，打开 HouseBot 查看。');
  await receipt(digest[0]!);
  expect(await claim()).toEqual([]);
  const report = await api('GET', '/v1/assistant/morning-report');
  expect(report).toMatchObject({ windowMs: 510 * 60_000, dreamingCount: 1, deliveredCount: 1, quietCount: 3 });
  const total = db.get<{ micro: number }>(
    `SELECT SUM(charged_microcents) AS micro FROM ai_model_charges WHERE owner_id=? AND created_at>=? AND created_at<?
    AND (task GLOB 'pi.*' OR task GLOB 'housebot_*')`,
    [owner, evening - 30 * 60_000, morning],
  )!.micro;
  expect(report.costCents).toBeGreaterThan(0);
  expect(report.costCents).toBe(Math.round(total / 1_000_000));
  const measured = db.all<{ at: number; ms: number }>(
    `SELECT created_at at,latency_ms ms FROM personal_agent_runs WHERE owner_id=? AND created_at>=? AND created_at<? AND (input_tokens>0 OR output_tokens>0)
    UNION ALL SELECT created_at,meter_elapsed_ms FROM ai_model_charges WHERE owner_id=? AND created_at>=? AND created_at<? AND (input_tokens>0 OR output_tokens>0) AND (task GLOB 'pi.*' OR task GLOB 'housebot_*') ORDER BY at`,
    [owner, report.startAt, morning, owner, report.startAt, morning],
  );
  let expectedActive = 0,
    last = report.startAt;
  for (const span of measured) {
    const end = Math.min(morning, span.at + span.ms);
    expectedActive += Math.max(0, end - Math.max(last, span.at));
    last = Math.max(last, end);
  }
  expect(report.unknownMs).toBe(0);
  expect(report.activeMs).toBe(expectedActive);
  expect(report.sleepingMs).toBe(report.windowMs - expectedActive);
  expect(report.sleepingBps).toBe(Math.round((report.sleepingMs / report.windowMs) * 10_000));
  expect(report.activeMs).toBeGreaterThan(0);
  console.info(
    'P1 REPLAY 07:30 aggregate=1 retries=0',
    JSON.stringify({
      windowMs: report.windowMs,
      sleepingMs: report.sleepingMs,
      sleepingBps: report.sleepingBps,
      activeMs: report.activeMs,
      unknownMs: report.unknownMs,
      dreamingCount: report.dreamingCount,
      deliveredCount: report.deliveredCount,
      quietCount: report.quietCount,
      costCents: report.costCents,
      settledMicrocents: total,
    }),
  );
  pin(start + 48 * hour - 1);
  await worker().tick();
  expect((await api('GET', '/v1/assistant/tasks/' + timeout)).assignment.actions).toHaveLength(0);
  pin(start + 48 * hour);
  await Promise.all([worker().tick(), worker().tick()]);
  const draft = (await api('GET', '/v1/assistant/tasks/' + timeout)).assignment.actions;
  expect(draft).toMatchObject([
    {
      tier: 'L2',
      status: 'pending',
      copyableDraft: true,
      diff: expect.arrayContaining([expect.objectContaining({ after: followup })]),
    },
  ]);
  const originalView = '/v1/assistant/tasks/' + original;
  expect((await api('GET', originalView)).assignment.revisions).toHaveLength(0);
  await api('POST', originalView + '/effects/' + change[0].id, { action: 'confirm' });
  expect((await api('GET', originalView)).assignment.revisions).toMatchObject([{ body: conclusion }]);
  expect((await api('GET', '/v1/tasks/' + original)).completed).toBe(false);
  expect(outgoing).not.toHaveBeenCalled();
  console.info('P1 REPLAY +48h timeout=1 copyable follow-up on original=1 confirmed reply revision=1 external sends=0');
}, 30_000);
