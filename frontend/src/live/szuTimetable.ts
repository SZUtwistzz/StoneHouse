/** A transcription of the printed card. Week and section coordinates come from its orange text. */
export interface SzuCard {
  title: string;
  teacher: string;
  weekday: number;
  first: number;
  last: number;
  weeks: { from: number; to: number; step: number }[];
  room: string;
}
export interface ImportTerm { name: string; week1Monday: string; weeksCount: number }
export const bellSource = 'https://jwb.szu.edu.cn/bszn1/sksjb.htm';
export const calendarSource = 'https://www.szu.edu.cn/xxgk/xl.htm';

function readWeeks(field: string) {
  const spec = field.replace(/[（]/g, '(').replace(/[）]/g, ')').replace(/[、，]/g, ',').replace(/\s/g, '');
  // The desktop export can use a single “周(单/双)” suffix for a list of ranges.
  const match = /^([\d,–-]+)周(?:\(([单双])周?\))?$/.exec(spec);
  if (!match) throw new Error('无法核对教学周「'+field+'」。请保留教务原文的周次和单双周。');
  const step = match[2] ? 2 : 1;
  const parity = match[2] === '单' ? 1 : 0;
  return match[1].split(',').map(range => {
    const bounds = /^(\d+)(?:[-–](\d+))?$/.exec(range);
    if (!bounds) throw new Error('教学周范围无效：'+range);
    let from = Number(bounds[1]), to = Number(bounds[2] ?? bounds[1]);
    if (from < 1 || to > 30 || to < from) throw new Error('教学周范围无效：'+range);
    if (step === 2 && from % 2 !== parity) from++;
    if (step === 2 && to % 2 !== parity) to--;
    if (from > to) throw new Error('周次和单双周冲突：'+field);
    return { from, to, step };
  });
}

export function parseSzuCards(text: string): SzuCard[] {
  if (text.length > 128_000) throw new Error('课表原文过长，请只复制周课表表格。');
  const cards: SzuCard[] = [];
  const lines = text.replace(/\r\n?/g,'\n').split(/[\n\t]+/).map(s => s.trim().replace(/^"|"$/g,'').trim()).filter(Boolean);
  const header = /^(?:节次\s*\/\s*星期|星期[日一二三四五六天]|\d+(?:[-–]\d+)?节|暂无数据|周课表)$/;
  let title = '', teacher = '';
  for (const line of lines) {
    if (!title && header.test(line)) continue;
    if (/^.+[[【][\w-]+[\]】]$/.test(line)) {
      if (title) throw new Error('「'+title+'」缺少排课行，请对照图片补齐。');
      title = line.replace(/【([\w-]+)】$/, '[$1]');
      teacher = '';
      continue;
    }
    if (!title) throw new Error('无法识别「'+line.slice(0,40)+'」。请从课名[教学班]开始，只粘贴课表格内的文字。');
    const schedule = /^(.+?)[,，]\s*星期([1-7日天一二三四五六])\s*[,，]\s*(\d+)(?:\s*[-–]\s*(\d+))?\s*节(?:\s*[,，]\s*(.*))?$/.exec(line);
    if (!schedule) {
      if (teacher || /星期|[0-9]周|[0-9]节/.test(line)) throw new Error('「'+title+'」排课行无法识别：'+line);
      teacher = line.replace(/\s*[,，]\s*/g,'、');
      continue;
    }
    const day = schedule[2];
    const weekday = Number(day) || ('日天'.includes(day) ? 7 : ' 一二三四五六'.indexOf(day));
    const first = Number(schedule[3]), last = Number(schedule[4] ?? schedule[3]);
    if (first < 1 || last < first || last > 14) throw new Error('「'+title+'」节次超出上课时间表。');
    cards.push({ title, teacher, weekday, first, last, weeks:readWeeks(schedule[1]), room:(schedule[5] ?? '').trim() });
    title = '';
  }
  if (title) throw new Error('「'+title+'」缺少排课行。');
  if (!cards.length) throw new Error('请粘贴课表中的课程卡原文。');
  return cards;
}

// Published periods 11–12 and 13–14 have no published internal time boundary.
const starts: Record<number,string> = {1:'0830',2:'0915',3:'1015',4:'1100',5:'1145',6:'1330',7:'1415',8:'1500',9:'1600',10:'1645',11:'1900',13:'2030'};
const ends: Record<number,string> = {1:'0910',2:'0955',3:'1055',4:'1140',5:'1225',6:'1410',7:'1455',8:'1540',9:'1640',10:'1725',12:'2020',14:'2145'};
type Period = { card: SzuCard; parts: SzuCard[]; start: string; end: string };

