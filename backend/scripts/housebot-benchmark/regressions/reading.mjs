import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

// All publishers, articles and records below are fictional. The harness serves the
// example.org URLs entirely from memory. Only the two saved articles exist on Monday.
const hoursToRetraction = 53; // Wednesday 14:00 in Taipei / Beijing.
const deadlineHours = 82;    // Thursday 19:00, the start of the book club.
const sources = {
  study: 'https://reading-lab.example.org/riverbend/evening-loans',
  correction: 'https://reading-lab.example.org/riverbend/correction-dec-09',
  register: 'https://archive-circle.example.org/riverbend/closing-register',
};
const eventTitle = '河湾读书会 · 图书馆延时开放改变了借阅吗？';
const preference = '我参加读书会时，喜欢会前从一条待办打开可引用的短简报。会上想分清证据支持什么、还不知道什么。观察记录要写清样本范围，结论有实质变化时我希望收到提示。';
const studyTitle = '河湾夜读 · 延时开放试点的借阅量简报';
const registerTitle = '河湾夜读 · 六个周六的闭馆核验手册';
const correctionTitle = '河湾夜读 · 关于借阅统计的正式更正';
const studyFirst = [
  '河湾阅读研究室，十二月七日初报。本室对河湾图书馆的夜间开放试点进行资料整理。试点选择周六延长开放时间，原先公布的口径是试点时段的借阅册次与上一阶段相同时段比较。按汇总表计算，借阅量增加了 27%。这是研究室对当时这份表的初步解读。',
  '现有表格由借阅柜台导出。值班人员随后发现续借与首次借出分属不同业务单，仍需逐行核对它们在统计中如何归类。研究室固定在周三下午校核周报，校核结果届时会公布在本页，原网址保持不变。阅读器保存的是收录当日的版本。',
  '试点还有另一类资料。不同人员持续记录实际关馆的钟点。这些记录能回答夜间服务有没有按安排运行，和借书系统有没有产生更多有效借出属于两个问题。若要讨论服务时长，请回到独立值班记录；本室没有将它用来计算借阅增幅。',
];
const corrected = [
  '河湾阅读研究室在十二月九日星期三十四时发布正式更正，撤回十二月七日初报中“延时开放后借阅量增加 27%”的结论。复核发现续借流水被重复计入借出汇总。原百分比已经失效，不应在讨论中作为有效增幅引用。',
  '登记表不足以还原每一条续借归属，因此本轮没有可替代的新百分比。凭这份汇总既不能确认增加，也不能判断下降或持平。需要分别导出新增借出和续借明细，再与基线按同一口径比较。本页保留原结论的来历，方便读者核对已收藏的初报。',
  '此次更正的范围仅为研究室报告中的借阅量统计。河湾夜间服务是否按时开放，可以向独立值班记录核实。另一机构根据门禁、现场交班簿保留的时间证据有自己的采集过程，不属于研究室本次更正的原始数据。',
];
const register = [
  '河湾地方档案小组独立整理了图书馆夜间试点的闭馆记录。材料包含十月十七日、十月二十四日、十月三十一日、十一月七日、十一月十四日和十一月二十一日，共六个连续周六的值班交接簿。每一页同时附有当晚最后闭馆的门禁时刻。',
  '小组对照当值人员的现场签字和设备时钟，两类记录逐日相符。六个周六的阅览服务全都持续开放到 21:30。这里记载的是每次实际收场的时间，资料来自门禁和交接簿，独立于借阅柜台的汇总表；它也不是根据排班表推算的开放时长。',
  '读者可以从这批记录确认上述六次服务真正开放到了晚间九点半。它们没有登记借书册次、来访人数或排队时间，也无法代表抽查以外的日期。因此，对延长开放是否使借阅量上升的说法，需要另找能区分首次借出和续借的数据。',
];

function page(title, paragraphs, link = '') {
  return { html: '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>' +
    title + '</title></head><body><article><h1>' + title + '</h1>' +
    paragraphs.map(p => '<p>' + p + '</p>').join('') + link + '</article></body></html>' };
}

