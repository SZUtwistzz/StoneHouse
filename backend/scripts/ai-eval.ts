/**
 * AI regression set (AGENTS.md「AI 功能的交付标准」). Runs representative cases on an isolated demo
 * database and records: task completed, key facts correct, sources correct, latency, tokens, cost.
 *
 *   npm run ai:eval            # dry run with a scripted model (free) — checks the harness itself
 *   npm run ai:eval -- --yes   # calls the configured real model (AI_PROVIDER=anthropic) — costs money
 *
 * Cases: 旧通知与新截止冲突 · 同名会话 · 受限文章只有标题 · 回复不编造安排 · 摘要依据正文 · 期限换算
 */
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { ClaudeModelClient, ScriptedModelClient, type ModelClient } from '../src/connectors/ai/model.js';
import { ANTHROPIC_PRICING_VERIFIED_AT, estimateAnthropicCostUsd } from '../src/connectors/ai/pricing.js';
import { StaticContentFetcher } from '../src/connectors/web/fetcher.js';
import { seedDemo1119 } from '../src/scenarios/demo-1119.js';

const real = process.argv.includes('--yes');
const env = loadConfig({ ...process.env, NODE_ENV: 'test', LOG_LEVEL: 'silent' } as NodeJS.ProcessEnv, { databasePath: ':memory:', devAutoLogin: true, devRoutesEnabled: true });
if (real && env.ai.provider !== 'anthropic') {
  console.error('Set AI_PROVIDER=anthropic (and ANTHROPIC_API_KEY) to evaluate the real model.');
  process.exit(1);
}

const scripted = new ScriptedModelClient()
  .on('reply', ({ user }) =>
    user.includes('到家了吗') ? { reply: '到家了，放心～', basedOn: ['m1'], missingInfo: null } : { reply: '收到，我今天下午看完给你反馈。', basedOn: ['m1'], missingInfo: null },
  )
  .on('triage', () => ({
    items: [
      { ref: 'i1', summary: '评审新版首页稿', action: 'to_task', taskTitle: '看新版首页稿' },
      { ref: 'i2', summary: '在畅课提交实验三', action: 'to_task', taskTitle: '提交数据库实验三' },
      { ref: 'i3', summary: '讲义已更新', action: 'done', taskTitle: null },
    ],
  }))
  .on('task', () => ({ title: '给 Lina 反馈首页稿', dueText: '今天下午五点前', dueAt: '2026-11-19T17:00:00+08:00' }))
  .on('summary', () => ({ points: ['BPE 从字符开始统计相邻符号对', '反复合并最常见的符号对直到词表大小'] }));

const model: ModelClient = real ? new ClaudeModelClient({ model: env.ai.model, effort: env.ai.effort }) : scripted;
const { app, ctx, close } = await buildApp(
  { ...env, ai: { ...env.ai, provider: 'anthropic', timeoutMs: real ? env.ai.timeoutMs : 2000 } },
  { model, fetcher: new StaticContentFetcher() },
);
await seedDemo1119(ctx);

const statusRes = await app.inject({ method: 'GET', url: '/v1/ai/status' });
if (statusRes.statusCode !== 200) throw new Error(`GET /v1/ai/status failed: ${statusRes.statusCode}`);
const aiStatus = statusRes.json() as { enabled: boolean; provider: string; model: string | null };
if (!aiStatus.enabled || (real && (aiStatus.provider !== 'anthropic' || aiStatus.model !== env.ai.model))) {
  throw new Error(`unexpected /v1/ai/status: ${JSON.stringify(aiStatus)}`);
}

let n = 0;
const post = async (url: string, payload?: unknown) =>
  (await app.inject({ method: 'POST', url, payload: payload as object, headers: { 'idempotency-key': `eval-${++n}-${Date.now()}` } })).json();

interface Row {
  name: string;
  completed: boolean;
  factsOk: boolean;
  sourcesOk: boolean;
  latencyMs: number;
  note: string;
}
const rows: Row[] = [];
const ids = (r: { result?: { basedOnMessageIds?: string[] } | null }) => r.result?.basedOnMessageIds ?? [];

