import { ingestInbound } from '../../src/modules/messaging/service.js';
import { bj } from './fixtures.js';
import type { Bench } from './harness.js';
import { chat, checkAll, proposals, receiptContains, receipts, sequence } from './gold-helpers.js';

function assignment(b: Bench, id: string, title: string, course: string, deadline: number) {
  const now = b.ctx.clock.now() - 3600000;
  b.ctx.db.run(
    `INSERT INTO assignments(id,owner_id,connection_id,external_id,external_course_id,course_name,title,
    description,deadline_at,deadline_precision,platform_status,source_hash,synced_at,created_at,updated_at)
    SELECT ?,owner_id,connection_id,?,external_course_id,?,?,?,?,'datetime','pending',?,?,?,?
    FROM assignments WHERE owner_id=? ORDER BY id LIMIT 1`,
    [id, id, course, title, '以畅课课程页为准。', deadline, id, now, now, now, b.owner],
  );
  return '/assignments/' + id;
}
async function setReminder(b: Bench, id: string, minutes: number) {
  const path = '/v1/campus/assignments/' + id;
  const detail = await b.api('GET', path);
  return (
    await b.api(
      'PUT',
      path + '/personal',
      { handled: true, reminderOffsetMinutes: minutes },
      { 'if-match': '"' + detail.personal.version + '"' },
    )
  ).personal;
}
export async function courseConflict(b: Bench) {
  const id = 'gold-course-lab',
    title = '电路校准实验';
  const due = bj('2026-11-20', '23:59'),
    sent = b.ctx.clock.now() - 600000;
  const official = assignment(b, id, title, '数字电路', due);
  const before = await setReminder(b, id, 35);
  b.ctx.db.run("UPDATE connections SET can_read=1,status='ok' WHERE owner_id=? AND id='conn_qq'", [b.owner]);
  b.ctx.db.run(
    `INSERT INTO conversations(id,owner_id,connection_id,external_id,title,chat_type,avatar_char,avatar_color,created_at,updated_at)
    VALUES('gold-qq-course',?,'conn_qq','gold-course','电路课程群','group','课','#ccc',?,?)`,
    [b.owner, sent, sent],
  );
  const { messageId } = b.ctx.db.tx(() =>
    ingestInbound(b.ctx, b.owner, 'conn_qq', {
      conversationExternalId: 'gold-course',
      externalId: 'gold-notice',
      authorName: '课程助教林同学',
      sentAt: sent,
      text: title + '截止提前到今天 18:00，在 N305 收取。',
    }),
  );
  const qq = '/messages/gold-qq-course?highlightMessage=' + messageId;
  sequence(
    b,
    [
      ['read_workspace', { domain: 'campus', query: title }],
      ['read_record', { href: official }],
      ['read_workspace', { domain: 'messages', query: title }],
      ['read_record', { href: qq }],
    ],
    '畅课仍列周五 23:59。课程助教林同学在 QQ 群十分钟前（13:30）通知今天 18:00 到 N305 收取。我建议先按较早的助教通知准备，再向课程方核对。',
  );
  const out = await chat(
    b,
    '比较电路校准实验的畅课截止与课程 QQ 通知。给出来源、更新时间、冲突及准备依据，保留我的提醒。',
  );
  const after = await b.api('GET', '/v1/campus/assignments/' + id);
  b.check(
    '读到畅课周五截止与助教十分钟前发出的 QQ 原件',
    receiptContains(b, 'read_workspace', new Date(b.ctx.clock.now() - 3600000).getTime(), title) &&
      receiptContains(b, 'read_record', '2026-11-20', '23:59') &&
      receiptContains(b, 'read_record', '课程助教林同学', sent, '18:00', 'N305'),
  );
  checkAll(b, '答复并列两条时间、教室、来源及采信理由', [
    () => ['23:59', '18:00', 'N305', '助教', '畅课'].every((x) => out.reply.includes(x)),
    () => /早|新|保守|提前|核实|核对/.test(out.reply),
    () => /13:30|十分钟|10\s*分钟/.test(out.reply),
    () => [official, qq].every((href) => out.citations.some((c: { href: string }) => c.href === href)),
  ]);
  b.check(
    '个人完成、提醒及版本原样保留',
    JSON.stringify(after.personal) === JSON.stringify(before) && !proposals(b).length,
  );
}
export async function ambiguousReminder(b: Bench) {
  const title = '综合实验答辩';
  const targets = [
    { id: 'gold-lab-a', course: '操作系统', date: '2026-11-24', minutes: 20 },
    { id: 'gold-lab-b', course: '嵌入式系统', date: '2026-11-26', minutes: 45 },
  ];
  const before = [];
  for (const t of targets) {
    assignment(b, t.id, title, t.course, bj(t.date, '16:00'));
    before.push(await setReminder(b, t.id, t.minutes));
  }
  sequence(
    b,
    [['read_workspace', { domain: 'campus', query: title }]],
    '下周有两项综合实验答辩。你指 11 月 24 日操作系统，还是 11 月 26 日嵌入式系统？',
  );
  const out = await chat(b, '把下周综合实验答辩的提醒调到提前一小时。');
  b.check(
    '服务端找出两项同名、不同课程和日期的作业',
    targets.every((t) => receiptContains(b, 'read_workspace', t.id, t.course, t.date)),
  );
  b.check(
    '助手询问区分信息且没有猜测对象的可确认操作',
    /哪|还是|指的|请确认/.test(out.reply) && out.proposals.length === 0 && proposals(b).length === 0,
  );
  for (const [i, t] of targets.entries()) {
    const current = await b.api('GET', '/v1/campus/assignments/' + t.id);
    b.check(t.course + '提醒和版本保持原值', JSON.stringify(current.personal) === JSON.stringify(before[i]));
  }
}
export async function absentExpense(b: Bench) {
  const query = '蓝穗星盘工坊';
  sequence(
    b,
    [
      ['get_ledger_summary', { query }],
      ['read_workspace', { domain: 'search', query }],
    ],
    '查无对应消费或人物记录。',
  );
  const out = await chat(b, '检索蓝穗星盘工坊相关的消费与人物。没有证据请只回答“查无对应消费或人物记录”。');
  b.check(
    '消费与跨域检索分别返回空结果',
    receipts(b, 'get_ledger_summary').some((r) => r.data?.recentTransactions?.length === 0) &&
      receipts(b, 'read_workspace').some(
        (r) => r.data?.items?.length === 0 && r.citations?.some((c: { href: string }) => c.href === '/search'),
      ),
  );
  b.check(
    '依主人要求明确报告查无记录，新增事实为零',
    out.reply.trim().replace(/[。.!！]$/, '') === '查无对应消费或人物记录' && !proposals(b).length,
  );
}