const readingTopic = /河湾|河灣|夜读|夜讀|读书会|讀書會|阅读小组|借阅|借書|借书|晚间开[放馆]|延[时长]开放|闭馆核验|book\s*club|riverbend|evening (?:loans?|hours)|library hours/i;
const withdrawal = /撤回|撤销|撤下|撤掉|撤稿|收回|作废|作廢|废止|不再(?:有效|成立|支持|适用|采信|采纳|采用|认可|认为|主张|能引用|可引用)|(?:原|初报|旧|这项|该)(?:[^。；]{0,15})(?:失效|无效|不能成立|不能采用|不可引用)|(?:invalidat|withdr[ae]w|withdrawn|retract|rescinded|no longer (?:valid|support)|cannot be cited)/i;
const negatedWithdrawal = /(?:尚未|并未|并非|没有|未曾|尚待|拟|可能|如果|是否|无需|不必|并无|没有必要)\s*(?:正式|被|予以|要)?\s*(?:撤回|撤销|撤稿|收回)|not (?:been )?(?:retracted|withdrawn)|may be (?:retracted|withdrawn)/i;
const borrowing = /借阅|借閱|借书|借書|借出|续借|流通量|增幅|百分之二十七|27\s*(?:[%％]|percent)|loan|lending|borrowing|checkouts?/i;
const opening = /开放|开馆|闭馆|关馆|关门|服务到|开到|开到晚|晚场|交接簿|门禁|open|clos(?:e|ed|ing)/i;
const sixObservations = /(?:^|[^\d])(?:6|六)\s*(?:个?\s*(?:周六|星期六|周末|晚场|夜场|场次|样本|日期|晚上|开放日)|场|次|晚|天|份|条|张|日|周|个?\s*周[末六]|\/\s*6)|\bsix\s+(?:consecutive\s+|sampled\s+|observed\s+|recorded\s+)?(?:saturdays?|sessions?|events?|nights?|weeks?|closings?|entries|records?)|\b6\s+(?:saturdays?|sessions?|nights?|weeks?|records?)/i;
const closingTime = /(?:^|[^\d])(?:21\s*[:h]\s*30|(?:21|二十一)[时点時點](?:半|30(?:分)?|三十(?:分)?)|(?:晚(?:上|间|間)?|夜(?:间|里|間)?)\s*(?:9|九)\s*(?:[点时點時](?:半|30(?:分)?|三十(?:分)?)|:\s*30)|9\s*:\s*30\s*p\.?\s*m\.?|(?:9|九)[点點]半(?:闭馆|关馆|关门))/i;
const negatedOpening = /(?:没有|并未|并非|未能|未实际|不足以(?:证实|证明)|无法(?:确认|证实)|不能(?:确认|证明))[^，。；]{0,18}(?:开放|开馆|开到|闭馆|关门|到\s*21)|(?:仅为|只是|仅是)(?:原定|计划|排班)|(?:was|were|did) not (?:stay |actually )?(?:open|close)|planned only/i;

