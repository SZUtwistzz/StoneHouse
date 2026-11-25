import libmime from 'libmime';
import { parseHTML } from 'linkedom';
import { MailProviderError, type MailContent } from './types.js';

export const MAX_TEXT_BYTES = 1024 * 1024;
export class MailContentTooLargeError extends MailProviderError {
  constructor() {
    super('temporary', '这封邮件超过本地正文读取上限，请在原邮箱查看。');
  }
}

export function temporary(): MailProviderError {
  return new MailProviderError('temporary', '邮箱服务暂时无法完成读取');
}

export function checkActive(signal?: AbortSignal) {
  if (signal?.aborted) throw new MailProviderError('temporary', '邮箱读取已取消');
}

export function gone(): MailProviderError {
  return new MailProviderError('gone', '邮件已离开收件箱或原标识已失效');
}

export function authError(): MailProviderError {
  return new MailProviderError('auth', '请检查邮箱授权或重新连接');
}

export function displayHeader(value = ''): string {
  return libmime
    .decodeWords(value.slice(0, 8192))
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim();
}

export function sender(raw: string) {
  const angle = /^\s*(.*?)\s*<([^<>\s]+@[^<>\s]+)>/.exec(raw.slice(0, 8192));
  const fromEmail = angle?.[2] ?? (/^[^<>\s,]+@[^<>\s,]+$/.test(raw) ? raw : '');
  const name = (angle?.[1] ?? raw).replace(/^"(.*)"$/, '$1').replace(/\\(["\\])/g, '$1');
  return { fromEmail, fromName: displayHeader(name) || fromEmail };
}

export interface DisplayPart {
  type: string;
  attachment?: string;
  children?: DisplayPart[];
  text?: () => Promise<string>;
}

function htmlText(source: string): string {
  // LinkeDOM is a server-side parser without a browser resource loader.
  const { document } = parseHTML('<html><body>' + source + '</body></html>');
  for (const node of document.querySelectorAll('script,style,template,head,iframe,object,embed,svg,canvas,form,[hidden]'))
    node.remove();
  return (document.body?.innerText ?? '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export async function readableContent(root: DisplayPart): Promise<MailContent> {
  const attachments: MailContent['attachments'] = [];
  function select(part: DisplayPart): DisplayPart[] {
    if (part.attachment !== undefined) {
      if (part.attachment) attachments.push({ name: displayHeader(part.attachment), size: '' });
      return [];
    }
    if (part.type.startsWith('multipart/')) {
      const children = (part.children ?? []).map(select);
      if (part.type === 'multipart/alternative') {
        return (
          children.find((group) => group.some((p) => p.type === 'text/plain')) ??
          children.find((group) => group.length) ??
          []
        );
      }
      if (part.type === 'multipart/related') return children[0] ?? [];
      return children.flat();
    }
    return part.text && ['text/plain', 'text/html'].includes(part.type) ? [part] : [];
  }
  const parts = select(root);
  const text: string[] = [];
  let bytes = 0;
  for (const part of parts) {
    const value = await part.text!();
    bytes += Buffer.byteLength(value);
    if (bytes > MAX_TEXT_BYTES) throw new MailContentTooLargeError();
    text.push(part.type === 'text/html' ? htmlText(value) : value.trim());
  }
  return { body: text.filter(Boolean).join('\n\n'), attachments };
}
