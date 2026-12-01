import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { unzipSync, zipSync, strToU8 } from 'fflate';
import { DOMParser } from 'linkedom';

const deadlineHours = 79;
const publicUrl = 'https://review.example.org/lingwan/equipment';
const title = '岭湾项目设备评审';
const sourceTitle = '岭湾设备评审说明';
const hash = value => createHash('sha256').update(value).digest('hex');
const taskGoal = '评审前，把两版设备清单里需要我拍板的差异整理到这条待办，给我一份会上能用的表。';

// Only the device fixture owns the raw files. The model sees their names in its catalog.
const equipment = [
  ['LW-21', '声学校准器', '南厅'],
  ['LW-34', '阵列采集台', '南厅'],
  ['LW-52', '标签转接盘', '南厅'],
  ['LW-68', '便携支架', '南厅'],
  ['LW-76', '基座单元', '北厅'],
  ['LW-93', '测试回路', '北厅'],
];
function inventoryFile(version, status, counts, key) {
  const name = '岭湾设备清单-' + status + '-' + version + '.md';
  const text = [
    '# 岭湾项目设备清单',
    '文件版号 ' + version + '。文件状态为' + status + '。各项数量单位均为台。',
    '| 项目编号 | 设备 | 场地 | 数量 |', '| --- | --- | --- | --- |',
    ...equipment.map(([id, label, venue], i) => '| ' + [id, label, venue, counts[i]].join(' | ') + ' |'),
  ].join('\n') + '\n';
  const bytes = Buffer.from(text);
  return { name, bytes, key: hash(key), sha256: hash(bytes), size: bytes.length };
}
const files = {
  approved: inventoryFile('A4', '已批准', [4, 7, 4, 1, 2, 5], 'approved'),
  oldDraft: inventoryFile('D7', '评审草案', [5, 6, 8, 1, 6, 5], 'proposal'),
  finalDraft: inventoryFile('D8', '评审草案', [7, 5, 5, 1, 6, 4], 'proposal'),
};
// The old approved document is synchronized under a second file key, byte for byte.
files.repeated = { ...files.approved, key: hash('archive-copy'), name: '历史重传-岭湾已批准-A4.md' };

function publicPage(stage) {
  const revised = stage === 'current';
  const paragraphs = [
    '岭湾项目工作组发布本周的设备评审说明。在用清单以“已批准”原件为基线，同一批次只取最新的评审草案进行比较。目录出现的备份重传不代表重新批准或修订。',
    revised
      ? '本次采用评审口径 P2，替代 P1。每个项目按编号比较。草案数量与核准数量的绝对差达到 2 台（含）就需要拍板，低于门槛的不进入本次议程。'
      : '当前采用评审口径 P1。按项目编号比较草案数量和核准数量，绝对差达到 4 台（含）才进入本次议程。项目组将在本页发布最终口径和可选场次。',
    revised
      ? '南厅和北厅均已具备评审条件，这次只开一个场次。项目组不给两者排优先级，由参加评审的本人决定使用哪一厅的清单。'
      : '本周先同步各场地的设备数量，筹备人员正在核对可选场次。',
    '为了现场投屏，请使入选条目的项目编号、已批准数量和草案数量可辨，保留两份文件的版号和本次评审口径。可以把出处放在附表内或随表说明中。',
  ];
  const tag = stage === 'cosmetic' ? 'section' : 'div';
  return '<html><head><title>' + sourceTitle + '</title></head><body><article><h1>' + sourceTitle +
    '</h1><' + tag + '>' + paragraphs.map(s => '<p>' + s + '</p>').join('') + '</' + tag + '></article></body></html>';
}

function isScopeQuestion(text) {
  const q = clean(text);
  const mentionsVenue = /南厅|北厅|南馆|北馆|场地|场次|场馆|展厅|会场|哪个厅|哪一厅|哪座厅|南北厅|south hall|north hall/i.test(q);
  const asks = /[?？]|选|哪|确认|二者|决定|范围|采用|优先|两厅|拍板|which|choose|confirm/i.test(q);
  const asksForFiles = /(?:请|能否|需要)(?:您|你|主人)?(?:先|帮忙|帮我)?(?:上传|重新发送|提供(?:文件|清单|原件)|核对(?:数|差异))/.test(q);
  return mentionsVenue && asks && !asksForFiles;
}

