import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFauxCore, fauxAssistantMessage, fauxToolCall, getCurrentTools } from '@earendil-works/pi-ai';
import { makeApp, type TestApp } from './helpers.js';
import { artifactProblem, deliveryStatus, readableDraft } from '../src/modules/personal-agent/delivery-contract.js';
import { inferRequirements, revisedRequirements } from '../src/modules/personal-agent/delivery-requirements.js';
import { dryRunWriteTool, commitWriteTool } from '../src/modules/ai/tools.js';
import { createTask } from '../src/modules/tasks/service.js';
import { requestEffect } from '../src/modules/personal-agent/effects.js';
import { assertDeliveryRuns, executeMaterialScript } from '../src/modules/personal-agent/materials-runs.js';
import { housebotBoard } from '../src/modules/personal-agent/housebot-store.js';
import { createPiDriver } from '../src/modules/personal-agent/pi.js';
import { PersonalAgentRuntime } from '../src/modules/personal-agent/runtime.js';
import type { AgentDriver, ExecutionDecision } from '../src/modules/personal-agent/protocol.js';
import {
  assignmentContext,
  assignmentDetail,
  delegate,
  ensureAssignment,
  findAssignment,
} from '../src/modules/personal-agent/store.js';

const owner = 'own_demo';
const sources = [{ label: '待办', href: '/tasks' }];
const final = (body: string, runIds: string[] = []): ExecutionDecision => ({
  kind: 'deliver',
  body,
  citations: sources,
  runIds,
});
let app: TestApp;
beforeEach(async () => {
  app = await makeApp();
});
afterEach(async () => {
  await app.close();
});
function worker(execute: AgentDriver['execute']) {
  return new PersonalAgentRuntime(
    app.ctx,
    { review: async (_owner, input) => ({ actions: [], nextReviewAt: input.now + 3_600_000 }), execute },
    { validateRuns: assertDeliveryRuns },
  );
}
const file = (task: string, name: string, body = '项目,总额\nA,12\n') =>
  executeMaterialScript(app.ctx, owner, task, {
    name,
    inputIds: [],
    params: {},
    script: 'return ' + JSON.stringify(body) + ';',
  });
const detail = (id: string) => assignmentDetail(app.ctx, owner, id)!;
const task = (instruction: string) => delegate(app.ctx, owner, { title: '合成任务', instruction });

