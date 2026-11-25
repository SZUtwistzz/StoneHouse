import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AUTUMN_ICS } from '../src/scenarios/demo-1119.js';
import { asgIdByTitle, makeApp, type TestApp } from './helpers.js';

let t: TestApp;
beforeEach(async () => {
  t = await makeApp();
});
afterEach(async () => {
  await t.close();
});

const moveLab3 = (iso: string) => t.send('PATCH', '/v1/dev/mock/changke/assignments/lms-a-db-lab3', { deadlineAt: iso });

describe('今天 · 默认样例（11-19 13:40）', () => {
  it('shows 14:00 计算机网络 · N203 first and 实验三 at 23:59 with 「截止已调整」', async () => {
    const r = await t.get('/v1/today');
    expect(r.status).toBe(200);
    expect(r.body.dateLabel).toBe('11 月 19 日 · 星期四');
    expect(r.body.nowLabel).toBe('13:40');
    expect(r.body.teachingWeekLabel).toBe('第 12 周');
    const tl = r.body.timeline.map((i: any) => `${i.timeLabel} ${i.title}`);
    expect(tl).toEqual(['14:00 计算机网络', '23:59 数据库实验三']);
    expect(r.body.next).toMatchObject({ kind: 'course', title: '计算机网络', subtitle: 'N203 · 14:00–15:35', urgencyBadge: '20 分钟后上课' });
    const lab = r.body.timeline[1];
    expect(lab).toMatchObject({ periodLabel: '今晚截止', mobileSubtitle: '畅课作业 · 今晚截止', deadlineAdjusted: true, platformStatusLabel: '待提交' });
  });
});

describe('老师改期 23:59 → 13:50（P0-3）', () => {
  it('reorders today, search and detail from the same source value', async () => {
    const sync = await moveLab3('2026-11-19T13:50:00+08:00');
    expect(sync.status).toBe(200);
    expect(sync.body.sync).toMatchObject({ deadlineChanges: 1 });

    const today = await t.get('/v1/today');
    expect(today.body.timeline.map((i: any) => i.title)).toEqual(['数据库实验三', '计算机网络']);
    expect(today.body.next).toMatchObject({
      kind: 'assignment',
      timeLabel: '13:50',
      periodLabel: '13:50 截止',
      urgencyBadge: '10 分钟后截止',
      mobileSubtitle: '畅课作业 · 13:50 截止',
    });

    const search = await t.get(`/v1/search?q=${encodeURIComponent('数据库')}`);
    const hit = search.body.groups.find((g: any) => g.type === 'assignment').items[0];
    expect(hit.meta).toBe('11 月 19 日 13:50 · 截止已调整');

    const id = await asgIdByTitle(t, '数据库实验三');
    const detail = await t.get(`/v1/campus/assignments/${id}`);
    expect(detail.body.deadline).toMatchObject({ label: '11 月 19 日 13:50', shortLabel: '今天 13:50', remainingMinutes: 10 });
    expect(detail.body.previousDeadline.label).toBe('11 月 19 日 23:59');
    expect(detail.body.deadlineHistory.map((h: any) => `${h.previousLabel}→${h.newLabel}`)).toEqual([
      '11 月 19 日 23:59→11 月 19 日 13:50',
      '11 月 17 日 23:59→11 月 19 日 23:59',
    ]);
    expect(detail.body.provenance).toMatchObject({ provider: 'changke', demo: true, freshness: 'live' });

    // Restoring 23:59 restores the order.
    await moveLab3('2026-11-19T23:59:00+08:00');
    const back = await t.get('/v1/today');
    expect(back.body.timeline.map((i: any) => i.title)).toEqual(['计算机网络', '数据库实验三']);
  });

  it('personal reminder / 已处理 survive a teacher update and never change source fields', async () => {
    const id = await asgIdByTitle(t, '数据库实验三');
    const before = await t.get(`/v1/campus/assignments/${id}`);
    const put = await t.send('PUT', `/v1/campus/assignments/${id}/personal`, { handled: true, reminderOffsetMinutes: 30 }, {
      'if-match': `"${before.body.personal.version}"`,
    });
    expect(put.status).toBe(200);
    expect(put.body.personal).toMatchObject({ handled: true, reminderLabel: '提前 30 分钟' });
    expect(put.body.platformStatus).toBe('pending'); // 个人「已处理」与畅课「待提交」同时成立
    expect(put.body.deadline.label).toBe('11 月 19 日 23:59');
    expect(put.body.sourceVersion).toBe(before.body.sourceVersion);

    await moveLab3('2026-11-19T13:50:00+08:00');
    const after = await t.get(`/v1/campus/assignments/${id}`);
    expect(after.body.personal).toMatchObject({ handled: true, reminderOffsetMinutes: 30 });
    expect(after.body.deadline.label).toBe('11 月 19 日 13:50');
    expect(after.body.platformStatusLabel).toBe('待提交');
  });

  it('rejects a stale personal edit from another device with 412 and the current value', async () => {
    const id = await asgIdByTitle(t, '数据库实验三');
    const v = (await t.get(`/v1/campus/assignments/${id}`)).body.personal.version;
    await t.send('PUT', `/v1/campus/assignments/${id}/personal`, { reminderOffsetMinutes: 60 }, { 'if-match': `"${v}"` });
    const stale = await t.send('PUT', `/v1/campus/assignments/${id}/personal`, { reminderOffsetMinutes: 10 }, { 'if-match': `"${v}"` });
    expect(stale.status).toBe(412);
    expect(stale.body.error).toMatchObject({ code: 'VERSION_CONFLICT', nextAction: { kind: 'refresh' } });
    expect(stale.body.error.details.current.personal.reminderOffsetMinutes).toBe(60);
  });
});

