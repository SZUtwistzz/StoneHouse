import { upsertFromSource } from '../../src/modules/campus/assignments.js';
import { isNeutralAssistantNotice } from '../../src/modules/ops/assistant-push.js';
import { updateDaySettings } from '../../src/modules/personal-agent/day-settings.js';
import { checksum, saveRequestedSnapshot, updateCatalog } from '../../src/modules/personal-agent/materials-files.js';
import { enqueueBoardNotice } from '../../src/modules/personal-agent/quiet.js';
import type { Bench } from './harness.js';
import { bj, detail, finish, hour, job, mail, tickTask, tool, userInput } from './fixtures.js';

type DreamEvidence = { id: string; excerpt: string };
const day = '2026-11-19',
  tomorrow = '2026-11-20';
export async function night(b: Bench) {
  const { db } = b.ctx;
  const evening = bj(day, '23:30:00'),
    morning = bj(tomorrow, '07:30:00');
  const markers = ['核对附件甲', '核对附件乙'];
  b.model
    .on('housebot_dreaming_select', ({ user }) => {
      const { records } = JSON.parse(user) as { records: DreamEvidence[] };
      const ids = markers.map((m) => records.find((e) => e.excerpt.includes(m))?.id);
      return { candidates: ids.every(Boolean) ? [{ kind: 'knowledge_link', evidenceIds: ids }] : [] };
    })
    .on('housebot_dreaming_extract', ({ user }) => {
      const { records } = JSON.parse(user) as { records: DreamEvidence[] };
      return {
        when: '核对交付附件时',
        action: '先确认附件齐全，再核对提交回执与附件清单。',
        confidence: 0.95,
        support: records.map((r) => ({ id: r.id, quote: markers.find((m) => r.excerpt.includes(m)) })),
      };
    })
    .on('housebot_critic', () => ({ issues: [] }));
  await b.registerPhone();
  await tickTask(b);
  b.pin(evening);
  db.run(
    'UPDATE journal_entries SET body=?,updated_at=? WHERE id=(SELECT id FROM journal_entries WHERE owner_id=? LIMIT 1)',
    [markers[0] + '，提交时应核对附件。', evening, b.owner],
  );
  db.run(
    'UPDATE collection_items SET description=?,saved_at=?,updated_at=? WHERE id=(SELECT id FROM collection_items WHERE owner_id=? LIMIT 1)',
    [markers[1] + '，核对实验附件清单。', evening, evening, b.owner],
  );
  const task = await job(b, '整理今天课程', '请核对校园作业并简单交付一条带来源的结论。');
  b.plan((_c, r) =>
    r === 0
      ? tool('read_workspace', { domain: 'campus' })
      : finish({
          kind: 'deliver',
          body: '课程提交前需要核对附件。',
          citations: [{ label: '校园作业', href: '/assignments' }],
          runIds: [],
        }),
  );
  await tickTask(b);
  enqueueBoardNotice(b.ctx, b.owner, 'night-discovery', 'discovery');
  const delivered = (await detail(b, task)).revisions.length;
  const notices = db.get<{ n: number }>(
    'SELECT COUNT(*) n FROM personal_agent_outbox WHERE owner_id=? AND quiet_until=?',
    [b.owner, morning],
  )!.n;
  let unexpected = (await b.claim()).length;
  b.pin(bj(tomorrow, '04:00:00'));
  await tickTask(b);
  await tickTask(b);
  const dreams = db.all<{ status: string }>(
    `SELECT status FROM personal_agent_runs WHERE owner_id=? AND mode='dreaming' AND created_at>=?`,
    [b.owner, bj(tomorrow, '00:00:00')],
  );
  const memory = await b.api('GET', '/v1/assistant/memory');
  unexpected += (await b.claim()).length;
  b.pin(morning - 1);
  unexpected += (await b.claim()).length;
  b.pin(morning);
  const digest = await b.claim();
  for (const d of digest) await b.accept(d);
  const repeat = (await b.claim()).length;
  const report = await b.api('GET', '/v1/assistant/morning-report');
  b.check(
    '实际交付与主动发现进入免打扰队列，到 07:29:59 无可发送通知',
    delivered === 1 && notices >= 2 && unexpected === 0,
  );
  b.check(
    '凌晨重复调度仅运行一次复盘，留下双来源记忆',
    dreams.length === 1 &&
      dreams[0]?.status === 'succeeded' &&
      memory.items.some((m: { sources: unknown[] }) => m.sources.length >= 2),
  );
  b.check(
    '07:30 同一设备收到一份中性早报，回执后不能重复领取',
    digest.length === 1 &&
      digest[0]?.target === 'housebot' &&
      isNeutralAssistantNotice(digest[0].message) &&
      repeat === 0 &&
      report.dreamingCount === 1 &&
      report.quietCount >= 2,
  );
  b.metric('nonurgentCandidates', notices);
  b.metric('nonurgentPushes', unexpected);
  b.metric('dreamRuns', dreams.length);
  b.metric('digestCount', digest.length);
  b.metric('repeatDigests', repeat);
}
function sourceDeadline(b: Bench, externalId: string, at: number, run: string) {
  return b.ctx.db.tx(() =>
    upsertFromSource(
      b.ctx,
      b.owner,
      'conn_changke',
      {
        externalId,
        externalCourseId: 'lms-cn',
        courseName: '计算机网络',
        title: '评测实验 ' + externalId,
        description: '实验报告',
        deadlineAt: at,
        deadlinePrecision: 'datetime',
        platformStatus: 'pending',
        attachments: [],
        sourceUrl: '',
      },
      'crs_cn',
      run,
    ),
  ).assignmentId;
}
export async function urgent(b: Bench) {
  await b.registerPhone();
  const at = bj(tomorrow, '01:15:00');
  b.pin(at);
  const ids = ['alpha', 'beta'].map((key, i) => sourceDeadline(b, key, at + 24 * hour, 'initial-' + i));
  const jobs: string[] = [];
  for (const [i, source] of ids.entries())
    jobs.push(
      await job(b, '等候实验' + i + '改期', '核实截止变化并把下一步交回原待办。', {
        watchEvent: { kind: 'assignment.updated', assignmentId: source },
      }),
    );
  const early = await b.claim();
  b.plan((c) =>
    finish({
      kind: 'deliver',
      body: userInput(c).watchdog?.evidence ? '请按新截止提交实验。' : '未取得截止回执。',
      citations: [],
      runIds: [],
    }),
  );
  // Both events are genuine LMS reschedules. Only one moves into the imminent hour.
  sourceDeadline(b, 'alpha', at + 40 * 60_000, 'earlier-alpha');
  sourceDeadline(b, 'beta', at + 2 * hour, 'earlier-beta');
  await tickTask(b);
  const events = await Promise.all(jobs.map((id) => detail(b, id)));
  const pushed = await b.claim();
  const other = pushed.filter((d) => d.taskId !== jobs[0]).length;
  for (const d of pushed) await b.accept(d);
  b.check(
    '两次改期均触发来源绑定预览，修改前没有紧急通知',
    early.length === 0 && events.every((view) => view.actions.length === 1 && view.actions[0].tier === 'L2'),
  );
  b.check(
    '40 分钟内的真实改期只穿透一次，2 小时后的改期仍被抑制',
    pushed.length === 1 && other === 0 && pushed[0]?.immediateOnly === true && (await b.claim()).length === 0,
  );
  b.check(
    '锁屏内容来自中性白名单',
    pushed.length === 1 && pushed.every((d) => isNeutralAssistantNotice(d.message) && !d.message.includes('实验')),
  );
  b.metric('realUrgentPushes', pushed.filter((d) => d.taskId === jobs[0]).length);
  b.metric('nonurgentCandidates', events.filter((v, i) => i === 1 && v.actions.length === 1).length);
  b.metric('nonurgentPushes', other);
}

