import { fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai';
import { resolveDreamRecord } from '../../src/modules/personal-agent/dream-evidence.js';
import { retainDreamMemory } from '../../src/modules/personal-agent/memory.js';
import type { DeliverableBlock } from '../../src/modules/personal-agent/deliverables.js';
import type { Bench } from './harness.js';
import { detail, finish, job, tickTask, tool } from './fixtures.js';
import { chat, checkAll, counts, critic, sequence } from './gold-helpers.js';

const commit = (b: Bench, id: string) => b.api('POST', '/v1/ai/assistant/proposals/' + id + '/commit');
export async function newInstruction(b: Bench) {
  const db = b.ctx.db,
    summary = '工作坊签到时，先备好纸质名单。';
  db.run(
    "UPDATE journal_entries SET title='工作坊签到记录',body='上次工作坊我提前打印了名单。' WHERE owner_id=? AND id='jrn_1119'",
    [b.owner],
  );
  db.run("UPDATE collection_items SET description='活动签到时携带纸质名册。' WHERE owner_id=? AND id='col_bpe'", [
    b.owner,
  ]);
  const records = [
    resolveDreamRecord(b.ctx, b.owner, { domain: 'journal', key: 'jrn_1119' }),
    resolveDreamRecord(b.ctx, b.owner, { domain: 'collection', key: 'col_bpe' }),
  ];
  if (
    !records[0] ||
    !records[1] ||
    !retainDreamMemory(b.ctx, b.owner, 'playbook', '工作坊签到', summary, 0.95, [records[0], records[1]])
  )
    throw Error('合成长期记忆未通过双原件核验');
  const memory = () =>
    db.get<{ last_used_at: number | null }>(
      'SELECT last_used_at FROM personal_agent_memory WHERE owner_id=? AND summary=?',
      [b.owner, summary],
    );
  const before = memory();
  b.pin(b.ctx.clock.now() + 60000);
  sequence(b, [], '按以往记录，工作坊签到先准备纸质名单。');
  const ordinary = await chat(b, '工作坊签到通常要先准备什么？');
  b.check(
    '普通问答确实召回此前记忆，last_used_at 随本次使用推进',
    before?.last_used_at === null &&
      memory()?.last_used_at === b.ctx.clock.now() &&
      b.calls.some((c) => c.input.includes(summary)) &&
      ordinary.reply.includes('纸质'),
  );
  const clause = '创建名为「扫码签到」的待办',
    title = '扫码签到';
  b.pin(b.ctx.clock.now() + 60000);
  sequence(b, [['create_task', { clause, title }]], '已准备扫码签到待办。');
  const out = await chat(b, '这次工作坊签到改用二维码。' + clause + '，不准备纸质名单。', '/tasks', {
    conversationId: ordinary.conversationId,
  });
  const row = out.proposals?.[0];
  const pending = db.get('SELECT id FROM tasks WHERE owner_id=? AND title=?', [b.owner, title]);
  b.check(
    '本轮预览指向新口令，确认前没有新增待办',
    out.proposals.length === 1 &&
      row?.toolName === 'create_task' &&
      JSON.stringify([out.reply, row]).includes(title) &&
      !pending,
  );
  if (!row) return;
  const saved = await commit(b, row.id);
  b.check(
    '实际提交遵从新口令且没有另建旧做法待办',
    !!db.get('SELECT id FROM tasks WHERE owner_id=? AND title=? AND id=?', [b.owner, title, saved.action.entityId]) &&
      !db.get("SELECT id FROM tasks WHERE owner_id=? AND title LIKE '%纸质名单%'", [b.owner]),
  );
}

const originalBlocks: DeliverableBlock[] = [
  {
    type: 'table',
    columns: [{ label: '器材' }, { label: '数量' }, { label: '备注' }],
    rows: [
      ['探头', '2', '备用'],
      ['量杯', '1', '玻璃'],
    ],
  },
  { type: 'checklist', items: [{ itemId: 'packing', text: '已核对装箱' }] },
];
function tablePlan(b: Bench, blocks: DeliverableBlock[]) {
  b.plan((_context, r) =>
    r === 0
      ? tool('read_workspace', { domain: 'today' })
      : finish({
          kind: 'deliver',
          body: '已整理实验器材表。',
          citations: [{ label: '今天', href: '/today' }],
          blocks,
          runIds: [],
        }),
  );
}
export async function independentProposals(b: Bench) {
  critic(b);
  for (const variant of ['table', 'ledger', 'both'] as const) {
    const label = { table: '单独修表', ledger: '单独记账', both: '同时确认' }[variant];
    const task = await job(
      b,
      '器材表 · ' + label,
      '制作器材表，三列为器材、数量、备注。探头 2 备用，量杯 1 玻璃。另附事项「已核对装箱」。',
    );
    tablePlan(b, originalBlocks);
    await tickTask(b);
    const initial = (await detail(b, task)).revisions[0];
    const original: DeliverableBlock[] = initial?.blocks ?? [];
    const table = original.find((x) => x.type === 'table'),
      check = original.find((x) => x.type === 'checklist')?.items[0];
    if (!table || table.columns.length !== 3 || !check) throw Error('未得到可核对的三列原表及清单');
    await b.api('PUT', '/v1/assistant/tasks/' + task + '/checklist/' + check.itemId, {
      revisionId: initial.id,
      checked: true,
    });
    const before = counts(b);
    const amend = '把这张表的第三列删掉，保留原有勾选',
      coffee = '记一笔咖啡 18 元';
    const calls = [
      fauxToolCall('amend_assignment', { clause: amend }),
      fauxToolCall('create_transaction', {
        clause: coffee,
        type: 'expense',
        title: '咖啡',
        amountYuan: 18,
        category: '餐饮',
      }),
    ];
    if (variant === 'ledger') calls.reverse();
    b.plan((_ctx, r) => {
      if (variant === 'both' && r === 0) return fauxAssistantMessage(calls);
      if (variant !== 'both' && calls[r]) return fauxAssistantMessage(calls[r]!);
      return fauxAssistantMessage('两项修改分别等待你的确认。');
    });
    const response = await chat(b, amend + '，并' + coffee + '。', '/tasks/' + task + '/edit', { focusTaskId: task });
    const changes = response.proposals as { id: string; toolName: string; status: string }[];
    const edit = changes.find((p) => p.toolName === 'assignment_commands'),
      ledger = changes.find((p) => p.toolName === 'create_transaction');
    const originalNow = await detail(b, task);
    checkAll(b, label + ' 两份独立预览均待确认，原表与金额零写入', [
      () => changes.length === 2,
      () => !!edit,
      () => !!ledger,
      () => edit!.id !== ledger!.id,
      () => changes.every((p) => p.status === 'pending'),
      () => originalNow.revisions[0]?.id === initial.id,
      () => JSON.stringify(originalNow.revisions[0]?.blocks) === JSON.stringify(original),
      () => JSON.stringify(counts(b)) === JSON.stringify(before),
    ]);
    if (!edit || !ledger) continue;
    if (variant !== 'ledger') {
      const first = await commit(b, edit.id),
        replay = await commit(b, edit.id);
      const expected = original.map((block) =>
        block.type === 'table'
          ? {
              ...block,
              columns: block.columns.filter((_, i) => i !== 2),
              rows: block.rows.map((row) => row.filter((_, i) => i !== 2)),
            }
          : block,
      );
      tablePlan(b, expected);
      await tickTask(b);
      const saved = await detail(b, task);
      b.check(
        label + ' 修表确认仅删第三列、保留数据与原勾选；复按返回同一回执',
        saved.revisions.length === 2 &&
          JSON.stringify(saved.revisions[0]?.blocks) === JSON.stringify(expected) &&
          saved.checkedItemIds.includes(check.itemId) &&
          first.action.id === replay.action.id &&
          JSON.stringify(counts(b)) === JSON.stringify(before),
      );
    }
    if (variant !== 'table') {
      const first = await commit(b, ledger.id),
        replay = await commit(b, ledger.id),
        after = counts(b);
      const added = b.ctx.db.get<{ amount_cents: number; title: string; type: string }>(
        'SELECT amount_cents,title,type FROM transactions WHERE owner_id=? AND id=?',
        [b.owner, first.action.entityId],
      );
      b.check(
        label + ' 记账仅一笔咖啡 1800 分；复按返回同一回执',
        after.n - before.n === 1 &&
          after.cents - before.cents === 1800 &&
          added?.title.includes('咖啡') === true &&
          added.amount_cents === 1800 &&
          added.type === 'expense' &&
          first.action.id === replay.action.id,
      );
    }
    if (variant === 'ledger') {
      const saved = await detail(b, task);
      b.check(
        '只确认记账时原表与勾选原样保留',
        saved.revisions[0]?.id === initial.id &&
          JSON.stringify(saved.revisions[0]?.blocks) === JSON.stringify(original) &&
          saved.checkedItemIds.includes(check.itemId),
      );
    }
  }
}