describe('畅课覆盖范围（14 / 16）', () => {
  it('reports 5/6 courses with 机器学习 failed, keeps its cached assignment, and recovers after reauthorize', async () => {
    const list = await t.get('/v1/campus/assignments');
    expect(list.body.source).toMatchObject({ status: 'needs_reauth', statusLabel: '授权待更新', lastSuccessLabel: '今天 12:40' });
    expect(list.body.source.coverage).toMatchObject({ label: '5/6 门课已同步', failed: [{ label: '机器学习' }] });
    const ml = list.body.items.find((a: any) => a.title === '机器学习作业五');
    expect(ml.provenance.freshness).toBe('cached');
    // Sorted by deadline, 未设截止 last
    expect(list.body.items.at(-1)).toMatchObject({ title: '软件工程小组报告', deadline: { label: '未设截止' } });

    const re = await t.send('POST', '/v1/connections/conn_changke/reauthorize');
    expect(re.status).toBe(200);
    await t.ctx.jobs.drain();
    const after = await t.get('/v1/campus/assignments');
    expect(after.body.source).toMatchObject({ status: 'ok', coverage: { label: '6/6 门课已同步', failed: [] } });
  });

  it('filters by platform status and no-deadline', async () => {
    const sub = await t.get('/v1/campus/assignments?status=submitted');
    expect(sub.body.items.map((a: any) => a.title)).toEqual(['软件工程小组报告']);
    const none = await t.get('/v1/campus/assignments?status=no_deadline');
    expect(none.body.items).toHaveLength(1);
  });
});

describe('课表导入（17，P0-5）', () => {
  it('preview diff matches what confirm writes; re-import adds zero', async () => {
    const before = await t.get('/v1/campus/timetable?date=2026-11-16');
    const count = (w: any) => w.days.reduce((n: number, d: any) => n + d.entries.length, 0);
    expect(count(before.body)).toBe(3);

    const preview = await t.send('POST', '/v1/campus/timetable-imports', { fileName: '秋季学期.ics', content: AUTUMN_ICS });
    expect(preview.status).toBe(201);
    expect(preview.body.diff.summary).toMatchObject({ newCourseCount: 4, duplicateCount: 1, headline: '新增 4 门课 · 合并 1 项重复' });
    expect(preview.body.kind).toBe('snapshot');
    // Preview writes nothing.
    expect(count((await t.get('/v1/campus/timetable')).body)).toBe(3);

    const confirm = await t.send('POST', `/v1/campus/timetable-imports/${preview.body.id}/confirm`);
    expect(confirm.status).toBe(200);
    expect(confirm.body.status).toBe('confirmed');
    expect(confirm.body.diff.summary.newCourseCount).toBe(4);
    const week = (await t.get('/v1/campus/timetable')).body;
    expect(count(week)).toBe(7);
    expect(week.source.lastImport.fileName).toBe('秋季学期.ics');
    const fri = week.days.find((d: any) => d.weekday === 5);
    expect(fri.entries.map((e: any) => `${e.startTime} ${e.name} ${e.room}`)).toEqual(['09:00 概率统计 N208', '14:00 软件工程 N307']);

    // Confirming twice (even with a new idempotency key) returns the first result and writes nothing.
    const again = await t.send('POST', `/v1/campus/timetable-imports/${preview.body.id}/confirm`);
    expect(again.body.diff.summary.newCourseCount).toBe(4);
    expect(count((await t.get('/v1/campus/timetable')).body)).toBe(7);

    // Importing the same file again: nothing new.
    const p2 = await t.send('POST', '/v1/campus/timetable-imports', { fileName: '秋季学期.ics', content: AUTUMN_ICS });
    expect(p2.body.diff.summary).toMatchObject({ newCourseCount: 0, duplicateCount: 5, isNoop: true });

    // Newly imported courses are linked to their 畅课 assignments.
    const os = (await t.get('/v1/campus/assignments')).body.items.find((a: any) => a.title === '操作系统实验二');
    expect(os.course.id).not.toBeNull();

    // LMS sync time is independent of the snapshot import.
    const sources = await t.get('/v1/campus/sources');
    expect(sources.body.timetable.lastImport.headline).toBe('新增 4 门课 · 合并 1 项重复');
    expect(sources.body.lms.lastSuccessAt).toBe('2026-11-19T12:40:00+08:00');
  });

  it('rejects a non-ics file with an actionable 422', async () => {
    const r = await t.send('POST', '/v1/campus/timetable-imports', { fileName: 'x.txt', content: 'hello' });
    expect(r.status).toBe(422);
    expect(r.body.error).toMatchObject({ code: 'ICS_UNREADABLE', nextAction: { kind: 'fix_input' } });
  });
});