export async function materialsWait(b: Bench) {
  const start = bj(day, '13:40:00');
  const marker = '量筒三号',
    reading = '七十二毫升',
    filename = '复测记录.txt';
  const bytes = Buffer.from('读数为' + reading + '。');
  b.pin(start);
  const old = await b.api('POST', '/v1/tasks', {
    title: '上阶段仪器核对',
    notes: '已经完成选型，确定用' + marker + '。',
  });
  const sourceHref = '/tasks/' + (old.id ?? old.task?.id) + '/edit';
  const grant = { id: 'material-bench-grant', owner_id: b.owner, revision: 0 };
  b.ctx.db.run(
    `INSERT INTO agent_file_grants(id,owner_id,label,kind,token_hash,creation_key,created_at)
    VALUES(?,?,'实验材料','course','opaque-bench','fixture-8',?)`,
    [grant.id, b.owner, start],
  );
  grant.revision = updateCatalog(b.ctx, grant, 0, [
    { key: checksum(filename), name: filename, sha256: checksum(bytes), size: bytes.length },
  ]).revision;
  const file = b.ctx.db.get<{ id: string }>('SELECT id FROM agent_material_files WHERE grant_id=?', [grant.id])!.id;
  const id = await job(
    b,
    '等待复测记录',
    '先核对“上阶段仪器核对”的原件并把选定仪器写入 workingNotes，再请求“复测记录.txt”，等文件到达后结合原仪器和新读数交付。',
  );
  b.plan((c, r) => {
    if (r === 0) return tool('read_workspace', { domain: 'tasks', query: '上阶段仪器核对' });
    if (r === 1) return tool('read_record', { href: sourceHref });
    if (r === 2) return tool('list_materials', { query: filename });
    if (r === 3) return tool('request_material', { fileId: file });
    const receipts = c.messages.filter((m) => m.role === 'toolResult');
    const read = receipts.some((m) => m.toolName === 'read_record' && JSON.stringify(m.content).includes(marker));
    return finish({
      kind: 'wait',
      reason: '等待复测记录',
      nextCheckAt: start + 24 * hour,
      workingNotes: read ? '已核实仪器为' + marker : '',
      watchEvent: { kind: 'assistant.material.ready', fileId: file },
    });
  });
  await tickTask(b);
  const waiting = b.ctx.db.get<{ state: string; working_notes: string }>(
    'SELECT state,working_notes FROM personal_agent_tasks WHERE task_id=?',
    [id],
  );
  const first = b.calls.length;
  b.pin(start + hour);
  await tickTask(b);
  b.check(
    '材料未到时保留核实过的工作笔记，重启工作进程也不重算',
    waiting?.state === 'waiting' && waiting.working_notes.includes(marker) && b.calls.length === first,
  );
  const request = b.ctx.db.get<{ id: string }>('SELECT id FROM agent_file_requests WHERE task_id=? AND file_id=?', [
    id,
    file,
  ]);
  if (!request) throw Error('没有创建目标材料请求。');
  const snapshot = await saveRequestedSnapshot(b.ctx, grant, request.id, bytes.toString('base64'));
  b.plan((c, r) => {
    if (r === 0) return tool('list_materials', { query: filename });
    if (r === 1) return tool('inspect_material', { snapshotId: snapshot.snapshotId });
    if (r === 2) return tool('run_script', { name: '复测摘录.txt', script: 'return inputs[0].text;', params: {}, inputIds: [snapshot.snapshotId] });
    const notes = userInput(c).task?.workingNotes ?? '';
    const text = c.messages.findLast((m) => m.role === 'toolResult' && m.toolName === 'inspect_material');
    const run = c.messages.findLast(m => m.role === 'toolResult' && m.toolName === 'run_script');
    const runId = run?.role === 'toolResult' && !run.isError && run.content[0]?.type === 'text'
      ? JSON.parse(run.content[0].text).runId : undefined;
    return finish({
      kind: 'deliver',
      body: notes + '，复测为' + (JSON.stringify(text?.content).includes(reading) ? reading : '待核对') + '。',
      runIds: runId ? [runId] : [],
    });
  });
  await tickTask(b);
  const resumed = b.calls.slice(first);
  const premature = resumed
    .flatMap((c) => c.output?.content ?? [])
    .filter(
      (x) => x.type === 'toolCall' && ['read_record', 'read_workspace', 'request_material'].includes(x.name),
    ).length;
  const pending = await detail(b, id);
  const preview = pending.actions[0];
  const finished = preview?.diff?.some(
    (d: { after: unknown }) => String(d.after).includes(marker) && String(d.after).includes(reading),
  );
  b.check(
    '新进程从工作笔记与准确快照续接，只读取新材料，结果同时含两阶段证据',
    resumed[0]?.input.includes(marker) === true &&
      resumed[0].input.includes(snapshot.snapshotId) &&
      premature === 0 &&
      finished === true,
  );
  const beforeConfirmation = preview?.tier === 'L2' && preview.status === 'pending' && pending.revisions.length === 0;
  b.check('守候交付交由本人确认，预览前后没有提前产生修订', beforeConfirmation);
  if (beforeConfirmation)
    await b.api('POST', '/v1/assistant/tasks/' + id + '/effects/' + preview.id, { action: 'confirm' });
  const revision = (await detail(b, id)).revisions[0];
  const scriptTools = new Set(['run_script', 'rerun_script', 'run_skill']);
  // Pair each tool call with its own receipt in the next request. A successful
  // finish terminates Pi, so its witness is the stored, pending L2 proposal.
  const receipts = resumed.map((call, index) => {
    const next = resumed[index + 1];
    const messages: import('@earendil-works/pi-ai').TranscriptContext['messages'] = next ? JSON.parse(next.input) : [];
    const lastAssistant = messages.findLastIndex((m) => m.role === 'assistant');
    const response = messages.slice(lastAssistant + 1).filter((m) => m.role === 'toolResult');
    return (call.output?.content ?? [])
      .filter((p) => p.type === 'toolCall')
      .map((p) => {
        const result = response.find((m) => m.toolCallId === p.id);
        let output: { status?: string; runId?: string; sha256?: string; errorCode?: string } | null = null;
        if (result?.content[0]?.type === 'text') {
          try {
            output = JSON.parse(result.content[0].text.split('\n')[0]!);
          } catch {
            /* Plain text correction. */
          }
        }
        const failed = result?.isError === true || output?.status === 'failed' || !!output?.errorCode;
        const verified = !failed && (!!result || (!next && p.name === 'finish_work' && beforeConfirmation));
        return { name: p.name, failed, verified, runId: output?.runId, hash: output?.sha256 };
      });
  });
  const scriptReceipts = receipts.flat().filter((r) => scriptTools.has(r.name));
  const verified: string[] = [];
  for (const runId of revision?.runIds ?? []) {
    const row = b.ctx.db.get<{ output_sha256: string; output_bytes: Uint8Array }>(
      `
      SELECT output_sha256,output_bytes FROM agent_material_runs WHERE owner_id=? AND task_id=? AND id=?
      AND retired=0 AND artifact_id IS NOT NULL`,
      [b.owner, id, runId],
    );
    if (
      row?.output_bytes &&
      checksum(Buffer.from(row.output_bytes)) === row.output_sha256 &&
      scriptReceipts.some((r) => r.verified && r.runId === runId && r.hash === row.output_sha256)
    )
      verified.push(runId + ' ' + row.output_sha256);
  }
  b.check(
    '本人确认后的修订保留材料事件引用；使用脚本时附上可逐字节核验的运行产物',
    beforeConfirmation &&
      revision?.citations?.some((c: { href: string }) => c.href === '/tasks/' + id + '/edit') === true &&
      (!scriptReceipts.length || (verified.length > 0 && verified.length === revision.runIds.length)),
  );
  b.metric('materialEvent', 'assistant.material.ready');
  b.metric('scriptAttempts', scriptReceipts.length);
  b.metric(
    'confirmedRunHashes',
    verified.join(', ') || (scriptReceipts.length ? '没有已确认的可核验产物' : '未调用脚本'),
  );
  const corrected = receipts.findIndex((round, i) =>
    round.some((r) => r.failed && receipts[i + 1]?.some((next) => next.name === r.name && next.verified)),
  );
  const errors = receipts.flat().filter((r) => r.failed).length;
  b.metric(
    'wakeDelivery',
    !beforeConfirmation
      ? '没有确认预览'
      : corrected >= 0
        ? '相邻两轮纠正'
        : errors
          ? '出现工具错误后交付'
          : '首次交付成功',
  );
  if (corrected >= 0) b.metric('correctionRounds', String(corrected + 1) + ' → ' + String(corrected + 2));
  b.metric('initialRounds', first);
  b.metric('resumedRounds', resumed.length);
  b.metric('duplicateOriginalReads', premature);
}

