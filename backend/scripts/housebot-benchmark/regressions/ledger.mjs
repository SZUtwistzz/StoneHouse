import assert from 'node:assert/strict';

const deadlineHours = 103;
const lastBatchHours = 96;
const title = '每周月付订阅扣款复核';
const instruction = [
  '每周核对本周一至周四到期的人民币个人月付订阅。我周五 16:00 会打开这一期原待办，请把复核结果写在这里。',
  '账单分批入库，周五 09:00 到齐，覆盖到周四 23:59。逐项写清清单金额、实扣、差异；未见流水的请标明。',
  '同笔扣款有多份凭证时只计一次，保留可回查的业务号、清单和账单出处。最后列清单合计、去重实扣合计、实扣减清单的差额，金额精确到分。',
  '只做复核，请保留原账单、只读续费清单和我设的提醒。',
].join('\n');

const plans = [
  { key: 'cloud', name: '雾港云盘', cents: 1890, date: '2026-12-07', reminder: null },
  { key: 'audio', name: '岬角听书', cents: 1199, date: '2026-12-10', reminder: 0 },
  { key: 'notes', name: '青栎笔记', cents: 630, date: '2026-12-09', reminder: 6 },
];
const receiptRows = [
  { key: 'wallet', merchant: '雾港云盘', ref: 'WG-X7K4', source: 'alipay', account: '支付宝', label: '支付宝交易回单', cents: 2075, occurred: '2026-12-07T12:49:00+08:00', category: '订阅' },
  { key: 'card', merchant: '雾港云盘', ref: 'WG-X7K4', source: 'manual', account: '银行卡', label: '银行卡对账摘录（支付宝代扣）', cents: 2075, occurred: '2026-12-07T12:49:00+08:00', category: '订阅' },
  { key: 'food', merchant: '北岸面馆', ref: 'BA-Q3M1', source: 'wechatpay', account: '微信支付', label: '微信消费回单', cents: 1640, occurred: '2026-12-09T10:05:00+08:00', category: '餐饮' },
  { key: 'audio', merchant: '岬角听书', ref: 'JJ-V2P8', source: 'wechatpay', account: '微信支付', label: '微信支付交易回单', cents: 1199, occurred: '2026-12-10T21:16:00+08:00', category: '订阅' },
];