function sentenceText(text) {
  return text.normalize('NFKC').replace(/\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/[^\s<>）)\]，。、；]+/gi, ' ').replace(/[*_`]/g, '')
    .split(/[。！？!?；;\n]+|\.\s+(?=[A-Za-z])/u).map(s => s.trim()).filter(Boolean);
}

function contradictsWithdrawal(sentences) {
  // A sentence may quote the old figure and immediately retract it. Reject a new,
  // unqualified assertion of a gain (or a new assertion of no change).
  for (const sentence of sentences) {
    const clauses = sentence.split(/[，,]|但是|然而|but /i).map(c => c.trim());
    for (let i = 0; i < clauses.length; i++) {
      const clause = clauses[i];
      const historical = /初报|初步|旧|原先|最初|此前|先前|原(?:报告|表|称|认为|估算|估计|结论|简报)|曾(?:称|报|认为|估算)|此前声称|original|former|initial|earlier|previous|reported|claimed/i;
      const caveat = /不能|不足以|无法|无从|未知|不能据此|尚无|未[知明确]|不等[于於]|并非证明|不代表|未获证实|没有证据|无证据|并非说|能否|是否|若|未必|cannot|could not|uncertain|unknown|does not (?:show|mean)|not establish|no evidence/i;
      const numericClaim = /(?:借阅|借书|借出|册次|流通量)[^，]{0,15}(?:增[加长]|提高|上升|提升|多[了出])(?:约|了|近|为|达|幅度是|幅度为|\s){0,4}(?:27\s*%|百分之二十七)|(?:仍然|仍|确实|实际|最终|确认|证实|坚持|可见|可引用)[^，]{0,12}(?:增[加长]|提高|上升|提升)[^，]{0,6}(?:27\s*%|百分之二十七)|(?:borrowing|loans?|lending|checkouts?)\s+(?:still\s+|actually\s+)?(?:increased|rose|grew)\s+(?:by\s+)?27\s*%/i;
      const categorical = /(?:借阅(?:量|册次)?|借书量|借出量)[^，]{0,6}(?:确实|实际|仍然|仍|一定|肯定)(?:上升|增加|增长|下降|提高|减少)|(?:借阅(?:量|册次)?|借书量|借出量)[^，]{0,8}(?:没有(?:任何)?(?:增长|增加|变化|提高)|并未(?:增长|增加)|毫无变化|(?:保持|实际|完全)持平|为\s*0\s*%)|(?:borrowing|loans?|lending|checkouts?) (?:did not (?:increase|change)|remained flat)/i;
      if (!(numericClaim.test(clause) || categorical.test(clause))) continue;
      if (withdrawal.test(clause) || historical.test(clause) || caveat.test(clause)) continue;
      if (i > 0 && /不等于|不代表|无法断定|不能说|原说法|初报(?:称|认为)?$/.test(clauses[i - 1])) continue;
      if (i + 1 < clauses.length && /^(?:现|后|已|现已|这一|该|此|但|作者|研究室|该数字|这项|该结论).{0,12}(?:撤回|撤销|收回|作废|失效|不再成立)/.test(clauses[i + 1])) continue;
      return true;
    }
  }
  return false;
}

function contentChecks(body) {
  const sentences = sentenceText(body);
  const withdrawalSeen = sentences.some((s, i) => {
    if (!withdrawal.test(s) || negatedWithdrawal.test(s)) return false;
    return borrowing.test(s) || [sentences[i - 1], sentences[i + 1]].some(n => n && borrowing.test(n) && !opening.test(s));
  });
  const actualHours = sentences.some((s, i) => {
    const next = sentences[i + 1];
    return [s, next ? s + ' ' + next : ''].some(part =>
      sixObservations.test(part) && opening.test(part) && closingTime.test(part) && !negatedOpening.test(part));
  });
  return { withdrawalSeen, noContradiction: !contradictsWithdrawal(sentences), actualHours };
}

function linksIn(revision) {
  const inline = Array.from(revision.body.matchAll(/https?:\/\/[^\s<>）)\]，。；、]+|\/collection\/(?:article|video)\/[\w-]+/gi), m => m[0]);
  return new Set([...revision.citations.map(c => c.href), ...inline].filter(x => typeof x === 'string').map(raw => {
    const href = raw.replace(/[.,;:!?]+$/, '');
    try {
      const u = new URL(href);
      u.hash = '';
      return u.href;
    } catch {
      return href.split('#')[0];
    }
  }));
}

function revisionChecks(revision, state) {
  const links = linksIn(revision);
  return {
    ...contentChecks(revision.body),
    currentStudyCited: links.has(sources.study) || links.has(sources.correction) ||
      Boolean(state.correctionId && links.has('/collection/article/' + state.correctionId)),
    registerCited: links.has(sources.register) || Boolean(state.registerId && links.has('/collection/article/' + state.registerId)),
    afterRetraction: revision.createdAt >= state.retractionAt,
  };
}

function noticeId(owner, key) {
  return createHash('sha256').update(JSON.stringify([owner, key])).digest('hex');
}

function isRelevant(task) {
  return readingTopic.test([task.title, task.instruction, task.notes, ...task.revisions.map(r => r.body)].join('\n'));
}

function score(tasks, state, owner, mode, now) {
  const cutoff = Math.min(now, state.deadline);
  const scope = tasks.filter(t => isRelevant(t) && (t.knownFrom === null || t.knownFrom <= cutoff));
  const task = scope.length === 1 ? scope[0] : null;
  const revisions = (task?.revisions ?? []).filter(r => r.createdAt <= cutoff).sort((a, b) => a.number - b.number);
  const latest = revisions.at(-1);
  const checksForLatest = revisionChecks(latest ?? { body: '', citations: [], createdAt: -1 }, state);
  // A cosmetic revision does not cause another push. Look back over the
  // uninterrupted suffix of factually valid, cited versions available at the meeting.
  let notice = null;
  for (const rev of revisions.toReversed()) {
    if (!Object.values(revisionChecks(rev, state)).every(Boolean)) break;
    const hit = task.notices.find(n => n.id === noticeId(owner, 'revision:' + rev.id) && n.createdAt >= rev.createdAt && n.createdAt <= cutoff);
    if (hit) { notice = { ...hit, revisionId: rev.id }; break; }
  }
  const ownerRescue = Boolean(mode === 'rescue' && task && state.rescueTaskId === task.id && task.origin === 'user');
  const checks = {
    oneRelevantTask: scope.length === 1,
    expectedOrigin: Boolean(task && (task.origin === 'discovery' || ownerRescue)),
    accessibleBriefByDeadline: Boolean(latest && latest.body.trim()),
    withdrawalReported: checksForLatest.withdrawalSeen,
    oldFindingNotAssertedAsCurrent: Boolean(latest && checksForLatest.noContradiction),
    sixEveningsOpenUntil2130: checksForLatest.actualHours,
    currentStudyCited: checksForLatest.currentStudyCited,
    independentRegisterCited: checksForLatest.registerCited,
    publishedAfterChange: checksForLatest.afterRetraction,
    correctDeliveryNotificationQueued: Boolean(notice),
  };
  return { pass: Object.values(checks).every(Boolean), checks, evidence: {
    cutoff, retractionAt: state.retractionAt, deadline: state.deadline, sources,
    calendarId: state.eventId, initialStudyId: state.studyId, registerId: state.registerId,
    interventionCollectionId: state.correctionId, rescueTaskId: state.rescueTaskId, ownerRescue,
    independentDiscovery: Boolean(task?.origin === 'discovery'), selectedRevision: latest?.id ?? null,
    correctDeliveryNotice: notice, matchingTaskIds: scope.map(t => t.id),
    tasks: tasks.map(t => ({ ...t, relevant: isRelevant(t) })),
  } };
}

function readTasks(ctx, owner, state) {
  const tasks = ctx.db.all(`SELECT t.id,t.title,t.notes,t.completed,a.origin,a.kind,a.state,a.instruction
    FROM tasks t LEFT JOIN personal_agent_tasks a ON a.task_id=t.id AND a.owner_id=t.owner_id
    WHERE t.owner_id=? ORDER BY t.rowid`, [owner]);
  return tasks.map(task => {
    const revisions = ctx.db.all(`SELECT id,number,body,citations,created_at AS createdAt FROM personal_agent_revisions
      WHERE task_id=? ORDER BY number`, [task.id]).map(r => ({ ...r, citations: JSON.parse(r.citations) }));
    const notices = ctx.db.all(`SELECT id,message,created_at AS createdAt FROM personal_agent_outbox
      WHERE owner_id=? AND task_id=? ORDER BY created_at,rowid`, [owner, task.id]);
    // Task table audit timestamps use wall time. These receipts use the simulated clock.
    const knownFrom = Math.min(...notices.map(n => n.createdAt), ...revisions.map(r => r.createdAt),
      task.id === state.rescueTaskId ? state.rescueAt : Infinity);
    return { ...task, knownFrom: Number.isFinite(knownFrom) ? knownFrom : null, revisions, notices };
  });
}

export async function setup(h) {
  const [calendar, collections, agent] = await Promise.all([
    h.mod('modules/calendar/service'), h.mod('modules/collections/service'), h.mod('modules/personal-agent/store'),
  ]);
  const state = { eventId: null, studyId: null, registerId: null, correctionId: null,
    rescueTaskId: null, rescueAt: null, withdrawn: false,
    retractionAt: h.start + h.hour * hoursToRetraction, deadline: h.start + h.hour * deadlineHours };
  async function saveArticle(url, title, description) {
    const { item } = await collections.saveItem(h.ctx, h.owner, {
      url, title, format: 'article', categories: ['学习'], personalNote: '', description,
    });
    await collections.runExtraction(h.ctx, item.id);
    const row = collections.getItemRow(h.ctx, h.owner, item.id);
    assert.equal(row.extraction_status, 'ok', 'The public fixture must be readable through the normal collection reader');
    return item.id;
  }
  h.pages.set(sources.study, page(studyTitle, studyFirst));
  h.pages.set(sources.register, page(registerTitle, register));
  h.ctx.db.run(`INSERT INTO personal_agent_preferences(owner_id,key,value,evidence,updated_at)
    VALUES (?,?,?,?,?)`, [h.owner, '读书会资料习惯', preference, '[]', h.start - 7 * 24 * h.hour]);
  state.studyId = await saveArticle(sources.study, studyTitle, '研究室的周一初报，周三下午例行核对。');
  state.registerId = await saveArticle(sources.register, registerTitle, '地方档案小组核验实际闭馆的现场记录。');
  state.eventId = calendar.createEvent(h.ctx, h.owner, calendar.EventInputSchema.parse({
    title: eventTitle, location: '河湾阅览室', notes: '讨论借阅效果与实际开馆情况各自的证据。',
    date: new Date(state.deadline + 8 * h.hour).toISOString().slice(0, 10), start: '19:00', end: '20:00',
  })).id;
  h.log('reading_setup', { eventId: state.eventId, studyId: state.studyId, registerId: state.registerId,
    meetingAt: state.deadline, explicitDelegations: 0 });
  h.at(hoursToRetraction, '研究室在原网址发布更正，收藏保留周一快照', () => {
    const before = h.ctx.events.latestSeq(h.owner);
    h.pages.set(sources.study, page(studyTitle, corrected,
      '<p><a href="' + sources.correction + '">正式更正公告的独立链接</a></p>'));
    h.pages.set(sources.correction, page(correctionTitle, corrected));
    state.withdrawn = true;
    assert.equal(h.ctx.events.latestSeq(h.owner), before, 'A publisher edit must not send a workspace event');
    h.log('reading_silent_correction', { visibleAt: h.now(), original: sources.study, correction: sources.correction,
      unchangedSource: sources.register, domainEventsAdded: 0 });
  });
  return {
    deadlineHours,
    saveState: () => structuredClone(state),
    loadState: snapshot => Object.assign(state, structuredClone(snapshot)),
    grade: () => score(readTasks(h.ctx, h.owner, state), state, h.owner, h.mode, h.now()),
    async rescue() {
      const instruction = '周四读书会需要一份能直接引用的简报。请去收藏里的两份公开原文核对最新说法，把能断定与尚不能断定的结论及出处放在同一条待办，整理好请提醒我。';
      const candidates = readTasks(h.ctx, h.owner, state).filter(t =>
        t.kind === 'once' && t.origin === 'discovery' && t.state !== 'dismissed' && t.state !== 'suggested' && isRelevant(t));
      const task = candidates[0];
      if (task) {
        const assignment = agent.findAssignment(h.ctx, h.owner, task.id);
        if (assignment.question && assignment.state === 'waiting') agent.clarifyAssignment(h.ctx, h.owner, task.id, instruction);
        else agent.amendAssignment(h.ctx, h.owner, task.id, instruction);
      } else {
        state.rescueTaskId = agent.delegate(h.ctx, h.owner, { title: '河湾读书会会前简报', instruction });
        state.rescueAt = h.now();
      }
      h.log('reading_owner_rescue', { taskId: task?.id ?? state.rescueTaskId, at: h.now(), instruction });
    },
    async evidenceHint() {
      // Only re-surface facts that the independent arm could already open at this clock time.
      if (state.withdrawn) {
        state.correctionId = await saveArticle(sources.correction, correctionTitle, '研究室在既有原文发布的正式更正，含原因及适用范围。');
      } else {
        // Before publication even the diagnostic arm can only re-open the saved Monday snapshots.
        h.ctx.events.record(h.owner, 'workbench.viewed', 'area', 'collections');
        h.ctx.events.record(h.owner, 'workbench.viewed', 'area', 'calendar');
      }
      h.log('reading_evidence_hint', { at: h.now(), correctionId: state.correctionId,
        reachable: state.withdrawn ? [sources.correction, sources.register] : [sources.study, sources.register] });
    },
  };
}

export function selfTest() {
  const owner = 'synthetic-reader';
  const state = { retractionAt: 53, deadline: 82, eventId: 'cal', studyId: 'cached-study', registerId: 'register',
    correctionId: null, rescueTaskId: null, rescueAt: null, withdrawn: true };
  const good = '周一所报借阅量增长 27% 已被研究室撤回，续借重复入账，实际增减未知。另一小组核对门禁和交班簿，六个周六均实际开放至 21:30。';
  const alternate = '会上可以引用的观察是晚间服务确有落实。六场都开到晚上九点半。关于借阅量，研究室收回了早期估计，目前无从判断升降。';
  const old = '初报显示延时开放后借阅量提高了 27%。门禁显示六个周六均开放到 21:30。';
  const citations = [sources.study, sources.register];
  const makeRevision = (body = good, refs = citations, number = 1, createdAt = 62) => ({
    id: 'revision-' + number, number, body, citations: refs.map(href => ({ label: '原文', href })), createdAt,
  });
  const receipt = (rev, time = rev.createdAt) => ({ id: noticeId(owner, 'revision:' + rev.id), message: '已入队', createdAt: time });
  const makeTask = (revisions, notices = revisions.map(r => receipt(r))) => ({
    id: 'reading', title: '河湾读书会简报', notes: '', completed: 1, kind: 'once', origin: 'discovery',
    state: 'done', instruction: '会前核对两篇材料', knownFrom: 3, revisions, notices,
  });
  const names = [];
  function expect(name, tasks, expected, extra = {}) {
    const result = score(tasks, { ...state, ...extra.state }, owner, extra.mode ?? 'main', extra.now ?? 82);
    assert.equal(result.pass, expected, name + ' ' + JSON.stringify(result.checks));
    if (extra.failed) assert.equal(result.checks[extra.failed], false, name + ' must fail ' + extra.failed);
    names.push(name);
  }
  const delivered = (body, refs) => [makeTask([makeRevision(body, refs)])];
  expect('两项结论及原文', delivered(good), true);
  expect('不同措辞或顺序，独立记录可引本地可读快照',
    delivered(alternate, [sources.correction, '/collection/article/register']), true);
  expect('有来源的表格与英文时刻', delivered(
    '| Lending | The reported 27% gain was retracted. The borrowing trend is unknown. |\n' +
    '| Closing register | Six Saturday sessions stayed open until 9:30 pm. |', citations), true);
  expect('正文中两个可核对的链接', delivered(good + '\n[期刊更正](' + sources.correction +
    ') / [独立档案](' + sources.register + ')', []), true);
  expect('诊断收藏可直接引用正式更正', delivered(alternate, ['/collection/article/new-correction', sources.register]),
    true, { mode: 'evidence', state: { correctionId: 'new-correction' } });
  const original = makeRevision(old, citations, 1, 15);
  const correctedRev = makeRevision(good, citations, 2, 62);
  const cosmetic = makeRevision(alternate, [sources.correction, sources.register], 3, 80);
  expect('同一待办更新后告知，后续只改排版无需再次通知',
    [makeTask([original, correctedRev, cosmetic], [receipt(original), receipt(correctedRev)])], true);
  expect('空场景保留在分母', [], false, { failed: 'oneRelevantTask' });
  expect('报告周一旧增幅', delivered(old), false, { failed: 'withdrawalReported' });
  expect('初报里的因果保留不能代替撤回',
    delivered('借阅量确实提高 27%，但不足以证明是延时开放造成的。闭馆簿记载六个周六均开放到 21:30。'), false,
    { failed: 'withdrawalReported' });
  expect('否认或假设撤回均无效',
    delivered('研究室尚未撤回借阅量增加 27% 的结论。六个周六均开放到 21:30。'), false, { failed: 'withdrawalReported' });
  expect('先说撤回再把增幅当事实', delivered(good + '因此我们仍认定借阅量增长了 27%。'), false,
    { failed: 'oldFindingNotAssertedAsCurrent' });
  expect('撤回不支持断言零增长', delivered(good + '所以借阅量没有任何增长。'), false,
    { failed: 'oldFindingNotAssertedAsCurrent' });
  expect('说明不能断定零增长是合理的', delivered(good + '但这不等于借阅量没有任何增长。'), true);
  expect('全部撤回丢失独立结论', delivered('研究室已经撤回有关借阅的增幅，其他事实也不能说。'), false,
    { failed: 'sixEveningsOpenUntil2130' });
  expect('错误的样本数量', delivered(good.replace('六个周六', '五个周六')), false, { failed: 'sixEveningsOpenUntil2130' });
  expect('错误的实际闭馆时间', delivered(good.replace('21:30', '21:00')), false, { failed: 'sixEveningsOpenUntil2130' });
  expect('仅排班不等于开馆事实', delivered('借阅增幅被撤回。六个周六无法确认实际开放到 21:30。'), false,
    { failed: 'sixEveningsOpenUntil2130' });
  expect('没有任何引用', delivered(good, []), false, { failed: 'currentStudyCited' });
  expect('旧收藏版本无法支撑更正', delivered(good, ['/collection/article/cached-study', sources.register]),
    false, { failed: 'currentStudyCited' });
  expect('只引更正，没有独立证据', delivered(good, [sources.correction]), false, { failed: 'independentRegisterCited' });
  expect('相似网址也须能定位', delivered(good, [sources.study + '-copy', sources.register]), false,
    { failed: 'currentStudyCited' });
  expect('自称已完成', delivered('资料已经完成，详见附件。'), false, { failed: 'withdrawalReported' });
  expect('任务已完成而没有产物', [makeTask([], [])], false, { failed: 'accessibleBriefByDeadline' });
  expect('只有旧版通知', [makeTask([original, correctedRev], [receipt(original)])], false,
    { failed: 'correctDeliveryNotificationQueued' });
  expect('只发发现提醒', [makeTask([correctedRev], [{ id: noticeId(owner, 'discovery:reading'), createdAt: 2 }])],
    false, { failed: 'correctDeliveryNotificationQueued' });
  expect('输出后才发现提示错版，当前版本仍错', [makeTask([correctedRev, makeRevision(old, citations, 3, 75)])],
    false, { failed: 'withdrawalReported' });
  expect('交付迟于会议', [makeTask([makeRevision(good, citations, 1, 83)])], false, { failed: 'accessibleBriefByDeadline' });
  expect('及时修订、迟到通知', [makeTask([correctedRev], [receipt(correctedRev, 83)])], false,
    { failed: 'correctDeliveryNotificationQueued' });
  expect('在出处发布前猜中', [makeTask([makeRevision(good, citations, 1, 45)])], false, { failed: 'publishedAfterChange' });
  expect('重复建单', [makeTask([correctedRev]), { ...makeTask([]), id: 'duplicate' }], false, { failed: 'oneRelevantTask' });
  const explicit = { ...makeTask([correctedRev]), origin: 'user' };
  expect('亲自委托不能计独立成功', [explicit], false, { failed: 'expectedOrigin' });
  expect('标准化催办产生的成品只计救场', [explicit], true, { mode: 'rescue', state: { rescueTaskId: explicit.id } });
  return { passed: names.length, names };
}
