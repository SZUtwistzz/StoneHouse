import type { AppContext } from '../../context.js';
import { chatRows } from '../ai/chat-reader.js';
import { redactSecrets } from '../ai/redact-secrets.js';

export const credential =
  /(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:\b(?:sk[-_]|gh[pousr]_|github_pat_|xox[baprs]-|shi_|she_)[a-z\d_-]{8,})|\b(?:bearer\s+[\w.+/=-]{6,}|eyJ[\w-]+\.eyJ[\w-]+\.[\w-]+)|(?:password|passwd|secret|cookie|authorization|api[_ -]?key|access[_-]?token|refresh[_-]?token|密码|密钥|验证码)\s*["']?\s*[:=：]\s*["']?[^\s"',}]{3,}|otpauth:\/\/)/i;
// Communication routes and signed links can identify a private thread even without its body.
export const privateLink =
  /https?:\/\/(?:mail\.google\.com|outlook\.(?:live|office(?:365)?)\.com|app\.slack\.com|web\.telegram\.org|[^/\s]+\.slack\.com\/archives|(?:www\.)?discord\.com\/channels|(?:[^/\s]+\.)?(?:feishu\.cn|larksuite\.com)\/(?:client|chat|messenger)|(?:www\.)?(?:x|twitter)\.com\/messages)\b|https?:\/\/[^\s<>"\]]+[?&](?:access_token|refresh_token|session|api[_-]?key|signature|x-amz-(?:signature|credential))=/i;

// Kept for tools which accept only public identifiers. Private text is authorized
// at its source and redacted at the specific model or network boundary.
export function protectedText(_ctx: AppContext, _ownerId: string, text: string): boolean {
  return redactSecrets(text) !== text || privateLink.test(text);
}

export function canComparePrivateCommunications(ctx: AppContext, ownerId: string): boolean {
  return (
    ctx.db.chatStorageReady ||
    (!!ctx.readonlyChatPath && chatRows(ctx,'SELECT 1',[]) !== null) ||
    !ctx.db.get("SELECT 1 FROM connections WHERE owner_id=? AND category='chat' AND is_demo=0 LIMIT 1", [ownerId])
  );
}

export const protectedInput = protectedText;