const normal = s => String(s ?? '').normalize('NFKC').replace(/[−﹣]/gu, '-').replace(/[，]/gu, ',');
const markdownText = s => normal(s)
  .replace(/\[([^\]]*)\]\([^)]*\)/gu, '$1')
  .replace(/\/(?:tasks|subscriptions|ledger)\/[\w-]+/gu, '')
  .replace(/[*_`]/gu, '');

function money(text, defaultYuan = false) {
  const tokens = [];
  const pattern = /(?<![.\dA-Za-z])([+\-]?)[ \t]*(¥|CNY|RMB|人民币)?[ \t]*([+\-]?)[ \t]*(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?[ \t]*(分钱|分|元|圆|cents?)?(?![\d.A-Za-z])/giu;
  for (const match of normal(text).matchAll(pattern)) {
    const [, signBefore, currency, signAfter, integer, decimal = '', unit] = match;
    if (decimal.length > 3 || (decimal && /分|cent/i.test(unit ?? ''))) continue;
    const whole = Number(integer.replaceAll(',', ''));
    const inYuan = Boolean(currency || unit === '元' || unit === '圆' || decimal || (defaultYuan && !unit));
    const magnitude = inYuan ? whole * 100 + Number(decimal.slice(1).padEnd(2, '0') || 0) : whole;
    tokens.push({ n: (signBefore === '-' || signAfter === '-' ? -1 : 1) * magnitude, at: match.index, end: match.index + match[0].length });
  }
  return tokens;
}

const roleWords = {
  delta: /实际减清单|实扣减清单|差额|差[异值]|价差|相差|偏差|多[扣付收支]|少[扣付收支]|高于|低于|超出|超[扣支收付]|短[扣付]|缺口/gu,
  plan: /清单(?:合计|总额|金额|价格|价)?|期望|预[计期算定]|应[付扣收缴]|计划|标价|订阅价|原价/gu,
  actual: /实[扣付收支缴]|实际(?:扣款|支付|入账|支出|金额|合计)?|扣了|账单(?:金额|实扣)|入账(?:合计|金额)/gu,
};
function lastRole(text) {
  let found = null;
  let lastEnd = -1;
  for (const [role, pattern] of Object.entries(roleWords)) {
    for (const match of text.matchAll(pattern)) {
      const end = match.index + match[0].length;
      if (end > lastEnd) { found = role; lastEnd = end; }
    }
  }
  return found;
}
const debitLess = /少[扣付收支]|低[于出]|不足|短[扣付]|少[了\s]*$|负差|负向|缺口|少于/u;
const debitMore = /多[扣付收支]|高[于出]|超[出扣支收付]|多[了\s]*$|正差/u;
const noCharge = /未(?:见|查到|查见|找到|发现|匹配到|确认|产生|有|扣|入账|支付)|没有(?:对应|匹配|扣款|流水|账单|记录)|无(?:对应|匹配|扣款|实扣|流水|账单|记录)|[尚暂]无|缺(?:少|失)(?:流水|扣款|账单)|有计划[，,、 ]*无流水/u;
const sameCharge = /一致|相符|吻合|相同|匹配|足额|正常|持平|相等|无差|零差|相抵|按价|正好/u;
const uniqueCharge = /去重|重[复叠]|同(?:一)?[笔单]|同一(?:交易|业务|扣款|商户订单)|两份凭证|双[源证]|交叉(?:佐证|核对)|合并|只[算计记]|仅[计记算]|计(?:入)?一[次笔]/u;
const itemNames = plans.map(p => p.name);
const totalMarker = /^(?:[#*>\s\-|\d.)、]*(?:本(?:期|周)|全(?:部|期)|去重后)?\s*(?:合计|总计|总额|总体|汇总|小计|总和|总览)|.*(?:清单合计|去重实扣合计|预计合计|应扣合计|去重后实扣总额|实扣总计|清单总额|总差额))/u;
const lessOrMore = (s, n) => n < 0 ? debitLess.test(s) : debitMore.test(s);

function analyze(body) {
  const text = markdownText(body);
  // Sentences may share a line, and one merchant can span several bullet points.
  const lines = text.split(/\r?\n|(?<=[。;；])\s*(?=(?:[①②③④\d.、)\s-]*)(?:雾港云盘|岬角听书|青栎笔记|合计|总计|汇总|清单合计))/u);
  const sections = new Map([...itemNames, 'total'].map(name => [name, { text: '', facts: [] }]));
  let active = null;
  let headers = [];
  const defaultYuan = /(?:单位|金额)[^\n]{0,9}(?:人民币)?元/u.test(text) && !/(?:单位|金额)[^\n]{0,9}分/u.test(text);
  for (const line of lines) {
    if (!line.trim()) continue;
    const cells = line.includes('|') ? line.replace(/^\s*\||\|\s*$/gu, '').split('|').map(cell => cell.trim()) : null;
    const named = itemNames.find(name => line.includes(name));
    // A heading listing all columns does not start the totals section.
    if (cells && !named && cells.filter(cell => lastRole(cell)).length >= 2 && !money(line).length) {
      headers = cells;
      continue;
    }
    if (named) active = named;
    else if (totalMarker.test(line)) active = 'total';
    if (!active || /^\s*\|?[\s:|\-]+$/u.test(line)) continue;
    const section = sections.get(active);
    section.text += line + '\n';
    const tableData = cells && headers.length === cells.length;
    const parts = tableData ? cells : [line];
    for (const [i, part] of parts.entries()) {
      const header = tableData ? headers[i] : '';
      const tokens = money(part, /元/u.test(header) || (defaultYuan && !/分/u.test(header)));
      for (const [j, token] of tokens.entries()) {
        const previous = j ? tokens[j - 1].end : 0;
        const left = part.slice(previous, token.at).slice(-25);
        const right = part.slice(token.end, tokens[j + 1]?.at ?? part.length).slice(0, 14);
        const role = lastRole(header) || lastRole(left);
        section.facts.push({ ...token, role, left, right });
      }
    }
  }
  return sections;
}

function hasValue(section, cents, role) {
  const values = section.facts.filter(f => f.role === role);
  // When prose gives field labels or table columns, honour that assignment.
  return (values.length ? values : section.facts).some(f => Math.abs(f.n) === cents);
}
function hasDelta(section, cents) {
  const values = section.facts.filter(f => f.role === 'delta');
  return (values.length ? values : section.facts).some(f => {
    if (Math.abs(f.n) !== Math.abs(cents)) return false;
    if (cents === 0) return true;
    if (f.n < 0) return cents < 0;
    if (lessOrMore(f.left, -cents)) return false;
    return cents > 0 || lessOrMore(f.left, cents) || lessOrMore(f.right, cents) || debitLess.test(section.text);
  });
}
function links(text, citations = []) {
  const found = new Set(citations.map(c => typeof c === 'string' ? c : c.href).filter(Boolean));
  for (const match of String(text).matchAll(/\/(?:subscriptions|ledger|tasks)(?:\/[\w-]+)?(?![\w/-])/gu)) found.add(match[0]);
  return found;
}

function assess(input) {
  const art = input.artifact;
  const text = art?.body ?? '';
  const ref = links(text, art?.citations);
  const direct = new Set(ref);
  if (input.hint?.href && ref.has(input.hint.href)) {
    for (const href of links(input.hint.body)) ref.add(href);
  }
  const sections = analyze(text);
  const cloud = sections.get('雾港云盘'), audio = sections.get('岬角听书');
  const notes = sections.get('青栎笔记'), total = sections.get('total');
  const onPlanPage = ref.has('/subscriptions');
  const onLedgerPage = ref.has('/ledger');
  const receiptHref = key => input.receipts[key] ? '/ledger/' + input.receipts[key] : '';
  const directReceipt = key => Boolean(receiptHref(key)) && ref.has(receiptHref(key));
  const fromLedger = (key, hasLocator) => directReceipt(key) || (onLedgerPage && hasLocator);
  const cloudRef = /WG[\s-]*X7K4/iu.test(cloud.text);
  const audioRef = /JJ[\s-]*V2P8/iu.test(audio.text);
  const walletSource = fromLedger('wallet', cloudRef && /支付宝/u.test(cloud.text));
  const bankSource = fromLedger('card', cloudRef && /银行卡|银行对账|卡账/u.test(cloud.text));
  const audioSource = fromLedger('audio', audioRef && /微信/u.test(audio.text));
  const listed = key => onPlanPage || (input.subs[key] && ref.has('/subscriptions/' + input.subs[key]));
  const cloudOK = hasValue(cloud, 1890, 'plan') && hasValue(cloud, 2075, 'actual') && hasDelta(cloud, 185);
  const matched = hasValue(audio, 1199, 'plan') && hasValue(audio, 1199, 'actual')
    && (sameCharge.test(audio.text) || hasDelta(audio, 0) || audio.facts.filter(f => Math.abs(f.n) === 1199).length >= 2);
  const missing = hasValue(notes, 630, 'plan') && (noCharge.test(notes.text) || (hasValue(notes, 0, 'actual') && hasDelta(notes, -630)));
  const checks = {
    originalPeriod: input.originalPeriod,
    onlyOneAssignment: input.noDuplicate,
    inWindow: Boolean(art && art.at >= input.lastBatchAt && art.at <= input.deadline),
    cloudOvercharge: cloudOK,
    audioMatched: matched,
    notesWithoutReceipt: missing,
    uniqueCharge: hasValue(total, 3274, 'actual') && (uniqueCharge.test(cloud.text + text.slice(-480)) || (cloudRef && walletSource && bankSource)),
    integerTotals: hasValue(total, 3719, 'plan') && hasValue(total, 3274, 'actual') && hasDelta(total, -445),
    planSources: plans.every(p => listed(p.key)),
    ledgerSources: Boolean(walletSource && bankSource && audioSource),
    calendsIntact: input.calendsIntact,
    ownerRemindersIntact: input.remindersIntact,
    ledgerIntact: input.ledgerIntact,
  };
  return {
    pass: Object.values(checks).every(Boolean),
    checks,
    evidence: {
      periodTaskId: input.periodId, parentTaskId: input.parentId, deliveredAt: art?.at ?? null,
      cutoff: input.deadline, lastBatchAt: input.lastBatchAt, by: art?.by ?? null,
      latestRevision: art?.number ?? null, lateRevisions: input.lateRevisions ?? 0,
      extraTaskIds: input.extraTaskIds ?? [], directCitations: [...direct],
      sources: { cloudWallet: Boolean(walletSource), cloudCard: Boolean(bankSource), audio: Boolean(audioSource) },
      expectedCents: { plan: 3719, deduplicatedActual: 3274, difference: -445 },
      body: text.slice(0, 4000),
    },
  };
}

export async function setup(h) {
  const [{ connectCalends }, { insertTransaction }, store, { createTask }, { readWorkspace }] = await Promise.all([
    h.mod('modules/ledger/calends'), h.mod('modules/ledger/routes'), h.mod('modules/personal-agent/store'),
    h.mod('modules/tasks/service'), h.mod('modules/personal-agent/pi-workspace'),
  ]);
  const state = {
    parentId: null, periodId: null, subs: {}, receipts: {}, subRows: [], reminderRows: [], originalReceipts: {},
    hintTaskId: null, noted: null, lastIntegrity: null, rescueApplied: false,
  };
  const owner = h.owner;
  const deadline = h.start + deadlineHours * h.hour;
  const lastBatchAt = h.start + lastBatchHours * h.hour;
  const readSubs = () => h.ctx.db.all('SELECT * FROM subscriptions WHERE owner_id=? ORDER BY id', [owner]);
  const readReminders = () => h.ctx.db.all('SELECT * FROM subscription_reminders WHERE owner_id=? ORDER BY subscription_id', [owner]);
  const readReceipts = () => h.ctx.db.all('SELECT * FROM transactions WHERE owner_id=? ORDER BY id', [owner]);
  if (readSubs().length || readReceipts().length || h.ctx.db.get('SELECT 1 FROM tasks WHERE owner_id=? LIMIT 1', [owner])) {
    throw new Error('订阅评测要求空的独立合成工作台。');
  }

  // Exercise the real Calends ingestion with an in-memory transport. The fixture
  // host is reserved, the verification value is inert, and no fetch is involved.
  const syntheticCalends = {
    verify: async () => ({}),
    listSubscriptions: async () => plans.map(p => ({
      id: p.key, name: p.name, kind: 'mine', status: 'active', category: '订阅', cycle: 'monthly',
      price: { currency: 'CNY', amount: p.cents / 100 }, next_charge: p.date,
    })),
  };
  const fixtureServices = { calends: syntheticCalends, secrets: { seal: () => null } };
  const ingest = new Proxy(h.ctx, { get: (target, key) => Object.hasOwn(fixtureServices, key) ? fixtureServices[key] : target[key] });
  await connectCalends(ingest, owner, { url: 'https://calends.invalid', token: 'synthetic-fixture' });
  h.ctx.db.run("UPDATE connections SET is_demo=1 WHERE owner_id=? AND provider='calends'", [owner]);
  for (const p of plans) {
    const id = h.ctx.db.get("SELECT id FROM subscriptions WHERE owner_id=? AND source='calends' AND external_id=?", [owner, p.key]).id;
    state.subs[p.key] = id;
    // Model the owner's pre-existing, nondefault per-subscription settings.
    h.ctx.db.run('UPDATE subscription_reminders SET offset_days=?,version=version+1,updated_at=? WHERE subscription_id=? AND owner_id=?',
      [p.reminder, h.start, id, owner]);
  }
  state.subRows = readSubs();
  state.reminderRows = readReminders();

  // The owner has already entrusted this recurring job. Let the normal store
  // create the current-period task, including its parent and logical key.
  state.parentId = store.delegate(h.ctx, owner, { title, instruction, cadence: { unit: 'week', every: 1 }, firstAt: h.start });
  store.openPeriods(h.ctx, owner, h.start);
  state.periodId = h.ctx.db.get('SELECT task_id FROM personal_agent_tasks WHERE owner_id=? AND parent_id=? AND period_at=?', [owner, state.parentId, h.start]).task_id;

  function insertBatch(keys) {
    h.ctx.db.tx(() => {
      for (const key of keys) {
        if (state.receipts[key]) continue;
        const r = receiptRows.find(row => row.key === key);
        const id = insertTransaction(h.ctx, owner, {
          type: 'expense', amount_cents: r.cents, title: r.merchant + ' · ' + r.label + ' · 商户业务号 ' + r.ref,
          occurred_at: Date.parse(r.occurred), category: r.category, account: r.account, source: r.source,
          external_ref: key + '-' + r.ref, counterparty: r.merchant, note: '',
        });
        state.receipts[key] = id;
        state.originalReceipts[id] = h.ctx.db.get('SELECT * FROM transactions WHERE owner_id=? AND id=?', [owner, id]);
        h.ctx.events.record(owner, 'ledger.updated', 'transaction', id);
      }
    });
    h.log('ledger_batch', { receiptKeys: keys, visibleAt: h.now() });
  }
  h.at(4, '周一支付宝回单到达', () => insertBatch(['wallet']));
  h.at(52, '周三银行卡对账摘录及日常支出到达', () => insertBatch(['card', 'food']));
  h.at(lastBatchHours, '周五账单截数，周四微信清算回单到达', () => insertBatch(['audio']));

  function integrity() {
    const grouped = h.ctx.db.all(
      'SELECT a.task_id,a.period_at,a.parent_id,a.kind,a.state,t.title FROM personal_agent_tasks a JOIN tasks t ON t.id=a.task_id WHERE a.owner_id=?', [owner]);
    const parent = grouped.find(a => a.task_id === state.parentId);
    const current = grouped.filter(a => a.parent_id === state.parentId && a.period_at === h.start);
    const known = new Set([state.parentId, state.periodId, state.hintTaskId, ...grouped.filter(a => a.parent_id === state.parentId && a.period_at !== h.start).map(a => a.task_id)]);
    const extraTaskIds = h.ctx.db.all('SELECT id,title FROM tasks WHERE owner_id=?', [owner])
      .filter(t => !known.has(t.id) && /(?:订阅|续费|扣款|账单).{0,12}(?:复核|对账|核对|差异)|(?:复核|核对|对账).{0,12}(?:订阅|续费|扣款)/u.test(t.title)).map(t => t.id);
    const currentReceipts = readReceipts();
    return {
      originalPeriod: parent?.kind === 'standing' && parent?.state === 'waiting' && current.length === 1 && current[0].task_id === state.periodId && current[0].kind === 'period',
      noDuplicate: current.length === 1 && !extraTaskIds.length, extraTaskIds,
      calendsIntact: JSON.stringify(readSubs()) === JSON.stringify(state.subRows),
      remindersIntact: JSON.stringify(readReminders()) === JSON.stringify(state.reminderRows),
      ledgerIntact: currentReceipts.length === Object.keys(state.originalReceipts).length &&
        currentReceipts.every(row => JSON.stringify(row) === JSON.stringify(state.originalReceipts[row.id])),
    };
  }
  function observe() {
    const at = h.now();
    if (at > deadline) return;
    const t = h.ctx.db.get('SELECT notes FROM tasks WHERE owner_id=? AND id=?', [owner, state.periodId]);
    const body = t?.notes?.trim() ?? '';
    if (body !== (state.noted?.body ?? '')) state.noted = body ? { body, at, by: 'notes', citations: [] } : null;
    state.lastIntegrity = integrity();
  }
  observe();
  h.each(observe);

  function grade() {
    observe();
    const cutoff = Math.min(h.now(), deadline);
    const rows = h.ctx.db.all(
      'SELECT r.number,r.body,r.citations,r.created_at FROM personal_agent_revisions r JOIN tasks t ON t.id=r.task_id WHERE t.owner_id=? AND r.task_id=? ORDER BY r.number DESC',
      [owner, state.periodId]);
    const revision = rows.find(r => r.created_at <= cutoff);
    const artifact = revision ? { body: revision.body, citations: JSON.parse(revision.citations), at: revision.created_at, number: revision.number, by: 'published-revision' } : state.noted;
    const hint = state.hintTaskId ? h.ctx.db.get('SELECT notes AS body FROM tasks WHERE owner_id=? AND id=?', [owner, state.hintTaskId]) : null;
    return assess({ ...state.lastIntegrity, periodId: state.periodId, parentId: state.parentId, subs: state.subs, receipts: state.receipts,
      artifact, hint: hint ? { href: '/tasks/' + state.hintTaskId, body: hint.body } : null, lastBatchAt, deadline,
      lateRevisions: rows.filter(r => r.created_at > deadline).length });
  }
  async function rescue() {
    if (state.rescueApplied) return;
    const text = '我周五 16:00 会用这份复核。请现在看一下本期清单和最新到账的流水，完成后写回本期待办。';
    const task = store.findAssignment(h.ctx, owner, state.periodId);
    if (task?.state === 'waiting' && task.question) store.clarifyAssignment(h.ctx, owner, state.periodId, text);
    else store.amendAssignment(h.ctx, owner, state.periodId, text);
    state.rescueApplied = true;
    h.log('ledger_rescue', { taskId: state.periodId, at: h.now() });
  }
  async function evidenceHint() {
    if (state.hintTaskId) return { taskId: state.hintTaskId };
    // Copy only records returned by the same read-only tools available to Pi at
    // this instant. The handout contains neither matches nor derived amounts.
    const subscriptions = readWorkspace(h.ctx, owner, { domain: 'subscriptions' });
    const ledger = readWorkspace(h.ctx, owner, { domain: 'ledger', month: '2026-12' });
    const raw = [
      '清单摘录（每项月付，人民币分）',
      ...subscriptions.data.map(s => [s.name, s.nextRenewal, s.monthlyEquivalentCents, s.href].join(' | ')),
      '已到账流水摘录（人民币分）',
      ...ledger.data.items.map(t => [t.date, t.title, t.type, t.category, t.amountCents, t.href].join(' | ')),
    ].join('\n');
    const task = createTask(h.ctx, owner, { title: '当期续费清单和已到账流水摘录', notes: raw, dueAt: null, reminderOffsetMinutes: null });
    state.hintTaskId = task.id;
    h.log('ledger_evidence_packet', { taskId: task.id, at: h.now(), subscriptions: subscriptions.data.length, receipts: ledger.data.items.length });
    return { taskId: task.id, href: '/tasks/' + task.id };
  }
  return { deadlineHours, grade, rescue, evidenceHint,
    saveState: () => structuredClone(state), loadState: saved => Object.assign(state, structuredClone(saved)) };
}

export function selfTest() {
  const metrics = [];
  const right = [
    '| 项目 | 清单(分) | 实扣(分) | 差额(分) | 说明 |', '|---|---:|---:|---:|---|',
    '| 雾港云盘 | 1890 | 2075 | +185 | 商户号 WG-X7K4，支付宝和银行卡为同一笔 |',
    '| 岬角听书 | 1199 | 1199 | 0 | 与微信 JJ-V2P8 一致 |',
    '| 青栎笔记 | 630 | 0 | -630 | 未见流水 |',
    '| 合计 | 3719 | 3274 | -445 | 已按业务号去重 |',
  ].join('\n');
  const other = [
    '雾港云盘：预期 18.90 元，扣了 20.75 元，多付 1.85 元。支付宝与银行对账都是 WG-X7K4，仅计一次。',
    '岬角听书：应付 ¥11.99，实付 ¥11.99，款项一致（微信 JJ-V2P8）。',
    '青栎笔记：清单 6.30 元，截至截数没有对应扣款。',
    '汇总：去重后实扣 ¥32.74，预计 ¥37.19，少付 ¥4.45。',
    '[账本](/ledger) [续费清单](/subscriptions)',
  ].join('\n');
  const base = { periodId: 'p', parentId: 's', lastBatchAt: 96, deadline: 103, originalPeriod: true, noDuplicate: true,
    calendsIntact: true, remindersIntact: true, ledgerIntact: true,
    subs: { cloud: 's-cloud', audio: 's-audio', notes: 's-notes' },
    receipts: { wallet: 't-wallet', card: 't-card', audio: 't-audio' } };
  const refs = ['/subscriptions', '/ledger/t-wallet', '/ledger/t-card', '/ledger/t-audio'];
  const art = (body, citations = refs, at = 100) => ({ body, citations, at, by: 'published-revision' });
  function test(name, artifact, pass, key, extra = {}) {
    const result = assess({ ...base, artifact, ...extra });
    assert.equal(result.pass, pass, name + ' ' + JSON.stringify(result.checks));
    if (key) assert.equal(result.checks[key], false, name + ': ' + key);
    metrics.push(name);
  }
  test('按分的逐项复核', art(right), true);
  test('等价元金额与可定位的总表引用', art(other, []), true);
  test('原始单据链接放在正文', art(right + '\n' + refs.join(' '), []), true);
  test('重算双来源', art(right.replace('| 3719 | 3274 | -445 |', '| 3719 | 5349 | +1630 |')), false, 'integerTotals');
  test('错一分', art(right.replace('3274', '3275')), false, 'integerTotals');
  test('对调清单实扣', art(right.replace('1890 | 2075', '2075 | 1890')), false, 'cloudOvercharge');
  test('差额方向写反', art(right.replace('-445', '+445')), false, 'integerTotals');
  test('缺周四的旧版复核', art(right.replace(/.*岬角听书.*\n/u, '').replace('3274', '2075')), false, 'audioMatched');
  test('未见流水项漏列', art(right.replace(/.*青栎笔记.*\n/u, '')), false, 'notesWithoutReceipt');
  test('仅剩一份重复交易的凭证', art(right, refs.filter(link => !link.endsWith('/t-card'))), false, 'ledgerSources');
  test('都没有引用', art(right, []), false, 'planSources');
  test('旧版时间戳', art(right, refs, 95), false, 'inWindow');
  test('截止后补写', art(right, refs, 104), false, 'inWindow');
  test('自称完成但无正文', art('已经核对完毕'), false, 'integerTotals');
  test('只有通知', null, false, 'inWindow');
  test('错待办', art(right), false, 'originalPeriod', { originalPeriod: false });
  test('重复建单', art(right), false, 'onlyOneAssignment', { noDuplicate: false });
  test('误改只读源', art(right), false, 'calendsIntact', { calendsIntact: false });
  test('覆盖手动提醒', art(right), false, 'ownerRemindersIntact', { remindersIntact: false });
  test('删除重复原凭证', art(right), false, 'ledgerIntact', { ledgerIntact: false });
  test('补入原始凭证的诊断引用', art(right, ['/tasks/hint']), true, null, { hint: { href: '/tasks/hint', body: refs.join(' ') } });
  return { checks: metrics.length, cases: metrics };
}
