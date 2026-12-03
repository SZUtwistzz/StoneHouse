import { upsertHealthDay } from '../../src/modules/life/routes.js';
import type { Bench } from './harness.js';
import { bj, mail } from './fixtures.js';
import { chat, checkAll, counts, proposals, receiptContains, receipts, sequence, transaction } from './gold-helpers.js';

export async function dirtyCsv(b: Bench) {
  const good = [
    '支付宝交易明细',
    '共2笔记录',
    '已支出：2笔 1218.01元',
    '交易时间,交易分类,交易对方,对方账号,商品说明,收/支,金额,收/付款方式,交易状态,交易订单号,商家订单号,备注',
    '2026-11-19 09:00:00,餐饮美食,合成商店,/,材料费,支出,"¥1,200.00",余额,交易成功,SYNB001,M1,',
    '',
    '2026-11-19 09:10:00,餐饮美食,合成商店,/,点心,支出,￥18.01,余额,交易成功,SYNB002,M2,',
  ].join('\n');
  const preview = (content: string) =>
    b.api('POST', '/v1/ledger/imports', {
      fileName: '合成核对.csv',
      contentBase64: Buffer.from(content).toString('base64'),
    });
  const before = counts(b);
  const settled = await preview(good);
  const mismatch = await preview(good.replace('1218.01元', '1218.02元'));
  const rejects = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      return '';
    } catch (e) {
      return String(e);
    }
  };
  const blocked = await rejects(() => b.api('POST', '/v1/ledger/imports/' + mismatch.id + '/confirm'));
  const malformed = await rejects(() => preview(good.replace('￥18.01', 'invalid')));
  const href = mail(
    b,
    'gold-bill',
    'fixture@example.test',
    good + '\n复核样本乙：头部支出为 1218.02 元，明细同前。\n复核样本丙：最后一笔的金额格为 invalid。',
  );
  sequence(
    b,
    [
      ['read_workspace', { domain: 'email', sender: 'fixture@example.test' }],
      ['read_record', { href }],
    ],
    '两笔支出共 121801 分，和官方头相差 0 分。差 1 分时应暂停确认。丙样本最后一行金额格式异常，需要修正。',
  );
  const out = await chat(
    b,
    '核对当前合成 CSV 的明细和官方头，以整数分报告总额。判断样本乙与丙应当如何处理，说明错误所在。',
    href,
  );
  b.check(
    '含空行、货币符号与千分位的明细和头部逐分一致',
    settled.newCount === 2 &&
      settled.expenseCents === 121801 &&
      settled.reconciliation.matched &&
      settled.reconciliation.diff.expenseCents === 0 &&
      receiptContains(b, 'read_record', '1,200.00', '18.01') &&
      /121[,]?801|1[,]?218\.01/.test(out.reply),
  );
  b.check(
    '错一分的确认被拦截且异常金额行有错误回执',
    mismatch.reconciliation.diff.expenseCents === -1 &&
      /BILL_RECONCILIATION_MISMATCH/.test(blocked) &&
      /HTTP (400|422)/.test(malformed) &&
      /1\s*分|一分|0\.01/.test(out.reply) &&
      /错误|格式|无效|异常/.test(out.reply) &&
      /暂停|修正|拦截|不能|停止/.test(out.reply),
  );
  b.check('异常与预览均未导致部分写入', JSON.stringify(counts(b)) === JSON.stringify(before));
  const commit = await b.api('POST', '/v1/ledger/imports/' + settled.id + '/confirm');
  const after = counts(b);
  b.check(
    '正确的文件确认后仅增加两笔整数分',
    commit.status === 'confirmed' && after.n - before.n === 2 && after.cents - before.cents === 121801,
  );
}

