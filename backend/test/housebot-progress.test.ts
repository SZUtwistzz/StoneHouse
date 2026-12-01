import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFauxCore, fauxAssistantMessage, fauxToolCall, type TranscriptContext } from '@earendil-works/pi-ai';
import { describe, expect, it } from 'vitest';
import { createPiDriver } from '../src/modules/personal-agent/pi.js';
import { readEvidenceRecord } from '../src/modules/personal-agent/pi-workspace.js';
import { ProgressSources } from '../src/modules/personal-agent/progress-sources.js';
import type { ExecutionInput } from '../src/modules/personal-agent/protocol.js';
import { assignmentContext, delegate, findAssignment, ownerState } from '../src/modules/personal-agent/store.js';
import { SaveProgress, TaskProgress } from '../src/modules/personal-agent/task-progress.js';
import { getTaskRow } from '../src/modules/tasks/service.js';
import { asgIdByTitle, makeApp, type TestApp } from './helpers.js';

const owner = 'own_demo',
  signal = new AbortController().signal;
const assignmentTitle = '数据库实验三';
const tool = (name: string, args: Parameters<typeof fauxToolCall>[1]) => fauxAssistantMessage(fauxToolCall(name, args));
const wait = (time: number) =>
  tool('finish_work', { decision: { kind: 'wait', reason: '等待新材料。', nextCheckAt: time + 60_000 } });
function claim(app: TestApp, task: string) {
  const id = randomUUID(),
    wall = 100_000;
  ownerState(app.ctx, owner);
  app.ctx.db.run("UPDATE personal_agent_tasks SET state='running',lease_id=?,lease_until=? WHERE task_id=?", [
    id,
    wall + 90_000,
    task,
  ]);
  const revisionNumber = app.ctx.db.get<{ n: number }>(
    'SELECT COALESCE(MAX(number),0) n FROM personal_agent_revisions WHERE task_id=?',
    [task],
  )!.n;
  return { id, taskVersion: getTaskRow(app.ctx, owner, task).version, revisionNumber, wallNow: () => wall };
}
function work(app: TestApp, task: string): ExecutionInput {
  const progressLease = claim(app, task);
  return {
    task: assignmentContext(app.ctx, findAssignment(app.ctx, owner, task)!),
    progressLease,
    now: app.ctx.clock.now(),
    preferences: [],
    reason: 'owner',
    periodAt: null,
  };
}
function driver(app: TestApp) {
  const faux = createFauxCore({ provider: 'fixture', models: [{ id: 'deepseek-flash' }], tokensPerSecond: 1e9 });
  return { faux, pi: createPiDriver(app.ctx, { model: faux.getModel(), streamFn: faux.streamSimple }) };
}
function snapshot(app: TestApp, task: string) {
  return JSON.parse(
    app.ctx.db.get<{ progress_json: string }>('SELECT progress_json FROM personal_agent_tasks WHERE task_id=?', [task])!
      .progress_json,
  );
}
const fact = (source: string, field = 'deadline.at') => ({
  subject: 'experiment3',
  property: 'deadline',
  source,
  field,
});
const write = (source: string, field = 'deadline.at') => ({
  facts: [fact(source, field)],
  unresolved: [{ text: '确认是否需要打印资料', sources: [source] }],
  nextAction: { text: '核对旧安排再备份材料', sources: [source] },
});

