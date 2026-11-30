import type { MouseEvent, ReactNode } from 'react';
import { Link } from 'react-router-dom';

/**
 * Light Markdown for assistant replies: paragraphs, line breaks, - / * / 1. lists, **bold**,
 * `inline code` and [links](href). Everything else stays plain text. Output is React nodes only —
 * no HTML strings are ever injected. Internal links (/…) use the router; http(s) links open a new tab;
 * any other scheme is rendered as text.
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

export function AssistantMarkdown({ text, onNavigate }: { text: string; onNavigate?: NavigateLink }) {
  const blocks = text.replace(/\r\n/g, '\n').split(/\n{2,}/);
  const nodes: ReactNode[] = [];
  blocks.forEach((block, b) => {
    const lines = block.split('\n').filter(line => line.trim() !== '');
    if (!lines.length) return;
    const bullet = lines.every(line => /^\s*[-*•]\s+/.test(line));
    const ordered = lines.every(line => /^\s*\d+[.)、]\s*/.test(line));
    if (bullet || ordered) {
      const items = lines.map((line, i) => <li key={i}>{inline(line.replace(bullet ? /^\s*[-*•]\s+/ : /^\s*\d+[.)、]\s*/, ''), `${b}-${i}`, onNavigate)}</li>);
      nodes.push(bullet ? <ul key={b}>{items}</ul> : <ol key={b}>{items}</ol>);
    } else {
      nodes.push(<p key={b}>{withBreaks(lines, String(b), onNavigate)}</p>);
    }
  });
  return <>{nodes}</>;
}