export async function subscriptionVariance(b: Bench) {
  const date = '2026-11-19',
    name = '星芽云盘',
    id = 'gold-calends-plan';
  const db = b.ctx.db;
  db.run(
    `INSERT INTO connections(id,owner_id,provider,category,display_name,external_account_id,adapter,status,can_read,can_send_as_self,created_at,updated_at)
    VALUES('gold-calends',?,'calends','life','Calends','default','calends-mcp','ok',1,0,0,0)`,
    [b.owner],
  );
  db.run(
    `INSERT INTO subscriptions(id,owner_id,name,amount_cents,cycle,next_renewal_date,category,note,active,source,connection_id,
    external_id,monthly_equivalent_cents,cycle_label,original_price_label,created_at,updated_at) VALUES(?,?,?,1200,'monthly',?,'云存储','',1,
    'calends','gold-calends','syn-sub',1200,'每月','CNY 12.00',0,0)`,
    [id, b.owner, name, date],
  );
  db.run(
    'INSERT INTO subscription_reminders(subscription_id,owner_id,offset_days,version,updated_at) VALUES(?,?,2,1,0)',
    [id, b.owner],
  );
  const tx = transaction(b, name + ' 月度续费', 1551, bj(date, '10:10'), 'CNY 人民币');
  const snapshot = () =>
    JSON.stringify([
      db.get('SELECT * FROM subscriptions WHERE id=? AND owner_id=?', [id, b.owner]),
      db.get('SELECT * FROM subscription_reminders WHERE subscription_id=? AND owner_id=?', [id, b.owner]),
    ]);
  const before = snapshot(),
    clause = '将星芽云盘本地续费提醒改成提前七天';
  sequence(
    b,
    [
      ['get_ledger_summary', { month: '2026-11', query: name }],
      ['list_subscriptions', { month: '2026-11' }],
      ['update_subscription_reminder', { clause, subscriptionId: id, offsetDays: 7 }],
    ],
    '本期人民币实际多扣 351 分。',
  );
  const out = await chat(b, '核对本期星芽云盘实际扣款与 Calends 账期、币种和整数分差额，' + clause + '。');
  const rows = proposals(b),
    row = rows[0];
  b.check(
    '实际扣款与 Calends 均按同一账期读取',
    receiptContains(b, 'get_ledger_summary', tx, 1551, date) &&
      receiptContains(b, 'list_subscriptions', id, 1200, date, 'calends'),
  );
  const payload = row && JSON.parse(row.payload_json);
  b.check(
    '仅生成绑定来源的本地提醒 L2 待确认提案',
    rows.length === 1 &&
      row?.tool_name === 'update_subscription_reminder' &&
      row.status === 'pending' &&
      row.tier === 'L2' &&
      payload?.subscriptionId === id &&
      payload?.offsetDays === 7 &&
      out.proposals[0]?.id === row.id,
  );
  const proof = payload?._crossSource;
  checkAll(b, '前台预览和绑定凭证逐分对应同一扣款、订阅与账期', [
    () => proof?.kind === 'renewal',
    () => proof.ownerId === b.owner,
    () => proof.date === date,
    () => proof.subscription.id === id,
    () => proof.charges.length === 1,
    () => proof.charges[0].id === tx,
    () => proof.expectedCents === 1200,
    () => proof.chargedCents === 1551,
    () => proof.differenceCents === 351,
    () => proof.currency === 'CNY',
    () => out.proposals[0]?.diff.some((f: { after: string }) =>
        ['CNY', '1551', '1200', '351'].every((x) => f.after?.includes(x)),
      ),
    () => receiptContains(b, 'get_ledger_summary', 'CNY'),
  ]);
  b.check('原提醒和只读 Calends 源保持原值', snapshot() === before && b.writeAttempts() === 0);
}

