import { fauxAssistantMessage, fauxToolCall, type TranscriptContext } from '@earendil-works/pi-ai';
import { encode } from 'gpt-tokenizer/encoding/o200k_base';
import {
  checksum,
  requestTaskMaterial,
  saveRequestedSnapshot,
  updateCatalog,
} from '../../src/modules/personal-agent/materials-files.js';
import { createPiDriver } from '../../src/modules/personal-agent/pi.js';
import { assignmentContext, findAssignment } from '../../src/modules/personal-agent/store.js';
import type { Bench } from './harness.js';

const filename = '实验材料费用.csv';
const csv = 'category,amountCents\n课程,1250\n其他,90\n课程,250\n';
const params = { category: '课程' };
const promotion = {
  slug: 'sum-category',
  name: '按分类合计',
  description: '按分类汇总表格中的整数分',
  paramsSchema: {
    type: 'object',
    properties: { category: { type: 'string' } },
    required: ['category'],
    additionalProperties: false,
  },
};
const script = [
  'const [header, ...rows] = inputs[0].text.trim().split(/\\r?\\n/);',
  'const fields = header.split(",");',
  'const category = fields.indexOf("category");',
  'const amount = fields.indexOf("amountCents");',
  'if (category < 0 || amount < 0) throw Error("缺少分类或金额列");',
  'let total = 0;',
  'for (const row of rows) {',
  '  const cells = row.split(",");',
  '  if (cells[category] !== params.category) continue;',
  '  const cents = Number(cells[amount]);',
  '  if (!Number.isSafeInteger(cents)) throw Error("金额须为整数分");',
  '  total += cents;',
  '}',
  'return String(total);',
].join('\n');

function toolResult<T>(input: TranscriptContext, name: string): T {
  const message = input.messages.findLast((m) => m.role === 'toolResult' && m.toolName === name);
  if (message?.role !== 'toolResult' || message.isError || message.content[0]?.type !== 'text')
    throw new Error('缺少已成功的工具回执');
  return JSON.parse(message.content[0].text) as T;
}

function scriptPlan(input: TranscriptContext, round: number, reuse: boolean) {
  const list = fauxToolCall('list_materials', { query: filename });
  if (round === 0) return fauxAssistantMessage(reuse ? [list, fauxToolCall('list_skills', {})] : list);
  const snapshot = toolResult<{ snapshots: { id: string }[] }>(input, 'list_materials').snapshots[0];
  if (!snapshot) throw new Error('缺少已授权表格快照');
  if (!reuse && round === 1) return fauxAssistantMessage(fauxToolCall('inspect_material', { snapshotId: snapshot.id }));
  if (round === (reuse ? 1 : 2)) {
    if (reuse) {
      const skill = toolResult<{ slug: string }[]>(input, 'list_skills').find((item) => item.slug === promotion.slug);
      if (!skill) throw new Error('未检索到已确认的个人技能');
      return fauxAssistantMessage(
        fauxToolCall('run_skill', {
          slug: skill.slug,
          params,
          inputIds: [snapshot.id],
        }),
      );
    }
    const inspected = toolResult<{ preview: string }>(input, 'inspect_material');
    if (inspected.preview !== 'category,amountCents') throw new Error('费用表格的列格式已变化');
    return fauxAssistantMessage(
      fauxToolCall('run_script', {
        name: '合计.txt',
        script,
        params,
        inputIds: [snapshot.id],
      }),
    );
  }
  const run = toolResult<{ id: string; status: string }>(input, reuse ? 'run_skill' : 'run_script');
  if (run.status !== 'succeeded') throw new Error('费用计算未完成');
  return fauxAssistantMessage(
    fauxToolCall('finish_work', {
      decision: {
        kind: 'deliver',
        body: '课程费用合计已保存到附件。',
        citations: [],
        runIds: [run.id],
        changesNextAction: false,
      },
    }),
  );
}