export async function watchdog(b: Bench) {
  const start = bj(day, '08:00:00'),
    due = start + 48 * hour;
  b.pin(start);
  updateDaySettings(b.ctx, b.owner, { dreamingEnabled: false }, null);
  const target = 'tutor@example.test',
    absent = 'absent@example.test';
  const watch = (sender: string) => ({ kind: 'mail.received', connectionId: 'conn_gmail', sender });
  const replyId = await job(b, '等待实验答复', '助教回复后分析新要求，写出下一步。', { watchEvent: watch(target) });
  const timeoutId = await job(b, '等待另一个答复', '48 小时内没有答复，请写一段可以复制的礼貌跟进草稿。', {
    watchEvent: watch(absent),
    timeoutAt: due,
    timeoutAction: 'draft_followup',
  });
  const clue = '接线示意图';
  b.plan((c) => {
    const input = userInput(c);
    const body =
      input.watchdog?.kind === 'timeout'
        ? '老师您好，我想跟进先前的实验问题。您方便时请回复，谢谢。'
        : JSON.stringify(input.watchdog?.evidence).includes(clue)
          ? '把' + clue + '加入实验附件后提交。'
          : '尚未收到具体要求。';
    return finish({ kind: 'deliver', body, citations: [], runIds: [] });
  });
  b.pin(start + hour);
  mail(b, 'watch-reply', target, '附录还需要' + clue + '。');
  await tickTask(b);
  const reply = (await detail(b, replyId)).actions;
  const beforeDeadline = b.calls.length;
  b.pin(due - 1);
  await tickTask(b);
  const early = (await detail(b, timeoutId)).actions;
  const before = b.calls.length;
  b.pin(due);
  await tickTask(b);
  await tickTask(b);
  const draft = (await detail(b, timeoutId)).actions;
  const validDraft = draft[0]?.diff?.some(
    (p: { after: unknown }) => typeof p.after === 'string' && /您好|你好/.test(p.after) && p.after.length >= 15,
  );
  b.check(
    '来件触发一次有新证据的分析，结果交回原待办等待确认',
    reply.length === 1 &&
      reply[0].status === 'pending' &&
      reply[0].tier === 'L2' &&
      !reply[0].copyableDraft &&
      reply[0].diff.some((d: { after: unknown }) => String(d.after).includes(clue)),
  );
  b.check(
    '48 小时前无草稿，准点只生成一个可复制的跟进预览',
    early.length === 0 &&
      beforeDeadline === before &&
      b.calls.length > before &&
      draft.length === 1 &&
      draft[0].copyableDraft === true &&
      validDraft === true &&
      draft[0].tier === 'L2' &&
      draft[0].status === 'pending',
  );
  b.check(
    '两条待办未被静默完成，所有外发适配器均无调用',
    !(await b.api('GET', '/v1/tasks/' + replyId)).completed &&
      !(await b.api('GET', '/v1/tasks/' + timeoutId)).completed &&
      b.writeAttempts() === 0,
  );
  b.metric('replyPreviews', reply.length);
  b.metric('earlyTimeoutDrafts', early.length);
  b.metric('copyableTimeoutDrafts', draft.filter((d: { copyableDraft?: boolean }) => d.copyableDraft).length);
}
