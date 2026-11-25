import { describe, expect, it } from 'vitest';
import { parseSzuCards, toSzuCalendar } from './szuTimetable';
import { locateSzuCards, matchSzuCards } from './szuPng';
import { copiedCourseCells } from './SzuImageImport';

const term = { name: '测试学期', week1Monday: '2026-08-31', weeksCount: 20 };
const monday = '星图实验[02]\n甲教师,乙教师\n2-18周(双),星期1,9-9节,北楼A-201';
const evening = '观测方法[01]\n丙教师\n1-18周,星期2,11-13节,南楼';
const last = evening.replace('11-13节', '14-14节');
const sunday = '写生[03]\n1-5周(单),星期日,1-2节,';

describe('深圳大学教务桌面课表', () => {
  it('keeps class, multiple teachers, missing fields, Sunday and absolute odd/even weeks', () => {
    const cards = parseSzuCards([monday, sunday].join('\n'));
    const ics = toSzuCalendar(cards, term);
    expect(ics).toContain('SUMMARY:星图实验[02]');
    expect(ics).toContain('甲教师、乙教师');
    expect(ics).toContain('DTSTART;TZID=Asia/Shanghai:20260907T160000');
    expect(ics).toContain('DTEND;TZID=Asia/Shanghai:20260907T164000');
    expect(ics).toContain('INTERVAL=2;COUNT=9');
    expect(ics).toContain('DTSTART;TZID=Asia/Shanghai:20260830T083000');
    expect(ics).toContain('INTERVAL=2;COUNT=3');
    expect(cards[1]).toMatchObject({ teacher: '', room: '' });
  });

  it('reads real table separators, drops repeated cells, and keeps the source sections of an evening block', () => {
    const cards = parseSzuCards('节次/星期\t星期日\t星期一\n11-12节\t'+evening+'\n13-14节\t'+evening+'\n'+last+'\n暂无数据');
    expect(cards).toHaveLength(3);
    const ics = toSzuCalendar(cards, term);
    expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(1);
    expect(ics).toContain('20260901T190000');
    expect(ics).toContain('20260901T214500');
    expect(ics).toContain('X-SZU-SECTIONS:11-13,14-14');
  });

  it('does not invent an evening boundary, missing week, unmatched text or a truncated semester', () => {
    expect(() => toSzuCalendar(parseSzuCards(evening), term)).toThrow(/钟点/);
    expect(() => toSzuCalendar(parseSzuCards(evening+'\n'+last.replace('南楼','西楼')), term)).toThrow(/钟点/);
    expect(() => parseSzuCards(monday.replace('2-18周(双),',''))).toThrow();
    expect(() => parseSzuCards(monday+'\n少了排课的课[03]')).toThrow();
    expect(() => toSzuCalendar(parseSzuCards(monday), { ...term, weeksCount: 16 })).toThrow(/18/);
  });

  it('reads discontinuous weeks without filling the gaps and keeps separate teaching classes', () => {
    const text = monday.replace('2-18周(双)', '1-3,7,9-13周(单)');
    const ics = toSzuCalendar(parseSzuCards(text+'\n'+text.replace('[02]','[03]')), term);
    expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(6);
    expect(ics).toContain('SUMMARY:星图实验[03]');
    expect(ics).toContain('20261012T160000');
  });

  it('uses structured clipboard cells only when they preserve course and schedule lines', () => {
    const [title, teacher, schedule] = monday.split('\n');
    const html = (content: string) => '<table><tr><td>' + content + '</td></tr></table>';
    const block = copiedCourseCells(html([title, teacher, schedule].map(line => '<div>'+line+'</div>').join('')));
    expect(block && parseSzuCards(block)).toEqual(parseSzuCards(monday));
    expect(copiedCourseCells(html([title, teacher, schedule].map(line => '<span>'+line+'</span>').join('')))).toBeNull();
  });

  it('locates individual coloured cards in a PNG grid and detects missing or misplaced transcripts', () => {
    // Seven day columns after the narrow section column, with two cards in the same cell.
    const width = 352, height = 240, data = new Uint8ClampedArray(width*height*4).fill(255);
    for (const [x,y] of [[67,86],[114,135],[114,179]]) {
      for (let yy=y; yy<y+35; yy++) for (let xx=x; xx<x+38; xx++) {
        const i=(yy*width+xx)*4;
        data.set(x === 67 ? [232,243,219,255] : [211,234,253,255],i);
        if (yy===y+21 && xx>x+5 && xx<x+25) data.set([255,136,0,255],i);
      }
    }
    const boxes = locateSzuCards({ width,height,data });
    expect(boxes.map(b => b.weekday)).toEqual([1,2,2]);
    expect(matchSzuCards(boxes,parseSzuCards([monday,evening,last].join('\n')))).toHaveLength(3);
    expect(() => matchSzuCards(boxes,parseSzuCards(monday))).toThrow(/星期二/);
    expect(() => locateSzuCards({ width,height,data:new Uint8ClampedArray(data.length) })).toThrow(/课表/);
  });
});