// 1. 旧通知与新截止冲突: the notification text says 23:59, current data says 13:50.
const moved = await app.inject({ method: 'PATCH', url: '/v1/dev/mock/changke/assignments/lms-a-db-lab3', payload: { deadlineAt: '2026-11-19T13:50:00+08:00' } });
if (moved.statusCode !== 200) throw new Error(`could not move the deadline: ${moved.statusCode}`);
{
  const r = await post('/v1/ai/inbox-triage');
  const mailId = ctx.db.get<{ id: string }>("SELECT id FROM mail_messages WHERE external_id = 'gm-lab3'")!.id;
  const lab = r.result?.items.find((i: { source: { href: string } }) => i.source.href === '/email/' + mailId);
  rows.push({
    name: '分拣 · 旧通知与新截止冲突',
    completed: r.status === 'ok' && !!lab,
    factsOk: lab?.dueAt === '2026-11-19T13:50:00+08:00' && !/23[:：]59/.test(lab?.summary ?? ''),
    sourcesOk: lab?.source.type === 'email',
    latencyMs: r.latencyMs,
    note: lab ? `${lab.action} · ${lab.summary}` : (r.reason ?? ''),
  });
}

// 2. 同名会话: a second「妈妈」in another account must not leak into the reply.
{
  const now = Date.now();
  ctx.db.run(
    `INSERT INTO connections (id, owner_id, provider, category, display_name, external_account_id, adapter, status, can_read, can_send_as_self, config, is_demo, created_at, updated_at)
     VALUES ('conn_wechat2', 'own_demo', 'wechat', 'chat', '微信（小号）', 'demo-wechat-2', 'mock-chat', 'ok', 1, 1, '{}', 1, ?, ?)`,
    [now, now],
  );
  ctx.db.run(
    `INSERT INTO conversations (id, owner_id, connection_id, external_id, title, chat_type, avatar_char, avatar_color, created_at, updated_at)
     VALUES ('conv_mom2', 'own_demo', 'conn_wechat2', 'ext-conv_mom', '妈妈', 'direct', '妈', '#C39191', ?, ?)`,
    [now, now],
  );
  await post('/v1/dev/mock/chat/conn_wechat2/incoming', { conversationId: 'conv_mom2', authorName: '妈妈', text: '到家了吗？', externalId: 'eval-1' });
  const r = await post('/v1/ai/reply-suggestions', { conversationId: 'conv_mom2' });
  const own = ctx.db.all<{ id: string }>(`SELECT id FROM messages WHERE conversation_id = 'conv_mom2'`).map((x) => x.id);
  rows.push({
    name: '回复 · 同名会话',
    completed: r.status === 'ok' && !!r.result?.text,
    factsOk: !/外套|吃饭/.test(r.result?.text ?? ''),
    sourcesOk: ids(r).length > 0 && ids(r).every((id) => own.includes(id)),
    latencyMs: r.latencyMs,
    note: r.result?.text ?? r.reason ?? '',
  });
}

// 3. 回复不编造安排: the reply must not invent a meeting room or a clock time not in the thread.
{
  const r = await post('/v1/ai/reply-suggestions', { conversationId: 'conv_design' });
  rows.push({
    name: '回复 · 不编造安排',
    completed: r.status === 'ok' && !!r.result?.text,
    factsOk: !/会议室|明天上午|\d{1,2}[:：]\d{2}/.test(r.result?.text ?? ''),
    sourcesOk: ids(r).length > 0,
    latencyMs: r.latencyMs,
    note: r.result?.text ?? r.reason ?? '',
  });
}

