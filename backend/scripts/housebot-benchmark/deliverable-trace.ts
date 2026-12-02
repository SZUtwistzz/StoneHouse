import { fauxAssistantMessage, fauxText, fauxThinking, fauxToolCall } from '@earendil-works/pi-ai';
import { assertDeliveryRuns, executeMaterialScript } from '../../src/modules/personal-agent/materials-runs.js';
import { ExecutionDecisionSchema } from '../../src/modules/personal-agent/protocol.js';
import { PersonalAgentRuntime } from '../../src/modules/personal-agent/runtime.js';
import type { DeliverableBlock } from '../../src/modules/personal-agent/deliverables.js';
import { amendAssignment } from '../../src/modules/personal-agent/store.js';
import { detail, frames, hour, job, mail, turn } from './fixtures.js';
import type { Bench } from './harness.js';

function blocks(amount: number, revised = false): DeliverableBlock[] {
  const items = [{ itemId: 'receipt', text: '核对原始收据' }];
  if (revised) items.push({ itemId: 'archive', text: '保存这份报表' });
  return [
    {
      type: 'table',
      title: '本次费用',
      columns: [{ label: '材料' }, { label: '金额（元）' }],
      rows: [['实验用品', amount.toFixed(2)]],
    },
    {
      type: 'chart',
      chartType: 'bar',
      title: '报销金额',
      unit: '元',
      points: [{ label: '本次', value: amount }],
    },
    { type: 'checklist', title: '交回前核对', items },
  ];
}

function parseYuanCell(cell: string | undefined): number {
  if (!cell) return Number.NaN;
  const cleaned = cell.trim().replace(/^[¥￥]\s*/, '').replace(/\s*元$/, '').replaceAll(',', '');
  return /^-?\d+(?:\.\d+)?$/.test(cleaned) ? Number(cleaned) : Number.NaN;
}

function valuesAgree(data: DeliverableBlock[], cents: number) {
  if (!Array.isArray(data)) return false;
  const table = data.find((block) => block.type === 'table');
  const chart = data.find((block) => block.type === 'chart');
  return (
    Math.round(parseYuanCell(table?.rows[0]?.[1]) * 100) === cents &&
    Math.round(Number(chart?.points[0]?.value) * 100) === cents
  );
}

export async function criticChecklist(b: Bench) {
  const task = await job(b, '实验材料报销核对', '请按附件核对本次报销的表格和图。保留已有核对清单。');
  const { ctx, owner } = b;
  const scriptedStages: string[] = [];
  if (b.mode === 'scripted') {
    b.model
      .on('housebot_critic', ({ user }) => {
        const candidate = JSON.parse(user);
        const { amountCents } = JSON.parse(candidate.attachments[0].excerpt);
        scriptedStages.push(scriptedStages.at(-1) === 'repair' ? 'verify_repair' : 'review');
        return {
          issues: valuesAgree(candidate.blocks, amountCents) ? [] : ['报销表和图的金额与原始分值不一致。'],
        };
      })
      .on('housebot_repair', ({ user }) => {
        scriptedStages.push('repair');
        const candidate = JSON.parse(user);
        const { amountCents } = JSON.parse(candidate.attachments[0].excerpt);
        return {
          body: candidate.body,
          blocks: blocks(amountCents / 100),
          unresolved: [],
        };
      });
  }
  // The stimulus is deliberately an inconsistent draft, in both provider modes. The
  // worker, independent review, repair, second review and publication are all live.
  const worker = new PersonalAgentRuntime(
    ctx,
    {
      review: async (_owner, input) => ({
        actions: [],
        nextReviewAt: input.now + 24 * hour,
      }),
      execute: async (_owner, input) => {
        const run = await executeMaterialScript(
          ctx,
          owner,
          input.task.id,
          {
            name: '材料核对.json',
            script: 'return JSON.stringify({amountCents:params.items.reduce((sum, item) => sum + item, 0)});',
            params: { items: [1650, 2150] },
            inputIds: [],
          },
          input.assertActive,
        );
        const revision = !!input.task.lastBlocks;
        return ExecutionDecisionSchema.parse({
          kind: 'deliver',
          body: '合计 38.00 元。',
          citations: [],
          runIds: [run.id],
          blocks: blocks(revision ? 38 : 42, revision),
        });
      },
    },
    { concurrency: 1, validateRuns: assertDeliveryRuns },
  );
  await worker.tick();
  const first = (await detail(b, task)).revisions[0];
  const stages =
    b.mode === 'scripted'
      ? [...scriptedStages]
      : ctx.db
          .all<{ stage: string }>(
            `SELECT review_stage stage FROM ai_model_charges WHERE owner_id=?
    AND candidate_id IN (SELECT id FROM personal_agent_candidates WHERE task_id=?) ORDER BY rowid`,
            [owner, task],
          )
          .map((r) => r.stage);
  b.check(
    '错误数值经过独立复核、返修、再次复核后才发布',
    stages.join(',') === 'review,repair,verify_repair' && first?.number === 1 && valuesAgree(first.blocks, 3800),
  );
  if (!first) throw Error('返修后没有可勾选的已发布版本');
  await b.api('PUT', '/v1/assistant/tasks/' + task + '/checklist/receipt', {
    revisionId: first.id,
    checked: true,
  });
  amendAssignment(ctx, owner, task, '在清单中补充保存报表，保留已勾的收据项目。');
  await worker.tick();
  const saved = await detail(b, task);
  const [second, original] = saved.revisions;
  b.check(
    '新旧两版保存正确数值和原核对项，新增项保持未勾选',
    second?.number === 2 &&
      original?.id === first.id &&
      valuesAgree(second.blocks, 3800) &&
      JSON.stringify(original.blocks) === JSON.stringify(first.blocks) &&
      second.blocks.some(
        (block: DeliverableBlock) =>
          block.type === 'checklist' &&
          ['receipt', 'archive'].every((id) => block.items.some((item) => item.itemId === id)),
      ) &&
      JSON.stringify(saved.checkedItemIds) === JSON.stringify(['receipt']),
  );
  b.metric('repairStages', stages.join(','));
  b.metric('publishedRevisions', saved.revisions.length);
}