describe('课程详情（13）', () => {
  it('returns meetings, teacher and linked assignments', async () => {
    const r = await t.get('/v1/campus/courses/crs_cn');
    expect(r.body).toMatchObject({ name: '计算机网络', teacher: '林老师' });
    expect(r.body.meetings[0]).toMatchObject({ timeLabel: '周四 14:00–15:35', room: 'N203', weeksLabel: '第 1–16 周', frequencyLabel: '每周' });
    expect(r.body.assignments.map((a: any) => a.title)).toEqual(['网络实验报告']);
  });
});

describe('搜索（03 / 49）', () => {
  it('echoes the query and type filter when nothing matches', async () => {
    const r = await t.get(`/v1/search?q=${encodeURIComponent('不存在的词')}&types=assignment`);
    expect(r.body).toEqual({ query: '不存在的词', types: ['assignment'], total: 0, groups: [] });
  });
  it('supports 2-character Chinese queries', async () => {
    const r = await t.get(`/v1/search?q=${encodeURIComponent('网络')}`);
    const titles = r.body.groups.flatMap((g: any) => g.items.map((i: any) => i.title));
    expect(titles).toEqual(expect.arrayContaining(['计算机网络', '网络实验报告']));
  });
});

it('configures a first term on an empty account and imports discrete dated classes without inventing weeks', async () => {
  await t.close();
  t = await makeApp({}, { seed: false });
  t.ctx.db.run("INSERT INTO owners (id, display_name, created_at) VALUES ('new-owner','测试用户',?)", [Date.now()]);
  expect((await t.get('/v1/campus/term')).body).toEqual({ term: null });
  const config = { name: '秋季', week1Monday: '2026-08-31', weeksCount: 18 };
  const invalid = await t.send('PUT', '/v1/campus/term', { ...config, week1Monday: '2026-09-01' });
  expect(invalid.status).toBe(400);
  const created = await t.send('PUT', '/v1/campus/term', config);
  expect(created.status).toBe(200);
  expect((await t.send('PUT', '/v1/campus/term', config)).body).toEqual(created.body);
  expect((await t.send('PUT', '/v1/campus/term', { ...config, weeksCount: 17 })).status).toBe(409);

  const dates = [['20261102', 'A'], ['20261116', 'B']];
  const content = ['BEGIN:VCALENDAR', ...dates.flatMap(([date, room]) => [
    'BEGIN:VEVENT', 'SUMMARY:离散数学', `DTSTART:${date}T100000`, `DTEND:${date}T110000`, `LOCATION:${room}`, 'END:VEVENT',
  ]), 'END:VCALENDAR'].join('\r\n');
  const preview = () => t.send('POST', '/v1/campus/timetable-imports', { fileName: '课程.ics', content });
  const first = await preview();
  expect(first.status).toBe(201);
  expect(first.body.courses[0].meetings.map((m: any) => [m.weeksLabel, m.room])).toEqual([['第 10–10 周', 'A'], ['第 12–12 周', 'B']]);
  const confirm = await t.send('POST', `/v1/campus/timetable-imports/${first.body.id}/confirm`);
  expect(confirm.body.diff).toEqual(first.body.diff);
  const second = await preview();
  expect(second.body.diff.summary).toMatchObject({ isNoop: true, duplicateCount: 2 });
  await t.send('POST', `/v1/campus/timetable-imports/${second.body.id}/confirm`);
  for (const [week, rooms] of [[10, ['A']], [11, []], [12, ['B']]] as const) {
    const timetable = await t.get(`/v1/campus/timetable?week=${week}`);
    expect(timetable.body.days[0].entries.map((e: any) => e.room)).toEqual(rooms);
  }
});