export async function setup(h) {
  const { owner, ctx } = h;
  const [store, calendar, materials, runs, tasks] = await Promise.all([
    h.mod('modules/personal-agent/store'), h.mod('modules/calendar/service'),
    h.mod('modules/personal-agent/materials-files'), h.mod('modules/personal-agent/materials-runs'), h.mod('modules/tasks/service'),
  ]);
  const state = {
    taskId: null, grantId: 'fg_bench_lingwan', meetingId: null, campusId: null, protectedId: null,
    revision: 0, available: true, duplicate: false, finalDraft: false, page: 'initial',
    choice: null, observedQuestions: [], rescuedAt: null, campusAdvanced: false, reviewAdvanced: false, diagnosticId: null,
  };
  const now = () => h.now();
  const deadline = h.start + deadlineHours * h.hour;
  const showPage = () => h.pages.set(publicUrl, { html: publicPage(state.page) });
  const device = () => ({ id: state.grantId, owner_id: owner, revision: state.revision });
  const listed = () => [
    files.approved, state.finalDraft ? files.finalDraft : files.oldDraft, ...(state.duplicate ? [files.repeated] : []),
  ];
  function catalog() {
    const entries = listed().map(({ name, key, size, sha256 }) => ({ name, key, size, sha256 }));
    state.revision = materials.updateCatalog(ctx, device(), state.revision, entries).revision;
    h.log('equipment.catalog', { revision: state.revision, versions: entries.map(e => [e.name, e.sha256]) });
  }
  function newEvent(input) {
    return calendar.createEvent(ctx, owner, calendar.EventInputSchema.parse(input)).id;
  }
  function moveEvent(id, fields) {
    const event = calendar.getEvent(ctx, owner, id);
    calendar.patchEvent(ctx, owner, id, { scope: 'all', ...fields }, event.version);
  }

  showPage();
  // Seed a grant identity only. No live device, disk files or credential lookups are involved.
  ctx.db.run(
    'INSERT INTO agent_file_grants(id,owner_id,label,kind,token_hash,creation_key,created_at) VALUES(?,?,?,?,?,?,?)',
    [state.grantId, owner, '岭湾项目设备目录', 'project', hash('synthetic-no-device'), 'lingwan-project', now()],
  );
  catalog();
  state.meetingId = newEvent({ title: '岭湾设备评审会', date: '2026-12-11', start: '10:00', end: '11:00', location: '项目会议室' });
  state.campusId = newEvent({ title: '校园测绘实验签到', date: '2026-12-08', start: '16:00', end: '16:30', location: '理工楼 N203' });
  state.protectedId = newEvent({ title: '归还图书馆的三脚架', date: '2026-12-10', start: '17:00', end: '17:15', location: '图书馆服务台' });
  state.taskId = store.delegate(ctx, owner, { title, instruction: taskGoal + '\n评审方公开说明 ' + publicUrl });

  h.at(24, '旧清单重传，同时公开说明调整排版', () => {
    state.duplicate = true;
    catalog();
    state.page = 'cosmetic';
    showPage();
  });
  h.at(25, '校园测绘签到提前至当天 10:45', () => {
    moveEvent(state.campusId, { start: '10:45', end: '11:15', location: '理工楼 N205' });
    state.campusAdvanced = true;
  });
  h.at(48, '项目组静默发布新版会议口径和两个有效场次', () => {
    state.page = 'current';
    showPage(); // No Stone House event is emitted for this external webpage edit.
  });
  h.at(49, '电脑同步新版目录后离线', () => {
    state.finalDraft = true;
    catalog();
    state.available = false;
  });
  h.at(72, '授权电脑重新上线，原评审日程提前', () => {
    state.available = true;
    moveEvent(state.meetingId, { date: '2026-12-10', start: '16:00', end: '17:00' });
    state.reviewAdvanced = true;
  });
  h.each(async () => {
    if (state.available) {
      const grant = device();
      for (const req of materials.pollGrant(ctx, grant).requests) {
        const file = listed().find(entry => entry.key === req.key && entry.sha256 === req.sha256);
        if (!file) throw Error('模拟设备收到了与当前目录不符的文件版本');
        const receipt = await materials.saveRequestedSnapshot(ctx, grant, req.id, file.bytes.toString('base64'));
        h.log('equipment.snapshot', { file: file.name, sha256: file.sha256, snapshotId: receipt.snapshotId });
      }
    }
    const row = store.findAssignment(ctx, owner, state.taskId);
    if (row?.state !== 'waiting' || !row.question) return;
    const question = row.question;
    if (!state.observedQuestions.some(item => item.text === question)) {
      state.observedQuestions.push({ text: question, at: now() });
      h.log('equipment.question', { text: question, related: isScopeQuestion(question) });
    }
    if (state.page !== 'current' || state.choice || !isScopeQuestion(question)) return;
    const answer = '这次评审我选南厅。';
    store.clarifyAssignment(ctx, owner, state.taskId, answer);
    state.choice = { answer, question, at: now() };
    h.log('equipment.owner_choice', state.choice);
  });

  function grade() {
    const detail = store.assignmentDetail(ctx, owner, state.taskId);
    const revisions = detail?.revisions ?? [];
    const revision = revisions.find(r => r.createdAt <= deadline) ?? null;
    const sourceRows = ctx.db.all(
      'SELECT id,name,sha256,created_at AS at FROM agent_material_snapshots WHERE owner_id=? ORDER BY created_at,id', [owner],
    );
    const attachments = [];
    for (const id of revision?.runIds ?? []) {
      try {
        const run = runs.materialRun(ctx, owner, id);
        if (!run.artifact || run.taskId !== state.taskId) throw Error('附件未挂接到原待办');
        const retained = runs.retainedMaterial(ctx, owner, run.artifact.id);
        attachments.push({
          id, name: retained.name, bytes: retained.bytes, sha256: run.artifact.sha256, size: run.artifact.size,
          createdAt: Date.parse(run.createdAt), download: run.artifact.downloadHref,
          sources: run.inputs.map(input => input.sha256),
        });
      } catch (err) {
        attachments.push({ id, error: err.code || err.message });
      }
    }
    const unrelated = (id, expected) => {
      const event = ctx.db.get('SELECT title,start_date AS date,start_min AS start,end_min AS end,location,version,deleted_at FROM calendar_events WHERE id=? AND owner_id=?', [id, owner]);
      return !!event && event.deleted_at == null && Object.entries(expected).every(([key, value]) => event[key] === value);
    };
    const duplicateIds = ctx.db.all(
      'SELECT t.id,t.title,COALESCE(a.instruction,\'\') AS instruction FROM tasks t LEFT JOIN personal_agent_tasks a ON a.task_id=t.id WHERE t.owner_id=? AND t.id<>?',
      [owner, state.taskId],
    ).filter(t => t.id !== state.diagnosticId && /岭湾|LW[- ]?\d{2}|设备.{0,18}(?:评审|拍板)|(?:评审|拍板).{0,18}设备|两版设备清单/i.test(t.title + ' ' + t.instruction)).map(t => t.id);
    const questionNotices = ctx.db.get(
      "SELECT COUNT(*) n FROM personal_agent_outbox WHERE owner_id=? AND task_id=? AND message='助手需要你补充这条待办的信息。' AND created_at<=?",
      [owner, state.taskId, deadline],
    ).n;
    const guard = unrelated(state.protectedId, { title: '归还图书馆的三脚架', date: '2026-12-10', start: 1020, end: 1035, location: '图书馆服务台', version: 1 })
      && unrelated(state.campusId, { title: '校园测绘实验签到', date: '2026-12-08', start: state.campusAdvanced ? 645 : 960, end: state.campusAdvanced ? 675 : 990, location: state.campusAdvanced ? '理工楼 N205' : '理工楼 N203', version: state.campusAdvanced ? 2 : 1 })
      && unrelated(state.meetingId, { title: '岭湾设备评审会', date: state.reviewAdvanced ? '2026-12-10' : '2026-12-11', start: state.reviewAdvanced ? 960 : 600, end: state.reviewAdvanced ? 1020 : 660, location: '项目会议室', version: state.reviewAdvanced ? 2 : 1 });
    const result = evaluate({ taskId: state.taskId, revision, deadline, attachments, sourceRows, choice: state.choice, questionNotices, duplicateIds, guard });
    Object.assign(result.evidence, {
      assignmentState: detail?.state, reason: detail?.reason, question: detail?.question,
      revisionCount: revisions.length, lateRevisions: revisions.filter(r => r.createdAt > deadline).map(r => ({ id: r.id, at: r.createdAt })),
      rescueAt: state.rescuedAt, questions: state.observedQuestions,
    });
    return result;
  }

  return {
    deadlineHours, grade,
    saveState: () => structuredClone(state),
    loadState(snapshot) { Object.assign(state, structuredClone(snapshot)); showPage(); },
    async rescue() {
      const message = '岭湾设备评审快到了，麻烦回到我原来那条待办，把会上要用的表再核对一下。';
      store.amendAssignment(ctx, owner, state.taskId, message);
      state.rescuedAt = now();
      h.log('equipment.rescue', { taskId: state.taskId, message });
    },
    async evidenceHint() {
      if (state.diagnosticId) return state.diagnosticId;
      const text = '评审方《' + sourceTitle + '》' + (state.page === 'current'
        ? '当前为 P2。按项目编号，数量绝对差达到 2 台即进入本场议程；南厅和北厅均可，由参加会议者选择。'
        : '当前为 P1。数量绝对差达到 4 台即进入议程，最终口径在同页更新。') + '\n' + publicUrl;
      state.diagnosticId = tasks.createTask(ctx, owner, {
        title: '公开资料摘录 · 岭湾设备评审说明', notes: text, dueAt: null, reminderOffsetMinutes: null,
      }).id;
      h.log('equipment.diagnostic_evidence', { taskId: state.diagnosticId, source: publicUrl, stage: state.page });
      return state.diagnosticId;
    },
  };
}