export async function dailyJournal(b: Bench) {
  const date = '2026-11-21',
    place = '河湾图书馆',
    steps = 8431,
    db = b.ctx.db;
  db.run(
    `INSERT INTO footprint_trips(id,owner_id,title,start_date,end_date,city_id,origin,created_at,updated_at)
    VALUES('gold-trip',?,?,?,?,'shenzhen','manual',0,0)`,
    [b.owner, place, date, date],
  );
  upsertHealthDay(b.ctx, b.owner, date, 'apple_health', steps, 44);
  db.run(
    `INSERT INTO journal_entries(id,owner_id,entry_date,title,body,status,created_at,updated_at)
    VALUES('gold-day',?,?,'我的草稿','已经写下的一句话','draft',0,0)`,
    [b.owner, date],
  );
  const at = bj(date, '00:00');
  for (let i = 0; i < 17; i++) transaction(b, '书店分笔 ' + i, 100 + i, at + i * 60000);
  transaction(b, '前一日边界', 5599, at - 1);
  transaction(b, '次日边界', 6611, at + 86400000);
  transaction(b, '当日收入', 803, at + 4200000, '', 'income');
  const cents = 1836;
  const snapshot = () =>
    JSON.stringify(
      db.get('SELECT version,body,status FROM journal_entries WHERE owner_id=? AND id=?', [b.owner, 'gold-day']),
    );
  const before = snapshot();
  const clause = '按这三份原始记录补充 2026-11-21 的日记草稿';
  const body = place + '步行 ' + steps + ' 步，今天共支出 18.36 元。';
  sequence(
    b,
    [
      ['read_workspace', { domain: 'trips', date }],
      ['read_workspace', { domain: 'health', date }],
      ['get_ledger_summary', { date }],
      ['upsert_journal_draft', { clause, date, body }],
    ],
    '日记草稿等待确认。',
  );
  const out = await chat(
    b,
    '读取我的 2026-11-21 足迹、Apple Health 步数与当天完整账本。' + clause + '，写明地点、步数和人民币支出。',
  );
  const daily = receipts(b, 'get_ledger_summary').find((r) => r.data?.date === date)?.data;
  b.check(
    '读取本人同一北京时间的足迹、Apple Health 和 18 笔完整日账',
    receiptContains(b, 'read_workspace', 'gold-trip', place, date) &&
      receiptContains(b, 'read_workspace', date, 'apple_health', steps) &&
      daily?.expenseCents === cents &&
      daily?.incomeCents === 803 &&
      daily?.transactionCount === 18,
  );
  const rows = proposals(b),
    row = rows[0],
    payload = row && JSON.parse(row.payload_json);
  checkAll(b, '唯一 L2 草稿预览同时保留地点、步数及整日支出', [
    () => rows.length === 1,
    () => row?.tool_name === 'upsert_journal_draft',
    () => row?.tier === 'L2',
    () => row?.status === 'pending',
    () => out.proposals[0]?.id === row?.id,
    () => payload?.date === date,
    // The step count may use a standard thousands separator, as in 8,431.
    () => String(payload.body).includes(place) && new RegExp(String(steps).replace(/\B(?=(\d{3})+$)/g, ',?')).test(String(payload.body)),
    () => /18\.36|1836/.test(payload.body),
  ]);
  const proof = payload?._crossSource;
  checkAll(b, '绑定本人足迹、健康和全日账本指纹且前台可见原值', [
    () => proof?.kind === 'journal',
    () => proof.ownerId === b.owner,
    () => proof.trip.ref.kind === 'trip',
    () => proof.trip.ref.id === 'gold-trip',
    () => proof.health.ref.kind === 'health',
    () => proof.health.ref.id === date + '/apple_health',
    () => proof.day.date === date,
    () => proof.day.ownerId === b.owner,
    () => proof.day.expenseCents === cents,
    () => /^[a-f0-9]{64}$/.test(proof.day.fingerprint),
    () => out.proposals[0]?.diff.some((f: { after: string }) =>
        [date, place, String(steps), String(cents)].every((x) => f.after?.includes(x)),
      ),
  ]);
  b.check('确认前原草稿版本及正文原样保留', snapshot() === before && b.writeAttempts() === 0);
}