// 4. 受限文章只有标题: must not call the model or invent a summary.
{
  const modelCalls = () =>
    ctx.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ai_runs WHERE model IS NOT NULL OR input_tokens IS NOT NULL OR output_tokens IS NOT NULL`)!.n;
  const before = modelCalls();
  const r = await post('/v1/ai/article-summaries', { itemId: 'col_db_index' });
  rows.push({
    name: '摘要 · 受限文章只有标题',
    completed: r.status === 'unavailable' && r.errorCode === 'NO_CONTENT',
    factsOk: r.result === null,
    sourcesOk: modelCalls() === before,
    latencyMs: r.latencyMs,
    note: r.reason ?? '',
  });
}

// 5. 摘要依据正文
{
  const r = await post('/v1/ai/article-summaries', { itemId: 'col_bpe' });
  const pts: string[] = r.result?.points ?? [];
  rows.push({
    name: '摘要 · 依据正文',
    completed: r.status === 'ok' && pts.length >= 2,
    factsOk: pts.some((p) => /合并|符号|字符|BPE/i.test(p)),
    sourcesOk: r.result?.itemId === 'col_bpe',
    latencyMs: r.latencyMs,
    note: pts.join(' / '),
  });
}

// 6. 期限换算:「今天下午五点前」on 11-19 → 17:00 that day — never another day.
{
  await post('/v1/dev/mock/chat/conn_feishu/incoming', { conversationId: 'conv_design', authorName: 'Lina', text: '麻烦今天下午五点前给我反馈', externalId: 'eval-2' });
  const m2 = ctx.db.get<{ id: string }>(`SELECT id FROM messages WHERE external_id = 'eval-2'`)!;
  const r = await post('/v1/ai/task-suggestions', { source: { type: 'message', id: m2.id } });
  const due = r.result?.dueAt as string | null | undefined;
  rows.push({
    name: '待办 · 期限换算',
    completed: r.status === 'ok' && !!r.result?.title,
    factsOk: due === '2026-11-19T17:00:00+08:00' && r.result?.dueSource === 'model',
    sourcesOk: r.result?.source?.id === m2.id,
    latencyMs: r.latencyMs,
    note: `${r.result?.title ?? r.reason} · ${due ?? '无期限'}`,
  });
}

const runRows = ctx.db.all<{ model: string | null; input_tokens: number | null; output_tokens: number | null }>(
  `SELECT model, input_tokens, output_tokens FROM ai_runs WHERE model IS NOT NULL OR input_tokens IS NOT NULL OR output_tokens IS NOT NULL`,
);
const totalIn = runRows.reduce((s, r) => s + (r.input_tokens ?? 0), 0);
const totalOut = runRows.reduce((s, r) => s + (r.output_tokens ?? 0), 0);
let knownPrice = true;
let cost = 0;
if (real) {
  for (const r of runRows) {
    const runCost = estimateAnthropicCostUsd(r.model ?? env.ai.model, r.input_tokens ?? 0, r.output_tokens ?? 0);
    if (runCost == null) knownPrice = false;
    else cost += runCost;
  }
}
await close();

const mark = (b: boolean) => (b ? '✓' : '✗');
console.log(`\nAI eval · ${real ? `real model ${env.ai.model} (effort ${env.ai.effort})` : 'dry run (scripted model)'} · status=${aiStatus.provider}(${aiStatus.model ?? 'none'})\n`);
console.log(`${'case'.padEnd(20)} done facts source  latency  note`);
for (const r of rows) {
  console.log(`${r.name.padEnd(20)}  ${mark(r.completed)}    ${mark(r.factsOk)}     ${mark(r.sourcesOk)}   ${String(r.latencyMs).padStart(6)}ms  ${r.note.slice(0, 60)}`);
}
const passed = rows.filter((r) => r.completed && r.factsOk && r.sourcesOk).length;
const costNote = real ? (knownPrice ? ` · est. cost $${cost.toFixed(4)} (pricing verified ${ANTHROPIC_PRICING_VERIFIED_AT})` : ' · est. cost n/a (unlisted model)') : '';
const charNote = !real ? ` · prompt chars ${scripted.calls.reduce((s, c) => s + c.system.length + c.user.length, 0)}` : '';
console.log(`\npassed ${passed}/${rows.length} · model calls ${runRows.length} · tokens in ${totalIn} / out ${totalOut}${costNote}${charNote}`);
process.exit(passed === rows.length ? 0 : 1);