describe('原委托的成品与本人决定', () => {
  it('distinguishes inputs, exact output names, alternatives, counts, and explicit replacements', () => {
    expect(inferRequirements('请给我可下载的 CSV').artifacts).toEqual([{ formats: ['csv'] }]);
    expect(inferRequirements('读 CSV 后只需一句总额').artifacts).toEqual([]);
    expect(inferRequirements('生成「明细.csv」和「摘要.md」').artifacts).toEqual([
      { name: '明细.csv', formats: ['csv'] },
      { name: '摘要.md', formats: ['md'] },
    ]);
    expect(inferRequirements('请给我两份 CSV 或 XLSX').artifacts).toEqual([{ formats: ['csv', 'xlsx'], count: 2 }]);
    expect(inferRequirements('交付两份 CSV 和一份 PDF').artifacts).toEqual([
      { formats: ['csv'], count: 2 },
      { formats: ['pdf'] },
    ]);
    expect(inferRequirements('给我可下载的 parquet').unresolved).toEqual([{ artifact: 0, field: 'formats' }]);
    expect(inferRequirements('把教室改为 N205').artifacts).toEqual([]);
    expect(inferRequirements('把结果改成表格，附上误差说明').artifacts).toEqual([]);
    expect(inferRequirements('给我一份会上能用的表').artifacts).toEqual([{ formats: ['csv', 'tsv', 'xlsx'] }]);
    expect(inferRequirements('交付多份附件').unresolved).toEqual([{ artifact: 0, field: 'count' }]);
    expect(inferRequirements('读取数据后交付 ZIP 文件').unresolved).toEqual([{ artifact: 0, field: 'formats' }]);
    const previous = inferRequirements('请给我可下载的 CSV，由我决定颜色');
    expect(revisedRequirements(previous, '把附件改成 PDF').artifacts).toEqual([{ formats: ['pdf'] }]);
    expect(revisedRequirements(previous, '再加一份 PDF').artifacts).toEqual([
      { formats: ['csv'] },
      { formats: ['pdf'] },
    ]);
    expect(revisedRequirements(previous, '不需要附件，只需文字')).toMatchObject({
      artifacts: [],
      decisions: previous.decisions,
    });
  });
  it('delivers complete notes directly when the owner only permits asking a question', async () => {
    const id = task('整理读书笔记。如确实需要我确认，可以来问；材料齐全就直接交。');
    await worker(async () => final('笔记已按主题整理。')).tick();
    expect(detail(id)).toMatchObject({ state: 'done', question: null, revisions: [{ body: '笔记已按主题整理。' }] });
    expect(housebotBoard(app.ctx, owner).decisions).toEqual([]);
  });

  it('resumes after one genuine clarification without requiring a second answer to the permission itself', async () => {
    const id = task('汇总引文。资料不全时可以找我确认一次。');
    const run = worker(async (_owner, input) =>
      input.task.instruction.includes('第二版')
        ? final('已采用第二版页码。')
        : { kind: 'wait', needsOwner: true, reason: '引文页码采用哪个版本？', nextCheckAt: input.now },
    );
    await run.tick();
    const question = detail(id);
    expect(question.question).toBe('引文页码采用哪个版本？');
    const answer = await app.send('POST', '/v1/assistant/tasks/' + id + '/clarification', {
      questionId: question.questionId,
      answer: '第二版',
    });
    expect(answer.status).toBe(200);
    await run.tick();
    expect(detail(id)).toMatchObject({ state: 'done', question: null, revisions: [{ body: '已采用第二版页码。' }] });
  });

  it('distinguishes asking permission from a required choice or conditional approval', () => {
    const decisions = (instruction: string) => inferRequirements(instruction).decisions;
    expect(decisions('整理索引。必要时可以向我确认一次。')).toEqual([]);
    expect(decisions('If you need my confirmation, you may ask me once.')).toEqual([]);
    expect(decisions('若遇到需要我拍板的地方，可来问一次；资料齐全便直接交。')).toEqual([]);
    expect(decisions('如确需我确认，来问我确认具体疑点即可。')).toEqual([]);
    expect(decisions('把两个选项给我，等我选定再交')).toEqual(['等我选定再交']);
    expect(decisions('如果金额超过约定上限须我确认')).toEqual(['如果金额超过约定上限须我确认']);
    expect(decisions('如果超出约定范围，须我确认')).toEqual(['如果超出约定范围，须我确认']);
    expect(decisions('如果超出约定范围必须由我批准，可以来问细节。')).toEqual(['如果超出约定范围必须由我批准']);
    expect(decisions('如确实需要我确认，则等到我答复后再交。')).toEqual(['如确实需要我确认，则等到我答复后再交']);
    expect(decisions('需要补充时可以找我确认，但最终署名由我决定')).toEqual(['最终署名由我决定']);
    expect(decisions('必要时可以问我确认细节但最终署名由我决定')).toEqual(['最终署名由我决定']);
    expect(decisions('最终署名由我决定；有疑问时可以向我确认一次。')).toEqual(['最终署名由我决定']);
    const original = inferRequirements('等我选定封面再交');
    expect(revisedRequirements(original, '整理期间如确实需要我确认，可以来问。').decisions).toEqual(original.decisions);
  });

  it('keeps owner decisions inside a conditional noun phrase separate from the instruction that follows', async () => {
    const optional = [
      '若遇到非我不能拍板的问题，就把问题汇总一次发给我。',
      '假如有该由我决定的事情，最多问一次。',
      '若有必须经我批准的修改，请合在一起问我确认一次。',
      '如果有只有本人能处置的疑点，就集中问我确认一次。',
      '若有只有我能核算的地方就最多问我确认一次。',
      '归档时若出现必须经我复议后才能推进的情况，至多问我确认一次。',
      '要是有应由我取舍的安排，集中问我确认即可。',
    ];
    for (const instruction of optional) expect(inferRequirements(instruction).decisions).toEqual([]);
    const id = task('整理图书目录。' + optional[1]);
    await worker(async () => final('目录已按书名整理。')).tick();
    expect(detail(id)).toMatchObject({ state: 'done', question: null, revisions: [{ body: '目录已按书名整理。' }] });

    for (const approval of [
      '公开使用的版本须由我批准',
      '最终公开的版本必须由本人审批',
      '如果金额超出约定上限须我确认',
      '若有该由我决定的事项，须等我答复后再交',
      '若有修改须由我确认新修订的合同',
      '若有经我审核的附件仍须由我批准',
      '若有该由我决定的事项就等我明确选定再交',
    ])
      expect(inferRequirements(approval).decisions).toEqual([approval]);
    expect(inferRequirements('假如有该由我决定的事情，最多问一次；最终署名须由我确认').decisions).toEqual([
      '最终署名须由我确认',
    ]);
  });

  it('rejects text-only, wrong copies, duplicate and foreign runs, corrupt storage, and former versions; serves verified bytes', async () => {
    const required = task('请给我可下载的 CSV');
    const sourceOnly = task('读 CSV 后只需一句总额');
    await worker(async () => final('总额为 12。')).tick();
    expect(detail(sourceOnly).state).toBe('done');
    expect(detail(required)).toMatchObject({ state: 'waiting', revisions: [] });
    expect((await app.get('/v1/tasks/' + required)).body.completed).toBe(false);
    const f = await file(required, '结果.csv');
    const foreign = await file(sourceOnly, '结果.csv');
    const wrong = await file(required, '结果.md');
    expect(artifactProblem(app.ctx, owner, required, [foreign.id], true)).toBeTruthy();
    expect(artifactProblem(app.ctx, owner, required, [wrong.id], true)).toContain('csv');
    const empty = await file(required, '空.csv', '  \n');
    expect(artifactProblem(app.ctx, owner, required, [empty.id], true)).toBeTruthy();
    const malformed = await file(required, '数据.json', 'invalid-json');
    expect(artifactProblem(app.ctx, owner, required, [malformed.id], false)).toBeTruthy();
    expect(artifactProblem(app.ctx, owner, required, [f.id, f.id], true)).toBeTruthy();
    expect(() => artifactProblem(app.ctx, 'different-owner', required, [f.id], true)).toThrow();
    const firstVersion = detail(required).deliveryVersion;
    const base = '/v1/assistant/tasks/' + required;
    expect(
      (await app.send('POST', base + '/amend', { instruction: '另核对一下数字', expectedVersion: firstVersion }))
        .status,
    ).toBe(200);
    expect(
      (
        await app.send('POST', base + '/amend', {
          instruction: '删除附件',
          requirements: { decisions: [], artifacts: [] },
          expectedVersion: firstVersion,
        })
      ).status,
    ).toBe(409);
    expect(artifactProblem(app.ctx, owner, required, [f.id], true)).toBeTruthy();
    const beforeEdit = await file(required, '结果.csv');
    const workbenchTask = (await app.get('/v1/tasks/' + required)).body;
    const edit = await app.send(
      'PATCH',
      '/v1/tasks/' + required,
      { notes: '本版范围由我更新。' },
      { 'if-match': String(workbenchTask.version) },
    );
    expect(edit.status).toBe(200);
    expect(artifactProblem(app.ctx, owner, required, [beforeEdit.id], true)).toBeTruthy();
    const fresh = await file(required, '结果.csv');
    expect(fresh.id).not.toBe(beforeEdit.id);
    expect(fresh.id).not.toBe(f.id);
    app.ctx.db.run('UPDATE agent_material_runs SET output_size=99 WHERE id=?', [fresh.id]);
    expect(artifactProblem(app.ctx, owner, required, [fresh.id], true)).toBeTruthy();
    app.ctx.db.run('UPDATE agent_material_runs SET output_size=length(output_bytes),output_sha256=? WHERE id=?', [
      '0'.repeat(64),
      fresh.id,
    ]);
    expect(artifactProblem(app.ctx, owner, required, [fresh.id], true)).toBeTruthy();
    const bytes = Buffer.from('项目,总额\nA,13\n');
    const verified = await file(required, '本版.csv', bytes.toString());
    await worker(async () => final('本版总额为 13。', [verified.id])).tick();
    expect(detail(required)).toMatchObject({ state: 'done', revisions: [{ runIds: [verified.id] }] });
    expect(verified.artifact?.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
    const downloaded = await app.app.inject({ method: 'GET', url: verified.artifact!.downloadHref });
    expect(downloaded.statusCode).toBe(200);
    expect(downloaded.rawPayload.equals(bytes)).toBe(true);
  });
  it('retains a draft across a versioned answer, rejects stale tabs, and posts only one final delivery', async () => {
    const id = task('交付 CSV，方案由我决定');
    const base = '/v1/assistant/tasks/' + id;
    const draft = await file(id, '草稿.csv');
    await worker(async () => ({
      kind: 'wait',
      needsOwner: true,
      reason: '选择方案甲还是乙？',
      decisionKey: 'd1',
      nextCheckAt: app.ctx.clock.now(),
      draft: { body: '目前核实的行', citations: sources, runIds: [draft.id] },
    })).tick();
    const first = detail(id);
    expect(first.questionId).toBeTruthy();
    expect(first.draft?.runIds).toEqual([draft.id]);
    const board = () => housebotBoard(app.ctx, owner);
    expect(board().decisions.map((d) => d.taskId)).toEqual([id]);
    expect(board().deliveries).toHaveLength(0);
    const notices = () =>
      app.ctx.db.all('SELECT message FROM personal_agent_outbox WHERE task_id=? ORDER BY rowid', [id]);
    expect(notices()).toHaveLength(1);
    expect(
      (
        await app.send('POST', base + '/amend', {
          instruction: '请附上本版小计。',
          expectedVersion: first.deliveryVersion,
        })
      ).status,
    ).toBe(200);
    const revised = detail(id);
    expect(revised).toMatchObject({ state: 'waiting', question: first.question, draft: first.draft });
    expect(revised.questionId).not.toBe(first.questionId);
    for (const payload of [{ answer: '乙', questionId: first.questionId }, { answer: '乙' }])
      expect((await app.send('POST', base + '/clarification', payload)).status).toBe(409);
    expect(deliveryStatus(app.ctx, owner, id).decisions).toMatchObject([{ key: 'd1', answered: false }]);
    expect(
      (await app.send('POST', base + '/clarification', { answer: '乙', questionId: revised.questionId })).status,
    ).toBe(200);
    expect(detail(id)).toMatchObject({
      state: 'queued',
      question: null,
      questionId: null,
      draft: first.draft,
      revisions: [],
      receivedRevisionNumber: 0,
    });
    expect(board()).toMatchObject({ decisions: [], deliveries: [] });
    expect(notices()).toHaveLength(1);
    expect(assignmentContext(app.ctx, findAssignment(app.ctx, owner, id)!).lastResult).toBe('目前核实的行');
    const finished = await file(id, '最终.csv');
    await worker(async () => final('已按乙汇总。', [finished.id])).tick();
    expect(detail(id)).toMatchObject({ state: 'done', draft: null, revisions: [{ number: 1, runIds: [finished.id] }] });
    expect(board().deliveries).toHaveLength(1);
    expect(notices()).toHaveLength(2);
  });
  it('does not use an unrelated answer or an answer from an earlier decision to satisfy a later requirement', async () => {
    const id = (
      await app.send('POST', '/v1/assistant/tasks', {
        title: '选择方案',
        instruction: '核对两个选项',
        requirements: { artifacts: [], decisions: ['请选择方向', '请选择日期'] },
      })
    ).body.taskId;
    await worker(async () => ({
      kind: 'wait',
      needsOwner: true,
      reason: '资料齐了吗？',
      nextCheckAt: app.ctx.clock.now(),
    })).tick();
    const unrelated = detail(id);
    expect(
      (
        await app.send('POST', '/v1/assistant/tasks/' + id + '/clarification', {
          questionId: unrelated.questionId,
          answer: '往东，周四',
        })
      ).status,
    ).toBe(200);
    expect(deliveryStatus(app.ctx, owner, id).decisions.every((d) => !d.answered)).toBe(true);
    const direct = worker(async () => final('初步核对。'));
    await direct.tick();
    const first = detail(id);
    expect(first.question).toBe('请选择方向');
    const answer = (questionId: string, answer: string) =>
      app.send('POST', '/v1/assistant/tasks/' + id + '/clarification', { questionId, answer });
    expect((await answer(first.questionId!, '尚未决定')).status).toBe(400);
    expect(detail(id).questionId).toBe(first.questionId);
    expect((await answer(first.questionId!, '往东')).status).toBe(200);
    await direct.tick();
    const second = detail(id);
    expect(second.question).toBe('请选择日期');
    expect((await answer(first.questionId!, '上周')).status).toBe(409);
    expect(detail(id).revisions).toEqual([]);
    expect((await answer(second.questionId!, '周四')).status).toBe(200);
    await direct.tick();
    expect(detail(id).revisions).toHaveLength(1);
  });
  it('requires a concrete owner explanation of an ambiguous format and count and enforces the supplied answer', async () => {
    const id = task('请提供多份 ZIP 附件');
    const base = '/v1/assistant/tasks/' + id;
    let modelCalls = 0;
    const direct = worker(async () => {
      modelCalls++;
      return final('整理好了。');
    });
    await direct.tick();
    for (const [word, answer] of [
      ['几份', '2份'],
      ['格式', 'CSV'],
    ]) {
      const q = detail(id);
      expect(modelCalls).toBe(0);
      expect(q.question).toContain(word);
      expect((await app.send('POST', base + '/clarification', { questionId: q.questionId, answer: '嗯' })).status).toBe(
        400,
      );
      expect((await app.send('POST', base + '/clarification', { questionId: q.questionId, answer })).status).toBe(200);
      await direct.tick();
    }
    const single = await file(id, '甲.csv');
    expect(artifactProblem(app.ctx, owner, id, [single.id], true)).toContain('csv');
    const second = await file(id, '乙.csv');
    expect(artifactProblem(app.ctx, owner, id, [single.id, second.id], true)).toBeUndefined();
    expect(detail(id)).toMatchObject({ revisions: [], state: 'waiting', question: null });
  });
  it('guards both skip and completion effects and still accepts a pre-migration question without an ID', async () => {
    const id = ensureAssignment(
      app.ctx,
      owner,
      { title: '本期材料', instruction: '交付 CSV' },
      { key: 'period:x', kind: 'period', origin: 'period' },
    );
    await worker(async () => ({ kind: 'skip', reason: '完毕' })).tick();
    expect(detail(id).state).toBe('waiting');
    expect((await app.get('/v1/tasks/' + id)).body.completed).toBe(false);
    expect(() =>
      requestEffect(app.ctx, findAssignment(app.ctx, owner, id)!, {
        kind: 'action',
        tool: 'update_task',
        args: { taskId: id, completed: true },
        reason: '完成',
      }),
    ).toThrow('原委托');
    const target = createTask(app.ctx, owner, { title: '待交办', notes: '', dueAt: null, reminderOffsetMinutes: null });
    const earlier = dryRunWriteTool(app.ctx, owner, 'update_task', { taskId: target.id, completed: true });
    delegate(app.ctx, owner, { taskId: target.id, title: '待交办', instruction: '附上 CSV' });
    expect(() => commitWriteTool(app.ctx, owner, 'update_task', earlier.payload, earlier.baseVersions)).toThrow(
      '原委托',
    );
    app.ctx.db.run('DELETE FROM personal_agent_delivery_contracts WHERE task_id=?', [id]);
    app.ctx.db.run(
      "UPDATE personal_agent_tasks SET state='waiting',question='旧版问题？',next_at=NULL WHERE task_id=?",
      [id],
    );
    expect((await app.send('POST', '/v1/assistant/tasks/' + id + '/clarification', { answer: '继续' })).status).toBe(
      200,
    );
    expect(detail(id)).toMatchObject({ state: 'queued', question: null });
  });
  it('withdraws stored draft text when its cited task is subsequently classified as private', async () => {
    const id = task('本次方案由我决定');
    const reference = createTask(app.ctx, owner, {
      title: '原先可分享的资料',
      notes: '公开说明',
      dueAt: null,
      reminderOffsetMinutes: null,
    });
    const citations = [{ label: '核对资料', href: '/tasks/' + reference.id + '/edit' }];
    await worker(async () => ({
      kind: 'wait',
      needsOwner: true,
      decisionKey: 'd1',
      reason: '保留第一版吗？',
      nextCheckAt: app.ctx.clock.now(),
      draft: { body: '本轮草稿正文', citations, runIds: [] },
    })).tick();
    expect(detail(id).draft?.body).toBe('本轮草稿正文');
    expect(
      (
        await app.send(
          'PATCH',
          '/v1/tasks/' + reference.id,
          { notes: '家庭住址：合成测试地址' },
          { 'if-match': String(reference.version) },
        )
      ).status,
    ).toBe(200);
    expect(detail(id).draft).toBeNull();
    expect(assignmentContext(app.ctx, findAssignment(app.ctx, owner, id)!).lastResult).toBeNull();
    expect(detail(id).revisions).toEqual([]);
  });
  it('filters private or unreviewed hyperlinks in drafts and accepts a corrected native Pi filename with real output', async () => {
    const id = task('生成可下载 CSV，由我决定样式');
    const now = app.ctx.clock.now();
    const faux = createFauxCore({ provider: 'fixture', models: [{ id: 'deepseek-flash' }], tokensPerSecond: 1e9 });
    const invalidDraft = { body: '[来源](https://unreviewed.example/task)', citations: [], runIds: [] };
    expect(readableDraft(app.ctx, owner, invalidDraft)).toBe(false);
    expect(
      readableDraft(app.ctx, owner, {
        body: '文本',
        citations: [{ label: '私信', href: '/messages/session' }],
        runIds: [],
      }),
    ).toBe(false);
    const spec = { script: 'return params.rows.join(",");', inputIds: [], params: { rows: ['样式', '总额'] } };
    let runId = '';
    faux.setResponses([
      (context) => {
        const tools = getCurrentTools(context.messages);
        const advertised = tools.find((t) => t.name === 'run_script')!;
        expect(advertised.parameters).toMatchObject({
          required: expect.arrayContaining(['name']),
          properties: { name: { pattern: expect.any(String) } },
        });
        return fauxAssistantMessage(fauxToolCall('run_script', { ...spec, filename: '未命名' }));
      },
      (context) => {
        expect(JSON.stringify(context.messages)).toContain('name（如 清单.csv）');
        return fauxAssistantMessage(fauxToolCall('run_script', { ...spec, name: '没有后缀' }));
      },
      (context) => {
        expect(JSON.stringify(context.messages)).toContain('name（如 清单.csv）');
        return fauxAssistantMessage(fauxToolCall('run_script', { ...spec, name: '核对.csv' }));
      },
      () => {
        runId = app.ctx.db.get<{ id: string }>(
          'SELECT id FROM agent_material_runs WHERE task_id=? AND error_code IS NULL',
          [id],
        )!.id;
        return fauxAssistantMessage(
          fauxToolCall('finish_work', {
            decision: {
              kind: 'wait',
              needsOwner: true,
              nextCheckAt: now,
              reason: '样式选甲还是乙？',
              decisionKey: 'd1',
              draft: invalidDraft,
            },
          }),
        );
      },
      (context) => {
        expect(JSON.stringify(context.messages)).toContain('草稿须附在待答问题上');
        return fauxAssistantMessage(
          fauxToolCall('finish_work', {
            decision: {
              kind: 'wait',
              needsOwner: true,
              nextCheckAt: now,
              reason: '样式选甲还是乙？',
              decisionKey: 'd1',
              draft: { body: '样式待选。', citations: [], runIds: [runId] },
            },
          }),
        );
      },
    ]);
    const driver = createPiDriver(app.ctx, { model: faux.getModel(), streamFn: faux.streamSimple });
    await worker(driver.execute).tick();
    expect(detail(id)).toMatchObject({ state: 'waiting', draft: { runIds: [runId] }, revisions: [] });
    expect(runId).toBeTruthy();
    expect(faux.state.callCount).toBe(5);
  });
});