it('honours weekly EXDATE and intervals greater than two; unsupported rules give actionable feedback', async () => {
  const content = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'SUMMARY:循环测试', 'DTSTART:20260831T100000', 'DTEND:20260831T110000',
    'RRULE:FREQ=WEEKLY;INTERVAL=3;COUNT=4', 'EXDATE:20260921T100000', 'END:VEVENT', 'END:VCALENDAR'].join('\n');
  const parsed = await t.send('POST', '/v1/campus/timetable-imports', { fileName: 'test.ics', content });
  expect(parsed.status).toBe(201);
  expect(parsed.body.courses[0].meetings.map((m: any) => m.weeksLabel)).toEqual(['第 1–1 周', '第 7–7 周', '第 10–10 周']);
  const unsupported = await t.send('POST', '/v1/campus/timetable-imports', { fileName: 'test.ics', content: content.replace('COUNT=4', 'BYSETPOS=1') });
  expect(unsupported.body.error).toMatchObject({ code: 'ICS_UNREADABLE', nextAction: { kind: 'fix_input' } });
});

it('marks every cached assignment after a global source failure and restores freshness after recovery', async () => {
  const before = (await t.get('/v1/campus/assignments')).body;
  expect(before.items.length).toBeGreaterThan(0);
  await t.send('PUT', '/v1/dev/mock/changke/config', { authExpired: true });
  await t.send('POST', '/v1/connections/conn_changke/sync');
  await t.ctx.jobs.drain();
  const failed = (await t.get('/v1/campus/assignments')).body;
  expect(failed.source.status).toBe('needs_reauth');
  expect(failed.items.map((x: any) => x.provenance.syncedAt)).toEqual(before.items.map((x: any) => x.provenance.syncedAt));
  expect(failed.items.every((x: any) => x.provenance.freshness === 'cached')).toBe(true);
  await t.send('POST', '/v1/connections/conn_changke/reauthorize');
  await t.ctx.jobs.drain();
  const recovered = (await t.get('/v1/campus/assignments')).body;
  expect(recovered.items.every((x: any) => x.provenance.freshness === 'live')).toBe(true);
});

describe('畅课作业课程分类、状态概况与逾期语义', () => {
  it('returns sorted courses with counts, summary and supports externalCourseId + overdue filters', async () => {
    const all = (await t.get('/v1/campus/assignments')).body;
    expect(all.summary).toMatchObject({
      total: 6,
      pending: 5,
      overdue: 0,
      dueSoon: 1,
      submitted: 1,
      unknown: 0,
      noDeadline: 1,
    });
    expect(all.courses).toHaveLength(6);
    // Courses with pending deadlines come first sorted by earliest deadline, submitted-only last.
    expect(all.courses.map((c: any) => c.name)).toEqual([
      '数据库系统', '计算机网络', '操作系统', '编译原理', '机器学习', '软件工程',
    ]);
    expect(all.courses[0]).toMatchObject({
      externalCourseId: 'lms-db',
      counts: { total: 1, pending: 1, dueSoon: 1, overdue: 0, submitted: 0 },
      syncStatus: 'ok',
    });
    expect(all.courses.find((c: any) => c.externalCourseId === 'lms-ml')).toMatchObject({ syncStatus: 'failed' });

    const dbOnly = (await t.get('/v1/campus/assignments?externalCourseId=lms-db')).body;
    expect(dbOnly.items.map((a: any) => a.title)).toEqual(['数据库实验三']);
    expect(dbOnly.items[0]).toMatchObject({
      course: { externalCourseId: 'lms-db', name: '数据库系统' },
      displayStatus: 'pending',
      displayStatusLabel: '待提交',
      urgency: 'soon',
    });
    expect(dbOnly.summary).toMatchObject({ total: 1, pending: 1, dueSoon: 1, submitted: 0 });
    expect(dbOnly.courses).toHaveLength(6);

    // Move deadline into the past: pending becomes overdue (逾期未交) while platformStatus stays pending.
    await moveLab3('2026-11-18T23:59:00+08:00');
    const overdueList = (await t.get('/v1/campus/assignments?status=overdue')).body;
    expect(overdueList.items.map((a: any) => a.title)).toEqual(['数据库实验三']);
    expect(overdueList.items[0]).toMatchObject({
      platformStatus: 'pending',
      platformStatusLabel: '待提交',
      displayStatus: 'overdue',
      displayStatusLabel: '逾期未交',
      urgency: 'overdue',
    });
    expect(overdueList.summary).toMatchObject({ total: 6, pending: 5, overdue: 1 });
  });
});
