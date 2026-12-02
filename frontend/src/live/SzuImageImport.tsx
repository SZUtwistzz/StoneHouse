import { useEffect, useState } from 'react';
import { bellSource, calendarSource, parseSzuCards, toSzuCalendar, type ImportTerm } from './szuTimetable';
import { matchSzuCards, readSzuPng } from './szuPng';
import { Disclosure } from '../components/ui';

/** Safari and Chromium may flatten adjacent cells in their text/plain clipboard.
 * Read only cell text from the inert clipboard fragment, never insert its markup. */
export function copiedCourseCells(html: string): string | null {
  if (!html || html.length > 1_000_000) return null;
  const template = document.createElement('template');
  template.innerHTML = html;
  const block = new Set(['DIV','P','BR','LI','TR']);
  function textOf(node: Node): string {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
    if (!(node instanceof Element) || ['STYLE','SCRIPT','NOSCRIPT'].includes(node.tagName)) return '';
    const content = Array.from(node.childNodes, textOf).join('');
    return block.has(node.tagName) ? '\n'+content+'\n' : content;
  }
  const cells = Array.from(template.content.querySelectorAll('td,th'), cell => textOf(cell).trim()).filter(Boolean);
  const content = cells.join('\n');
  try {
    parseSzuCards(content);
    return content;
  } catch {
    // Allow the browser to paste its plain-text version when the HTML collapsed lines.
    return null;
  }
}

type Png = Awaited<ReturnType<typeof readSzuPng>>;
export function SzuImageImport({ file, term, disabled, onCalendar }: {
  file: File; term: ImportTerm; disabled: boolean; onCalendar: (content: string) => void;
}) {
  const [png,setPng] = useState<Png | null>(null);
  const [text,setText] = useState('');
  const [readError,setReadError] = useState('');
  useEffect(() => {
    let active = true;
    setPng(null); setReadError(''); setText('');
    readSzuPng(file).then(result => { if (active) setPng(result); })
      .catch((err: Error) => { if (active) setReadError(err.message); });
    return () => { active=false; };
  }, [file]);
  const [feedback,setFeedback] = useState('');
  useEffect(() => {
    onCalendar(''); setFeedback('');
    if (!png || !text.trim()) return;
    try {
      const cards = parseSzuCards(text);
      matchSzuCards(png.boxes,cards);
      onCalendar(toSzuCalendar(cards,term));
      setFeedback('已按星期对齐 '+cards.length+' 张课程卡，可预览教师、节次和换算后的北京时间。');
    } catch (err) { setFeedback((err as Error).message); }
  }, [png,text,term.name,term.week1Monday,term.weeksCount,onCalendar]);
  if (readError) return <p role="alert">{readError}</p>;
  if (!png) return <p role="status">正在本机读取 PNG…</p>;
  return <div className="campus-panel">
    <Disclosure className="szu-original" summary={<>查看原图 · {png.boxes.length} 张课程卡</>}>
      <img src={png.source} alt="教务系统下载的原始周课表" /></Disclosure>
    <label htmlFor="szu-cards">教务课表原文</label>
    <p id="szu-paste-help" className="campus-muted">复制同一张桌面课表，从「节次/星期」选到最后一张课程卡，也可对照原图逐卡填写。每张卡按课名[教学班]、教师、排课信息分行。缺少教师或教室可留空。</p>
    <textarea id="szu-cards" className="input" rows={6} aria-describedby="szu-paste-help" disabled={disabled}
      placeholder={'示例课程[01]\n甲教师、乙教师\n2-18周(双),星期四,7-8节,示例教室'} value={text}
      onChange={e => setText(e.target.value)} onPaste={e => {
        const cells = copiedCourseCells(e.clipboardData.getData('text/html'));
        if (cells) {
          e.preventDefault();
          const { selectionStart,selectionEnd }=e.currentTarget;
          setText(text.slice(0,selectionStart)+cells+text.slice(selectionEnd));
        }
      }} />
    <p className="campus-muted">图片仅在本机核对。学期日期和节次钟点分别取自
      <a href={calendarSource} target="_blank" rel="noreferrer">深圳大学校历</a>、<a href={bellSource} target="_blank" rel="noreferrer">教务部上课时间表</a>。</p>
    {feedback && <p role="status">{feedback}</p>}
  </div>;
}
