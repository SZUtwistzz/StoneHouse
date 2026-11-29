import type { AppContext } from '../../context.js';
import { mentionsPrivateCollection } from '../ai/collection-privacy.js';
import { privateSavedItem } from '../collections/saved-store.js';

export const credential =
  /(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:\b(?:sk[-_]|gh[pousr]_|github_pat_|xox[baprs]-|shi_|she_)[a-z\d_-]{8,})|\b(?:bearer\s+[\w.+/=-]{6,}|eyJ[\w-]+\.eyJ[\w-]+\.[\w-]+)|(?:password|passwd|secret|cookie|authorization|api[_ -]?key|access[_-]?token|refresh[_-]?token|密码|密钥|验证码)\s*["']?\s*[:=：]\s*["']?[^\s"',}]{3,}|otpauth:\/\/)/i;
const privateLocation =
  /(?:-?\d{1,3}\.\d{3,}\s*[,，、/ ]\s*-?\d{1,3}\.\d{3,}|(?:lat(?:itude)?|lon(?:gitude)?|lng|经度|纬度)\s*["']?\s*[:=：]\s*-?\d+\.\d+|(?:家庭|宿舍|家庭住址|家庭地址|home address|dorm address)\s*[:=：])/i;
const privatePath =
  /(?:\/Users\/[^/\s]+\/|\/home\/[^/\s]+\/|[a-z]:\\Users\\|\/(?:\.ssh|\.aws|\.gnupg)\/|(?:\/|^)\.env(?:[./\s]|$))/i;
// Communication routes and signed links can identify a private thread even without its body.
export const privateLink =
  /https?:\/\/(?:mail\.google\.com|outlook\.(?:live|office(?:365)?)\.com|app\.slack\.com|web\.telegram\.org|[^/\s]+\.slack\.com\/archives|(?:www\.)?discord\.com\/channels|(?:[^/\s]+\.)?(?:feishu\.cn|larksuite\.com)\/(?:client|chat|messenger)|(?:www\.)?(?:x|twitter)\.com\/messages)\b|https?:\/\/[^\s<>"\]]+[?&](?:access_token|refresh_token|session|api[_-]?key|signature|x-amz-(?:signature|credential))=/i;

// Check copied material locally. SQLite returns a boolean, never the compared private row.
// Domain tools independently use allowlisted projections and never read communications bodies.
export function protectedText(ctx: AppContext, ownerId: string, text: string): boolean {
  if (!text) return false;
  if (
    credential.test(text) ||
    privateLocation.test(text) ||
    privatePath.test(text) ||
    privateLink.test(text) ||
    mentionsPrivateCollection(ctx, ownerId, text)
  )
    return true;
  // Include complete short subjects and prefixes of long records (including excerpts pasted into
  // owner instructions). Only compare meaningful nonempty phrases against untrusted passages.
  const matches = (field: string) => `((length($text)>=2 AND trim(${field})=trim($text)) OR
    (length(trim(${field}))>=8 AND
    (instr($text,substr(trim(${field}),1,32)) OR (length($text)>=12 AND instr(${field},$text)))))`;
  const params = { owner: ownerId, text };
  return Boolean(
    ctx.db.get(
      `SELECT 1 FROM mail_messages m JOIN connections c ON c.id=m.connection_id
    WHERE m.owner_id=$owner AND c.is_demo=0 AND (${matches('m.subject')} OR ${matches('m.preview')} OR ${matches('m.body')}
      OR (length(m.from_email)>=5 AND instr(lower($text),lower(m.from_email))) OR instr($text,m.id)) LIMIT 1`,
      params,
    ) ||
      ctx.db.get(
        `SELECT 1 FROM messages m JOIN connections c ON c.id=m.connection_id
      WHERE m.owner_id=$owner AND c.is_demo=0 AND (${matches('m.text')} OR instr($text,m.id)) LIMIT 1`,
        params,
      ) ||
      ctx.db.get(
        `SELECT 1 FROM collection_items i WHERE i.owner_id=$owner AND
      (i.extraction_status='restricted' OR ${privateSavedItem}) AND
      (${matches('i.title')} OR instr($text,i.id) OR ${matches('i.canonical_url')} OR ${matches('i.personal_note')}
       OR ${matches('i.description')} OR ${matches('i.site_summary')}
       OR EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(i.content) THEN i.content ELSE '[]' END) b
         WHERE b.type='object' AND ${matches("b.value->>'text'")})) LIMIT 1`,
        params,
      ),
  );
}

export function canComparePrivateCommunications(ctx: AppContext, ownerId: string): boolean {
  return (
    ctx.db.chatStorageReady ||
    !ctx.db.get("SELECT 1 FROM connections WHERE owner_id=? AND category='chat' AND is_demo=0 LIMIT 1", [ownerId])
  );
}

// In addition to whole records, check meaningful excerpts pasted into a multiline task.
export function protectedInput(ctx: AppContext, ownerId: string, text: string): boolean {
  if (protectedText(ctx, ownerId, text)) return true;
  const lines = text
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter((line) => line.length >= 8 && line !== text);
  return lines.some((line) => protectedText(ctx, ownerId, line));
}
