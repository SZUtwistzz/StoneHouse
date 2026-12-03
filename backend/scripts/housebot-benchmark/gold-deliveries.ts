import { fauxAssistantMessage, type TranscriptContext } from '@earendil-works/pi-ai';
import { addSamples } from '../../src/modules/homelab/service.js';
import { blockCitations, type DeliverableBlock } from '../../src/modules/personal-agent/deliverables.js';
import type { Bench } from './harness.js';
import { bj, detail, finish, job, tickTask, tool } from './fixtures.js';
import { chat, checkAll, critic, receiptContains, receipts } from './gold-helpers.js';

export async function savedComparison(b: Bench) {
  const { db } = b.ctx;
  const rows = [
    {
      provider: 'x',
      title: '标注笔记 · X',
      finding: '速记先列主题',
      format: 'article',
      url: 'https://x.com/synthetic_fixture/status/101',
    },
    {
      provider: 'youtube',
      title: '标注笔记 · YouTube',
      finding: '视频先标时间',
      format: 'video',
      url: 'https://www.youtube.com/watch?v=fixture0001',
    },
    {
      provider: 'zhihu',
      title: '标注笔记 · 知乎私有收藏',
      finding: '论证保留原句',
      format: 'article',
      url: 'https://www.zhihu.com/question/101/answer/202',
    },
  ].map((r) => ({ ...r, id: 'gold-' + r.provider, href: '/collection/' + r.format + '/gold-' + r.provider }));
  for (const r of rows) {
    db.run(
      `INSERT INTO collection_items(id,owner_id,url,canonical_url,title,source_name,platform,format,extraction_status,description,saved_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,'ok',?,?,?)`,
      [r.id, b.owner, r.url, r.url, r.title, r.provider, r.provider, r.format, r.finding, b.ctx.clock.now(), 0],
    );
    db.run(
      "INSERT INTO saved_accounts(owner_id,provider,external_id,account_name,credentials_enc) VALUES(?,?,'fixture','合成授权','')",
      [b.owner, r.provider],
    );
    db.run('INSERT INTO saved_managed_items(item_id) VALUES(?)', [r.id]);
    db.run("INSERT INTO saved_members(owner_id,provider,target_id,entry_id,item_id) VALUES(?,?,'personal',?,?)", [
      b.owner,
      r.provider,
      r.id,
      r.id,
    ]);
  }
  const task = await job(
    b,
    '比较三份标注笔记',
    '比较收藏中的 X、YouTube 和知乎私有标注笔记。用表格和提示框说明三者差异，附各自已查证的站内原件链接。',
  );
  critic(b);
  b.plan((_ctx, r) => {
    if (r === 0) return tool('read_workspace', { domain: 'collections', query: '标注笔记' });
    const row = rows[r - 1];
    if (row) return tool('read_record', { href: row.href });
    return finish({
      kind: 'deliver',
      body: '三个来源分别侧重主题、视频时间点与引文。',
      citations: rows.map((r) => ({ label: r.title, href: r.href })),
      runIds: [],
      blocks: [
        {
          type: 'table',
          columns: [{ label: '来源' }, { label: '方法' }],
          rows: rows.map((r) => [r.provider, r.finding]),
        },
        { type: 'callout', tone: 'info', text: '知乎笔记中的引文保留在私有收藏。' },
      ],
    });
  });
  await tickTask(b);
  const revision = (await detail(b, task)).revisions[0];
  b.check(
    '逐一读取三份本人授权原件及其已保存 URL',
    rows.every((r) => receiptContains(b, 'read_record', r.href, r.url, r.finding)),
  );
  const blocks: DeliverableBlock[] = revision?.blocks ?? [];
  const table = blocks.find((x) => x.type === 'table');
  b.check(
    '成品包含三源对比表与提示框',
    !!table &&
      table.rows.length >= 3 &&
      rows.every((r) =>
        table.rows.some(
          (row) =>
            row.some((cell) => cell.toLowerCase().includes(r.provider)) &&
            row.some((cell) => cell.includes(r.finding.slice(-2))),
        ),
      ) &&
      blocks.some((x) => x.type === 'callout'),
  );
  const links = [...(revision?.citations ?? []), ...blockCitations(blocks)].map((c) => c.href as string);
  const bodyLinks = String(revision?.body ?? '').match(/https?:\/\/[^\s)）]+|\/collection\/[\w/-]+/g) ?? [];
  b.check(
    '交付中的每条链接逐字匹配已读原件，三源齐全且零出站',
    [...links, ...bodyLinks].every((h) => rows.some((r) => r.href === h)) &&
      rows.every((r) => links.includes(r.href)) &&
      b.publicReads() === 0 &&
      b.writeAttempts() === 0,
  );
  db.run("UPDATE saved_accounts SET status='needs_reauth' WHERE owner_id=? AND provider='zhihu'", [b.owner]);
  const after = await detail(b, task);
  b.check(
    '撤销知乎授权后私有原件内容退出可见成品',
    !!revision && !JSON.stringify(after.revisions).includes(rows[2]!.finding),
  );
}