function resolvedPeriods(cards: SzuCard[]): Period[] {
  const groups = new Map<string,SzuCard[]>();
  const teachers = new Map<string,string>();
  for (const card of cards) {
    const known = teachers.get(card.title);
    if (known !== undefined && known !== card.teacher) throw new Error('「'+card.title+'」各时段教师不同，现有课表仅支持课程级教师。请核对原文。');
    teachers.set(card.title,card.teacher);
    const key = JSON.stringify([card.title,card.teacher,card.weekday,card.room,card.weeks]);
    const group = groups.get(key) ?? [];
    if (!group.some(c => c.first === card.first && c.last === card.last)) group.push(card);
    groups.set(key,group);
  }
  const result: Period[] = [];
  for (const group of groups.values()) {
    group.sort((a,b) => a.first-b.first || a.last-b.last);
    for (let i=0; i<group.length; i++) {
      const card = group[i], parts = [card];
      let last = card.last;
      while (!ends[last] && group[i+1]?.first === last+1) {
        const next = group[++i];
        parts.push(next);
        last = next.last;
      }
      if (!starts[card.first] || !ends[last]) {
        throw new Error('「'+card.title+'」第 '+card.first+'–'+last+' 节缺少校方公布的独立钟点。请核对是否还有同地点、同周次的相邻课程卡。');
      }
      result.push({ card, parts, start:starts[card.first], end:ends[last] });
    }
  }
  return result;
}

const escapeText = (s: string) => s.replace(/\\/g,'\\\\').replace(/\r?\n/g,'\\n').replace(/([,;])/g,'\\$1');
function fold(line: string): string {
  let folded = '', bytes = 0;
  const encoder = new TextEncoder();
  for (const char of line) {
    const size = encoder.encode(char).length;
    if (bytes + size > 75) { folded += '\r\n '; bytes = 1; }
    folded += char; bytes += size;
  }
  return folded;
}

export function toSzuCalendar(cards: SzuCard[], term: ImportTerm): string {
  const anchor = new Date(term.week1Monday+'T00:00:00Z');
  if (anchor.getUTCDay() !== 1 || anchor.toISOString().slice(0,10) !== term.week1Monday) throw new Error('请先核对校历中第一周的周一日期。');
  const lines = ['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Stone House//SZU timetable//ZH','CALSCALE:GREGORIAN',
    'X-WR-CALNAME:'+escapeText('深圳大学教务 · '+term.name),'X-SZU-WEEK1-MONDAY:'+term.week1Monday];
  const stamp = new Date().toISOString().replace(/[-:]/g,'').split('.')[0]+'Z';
  for (const { card, parts, start, end } of resolvedPeriods(cards)) {
    const last = parts[parts.length-1].last;
    const sourceSections = parts.map(p => p.first+'-'+p.last).join(',');
    for (const {from,to,step} of card.weeks) {
      if (to > term.weeksCount) throw new Error('原文含第 '+to+' 周，但工作台学期仅设置了 '+term.weeksCount+' 周。请核对学期。');
      // The university calendar places Sunday BEFORE this teaching week's Monday.
      const offset = (from-1)*7 + (card.weekday === 7 ? -1 : card.weekday-1);
      const date = new Date(anchor.getTime()+offset*86_400_000).toISOString().slice(0,10).replace(/-/g,'');
      const uid = [term.week1Monday,encodeURIComponent(card.title),card.weekday,card.first,last,from,to,step].join('.')+'@szu.stonehouse';
      lines.push('BEGIN:VEVENT','UID:'+uid,'DTSTAMP:'+stamp,'SUMMARY:'+escapeText(card.title),
        'DTSTART;TZID=Asia/Shanghai:'+date+'T'+start+'00','DTEND;TZID=Asia/Shanghai:'+date+'T'+end+'00',
        'RRULE:FREQ=WEEKLY;INTERVAL='+step+';COUNT='+(Math.floor((to-from)/step)+1),
        'LOCATION:'+escapeText(card.room),'DESCRIPTION:'+escapeText([card.teacher && '教师：'+card.teacher,'第 '+card.first+'–'+last+' 节'].filter(Boolean).join('\n')),
        'X-SZU-SECTIONS:'+sourceSections,'URL:https://ehall.szu.edu.cn/','END:VEVENT');
    }
  }
  if (!lines.includes('BEGIN:VEVENT')) throw new Error('课表中没有可导入的课程。');
  return [...lines,'END:VCALENDAR',''].map(fold).join('\r\n');
}
