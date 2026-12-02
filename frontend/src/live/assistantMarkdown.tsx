import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Check, Copy } from 'lucide-react';
import { IconButton } from '../components/ui';
import './assistantMarkdown.css';

/**
 * Light Markdown for assistant replies: paragraphs, line breaks, lists, headings, quotes, simple tables,
 * fenced code, **bold**, `inline code` and [links](href). Output is React nodes only — no HTML strings are
 * ever injected. Internal links (/…) use the router; http(s) links open a new tab; any other scheme stays text.
 * While a reply streams, an unclosed fence is shown as code and a dangling marker at the very end is held back,
 * so the final frame does not reflow what is already on screen.
 */
const INLINE = /(\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\([^)\s]+\))/g;

type NavigateLink = (href: string, event: MouseEvent<HTMLAnchorElement>) => void;

function inline(text: string, keyBase: string, onNavigate?: NavigateLink): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let index = 0;
  for (const match of text.matchAll(INLINE)) {
    const token = match[0];
    const at = match.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    const key = `${keyBase}-${index++}`;
    if (token.startsWith('**')) out.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    else if (token.startsWith('`')) out.push(<code key={key}>{token.slice(1, -1)}</code>);
    else {
      const [, label, href] = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token) ?? [];
      if (href?.startsWith('/') && !href.startsWith('//')) out.push(<Link key={key} to={href} onClick={event => onNavigate?.(href, event)}>{label}</Link>);
      else if (href && /^https?:\/\//i.test(href)) out.push(<a key={key} href={href} target="_blank" rel="noreferrer noopener">{label}</a>);
      else out.push(token);
    }
    last = at + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function withBreaks(lines: string[], keyBase: string, onNavigate?: NavigateLink) {
  return lines.flatMap((line, i) => i === 0 ? inline(line, `${keyBase}-${i}`, onNavigate) : [<br key={`${keyBase}-br-${i}`} />, ...inline(line, `${keyBase}-${i}`, onNavigate)]);
}

type Block =
  | { kind: 'p' | 'quote'; lines: string[] }
  | { kind: 'ul' | 'ol'; items: string[]; start: number }
  | { kind: 'h'; level: 3 | 4; text: string }
  | { kind: 'code'; lang: string; text: string }
  | { kind: 'table'; head: string[]; rows: string[][] };

const FENCE = /^\s*```\s*([\w+#.-]*)\s*$/;
const BULLET = /^\s*[-*•]\s+/;
const ORDERED = /^\s*(\d+)[.)、]\s*/;
const HEADING = /^\s*(#{1,4})\s+(.+?)\s*#*\s*$/;
const QUOTE = /^\s*>\s?/;
const RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const cells = (line: string) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim());

function parse(text: string): Block[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  const flush = () => { if (paragraph.length) blocks.push({ kind: 'p', lines: paragraph }); paragraph = []; };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = FENCE.exec(line);
    if (fence) {
      flush();
      const body: string[] = [];
      while (++i < lines.length && !/^\s*```\s*$/.test(lines[i]!)) body.push(lines[i]!);
      blocks.push({ kind: 'code', lang: fence[1] ?? '', text: body.join('\n') });
      continue;
    }
    if (!line.trim()) { flush(); continue; }
    const heading = HEADING.exec(line);
    if (heading) { flush(); blocks.push({ kind: 'h', level: heading[1]!.length <= 2 ? 3 : 4, text: heading[2]! }); continue; }
    if (line.includes('|') && RULE.test(lines[i + 1] ?? '') && cells(line).length > 1) {
      flush();
      const head = cells(line);
      const rows: string[][] = [];
      for (i += 2; i < lines.length && lines[i]!.includes('|') && lines[i]!.trim(); i++) rows.push(cells(lines[i]!));
      i--;
      blocks.push({ kind: 'table', head, rows });
      continue;
    }
    if (QUOTE.test(line)) {
      flush();
      const quoted: string[] = [];
      for (; i < lines.length && QUOTE.test(lines[i]!); i++) quoted.push(lines[i]!.replace(QUOTE, ''));
      i--;
      blocks.push({ kind: 'quote', lines: quoted });
      continue;
    }
    const kind = BULLET.test(line) ? 'ul' : ORDERED.test(line) ? 'ol' : null;
    if (kind) {
      flush();
      const marker = kind === 'ul' ? BULLET : ORDERED;
      const items: string[] = [];
      const start = kind === 'ol' ? Number(ORDERED.exec(line)![1]) : 1;
      for (; i < lines.length; i++) {
        const next = lines[i]!;
        if (marker.test(next)) items.push(next.replace(marker, ''));
        else if (next.trim() && /^\s{2,}/.test(next) && items.length) items[items.length - 1] += '\n' + next.trim();
        else break;
      }
      i--;
      blocks.push({ kind, items, start });
      continue;
    }
    paragraph.push(line);
  }
  flush();
  return blocks;
}

