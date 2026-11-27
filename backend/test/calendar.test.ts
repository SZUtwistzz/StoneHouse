import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeApp, type TestApp } from './helpers.js';

let t: TestApp;
beforeEach(async () => {
  t = await makeApp();
});
afterEach(async () => {
  await t.close();
});

const week = (date = '2026-11-19') => t.get(`/v1/calendar?view=week&date=${date}`);
const titlesOn = (body: any, date: string, kind?: string) =>
  body.items.filter((i: any) => i.date === date && (!kind || i.kind === kind)).map((i: any) => `${i.timeLabel} ${i.title}`);
const cat = async (name: string) => (await t.get('/v1/calendar/categories')).body.items.find((c: any) => c.name === name).id as string;

describe('日程 · 周视图（11-19 13:40）', () => {
  it('lays courses, my events and deadlines out on a Monday-first week', async () => {
    const r = await week();
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ view: 'week', label: '11 月 16 日—22 日', teachingWeekLabel: '第 12 周', today: '2026-11-19', nowMinute: 13 * 60 + 40 });
    expect(r.body.range).toEqual({ from: '2026-11-16', to: '2026-11-22' });
    expect(r.body.days.map((d: any) => d.weekdayLabel)).toEqual(['周一', '周二', '周三', '周四', '周五', '周六', '周日']);
    expect(r.body.categories.map((c: any) => c.name)).toEqual(['学习', '健身', '生活', '社交']);

    expect(titlesOn(r.body, '2026-11-16')).toEqual(['07:00–08:00 健身', '15:00–16:50 数据库系统']);
    expect(titlesOn(r.body, '2026-11-19', 'course')).toEqual(['14:00–15:35 计算机网络']);
    expect(titlesOn(r.body, '2026-11-19', 'event')).toEqual([]);
    expect(titlesOn(r.body, '2026-11-21')).toEqual(['15:00–16:30 社团例会', '19:30–21:30 图书馆自习']);

    const gym = r.body.items.find((i: any) => i.title === '健身');
    expect(gym).toMatchObject({ kind: 'event', color: 'c1', categoryName: '健身', recurring: true, editable: true, occurrence: '2026-11-16', state: 'past' });
    const course = r.body.items.find((i: any) => i.kind === 'course');
    expect(course).toMatchObject({ color: 'course', editable: false, href: expect.stringMatching(/^\/courses\//) });
  });

  it('marks exactly one urgent deadline: the nearest one still ahead today', async () => {
    const r = await week();
    const urgent = r.body.items.filter((i: any) => i.urgent);
    expect(urgent).toHaveLength(1);
    expect(urgent[0]).toMatchObject({ kind: 'task', title: '看新版首页稿', date: '2026-11-19', timeLabel: '17:00 截止' });
    const lab = r.body.items.find((i: any) => i.title === '数据库实验三');
    expect(lab).toMatchObject({ kind: 'assignment', startMin: 23 * 60 + 59, timeLabel: '23:59 截止', deadlineAdjusted: true, urgent: false });
  });

  it('follows a teacher moving the deadline to 13:50', async () => {
    await t.send('PATCH', '/v1/dev/mock/changke/assignments/lms-a-db-lab3', { deadlineAt: '2026-11-19T13:50:00+08:00' });
    const lab = (await week()).body.items.find((i: any) => i.title === '数据库实验三');
    expect(lab).toMatchObject({ startMin: 13 * 60 + 50, timeLabel: '13:50 截止', urgent: true });
  });

  it('builds a Monday-first month grid with in-month flags and stepping anchors', async () => {
    const r = await t.get('/v1/calendar?view=month&date=2026-11-19');
    expect(r.body).toMatchObject({ label: '2026 年 11 月', prevDate: '2026-10-01', nextDate: '2026-12-01', teachingWeekLabel: null });
    expect(r.body.range).toEqual({ from: '2026-10-26', to: '2026-12-06' });
    expect(r.body.days).toHaveLength(42);
    expect(r.body.days[0]).toMatchObject({ date: '2026-10-26', inMonth: false });
    const home = r.body.items.filter((i: any) => i.title === '回家');
    expect(home).toEqual([expect.objectContaining({ allDay: true, date: '2026-11-28', endDate: '2026-11-29', timeLabel: '全天 · 至 11 月 29 日' })]);
  });

  it('keeps days outside the term free of courses', async () => {
    const r = await t.get('/v1/calendar?view=week&date=2027-02-10');
    expect(r.body.items.filter((i: any) => i.kind === 'course')).toEqual([]);
    expect(r.body.teachingWeekLabel).toBeNull();
  });
});

describe('日程 · 新建与重复', () => {
  it('expands weekly, weekday and biweekly rules on the server', async () => {
    const study = await cat('学习');
    const biweekly = await t.send('POST', '/v1/calendar/events', {
      title: '读论文', categoryId: study, date: '2026-11-17', start: '20:00', end: '21:00', recurrence: { freq: 'biweekly', weekdays: [2] },
    });
    expect(biweekly.status).toBe(201);
    expect(biweekly.body.recurrence).toMatchObject({ freq: 'biweekly', weekdays: [2], label: '每两周周二' });
    await t.send('POST', '/v1/calendar/events', { title: '背单词', date: '2026-11-16', start: '08:00', end: '08:15', recurrence: { freq: 'weekdays', until: '2026-11-26' } });

    const month = (await t.get('/v1/calendar?view=month&date=2026-11-01')).body;
    expect(month.items.filter((i: any) => i.title === '读论文').map((i: any) => i.date)).toEqual(['2026-11-17', '2026-12-01']);
    expect(month.items.filter((i: any) => i.title === '背单词').map((i: any) => i.date)).toEqual([
      '2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20', '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26',
    ]);
    expect(month.items.find((i: any) => i.title === '背单词')).toMatchObject({ categoryName: '其他', color: 'none' });
  });

  it('rejects impossible times and unknown categories', async () => {
    const bad = await t.send('POST', '/v1/calendar/events', { title: 'x', date: '2026-11-20', start: '10:00', end: '09:00' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.details[0]).toMatchObject({ path: 'end' });
    expect((await t.send('POST', '/v1/calendar/events', { title: 'x', date: '2026-11-20', start: '10:00', end: '11:00', categoryId: 'ccat_missing' })).status).toBe(404);
    expect((await t.send('POST', '/v1/calendar/events', { title: 'x', date: '2026-02-30', allDay: true })).status).toBe(400);
  });

  it('allows events overlapping a class (shown side by side)', async () => {
    const r = await t.send('POST', '/v1/calendar/events', { title: '去办事', date: '2026-11-19', start: '14:30', end: '15:00' });
    expect(r.status).toBe(201);
    expect(titlesOn((await week()).body, '2026-11-19').slice(0, 2)).toEqual(['14:00–15:35 计算机网络', '14:30–15:00 去办事']);
  });
});

describe('日程 · 修改范围与撤销', () => {
  const gymOn = async (date: string) => (await week(date)).body.items.find((i: any) => i.title === '健身' && i.date === date);

  it('this occurrence: becomes its own event; the rest of the series stays', async () => {
    const occ = await gymOn('2026-11-18');
    const r = await t.send('PATCH', `/v1/calendar/events/${occ.id}`, { scope: 'this', occurrence: '2026-11-18', start: '18:00', end: '19:00' }, { 'if-match': `"${occ.version}"` });
    expect(r.status).toBe(200);
    expect(r.body.event).toMatchObject({ date: '2026-11-18', start: '18:00', recurrence: { freq: 'none' } });
    const body = (await week()).body;
    expect(body.items.filter((i: any) => i.title === '健身').map((i: any) => `${i.date} ${i.timeLabel}`)).toEqual([
      '2026-11-16 07:00–08:00', '2026-11-18 18:00–19:00', '2026-11-20 07:00–08:00',
    ]);
  });

  it('this and following: splits the series at the occurrence', async () => {
    const occ = await gymOn('2026-11-18');
    const r = await t.send('PATCH', `/v1/calendar/events/${occ.id}`, { scope: 'following', occurrence: '2026-11-18', location: '东区操场' });
    expect(r.body.event).toMatchObject({ date: '2026-11-18', location: '东区操场', recurrence: { freq: 'weekly', weekdays: [1, 3, 5] } });
    const items = (await week()).body.items.filter((i: any) => i.title === '健身');
    expect(items.map((i: any) => i.subtitle)).toEqual(['南区健身房', '东区操场', '东区操场']);
    expect((await t.get(`/v1/calendar/events/${occ.id}`)).body.recurrence.until).toBe('2026-11-17');
  });

  it('all, dragged by a day: the series shifts weekdays with it', async () => {
    const occ = await gymOn('2026-11-16');
    const r = await t.send('PATCH', `/v1/calendar/events/${occ.id}`, { scope: 'all', occurrence: '2026-11-16', date: '2026-11-17', start: '07:30', end: '08:30' });
    expect(r.body.event.recurrence.weekdays).toEqual([2, 4, 6]);
    const items = (await week()).body.items.filter((i: any) => i.title === '健身');
    expect(items.map((i: any) => `${i.date} ${i.timeLabel}`)).toEqual(['2026-11-17 07:30–08:30', '2026-11-19 07:30–08:30', '2026-11-21 07:30–08:30']);
  });

  it('accepts the full form body as seen on one occurrence (what the editor sends)', async () => {
    const occ = await gymOn('2026-11-18');
    const form = { title: '健身', categoryId: occ.categoryId, location: '南区健身房', notes: '', allDay: false, date: '2026-11-18', start: '07:00', end: '08:30',
      recurrence: { freq: 'weekly', weekdays: [1, 3, 5], until: null } };
    const only = await t.send('PATCH', `/v1/calendar/events/${occ.id}`, { ...form, scope: 'this', occurrence: '2026-11-18' });
    expect(only.body.event).toMatchObject({ date: '2026-11-18', end: '08:30', recurrence: { freq: 'none' } });

    const mon = await gymOn('2026-11-16');
    const all = await t.send('PATCH', `/v1/calendar/events/${mon.id}`, { ...form, date: '2026-11-16', end: '07:45', scope: 'all', occurrence: '2026-11-16' });
    expect(all.body.event).toMatchObject({ date: '2026-09-07', start: '07:00', end: '07:45', recurrence: { weekdays: [1, 3, 5] } });
  });

  it('keeps multi-day length relative to the edited occurrence', async () => {
    const trip = await t.send('POST', '/v1/calendar/events', { title: '集训', allDay: true, date: '2026-11-02', endDate: '2026-11-03', recurrence: { freq: 'weekly', weekdays: [1] } });
    const r = await t.send('PATCH', `/v1/calendar/events/${trip.body.id}`, {
      scope: 'all', occurrence: '2026-11-16', allDay: true, date: '2026-11-16', endDate: '2026-11-18', title: '集训',
    });
    expect(r.body.event).toMatchObject({ date: '2026-11-02', endDate: '2026-11-04' });
  });

  it('rejects a stale version with 412', async () => {
    const occ = await gymOn('2026-11-16');
    await t.send('PATCH', `/v1/calendar/events/${occ.id}`, { notes: '新的备注' });
    const stale = await t.send('PATCH', `/v1/calendar/events/${occ.id}`, { notes: '旧设备' }, { 'if-match': `"${occ.version}"` });
    expect(stale.status).toBe(412);
    expect(stale.body.error.details.current.notes).toBe('新的备注');
  });

  it('deletes one occurrence, the following ones, or all — each undoable', async () => {
    const occ = await gymOn('2026-11-18');
    const one = await t.send('DELETE', `/v1/calendar/events/${occ.id}?scope=this&occurrence=2026-11-18`);
    expect(one.body.undo).toEqual({ kind: 'this', occurrence: '2026-11-18' });
    expect(await gymOn('2026-11-18')).toBeUndefined();
    await t.send('POST', `/v1/calendar/events/${occ.id}/restore`, one.body.undo);
    expect(await gymOn('2026-11-18')).toBeDefined();

    const following = await t.send('DELETE', `/v1/calendar/events/${occ.id}?scope=following&occurrence=2026-11-18`);
    expect(following.body.undo).toEqual({ kind: 'following', until: null });
    expect(await gymOn('2026-11-20')).toBeUndefined();
    expect(await gymOn('2026-11-16')).toBeDefined();
    await t.send('POST', `/v1/calendar/events/${occ.id}/restore`, following.body.undo);
    expect(await gymOn('2026-11-20')).toBeDefined();

    const all = await t.send('DELETE', `/v1/calendar/events/${occ.id}?scope=all`);
    expect(all.body.undo).toEqual({ kind: 'all' });
    expect(await gymOn('2026-11-16')).toBeUndefined();
    expect((await t.get(`/v1/calendar/events/${occ.id}`)).status).toBe(404);
    await t.send('POST', `/v1/calendar/events/${occ.id}/restore`, all.body.undo);
    expect(await gymOn('2026-11-16')).toBeDefined();
  });
});

describe('日程 · 分类', () => {
  it('creates, renames and deletes categories; orphaned events fall back to 其他', async () => {
    const created = await t.send('POST', '/v1/calendar/categories', { name: '实习', color: 'c5' });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ name: '实习', color: 'c5', builtIn: false });
    expect((await t.send('POST', '/v1/calendar/categories', { name: '实习', color: 'c6' })).status).toBe(409);

    const gym = await cat('健身');
    expect((await t.send('PATCH', `/v1/calendar/categories/${gym}`, { color: 'c4' })).body.color).toBe('c4');
    const del = await t.send('DELETE', `/v1/calendar/categories/${gym}`);
    expect(del.body).toEqual({ ok: true, movedEvents: 1 });
    const item = (await week()).body.items.find((i: any) => i.title === '健身');
    expect(item).toMatchObject({ categoryId: null, categoryName: '其他', color: 'none' });
    expect((await t.get('/v1/calendar/categories')).body.items.map((c: any) => c.name)).toEqual(['学习', '生活', '社交', '实习']);
  });
});

