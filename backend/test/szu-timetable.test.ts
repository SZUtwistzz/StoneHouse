import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { makeApp } from './helpers.js';
import { Db, migrate } from '../src/platform/db/db.js';
import { migrations } from '../src/platform/db/migrations/index.js';

const calendar = [
  'BEGIN:VCALENDAR', 'X-SZU-WEEK1-MONDAY:2026-08-31', 'X-WR-CALNAME:深圳大学教务 · 示例',
  'BEGIN:VEVENT', 'SUMMARY:观测方法[01]', 'LOCATION:北楼',
  'DESCRIPTION:教师：甲教师、乙教师\\n第 11–14 节', 'X-SZU-SECTIONS:11-13,14-14',
  'DTSTART;TZID=Asia/Shanghai:20260830T190000', 'DTEND;TZID=Asia/Shanghai:20260830T214500',
  'RRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=3', 'END:VEVENT', 'END:VCALENDAR',
].join('\r\n');
const input = { fileName: '教务示例.ics', content: calendar };
const term = { name: '测试学期', week1Monday: '2026-08-31', weeksCount: 20, weekStartsOn: 'sunday' };

it('previews a Sunday-first official snapshot, preserves its source sections, and survives a DB reopen', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stone-campus-'));
  const options = { dbPath: join(dir, 'isolated.sqlite'), seed: false };
  let t = await makeApp({}, options);
  try {
    t.ctx.db.run("INSERT INTO owners(id,display_name,created_at) VALUES('campus-test','测试',0)");
    const config = await t.send('PUT', '/v1/campus/term', term);
    expect(config.body.term).toMatchObject(term);
    const url = '/v1/campus/timetable-imports';
    const first = await t.send('POST', url, input);
    expect(first.status).toBe(201);
    expect(first.body.diff.summary.newCourseCount).toBe(1);
    const range = '/v1/campus/timetable?week=1';
    expect((await t.get(range)).body.days[0].entries).toEqual([]);
    const confirmed = await t.send('POST', url+'/'+first.body.id+'/confirm');
    expect(confirmed.body.diff).toEqual(first.body.diff);
    await t.close();
    t = await makeApp({}, options);
    const week = (await t.get(range)).body;
    expect(week.source.label).toContain('深圳大学教务课表快照');
    const entry = week.days[0].entries[0];
    expect(week.days[0]).toMatchObject({ date:'2026-08-30',weekday:7 });
    expect(entry).toMatchObject({ startTime:'19:00',endTime:'21:45',room:'北楼' });
    expect(entry.sectionLabel).toContain('11–13');
    expect(entry.sectionLabel).toContain('14');
    const course = (await t.get('/v1/campus/courses/'+entry.courseId)).body;
    expect(course).toMatchObject({ teacher:'甲教师、乙教师',originLabel:'深圳大学教务课表快照' });
    const today = (await t.get('/v1/today?at=2026-08-30T10%3A00%3A00%2B08%3A00')).body;
    expect(today.timeline[0]).toMatchObject({ key:entry.meetingId,title:entry.name,timeLabel:entry.startTime,sourceLabel:course.originLabel });
    expect((await t.get('/v1/campus/timetable?week=2')).body.days[0].entries).toEqual([]);
    const again = await t.send('POST', url, input);
    expect(again.body.diff.summary).toMatchObject({ isNoop:true,duplicateCount:1 });
    expect((await t.send('POST', url+'/'+again.body.id+'/confirm')).body.diff.summary.isNoop).toBe(true);
    expect((await t.get(range)).body.days[0].entries).toEqual([entry]);
    const change = await t.send('POST', url, { ...input, content:calendar.replace('甲教师、乙教师','丙教师') });
    expect(change.body.diff.summary.isNoop).toBe(false);
    expect(change.body.diff.changedTeachers).toEqual([{ courseName:'观测方法[01]', before:'甲教师、乙教师', after:'丙教师' }]);
    await t.send('POST', url+'/'+change.body.id+'/confirm');
    expect((await t.get('/v1/campus/courses/'+entry.courseId)).body.teacher).toBe('丙教师');
    expect((await t.send('POST', url, { ...input, content:calendar.replace('MONDAY:2026-08-31','MONDAY:2026-09-07') })).status).toBe(422);
  } finally { await t.close(); rmSync(dir,{recursive:true,force:true}); }
});

it('keeps official personal snapshots out of the seeded demonstration account', async () => {
  const t = await makeApp();
  try {
    expect((await t.send('POST','/v1/campus/timetable-imports',input)).status).toBe(409);
    expect((await t.get('/v1/campus/timetable?week=1')).body.source.label).toContain('演示数据');
  } finally { await t.close(); }
});

it('recognizes a confirmed SZU file from an older release while preserving existing Sunday dates', () => {
  const db = new Db(':memory:');
  try {
    const until = migrations.findIndex(m => m.id === '012_campus_teaching_week_start');
    migrate(db,migrations.slice(0,until));
    db.run("INSERT INTO owners(id,display_name,created_at) VALUES('owner','测试',0)");
    for (const [id,name] of [['autumn','秋'],['spring','春']]) {
      db.run('INSERT INTO terms(id,owner_id,name,week1_monday,weeks_count,is_current) VALUES(?,?,?,?,20,1)',[id,'owner',name,'2026-08-31']);
      db.run(`INSERT INTO timetable_imports(id,owner_id,term_id,file_name,content_hash,parsed,preview_diff,status,created_at,confirmed_at)
        VALUES(?, 'owner', ?, '深圳大学教务课表-示例.ics', 'hash', ?, '{}', 'confirmed', 0, 0)`,
        [id,id,JSON.stringify({calendarName:'深圳大学教务 · '+name,courses:[],warnings:[]})]);
    }
    db.run("INSERT INTO courses(id,owner_id,term_id,name,name_key,short_name,origin,created_at,updated_at) VALUES('c','owner','spring','课','课','课','manual',0,0)");
    db.run("INSERT INTO course_meetings(id,owner_id,course_id,weekday,start_min,end_min,week_from,week_to,parity) VALUES('m','owner','c',7,480,530,1,3,'odd')");
    migrate(db,migrations);
    expect(db.get("SELECT week_starts_on FROM terms WHERE id='autumn'")).toEqual({week_starts_on:'sunday'});
    expect(db.get("SELECT week_starts_on FROM terms WHERE id='spring'")).toEqual({week_starts_on:'monday'});
    expect(db.get("SELECT json_extract(parsed,'$.source') AS source FROM timetable_imports WHERE id='autumn'")).toEqual({source:'szu'});
  } finally { db.close(); }
});