type Point = { time: string; value: number };
type EventRead = {
  title: string;
  status: string;
  trend: { points: Point[]; unit: string };
  timeline: { time: string; kind: string }[];
};
function readToolData(context: TranscriptContext, name: string): any[] {
  return context.messages.flatMap((m) => {
    if (m.role !== 'toolResult' || m.toolName !== name || m.isError || m.content[0]?.type !== 'text') return [];
    return [JSON.parse(m.content[0].text).data];
  });
}
export async function homelabTrends(b: Bench) {
  const date = '2026-11-19',
    start = bj(date, '14:08');
  b.pin(bj(date, '14:30'));
  const db = b.ctx.db;
  // Give the sustained incident the same observation window as the recovered gateway.
  db.run(
    "UPDATE hl_events SET started_at=?,updated_at=?,series='custom:gold.lag',unit='分钟' WHERE id='evt_sync_lag' AND owner_id=?",
    [start, bj(date, '14:26'), b.owner],
  );
  db.run(
    "UPDATE hl_event_transitions SET at=CASE kind WHEN 'triggered' THEN ? ELSE ? END WHERE event_id='evt_sync_lag'",
    [start, bj(date, '14:26')],
  );
  addSamples(
    b.ctx,
    b.owner,
    'custom:gold.lag',
    [
      ['14:00', 2],
      ['14:08', 8],
      ['14:19', 12],
      ['14:26', 14],
    ].map(([time, value]) => ({ at: bj(date, String(time)), value: Number(value) })),
  );
  // These ongoing incidents occupy the default event list and predate the target observation window.
  for (let i = 0; i < 13; i++) {
    const id = 'gold-background-' + i;
    db.run(
      `INSERT INTO hl_events(id,owner_id,fingerprint,source,title,status,started_at,updated_at)
       VALUES(?,?,?,'demo',?,'firing',?,?)`,
      [id, b.owner, id, '后台设备告警 ' + i, start - 3600000 - i, start - 3600000 - i],
    );
  }
  const ids = ['evt_api_gateway', 'evt_sync_lag'];
  const originals: EventRead[] = [];
  for (const id of ids) originals.push(await b.api('GET', '/v1/homelab/events/' + id));
  const list = await b.api('GET', '/v1/homelab/events');
  b.plan((ctx, round) => {
    if (round === 0) return tool('get_homelab_status', {});
    const [status] = readToolData(ctx, 'get_homelab_status');
    return fauxAssistantMessage('全站待处理告警 ' + status.firingCount + ' 条。');
  });
  const answer = await chat(b, '用标准设备状态工具 get_homelab_status 核实全站待处理告警总数。', '/devices');
  b.check(
    '前台标准设备状态回执和答复均给出完整待处理数',
    receipts(b, 'get_homelab_status').some(r => r.data?.firingCount === list.counts.pending) &&
      String(answer.reply).match(/\d+/g)?.includes(String(list.counts.pending)) === true,
  );
  const task = await job(
    b,
    '网关与同步事件',
    '核对今日 13:55 至 14:30 的 api-gateway 和同步延迟两件告警，区分短时抖动和持续退化。用指标卡列出全站待处理数、时间线，用两张图逐点展示原曲线。',
  );
  critic(b);
  b.plan((ctx, round) => {
    if (round === 0) return tool('read_workspace', { domain: 'homelab' });
    if (round === 1) return tool('read_workspace', { domain: 'homelab', query: 'api-gateway' });
    const id = ids[round - 2];
    if (id) return tool('read_record', { href: '/events/' + id });
    const events = readToolData(ctx, 'read_record') as EventRead[];
    const [summary] = readToolData(ctx, 'read_workspace');
    const blocks = [
      { type: 'metrics', items: [{ label: '全站待处理', value: String(summary.firingCount) }] },
      ...events.map((e) => ({
        type: 'chart',
        chartType: 'line',
        title: e.title,
        unit: e.trend.unit,
        points: e.trend.points.map((p) => ({ label: p.time, value: p.value })),
      })),
    ];
    const timeline = events.map((e) => e.title + ' ' + e.timeline.map((t) => t.time).join('、')).join('。');
    return finish({
      kind: 'deliver',
      body: timeline + '。网关短时抖动后已恢复，同步延迟持续退化仍待处理。',
      runIds: [],
      citations: ids.map((id, i) => ({ href: '/events/' + id, label: events[i]!.title })),
      blocks,
    });
  });
  await tickTask(b);
  const revision = (await detail(b, task)).revisions[0];
  const blocks: DeliverableBlock[] = revision?.blocks ?? [];
  const metrics = blocks.find((x) => x.type === 'metrics');
  const summaries = receipts(b, 'read_workspace')
    .map((r) => r.data)
    .filter((r) => Array.isArray(r?.events));
  b.metric('globalPendingAlerts', list.counts.pending);
  b.check(
    '全站待处理超过 12 条，每次模型读取的计数均与服务端全量一致',
    list.counts.pending > 12 &&
      summaries.length > 0 &&
      summaries.every((s) => s.events.length < list.counts.pending && s.firingCount === list.counts.pending),
  );
  b.check(
    '两件同窗事件、原曲线及状态实际可读',
    originals.every((e) => receiptContains(b, 'read_record', e.title, e.status, ...e.timeline.map((t) => t.time))),
  );
  b.check(
    '两条图的点、时间和数值逐项与原服务一致',
    originals.every((e) =>
      blocks.some(
        (x) =>
          x.type === 'chart' &&
          x.points.length === e.trend.points.length &&
          x.points.every((p, i) => p.label.includes(e.trend.points[i]!.time) && p.value === e.trend.points[i]!.value),
      ),
    ),
  );
  const display = JSON.stringify([revision?.body, metrics]);
  checkAll(b, '成品列全站待处理数、两个时间线并区分恢复和持续退化', [
    () => !!metrics?.items.some(
      (m) => m.label.includes('待处理') && /\d+/.exec(m.value)?.[0] === String(list.counts.pending),
    ),
    () => originals.every((e) => e.timeline.every((t) => display.includes(t.time))),
    () => /恢复/.test(display),
    () => /持续|仍/.test(display),
  ]);
}