it('resumes the real Pi tool checkpoint after restarting SQLite and refreshes a cross-day deadline before the first request', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sh-checkpoint-'));
  const dbPath = join(dir, 'work.db');
  let app = await makeApp({}, { dbPath });
  try {
    const id = await asgIdByTitle(app, assignmentTitle),
      source = '/assignments/' + id;
    const task = delegate(app.ctx, owner, { title: '实验准备', instruction: '核对作业并记录下一步' });
    const first = work(app, task),
      { faux, pi } = driver(app);
    faux.setResponses([
      tool('read_workspace', { domain: 'campus', query: assignmentTitle }),
      tool('save_progress', write(source)),
      wait(first.now),
    ]);
    expect((await pi.execute(owner, first, signal)).kind).toBe('wait');
    const before = snapshot(app, task);
    expect(before).toMatchObject({
      version: 1,
      facts: [{ ...fact(source), value: expect.any(String) }],
      sources: expect.arrayContaining([
        expect.objectContaining({
          kind: 'assignment',
          ref: source,
          version: expect.any(String),
          observedAt: first.now,
        }),
      ]),
      nextAction: { text: write(source).nextAction.text, sources: expect.arrayContaining([source]) },
    });
    await app.close();
    app = await makeApp({}, { dbPath, seed: false });
    app.ctx.clock.pin(first.now + 86_400_000);
    const nextDeadline = app.ctx.clock.now() + 600_000;
    app.ctx.db.run('UPDATE assignments SET deadline_at=?,source_version=source_version+1 WHERE owner_id=? AND id=?', [
      nextDeadline,
      owner,
      id,
    ]);
    const expected = (readEvidenceRecord(app.ctx, owner, source).data as { deadline: { at: string } }).deadline.at;
    const second = work(app, task),
      next = driver(app);
    let wire = '';
    next.faux.setResponses([
      (context: TranscriptContext) => {
        wire = JSON.stringify(context.messages);
        return wait(second.now);
      },
    ]);
    await next.pi.execute(owner, second, signal);
    expect(wire).toContain(expected);
    expect(wire).not.toContain(before.facts[0].value);
    expect(wire).not.toContain(write(source).nextAction.text);
    expect(snapshot(app, task)).toMatchObject({
      version: 2,
      facts: [{ subject: 'experiment3', value: expected }],
      unresolved: [],
      nextAction: null,
    });
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it.each(['private', 'deleted', 'edited'])(
  'invalidates a %s source during a model call before a subsequent request or delivery',
  async (change) => {
    const app = await makeApp();
    try {
      const task = delegate(app.ctx, owner, { title: '整理读物', instruction: '查证收藏并整理阅读计划' });
      const source = '/collection/article/col_bpe',
        field = 'title';
      const input = work(app, task),
        { faux, pi } = driver(app);
      faux.setResponses([
        tool('read_workspace', { domain: 'collections', query: 'BPE' }),
        tool('save_progress', write(source, field)),
        () => {
          if (change === 'deleted') app.ctx.db.run('DELETE FROM collection_items WHERE id=?', ['col_bpe']);
          if (change === 'private')
            app.ctx.db.run("UPDATE collection_items SET extraction_status='restricted' WHERE id=?", ['col_bpe']);
          if (change === 'edited')
            app.ctx.db.run('UPDATE collection_items SET title=? WHERE id=?', ['修订后的公开标题', 'col_bpe']);
          return tool('finish_work', {
            decision: {
              kind: 'deliver',
              body: '旧版交付标记',
              citations: [{ href: source, label: '资料' }],
              runIds: [],
            },
          });
        },
      ]);
      const output = await pi.execute(owner, input, signal);
      expect(output.kind).toBe('wait');
      expect(JSON.stringify(output)).not.toContain('旧版交付标记');
      expect(faux.state.callCount).toBe(3);
      const saved = snapshot(app, task);
      expect(saved.nextAction).toBeNull();
      expect(saved.unresolved).toEqual([]);
      expect(saved.facts.map((f: { value: string }) => f.value)).toEqual(
        change === 'edited' ? ['修订后的公开标题'] : [],
      );
      const next = driver(app);
      let prompt = '';
      next.faux.setResponses([
        (context: TranscriptContext) => {
          prompt = JSON.stringify(context.messages);
          return wait(input.now);
        },
      ]);
      await next.pi.execute(owner, work(app, task), signal);
      expect(prompt).not.toContain(write(source).nextAction.text);
    } finally {
      await app.close();
    }
  },
);

it('checks the inspected retained material itself and clears its derivatives even while its task href is public', async () => {
  const app = await makeApp();
  try {
    const { ctx } = app;
    const task = delegate(ctx, owner, { title: '核对课程材料', instruction: '在已授权材料中查证实验安排' });
    const file = 'fixture_file',
      grant = 'fixture_grant',
      id = 'fixture_snapshot',
      ref = 'material:' + id;
    const name = '实验说明.txt',
      contents = '这份合成材料安排在第三周讨论。';
    const digest = createHash('sha256').update(contents).digest('hex');
    ctx.db.run(
      "INSERT INTO agent_file_grants(id,owner_id,label,kind,token_hash,creation_key,created_at,revoked_at) VALUES(?,?,?,'course','fixture-token-hash','fixture-key',1,2)",
      [grant, owner, '普通材料'],
    );
    ctx.db.run(
      'INSERT INTO agent_material_files(id,grant_id,file_key,name,size,sha256,present,changed_at) VALUES(?,?,?,?,?,?,0,1)',
      [file, grant, digest, name, Buffer.byteLength(contents), digest],
    );
    ctx.db.run(
      'INSERT INTO agent_material_snapshots(id,owner_id,task_id,file_id,name,size,sha256,bytes,created_at,preview_allowed) VALUES(?,?,?,?,?,?,?,?,1,1)',
      [id, owner, task, file, name, Buffer.byteLength(contents), digest, Buffer.from(contents)],
    );
    ctx.db.run('INSERT INTO agent_material_model_names(owner_id,name) VALUES(?,?)', [owner, name]);
    const first = work(app, task),
      { faux, pi } = driver(app);
    faux.setResponses([
      tool('list_materials', {}),
      tool('inspect_material', { snapshotId: id }),
      tool('save_progress', write(ref, 'preview')),
      wait(first.now),
    ]);
    await pi.execute(owner, first, signal);
    expect(snapshot(app, task)).toMatchObject({
      facts: [{ value: contents, source: ref }],
      sources: expect.arrayContaining([expect.objectContaining({ kind: 'material', ref, version: digest })]),
    });
    const second = driver(app);
    let allowed = '';
    second.faux.setResponses([
      (context: TranscriptContext) => {
        allowed = JSON.stringify(context.messages);
        return wait(first.now);
      },
    ]);
    await second.pi.execute(owner, work(app, task), signal);
    expect(allowed).toContain(contents);
    ctx.db.run('UPDATE agent_material_snapshots SET preview_allowed=0 WHERE id=?', [id]);
    const third = driver(app),
      resumed = work(app, task);
    resumed.task.priorSources = ['/tasks/' + task + '/edit'];
    resumed.task.lastResult = '收藏材料衍生出的上一版结论';
    let denied = '';
    third.faux.setResponses([
      (context: TranscriptContext) => {
        denied = JSON.stringify(context.messages);
        return wait(first.now);
      },
    ]);
    await third.pi.execute(owner, resumed, signal);
    expect(denied).not.toContain(contents);
    expect(denied).not.toContain(resumed.task.lastResult);
    expect(denied).not.toContain(write(ref).nextAction.text);
    expect(snapshot(app, task)).toMatchObject({ facts: [], unresolved: [], nextAction: null });
  } finally {
    await app.close();
  }
});

describe('transactional source-bound progress', () => {
  it('checks owner, live lease, task version and CAS, and rejects unknown sources, forged values and oversized UTF-8 atomically', async () => {
    const app = await makeApp();
    try {
      const { ctx } = app;
      const task = delegate(ctx, owner, { title: '保存进度', instruction: '核实来源后再保存' });
      const ref = '/assignments/' + (await asgIdByTitle(app, assignmentTitle)),
        lease = claim(app, task);
      const evidence = new ProgressSources(ctx, owner);
      const open = async (who = owner, l = lease) => {
        const record = new TaskProgress(ctx, who, task, l, evidence, () => true);
        await record.resume(signal, () => {});
        return record;
      };
      const writer = await open(),
        late = await open();
      expect(() => writer.save(write(ref))).toThrow();
      await expect(open('other-owner')).rejects.toThrow();
      evidence.observeRecord(readEvidenceRecord(ctx, owner, ref), true);
      expect(() => writer.save(write('https://unread.example/article'))).toThrow();
      expect(() =>
        writer.save({ ...write(ref), nextAction: { text: '阅读 https://unread.example/article', sources: [ref] } }),
      ).toThrow();
      expect(() => writer.save({ ...write(ref), facts: [{ ...fact(ref), quote: 'invented value' }] })).toThrow();
      writer.save(write(ref));
      const saved = snapshot(app, task);
      expect(() => late.save(write(ref))).toThrow();
      expect(SaveProgress.safeParse({ ...write(ref), facts: Array(13).fill(fact(ref)) }).success).toBe(false);
      expect(SaveProgress.safeParse({ ...write(ref), unresolved: Array(5).fill(write(ref).nextAction) }).success).toBe(
        false,
      );
      const long = { text: '界'.repeat(450), sources: [ref] };
      expect(() => writer.save({ ...write(ref), unresolved: [long, long, long], nextAction: long })).toThrow(/4096/);
      expect(snapshot(app, task)).toEqual(saved);
      ctx.db.run('UPDATE personal_agent_tasks SET lease_until=? WHERE task_id=?', [lease.wallNow(), task]);
      expect(() => writer.save(write(ref))).toThrow();
      const fresh = claim(app, task),
        winner = await open(owner, fresh);
      expect(() => writer.save(write(ref))).toThrow();
      ctx.db.run('UPDATE tasks SET version=version+1 WHERE id=?', [task]);
      expect(() => winner.save(write(ref))).toThrow();
      expect(snapshot(app, task)).toEqual(saved);
    } finally {
      await app.close();
    }
  });
  it('keeps independent conflicting observations unresolved instead of appending contradictory facts', async () => {
    const app = await makeApp();
    try {
      const { ctx } = app;
      const task = delegate(ctx, owner, { title: '评估安排', instruction: '核实两个来源的说法' });
      const lease = claim(app, task),
        evidence = new ProgressSources(ctx, owner);
      const progress = new TaskProgress(ctx, owner, task, lease, evidence, () => true);
      await progress.resume(signal, () => {});
      const refs = ctx.db
        .all<{ id: string }>('SELECT id FROM assignments WHERE owner_id=? AND source_listed=1 LIMIT 2', [owner])
        .map((r) => '/assignments/' + r.id);
      for (const r of refs) evidence.observeRecord(readEvidenceRecord(ctx, owner, r), true);
      progress.save({ facts: refs.map((r) => fact(r, 'title')), unresolved: [], nextAction: null });
      expect(snapshot(app, task)).toMatchObject({
        facts: [],
        unresolved: [{ conflict: true, subject: 'experiment3', property: 'deadline', sources: refs }],
      });
    } finally {
      await app.close();
    }
  });
});

it('refreshes an opened public page and drops it when it disappears while a model answer is in flight', async () => {
  const app = await makeApp();
  try {
    const url = 'https://www.sqlite.org/atomiccommit.html';
    const html =
      '<html><head><title>Atomic commit</title></head><body><article><h1>Atomic commit</h1><p>' +
      'SQLite uses a rollback journal during an atomic commit. '.repeat(15) +
      '</p></article></body></html>';
    app.fetcher.set(url, { html });
    const task = delegate(app.ctx, owner, { title: '核对公开资料', instruction: '读取并整理 ' + url });
    const input = work(app, task),
      { faux, pi } = driver(app);
    faux.setResponses([
      tool('read_public_page', { url }),
      tool('save_progress', write(url, 'title')),
      () => {
        app.fetcher.set(url, { status: 404 });
        return tool('finish_work', {
          decision: { kind: 'deliver', body: '旧版网页结论', citations: [{ href: url, label: '原文' }], runIds: [] },
        });
      },
    ]);
    expect((await pi.execute(owner, input, signal)).kind).toBe('wait');
    expect(faux.state.callCount).toBe(3);
    expect(snapshot(app, task)).toMatchObject({ facts: [], sources: [], unresolved: [], nextAction: null });
  } finally {
    await app.close();
  }
});

it('checks text from accumulated tool results before any later search or model request', async () => {
  const app = await makeApp();
  try {
    const { ctx } = app;
    const source = await asgIdByTitle(app, assignmentTitle);
    const marker = 'synthetic-course-receipt-after-read';
    ctx.db.run('UPDATE assignments SET description=? WHERE id=?', [marker, source]);
    const task = delegate(ctx, owner, { title: '核对条件', instruction: '查看课程内容后核对公开资料' });
    const input = work(app, task);
    const faux = createFauxCore({ provider: 'fixture', models: [{ id: 'deepseek-flash' }], tokensPerSecond: 1e9 });
    let requests = 0;
    const pi = createPiDriver(ctx, {
      model: faux.getModel(),
      streamFn: faux.streamSimple,
      searchFetch: async () => {
        requests++;
        throw Error('unexpected search');
      },
    });
    faux.setResponses([
      tool('read_workspace', { domain: 'campus', query: assignmentTitle }),
      () => {
        const mail = ctx.db.get<{ id: string; connection_id: string }>(
          'SELECT id,connection_id FROM mail_messages WHERE owner_id=? LIMIT 1',
          [owner],
        )!;
        ctx.db.run('UPDATE connections SET is_demo=0 WHERE id=?', [mail.connection_id]);
        ctx.db.run('UPDATE mail_messages SET body=? WHERE id=?', [marker, mail.id]);
        return tool('search_public_web', { query: 'journal' });
      },
    ]);
    expect((await pi.execute(owner, input, signal)).kind).toBe('wait');
    expect(faux.state.callCount).toBe(2);
    expect(requests).toBe(0);
  } finally {
    await app.close();
  }
});

it('rejects a late write after a new revision even when the completed task version is unchanged', async () => {
  const app = await makeApp();
  try {
    const { ctx } = app;
    const task = delegate(ctx, owner, { title: '修订任务', instruction: '复查当前作业' });
    const lease = claim(app, task),
      evidence = new ProgressSources(ctx, owner);
    const store = new TaskProgress(ctx, owner, task, lease, evidence, () => true);
    await store.resume(signal, () => {});
    const source = '/assignments/' + (await asgIdByTitle(app, assignmentTitle));
    evidence.observeRecord(readEvidenceRecord(ctx, owner, source), true);
    ctx.db.run(
      "INSERT INTO personal_agent_revisions(id,task_id,number,body,citations,run_ids,digest,created_at) VALUES('new-revision',?,1,'新的合成成果','[]','[]','synthetic',1)",
      [task],
    );
    expect(() => store.save(write(source))).toThrow();
    expect(snapshot(app, task)).toBeNull();
  } finally {
    await app.close();
  }
});