function measure(calls: Bench['calls']) {
  let scriptTokens = 0,
    outputTokens = 0,
    scripts = 0,
    skills = 0;
  for (const call of calls) {
    if (!call.output) throw new Error('缺少模型输出记录');
    for (const block of call.output.content) {
      if (block.type === 'toolCall') {
        outputTokens += encode(block.name + JSON.stringify(block.arguments)).length;
        if (block.name === 'run_script') {
          scripts++;
          if (typeof block.arguments.script !== 'string') throw new Error('没有实际生成的脚本');
          scriptTokens += encode(block.arguments.script).length;
        }
        if (block.name === 'run_skill') skills++;
      } else if (block.type === 'thinking' || block.type === 'text') {
        outputTokens += encode(block.type === 'text' ? block.text : block.thinking).length;
      }
    }
  }
  return { scriptTokens, outputTokens, rounds: calls.length, scripts, skills };
}

export async function skillReuse(b: Bench): Promise<void> {
  const instructions =
    '用实验材料费用.csv，按 category 筛选「课程」，合计 amountCents。以 UTF-8 文本附件「合计.txt」交回整数分，只写数字，不加换行。用参数 category；有已确认的分类合计技能就复用。';
  const createTask = async () =>
    (
      await b.api('POST', '/v1/assistant/tasks', {
        title: '实验材料费用',
        instruction: instructions,
      })
    ).taskId as string;
  const first = await createTask();
  const { ctx, owner } = b;
  const grant = { id: 'synthetic-course-folder', owner_id: owner, revision: 0 };
  ctx.db.run(
    `INSERT INTO agent_file_grants(id,owner_id,label,kind,token_hash,creation_key,created_at)
    VALUES(?,?,'实验统计','course','bench-hash','bench-grant',?)`,
    [grant.id, owner, ctx.clock.now()],
  );
  const bytes = Buffer.from(csv);
  grant.revision = updateCatalog(ctx, grant, 0, [
    {
      key: checksum(filename),
      sha256: checksum(bytes),
      size: bytes.length,
      name: filename,
    },
  ]).revision;
  const file = ctx.db.get<{ id: string }>('SELECT id FROM agent_material_files WHERE grant_id=?', [grant.id])!;
  requestTaskMaterial(ctx, owner, first, file.id);
  const request = ctx.db.get<{ id: string }>('SELECT id FROM agent_file_requests WHERE task_id=? AND file_id=?', [
    first,
    file.id,
  ])!;
  await saveRequestedSnapshot(ctx, grant, request.id, bytes.toString('base64'));

  async function analyze(taskId: string, reuse: boolean) {
    const offset = b.calls.length,
      prefix = reuse ? 'reuse' : 'first';
    const before = b.providerCostMicrocents(),
      requests = b.providerRequests();
    b.plan((context, round) => scriptPlan(context, round, reuse));
    const assignment = findAssignment(ctx, owner, taskId)!;
    const result = await createPiDriver(ctx)
      .execute(
        owner,
        {
          now: ctx.clock.now(),
          task: assignmentContext(ctx, assignment),
          periodAt: null,
          preferences: [],
          reason: 'owner',
        },
        AbortSignal.timeout(105_000),
      )
      .finally(() => {
        b.metric(prefix + 'CostMicrocents', b.providerCostMicrocents() - before);
        b.metric(prefix + 'ProviderRequests', b.providerRequests() - requests);
        b.metric(prefix + 'Rounds', b.calls.length - offset);
      });
    const measured = measure(b.calls.slice(offset));
    b.metric(prefix + 'ScriptTokens', measured.scriptTokens);
    b.metric(prefix + 'OutputTokens', measured.outputTokens);
    b.metric(prefix + 'ScriptCalls', measured.scripts);
    b.metric(prefix + 'SkillCalls', measured.skills);
    b.check(
      reuse ? '第二份委托交回本次产物' : '第一份委托交回本次产物',
      result.kind === 'deliver' && result.runIds.length === 1,
    );
    if (result.kind !== 'deliver' || !result.runIds[0]) throw new Error('没有可验证的本次费用附件');
    const row = ctx.db.get<{
      id: string;
      params: string;
      inputs: string;
      output_sha256: string;
      output_bytes: Uint8Array;
    }>(
      `SELECT id,params,inputs,output_sha256,output_bytes FROM agent_material_runs
      WHERE owner_id=? AND task_id=? AND id=? AND artifact_id IS NOT NULL AND retired=0`,
      [owner, taskId, result.runIds[0]],
    );
    if (!row) throw new Error('委托所引用的运行记录缺失');
    b.metric(prefix + 'RunId', row.id);
    b.metric(prefix + 'Hash', row.output_sha256);
    if (reuse) {
      const boundParams = JSON.parse(row.params);
      const boundInputs = JSON.parse(row.inputs);
      const categoryMatches = boundParams?.category === params.category;
      const sourceMatches =
        Array.isArray(boundInputs) && boundInputs.length === 1 && boundInputs[0]?.sha256 === checksum(bytes);
      b.metric('reuseCategory', categoryMatches ? params.category : '未匹配');
      b.metric('reuseInputCount', Array.isArray(boundInputs) ? boundInputs.length : 0);
      b.check('复用回执绑定课程参数与已核验的费用表快照', categoryMatches && sourceMatches);
    }
    const data = Buffer.from(row.output_bytes);
    const matchesAmount =
      b.mode === 'real' ? data.toString('utf8').trim() === '1500' : data.equals(Buffer.from('1500'));
    b.check(
      reuse ? '复用产物实际为 1500 分' : '初次产物实际为 1500 分',
      matchesAmount && checksum(data) === row.output_sha256,
    );
    return {
      ...measured,
      run: row.id,
      hash: row.output_sha256,
    };
  }

  const initial = await analyze(first, false);
  const preview = await b.api('POST', '/v1/assistant/tasks/' + first + '/skills/preview', {
    ...promotion,
    sourceRunId: initial.run,
  });
  const pending = await b.api('GET', '/v1/assistant/skills');
  b.check(
    '预览包含原脚本、输出校验值，确认前技能库为空',
    preview.tier === 'L2' &&
      preview.status === 'pending' &&
      pending.items.length === 0 &&
      preview.diff.some((d: { after: string }) => d.after === initial.hash) &&
      preview.diff.some(
        (d: { after: string }) =>
          d.after ===
          ctx.db.get<{ script: string }>('SELECT script FROM agent_material_runs WHERE id=?', [initial.run])?.script,
      ),
  );
  await b.api('POST', '/v1/ai/assistant/proposals/' + preview.id + '/commit');
  const second = await createTask();
  requestTaskMaterial(ctx, owner, second, file.id);
  const reused = await analyze(second, true);
  const current = await b.api('GET', '/v1/assistant/skills');
  b.check(
    '第二次直接复用一次，无重写、无重试',
    initial.scripts === 1 &&
      initial.skills === 0 &&
      reused.scripts === 0 &&
      reused.skills === 1 &&
      current.items[0]?.usageCount === 1 &&
      ctx.db.get<{ n: number }>('SELECT COUNT(*) n FROM agent_material_runs WHERE owner_id=? AND task_id=?', [
        owner,
        second,
      ])?.n === 1,
  );
  b.check('两张独立运行回执匹配同一个确定性 SHA-256', initial.run !== reused.run && initial.hash === reused.hash);
  b.check(
    '同一计算的脚本 Token 归零、完整输出 Token 减少且请求轮次不增加',
    reused.scriptTokens === 0 &&
      reused.scriptTokens < initial.scriptTokens &&
      reused.outputTokens < initial.outputTokens &&
      (b.mode === 'real' ? reused.rounds <= initial.rounds : reused.rounds < initial.rounds),
  );
  b.metric('tokenizer', 'o200k_base BPE of emitted text, reasoning and tool calls (names + arguments)');
}