/** Hold back a marker the stream has opened but not yet closed, at the very end only. */
function settledTail(text: string) {
  const lines = text.split('\n');
  let tail = lines.at(-1) ?? '';
  if (FENCE.test(tail)) return text;
  tail = tail.replace(/\[([^\]\n]*)\]\([^)\s]*$/, '$1').replace(/\[([^\]\n]*)$/, '$1');
  if ((tail.match(/\*\*/g)?.length ?? 0) % 2) tail = tail.replace(/\*\*(?!.*\*\*)/, '');
  tail = tail.replace(/(^|[^*])\*$/, '$1').replace(/`{1,2}$/, '');
  if ((tail.match(/`/g)?.length ?? 0) % 2) tail = tail.replace(/`(?!.*`)/, '');
  lines[lines.length - 1] = tail;
  return lines.join('\n');
}

function CodeBlock({ lang, text, tail }: { lang: string; text: string; tail?: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = () => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1600);
    }).catch(() => {});
  };
  return <div className="ai-md-code">
    <div className="ai-md-code-head">
      <span>{lang}</span>
      <IconButton size="sm" icon={copied ? Check : Copy} label={copied ? '已复制' : '复制代码'} onClick={copy} />
    </div>
    <pre><code>{text}{tail}</code></pre>
  </div>;
}

export function AssistantMarkdown({ text, onNavigate, streaming }: { text: string; onNavigate?: NavigateLink; streaming?: boolean }) {
  const blocks = parse(streaming ? settledTail(text) : text);
  const caret = streaming ? <span className="ai-caret" aria-hidden="true" /> : null;
  if (!blocks.length) return caret;
  return <>{blocks.map((block, b) => {
    const tail = b === blocks.length - 1 ? caret : null;
    switch (block.kind) {
      case 'p': return <p key={b}>{withBreaks(block.lines, String(b), onNavigate)}{tail}</p>;
      case 'quote': return <blockquote key={b} className="ai-md-quote"><p>{withBreaks(block.lines, String(b), onNavigate)}{tail}</p></blockquote>;
      case 'h': {
        const Heading = block.level === 3 ? 'h3' : 'h4';
        return <Heading key={b} className="ai-md-heading">{inline(block.text, String(b), onNavigate)}{tail}</Heading>;
      }
      case 'code': return <CodeBlock key={b} lang={block.lang} text={block.text} tail={tail} />;
      case 'table': return <div key={b} className="ai-md-table" role="region" aria-label="表格" tabIndex={0}>
        <table>
          <thead><tr>{block.head.map((cell, i) => <th key={i} scope="col">{inline(cell, `${b}-h${i}`, onNavigate)}</th>)}</tr></thead>
          <tbody>{block.rows.map((row, r) => <tr key={r}>{block.head.map((_, i) => <td key={i}>{inline(row[i] ?? '', `${b}-${r}-${i}`, onNavigate)}</td>)}</tr>)}</tbody>
        </table>
        {tail}
      </div>;
      default: {
        const items = block.items.map((item, i) => <li key={i}>{withBreaks(item.split('\n'), `${b}-${i}`, onNavigate)}{i === block.items.length - 1 ? tail : null}</li>);
        return block.kind === 'ul' ? <ul key={b}>{items}</ul> : <ol key={b} start={block.start === 1 ? undefined : block.start}>{items}</ol>;
      }
    }
  })}</>;
}
