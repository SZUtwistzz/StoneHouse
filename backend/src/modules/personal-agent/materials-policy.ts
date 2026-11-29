// The standalone device watcher imports the same rules as the server. Keep this module
// independent of Fastify, SQLite and npm dependencies.
import { extname } from 'node:path';

const protectedNames =
  /credential|password|passwd|secret|token|api[-_ ]?key|cookie|session|keychain|private[-_ ]?key|oauth|totp|luks|id_rsa|id_ed25519|wallet|keyring|bitwarden|1password|keepass|lastpass|私聊|聊天记录|邮件备份|验证码|密钥|密码|令牌/i;
const communicationStores =
  /(?:^|[._ -])(?:mail|email|inbox|chat|wechat|weixin|feishu|qq|napcat|auth|messaging)(?:[._ -]|$)|聊天|邮箱|邮件|聊天盘|微信记录/i;
const sensitiveDirectories =
  /^(?:appdata|library|applications|programdata|program files(?: \(x86\))?|windows|users|system volume information|\$recycle\.bin|system32|maildir|thunderbird|firefox|chromium|chrome|vault|gnupg|locations|footprints|位置轨迹|定位记录|node_modules|vendor|dist|build|coverage|target|__pycache__|数据备份|backup|backups|private|logs?|browsers?|profiles?)$/i;
const unsafeName = /[/\\:<>"|?*\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/u;
const ordinary =
  /\.(?:txt|md|markdown|csv|tsv|json|yaml|yml|xml|html|css|js|jsx|ts|tsx|py|java|c|h|cc|cpp|hpp|go|rs|sql|tex|ipynb|pdf|docx|xlsx|pptx|png|jpg|jpeg|webp)$/i;
export const fileByteLimit = 8 * 1024 * 1024;
export const catalogLimit = 4096;

export function allowedLabel(raw: string): boolean {
  const value = raw.normalize('NFKC');
  return (
    value.length > 0 &&
    value.length <= 100 &&
    !value.startsWith('.') &&
    !unsafeName.test(value) &&
    !protectedNames.test(value) &&
    !communicationStores.test(value)
  );
}
export function allowedMaterialName(name: string): boolean {
  return allowedLabel(name) && ordinary.test(name);
}
export function allowedDirectory(name: string): boolean {
  return allowedLabel(name) && !sensitiveDirectories.test(name.normalize('NFKC'));
}

const credentialText =
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----|(?:^|[\s"'=])(?:sk-(?:proj-)?[\w-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[\w]{20,}|(?:shi|she)_[\w-]{24,}|AIza[\w-]{32,}|AKIA[A-Z0-9]{16})|\b(?:authorization:\s*bearer|refresh_token["']?\s*[:=]|client_secret["']?\s*[:=]|(?:password|passwd|api[_-]?key|access[_-]?token|credentials[_-]?key)["']?\s*[:=]\s*["'][^"'\s]{6,}|set-cookie:|otpauth:\/\/)|^From .+@.+$|^(?:Delivered-To|Message-ID|Return-Path|MIME-Version):/im;
const privateExport =
  /"(?:conversation_id|chat_id|message_id|openid|sender_wxid)"\s*:|<key>Login Data<\/key>|SQLite format 3\x00/i;
export function acceptableContents(name: string, bytes: Buffer): boolean {
  if (!allowedMaterialName(name) || bytes.length > fileByteLimit) return false;
  const ext = extname(name).toLowerCase();
  if (ext === '.pdf') return bytes.subarray(0, 5).toString('ascii') === '%PDF-';
  if (ext === '.png') return bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
  if (ext === '.jpg' || ext === '.jpeg') return bytes.subarray(0, 3).toString('hex') === 'ffd8ff';
  if (ext === '.webp')
    return bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP';
  const office: Record<string, string> = {
    '.docx': 'word/document.xml',
    '.xlsx': 'xl/workbook.xml',
    '.pptx': 'ppt/presentation.xml',
  };
  if (office[ext])
    return (
      bytes.subarray(0, 4).toString('hex') === '504b0304' &&
      bytes.includes('[Content_Types].xml') &&
      bytes.includes(office[ext]!)
    );
  if (bytes.includes(0)) return false;
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return false;
  }
  return !credentialText.test(text) && !privateExport.test(text);
}

export function materialText(name: string, bytes: Buffer): string | null {
  return /\.(?:pdf|docx|xlsx|pptx|png|jpg|jpeg|webp)$/i.test(name) ? null : bytes.toString('utf8');
}