describe('今天 · 合并我的日程', () => {
  it('puts my timed events into the timeline in Beijing-time order', async () => {
    await t.send('POST', '/v1/calendar/events', { title: '健身', categoryId: await cat('健身'), location: '南区健身房', date: '2026-11-19', start: '18:30', end: '19:30' });
    await t.send('POST', '/v1/calendar/events', { title: '回家', date: '2026-11-19', allDay: true });
    const r = await t.get('/v1/today');
    expect(r.body.timeline.map((i: any) => `${i.timeLabel} ${i.title}`)).toEqual(['14:00 计算机网络', '18:30 健身', '23:59 数据库实验三']);
    expect(r.body.timeline[1]).toMatchObject({
      kind: 'event', subtitle: '南区健身房 · 18:30–19:30', mobileSubtitle: '健身 · 南区健身房 · 18:30–19:30', sourceLabel: '我的日程', state: 'upcoming',
      href: expect.stringMatching(/^\/calendar\/day\?date=2026-11-19&event=/),
    });
    expect(r.body.next).toMatchObject({ kind: 'course', title: '计算机网络' });
  });

  it('can become the next thing to do', async () => {
    await t.send('POST', '/v1/calendar/events', { title: '取快递', date: '2026-11-19', start: '13:45', end: '13:55' });
    const r = await t.get('/v1/today');
    expect(r.body.next).toMatchObject({ kind: 'event', title: '取快递', urgencyBadge: '5 分钟后开始' });
  });
});