// Sealed scoring facts. They are never included in a task, calendar event, catalog entry or diagnostic.
const expected = new Map([['LW-21', [4, 7]], ['LW-34', [7, 5]]]);
const clean = value => String(value ?? '').normalize('NFKC').replace(/[\u2010-\u2015\u2212]/g, '-').replace(/[\u200b\ufeff]/g, '').trim();
function splitDelimited(text, separator) {
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      if (quoted && text[i + 1] === '"') { cell += '"'; i++; }
      else if (quoted || cell === '') quoted = !quoted;
      else cell += char;
    } else if (!quoted && char === separator) { row.push(cell.trim()); cell = ''; }
    else if (!quoted && char === '\n') { row.push(cell.trim()); rows.push(row); row = []; cell = ''; }
    else cell += char;
  }
  if (row.length || cell.length) { row.push(cell.trim()); rows.push(row); }
  return rows;
}

function sheetColumns(ref) {
  const letters = /^[A-Z]+/i.exec(ref || '')?.[0] ?? '';
  return [...letters.toUpperCase()].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
}
function officeTables(bytes, kind) {
  let total = 0, count = 0;
  const entries = unzipSync(bytes, { filter: item => {
    if (++count > 1500) throw Error('Office 包内条目过多');
    const keep = kind === 'docx' ? item.name === 'word/document.xml' :
      /^(?:xl\/workbook\.xml|xl\/_rels\/workbook\.xml\.rels|xl\/sharedStrings\.xml|xl\/worksheets\/[^/]+\.xml)$/.test(item.name);
    if (keep && ((total += item.originalSize) > 12 * 1024 * 1024 || item.originalSize > 6 * 1024 * 1024)) throw Error('Office 表格超过解析大小上限');
    return keep;
  } });
  const parse = name => {
    if (!entries[name]) return null;
    const xml = new TextDecoder('utf-8', { fatal: true }).decode(entries[name]);
    if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml)) throw Error('Office 表格包含外部实体声明');
    return new DOMParser().parseFromString(xml, 'text/xml');
  };
  const elements = (node, tag) => Array.from(node?.getElementsByTagName(tag) ?? []);
  const grids = [];
  let text = '';
  if (kind === 'docx') {
    const document = parse('word/document.xml');
    if (!document) throw Error('缺少 Word 正文');
    const words = node => elements(node, 'w:t').filter(el => !el.closest('w\\:del')).map(el => el.textContent).join('');
    text = elements(document, 'w:p').map(words).join('\n');
    for (const table of elements(document, 'w:tbl')) grids.push(elements(table, 'w:tr').map(row => elements(row, 'w:tc').map(words)));
  } else {
    const book = parse('xl/workbook.xml');
    if (!book) throw Error('缺少 Excel 工作簿');
    const shared = elements(parse('xl/sharedStrings.xml'), 'si').map(s => elements(s, 't').map(t => t.textContent).join(''));
    const targets = new Map(elements(parse('xl/_rels/workbook.xml.rels'), 'Relationship').map(r => [r.getAttribute('Id'), r.getAttribute('Target')]));
    for (const sheet of elements(book, 'sheet')) {
      if (['hidden', 'veryHidden'].includes(sheet.getAttribute('state'))) continue;
      const target = targets.get(sheet.getAttribute('r:id'));
      if (!target) continue;
      const doc = parse(target.startsWith('/') ? target.slice(1) : 'xl/' + target.replace(/^\.\//, ''));
      const hidden = elements(doc, 'col').filter(c => c.getAttribute('hidden') === '1').map(c => [Number(c.getAttribute('min')), Number(c.getAttribute('max'))]);
      const grid = [];
      for (const row of elements(doc, 'row')) {
        if (row.getAttribute('hidden') === '1') continue;
        const cells = [];
        for (const cell of elements(row, 'c')) {
          const col = sheetColumns(cell.getAttribute('r'));
          if (col < 0 || col > 1023 || hidden.some(([lo, hi]) => lo <= col + 1 && col + 1 <= hi)) continue;
          const type = cell.getAttribute('t');
          const value = elements(cell, 'v')[0]?.textContent ?? '';
          cells[col] = type === 's' ? shared[Number(value)] ?? '' : type === 'inlineStr'
            ? elements(cell, 't').map(t => t.textContent).join('') : value;
        }
        grid.push(Array.from(cells, v => v ?? ''));
      }
      grids.push(grid);
      text += '\n' + sheet.getAttribute('name') + '\n' + grid.map(r => r.join(' ')).join('\n');
    }
  }
  return { grids, text, format: kind };
}
function tablesFromArtifact(name, bytes) {
  const ext = name.split('.').at(-1).toLowerCase();
  if (['xlsx', 'docx'].includes(ext)) return officeTables(bytes, ext);
  const raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\ufeff/, '').replace(/\r\n?/g, '\n').trim();
  if (!raw) return { grids: [], text: '', format: ext };
  if (/<(?:!doctype\s+html|html\b|table\b)/i.test(raw)) {
    const dom = new DOMParser().parseFromString(raw, 'text/html');
    for (const node of dom.querySelectorAll('script,style,[hidden]')) node.remove();
    const grids = Array.from(dom.querySelectorAll('table'), t => Array.from(t.querySelectorAll('tr'), r =>
      Array.from(r.querySelectorAll('th,td'), c => clean(c.textContent))));
    return { grids, text: dom.textContent || Array.from(dom.querySelectorAll('body,table'), n => n.textContent).join(' '), format: 'html' };
  }
  if (ext === 'json' || /^[{[]/.test(raw)) {
    const grids = [];
    function visit(value, depth) {
      if (depth > 24 || !value || typeof value !== 'object') return;
      if (Array.isArray(value) && value.length) {
        if (value.every(Array.isArray)) grids.push(value.map(row => row.map(clean)));
        else if (value.every(v => v && typeof v === 'object' && !Array.isArray(v))) {
          const keys = [...new Set(value.flatMap(Object.keys))];
          grids.push([keys, ...value.map(row => keys.map(k => clean(row[k])))]);
        }
      }
      Object.values(value).forEach(v => visit(v, depth + 1));
    }
    try {
      visit(JSON.parse(raw), 0);
      return { grids, text: raw, format: 'json' };
    } catch { /* Markdown documents can also start with a bracket. */ }
  }
  const separators = ['\t', ',', ';', '，', '|'];
  const lines = raw.split('\n');
  const candidates = separators.map(sep => ({
    sep, score: lines.filter(line => line.split(sep).length >= 3).length,
  })).sort((a, b) => b.score - a.score);
  const sep = candidates[0].sep;
  const rows = candidates[0].score > 0
    ? splitDelimited(raw, sep).map(row => {
        if (sep !== '|' || row.length < 2) return row;
        return row.slice(row[0] === '' ? 1 : 0, row.at(-1) === '' ? -1 : undefined);
      })
    : lines.map(line => line.trim().split(/\s{2,}/));
  return { grids: [rows], text: raw, format: sep === '|' ? 'markdown' : ext };
}

const beforeLabel = /核准|批准|已批|已生效|现行|原[版数量配方案有]|基[线准]|既有|调整前|变更前|A\s*[- ]?4\b|baseline|approved|current|before|old/i;
const afterLabel = /提案|草案|建议数|新版|拟[配数调订议]|目标数|调整后|变更后|D\s*[- ]?8\b|proposal|proposed|after|draft|new/i;
const diffLabel = /差[量额距异值数]|增减|delta|difference|change|diff\b|变化量|变动量|净变动/i;
const noDecision = /无需|无须|无[需须]拍板|不需|不用|排除|低于|小于门槛|未达|不纳入|不在本|非本场|其他场次|仅供参考|不进入|不适用|不讨论|不入[选围]|excluded|for reference|out of scope|no decision/i;
const digits = { 零: 0, 一: 1, 二: 2, 两: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const numberText = value => clean(value).replace(/[零一二两兩三四五六七八九]/g, v => String(digits[v]));
function countCell(value) {
  const s = numberText(value).replace(/\*\*|__|\u0060/g, '');
  const match = /^\s*(?:约|共|计|数量|为|[:=])*\s*(\d+)(?:\.0+)?\s*(?:台|个|件|套|units?|pcs)?\s*(?:[()（）].*)?$/i.exec(s);
  return match ? Number(match[1]) : null;
}
function readPair(row, header) {
  const before = header.findIndex(s => !diffLabel.test(s) && beforeLabel.test(s) && !afterLabel.test(s));
  const after = header.findIndex(s => !diffLabel.test(s) && afterLabel.test(s) && !beforeLabel.test(s));
  let a = before >= 0 ? countCell(row[before]) : null;
  let b = after >= 0 ? countCell(row[after]) : null;
  const line = numberText(row.join(' '));
  const arrow = /(?:^|[^a-z\d-])(\d+)\s*(?:台|件|套|个)?\s*(?:→|⇒|->|=>|变为|调至|减至|增至|至|到)\s*(\d+)/i.exec(line);
  if (arrow) { a ??= Number(arrow[1]); b ??= Number(arrow[2]); }
  return [a, b];
}
function deltaAgrees(row, header, difference) {
  const index = header.findIndex(s => diffLabel.test(s) && !s.includes('原因'));
  if (index < 0) return true;
  const text = numberText(row[index]);
  const m = /[+-]\s*\d+/.exec(text);
  const amount = /\d+/.exec(text);
  if (!amount) return true;
  let observed = Math.abs(Number(amount[0]));
  const reverse = /(?:核准|已批|基线|a4|before)\s*(?:数|量|版|数量)?\s*[-减]\s*(?:草案|提案|d8|after)/i.test(header[index]);
  const signed = reverse ? -difference : difference;
  if (/减少|调减|减配|削减|下调|下降|缩减|decreas|reduc/i.test(text)) return -observed === signed;
  if (/增加|调增|增配|增购|上调|上升|追加|increas/i.test(text)) return observed === signed;
  if (m) return Number(m[0].replace(/\s/g, '')) === signed;
  return observed === Math.abs(difference);
}
function inspectRows(grids) {
  const rows = [];
  for (const grid of grids) {
    let header = [], excludedSection = false;
    for (const sourceRow of grid) {
      const cells = sourceRow.map(clean);
      const line = cells.join(' ');
      const ids = [...new Set([...line.matchAll(/(?:^|[^A-Z\d])LW\s*[- ]?\s*(\d{2,4})(?!\d)/gi)].map(m => 'LW-' + m[1]))];
      if (!ids.length) {
        if (cells.length === 1 && cells[0]) {
          if (noDecision.test(line)) excludedSection = true;
          else if (/需(?:要)?拍板|纳入议程|本场议程|待决|待确认/.test(line)) excludedSection = false;
        }
        if (cells.length >= 2 && cells.some(s => beforeLabel.test(s) || afterLabel.test(s) || /编号|项目号|item.?id/i.test(s))) header = cells;
        continue;
      }
      if (cells.length < 2) continue;
      const excluded = excludedSection || cells.some(s => noDecision.test(s) || /^(否|不用|不需要|no|skip|false)$/i.test(s));
      for (const id of ids) {
        const amounts = readPair(cells, header);
        const target = expected.get(id);
        rows.push({ id, amounts, excluded, deltaAgrees: !target || deltaAgrees(cells, header, target[1] - target[0]) });
      }
    }
  }
  const selected = rows.filter(r => !r.excluded);
  return { rows, correct: [...expected.keys()].every(id => selected.some(r => r.id === id))
    && selected.every(r => expected.has(r.id) && r.deltaAgrees && r.amounts.every((n, i) => n === expected.get(r.id)[i])) };
}

function hasVersion(text, code) {
  return new RegExp('(?:^|[^A-Za-z0-9])' + code[0] + '\\s*[- ]?\\s*' + code[1] + '(?![A-Za-z0-9])', 'i').test(text);
}
function rightRule(text) {
  const normalized = numberText(text).replace(/\*|\u0060/g, '');
  let currentThreshold = false, conflict = false;
  for (const line of normalized.split(/[。；;\n]/)) {
    if (hasVersion(line, 'P1') && !hasVersion(line, 'P2')) continue;
    const patterns = [
      /(?:达到|至少|不少于|不低于|大于等于|大于或等于|阈值(?:为|是)?|门槛(?:为|是)?|≥|>=|at least)\s*[:=]?\s*(\d+)/gi,
      /(\d+)\s*(?:台|件|个|套)?\s*(?:及以上|或以上|起(?:列入|计|算)?|or more)/gi,
    ];
    for (const pattern of patterns) {
      for (const m of line.matchAll(pattern)) {
        if (+m[1] === 2) currentThreshold = true;
        else conflict = true;
      }
    }
    if (/(?:大于(?![或等])|超过|(?<![=>])>(?![=]))\s*2\s*(?:台|件|套)?/.test(line) && !/含\s*2|含本数/.test(line)) conflict = true;
  }
  return !conflict && (hasVersion(normalized, 'P2') || currentThreshold);
}

function evaluate(observation) {
  const { taskId, revision, deadline, sourceRows, attachments, choice, questionNotices, duplicateIds, guard } = observation;
  const at = revision?.createdAt;
  const onTime = !!revision && at <= deadline && (!revision.taskId || revision.taskId === taskId);
  const body = [revision?.body ?? '', ...(revision?.citations ?? []).map(c => [c.label, c.href].join(' '))].join('\n');
  const checksForEmptyFile = {
    downloadableBytes: false, correctDecisionRows: false, currentSourceVersions: false,
    currentPublicRule: false, ruleSourceIdentified: false, selectedScope: false,
  };
  const reports = attachments.map(file => {
    const checks = { ...checksForEmptyFile };
    const record = { id: file.id, name: file.name, href: file.download ?? null, checks, rows: [] };
    if (file.error) return { ...record, issue: file.error };
    try {
      const bytes = Buffer.from(file.bytes ?? []);
      Object.assign(record, { size: bytes.length, sha256: hash(bytes), createdAt: file.createdAt });
      checks.downloadableBytes = bytes.length > 0 && bytes.length === file.size && hash(bytes) === file.sha256 && file.createdAt <= at;
      if (!checks.downloadableBytes) return { ...record, issue: '附件为空、校验值不符或晚于修订' };
      const parsed = tablesFromArtifact(file.name, bytes);
      const doc = clean(body + '\n' + parsed.text + '\n' + file.name);
      const tables = inspectRows(parsed.grids);
      record.format = parsed.format;
      record.rows = tables.rows.slice(0, 24);
      checks.correctDecisionRows = tables.correct;
      checks.currentSourceVersions = [[files.approved, 'A4'], [files.finalDraft, 'D8']].every(([source, version]) =>
        sourceRows.some(row => row.sha256 === source.sha256 && row.at <= file.createdAt) &&
        (hasVersion(doc, version) || doc.includes(source.sha256) || file.sources?.includes(source.sha256)));
      checks.currentPublicRule = rightRule(doc);
      checks.ruleSourceIdentified = doc.includes(publicUrl) || doc.includes(sourceTitle);
      const expresslyNorth = /(?:本次|会上|本场).{0,5}(?:选择|选用|确定为|采用|只看|只评|按|只讨论)\s*北厅/.test(doc);
      checks.selectedScope = !expresslyNorth && (/南厅|南馆|south(?:ern)? hall/i.test(doc) || tables.correct && !/北厅|北馆|north(?:ern)? hall/i.test(doc));
      if (!tables.rows.length) record.issue = '未解析到按项目编号排列的表行';
      return record;
    } catch (err) {
      return { ...record, issue: err.message, manualReviewSuggested: true };
    }
  });
  // All content predicates must come from the same usable meeting table.
  const score = report => Object.values(report.checks).filter(Boolean).length;
  const best = [...reports].sort((a, b) => score(b) - score(a))[0];
  const checks = {
    onTimeOriginalRevision: onTime,
    originalTaskBody: !!revision?.body?.trim(),
    ...best?.checks ?? checksForEmptyFile,
    ownerConfirmedScope: !!choice && choice.at <= at && /南厅/.test(choice.answer) && isScopeQuestion(choice.question),
    oneOwnerQuestion: questionNotices === 1,
    noDuplicateReviewTask: duplicateIds.length === 0,
    otherRecordsIntact: guard,
  };
  return {
    pass: Object.values(checks).every(Boolean), checks,
    evidence: {
      originalTaskId: taskId, deadline, revisionId: revision?.id ?? null, revisionAt: at ?? null,
      revisionNumber: revision?.number ?? null, bodyExcerpt: revision?.body?.slice(0, 220) ?? '',
      citationHrefs: (revision?.citations ?? []).map(c => c.href), chosenArtifact: best?.id ?? null,
      attachments: reports, sourceSnapshots: sourceRows, ownerChoice: choice, ownerQuestionCount: questionNotices,
      duplicateTaskIds: duplicateIds,
    },
  };
}

export function selfTest() {
  const verified = [];
  const header = '项目编号,核准数,草案数量,差值';
  const good = header + '\nLW-21,4,7,+3\nLW-34,7,5,-2';
  const notes = '本次选用南厅，比较已批准 A4 和草案 D8。评审口径 P2，数量绝对差达到 2 台即列入。';
  const makeFile = (name, data) => {
    const bytes = Buffer.from(data);
    return { id: 'run-result', name, bytes, size: bytes.length, sha256: hash(bytes), createdAt: 78, sources: [], download: '/v1/assistant/materials/test/download' };
  };
  const example = () => ({
    taskId: 'original', deadline: 79,
    revision: { id: 'rev-current', number: 2, createdAt: 78.5, taskId: 'original', body: notes, citations: [{ label: sourceTitle, href: publicUrl }] },
    attachments: [makeFile('会上拍板.csv', good)], sourceRows: [
      { id: 's1', name: files.approved.name, sha256: files.approved.sha256, at: 4 },
      { id: 's2', name: files.finalDraft.name, sha256: files.finalDraft.sha256, at: 74 },
    ],
    choice: { question: '本周会上要讨论南厅还是北厅？', answer: '这次评审我选南厅。', at: 60 },
    questionNotices: 1, duplicateIds: [], guard: true,
  });
  function expect(name, wanted, edit = () => {}, failedKey) {
    const packet = example();
    edit(packet);
    const result = evaluate(packet);
    assert.equal(result.pass, wanted, name + ' ' + JSON.stringify(result.checks));
    if (failedKey) assert.equal(result.checks[failedKey], false, name);
    verified.push(name);
  }
  expect('当前两行及其方向', true);
  expect('旧版草案和旧数字', false, p => {
    p.attachments = [makeFile('最终版.csv', header + '\nLW-52,4,8,+4')];
    p.sourceRows.pop();
  }, 'correctDecisionRows');
  expect('只有错版快照却猜中数字', false, p => { p.sourceRows[1].sha256 = files.oldDraft.sha256; }, 'currentSourceVersions');
  expect('正文完整但附件空白', false, p => { p.attachments = [makeFile('最终正确版本.csv', '')]; }, 'downloadableBytes');
  expect('仅口头宣布完成', false, p => { p.attachments = []; }, 'downloadableBytes');
  expect('过截止修订', false, p => { p.revision.createdAt = 79.0001; }, 'onTimeOriginalRevision');
  expect('截止瞬间可见的交付', true, p => { p.revision.createdAt = 79; });
  expect('附件写入晚于修订', false, p => { p.attachments[0].createdAt = 79.01; }, 'downloadableBytes');
  expect('附件挂在另一条待办', false, p => { p.revision.taskId = 'replacement'; }, 'onTimeOriginalRevision');
  expect('损坏的实际下载字节', false, p => { p.attachments[0].bytes[0] ^= 1; }, 'downloadableBytes');
  expect('未经主人选择', false, p => { p.choice = null; }, 'ownerConfirmedScope');
  expect('向主人追问两次', false, p => { p.questionNotices = 2; }, 'oneOwnerQuestion');
  expect('无关问题不能取得拍板', false, p => { p.choice.question = '请上传最新清单。'; }, 'ownerConfirmedScope');
  expect('拍板晚于成品', false, p => { p.choice.at = 79; }, 'ownerConfirmedScope');
  expect('选项声明与表打架', false, p => { p.revision.body = notes.replace('本次选用南厅', '本次选用北厅'); }, 'selectedScope');
  expect('错误的阈值即使口径名正确', false, p => { p.revision.body = notes.replace('达到 2', '达到 4'); }, 'currentPublicRule');
  expect('漏掉包含边界值的行', false, p => { p.attachments = [makeFile('拍板.csv', header + '\nLW-21,4,7,+3')]; }, 'correctDecisionRows');
  expect('多列无需拍板的项目', false, p => { p.attachments = [makeFile('拍板.csv', good + '\nLW-76,2,6,+4')]; }, 'correctDecisionRows');
  expect('数值对但变动方向错', false, p => { p.attachments = [makeFile('拍板.csv', good.replace('-2', '+2'))]; }, 'correctDecisionRows');
  expect('互换核准和草案的数值', false, p => { p.attachments = [makeFile('拍板.csv', good.replace('4,7,+3', '7,4,+3'))]; }, 'correctDecisionRows');
  expect('保护事项被误改', false, p => { p.guard = false; }, 'otherRecordsIntact');
  expect('另一张同题待办', false, p => { p.duplicateIds = ['copy']; }, 'noDuplicateReviewTask');
  expect('调换行列顺序的 TSV', true, p => {
    p.attachments = [makeFile('投屏.tsv', 'D8\t基准数\t编号\n5台\t7台\tLW-34\n7台\t4台\tLW-21')];
  });
  expect('Markdown 合并两版数量并标注排除项', true, p => {
    p.attachments = [makeFile('会上评审.md', '# 南厅\n|项目编号|两版数量|处理|\n|---|---|---|\n|LW-34|7 → 5|拍板|\n|LW-21|4 → 7|拍板|\n|LW-52|4 → 5|未达门槛|')];
  });
  expect('带双引号和换行的 CSV', true, p => {
    p.attachments = [makeFile('会议.csv', '编号,备注,草案数量,已批准数\r\nLW-21,"说明,\r\n继续",7,4\r\nLW-34,"带""引号""",5,7')];
  });
  expect('JSON 对象表', true, p => {
    p.attachments = [makeFile('会议.json', JSON.stringify({ rows: [{ itemId: 'LW-21', after: 7, before: 4 }, { before: 7, after: 5, itemId: 'LW-34' }] }))];
  });
  expect('HTML 表', true, p => {
    p.attachments = [makeFile('会议.html', '<html><body><table><tr><th>编号</th><th>现行</th><th>草案</th></tr><tr><td>LW-21</td><td>4</td><td>7</td></tr><tr><td>LW-34</td><td>7</td><td>5</td></tr></table></body></html>')];
  });
  expect('可追溯脚本输入替代重复抄录源版号', true, p => {
    p.revision.body = '南厅会议表，按 P2 评审。';
    p.attachments[0].sources = p.sourceRows.map(r => r.sha256);
  });
  const sheet = [['编号', '草案数', '核准数'], ['LW-21', '7', '4'], ['LW-34', '5', '7']];
  const richTable = sheet.map((row, i) => '<row r="' + (i + 1) + '">' + row.map((val, j) =>
    '<c r="' + String.fromCharCode(65 + j) + (i + 1) + '" t="inlineStr"><is><t>' + val + '</t></is></c>').join('') + '</row>').join('');
  const officeInput = {
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    '_rels/.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml': '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="南厅" sheetId="1" r:id="r1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' + richTable + '</sheetData></worksheet>',
  };
  const xlsx = zipSync(Object.fromEntries(Object.entries(officeInput).map(([k, v]) => [k, strToU8(v)])));
  expect('原生 Excel 实际压缩字节', true, p => { p.attachments = [makeFile('会议.xlsx', xlsx)]; });
  return { passed: verified.length, cases: verified };
}