export async function streamRevocation(b: Bench) {
  const marker = '蓝色方形收纳盒';
  const href = mail(b, 'trace-fixture', 'source@example.test', '北区实验室放在架子上的物品是' + marker + '。');
  b.plan((_context, round) =>
    round === 0
      ? fauxAssistantMessage([fauxThinking('先读原件。'), fauxToolCall('read_record', { href })])
      : fauxAssistantMessage([fauxThinking('邮件里提到' + marker + '。'), fauxText('架子上的物品是' + marker + '。')]),
  );
  const body = {
    message: '请读取当前这封邮件，告诉我架子上放的物品名称。',
    route: href,
  };
  const key = { 'idempotency-key': 'benchmark-trace-revocation' };
  const stream = frames(await b.api('POST', turn + '/stream', body, key));
  const final = stream.at(-1)?.response;
  const start = stream.findIndex((e) => e.type === 'tool_start' && e.title === '核对原件');
  const end = stream.findIndex(
    (e) => e.type === 'tool_end' && e.stepId === stream[start]?.stepId && e.status === 'done',
  );
  b.check(
    '流式步骤与同一步收据顺序正确，前端收到中文步骤和整理阶段',
    start >= 0 &&
      end > start &&
      stream.slice(end + 1).some((e) => e.type === 'thinking' && e.phase === 'compose') &&
      !JSON.stringify(stream.filter((e) => e.type.startsWith('tool_'))).includes('read_record') &&
      stream.at(-1)?.type === 'final' &&
      final.activity?.steps?.some((step: { title: string }) => step.title === '核对原件'),
  );
  b.check(
    '撤权前原文用于当前回答并保存在可读会话中',
    b.calls.some((call) => call.input.includes(marker)) &&
      final?.reply?.includes(marker) === true &&
      JSON.stringify(await b.api('GET', '/v1/ai/assistant/conversations/' + final.conversationId)).includes(marker),
  );
  const id = href.split('/').at(-1)!;
  const connection = b.ctx.db.get<{ connection_id: string }>(
    'SELECT connection_id FROM mail_messages WHERE owner_id=? AND id=?',
    [b.owner, id],
  )!;
  const beforeWithdrawal = b.ctx.events.latestSeq(b.owner);
  b.ctx.db.run('UPDATE connections SET can_read=0,mail_auth_epoch=mail_auth_epoch+1 WHERE owner_id=? AND id=?', [
    b.owner,
    connection.connection_id,
  ]);
  b.ctx.events.record(b.owner, 'connection.updated', 'connection', connection.connection_id);
  const rounds = b.calls.length;
  const notified = b.ctx.events
    .since(b.owner, beforeWithdrawal)
    .some((event) => event.type === 'assistant.conversation.updated' && event.entityId === final.conversationId);
  // Inspect persistence before a detail read or idempotent replay can refresh it.
  const disk = b.ctx.db.all('SELECT response_json,text FROM assistant_conversation_turns WHERE conversation_id=?', [
    final.conversationId,
  ]);
  const receipt = b.ctx.db.get('SELECT response_body FROM idempotency_keys WHERE owner_id=? AND key=?', [
    b.owner,
    key['idempotency-key'],
  ]);
  const previous = await b.api('GET', '/v1/ai/assistant/conversations/' + final.conversationId);
  const replay = frames(await b.api('POST', turn + '/stream', body, key));
  const protectedViews = [previous, replay, disk, receipt];
  b.check(
    '撤权通知已打开的对话，详情、重放、磁盘会话与幂等回执均清除原文',
    notified &&
      protectedViews.every((view) => !JSON.stringify(view).includes(marker)) &&
      b.calls.length === rounds &&
      replay.length === 1 &&
      replay[0]?.response?.activity?.thinking === null,
  );
  b.metric('protectedReadbacks', protectedViews.filter((view) => !JSON.stringify(view).includes(marker)).length);
}
