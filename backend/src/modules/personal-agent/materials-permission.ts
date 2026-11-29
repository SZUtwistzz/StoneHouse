import type { AppContext } from '../../context.js';
import { acceptableContents, allowedLabel } from './materials-policy.js';
import { readMaterialText } from './materials-text.js';
import { canComparePrivateCommunications, protectedText } from './pi-guard.js';
export { canComparePrivateCommunications } from './pi-guard.js';

const pathOrCommunication =
  /(?:^|[\s"'=(])(?:~[\\/]|\.{1,2}[\\/]|[A-Za-z]:[\\/]|\\\\|\/[\w.\p{L}-])|(?:^|\n)(?:From|To|Cc|Bcc|Subject|发件人|收件人|邮件主题|聊天对象|聊天记录)\s*[:：]|[\w.+-]+@[\w.-]+\.[a-z]{2,}/imu;
export function protectedMaterialName(ctx: AppContext, owner: string, name: string) {
  if (!allowedLabel(name) || pathOrCommunication.test(name) || protectedText(ctx, owner, name)) return true;
  // A short verbatim message is still private when a device appends ".md".
  const stem = name.replace(/\.[a-z0-9]{1,10}$/i, '');
  return stem !== name && protectedText(ctx, owner, stem);
}

/** Store only positively reviewed literals. When the private channel cannot be
 * compared, no new name gains permission and a previously cleared name remains usable. */
export function reviewMaterialNames(ctx: AppContext, owner: string, names: Iterable<string>): void {
  if (!canComparePrivateCommunications(ctx, owner)) return;
  for (const name of new Set(names)) {
    if (protectedMaterialName(ctx, owner, name)) {
      ctx.db.run('DELETE FROM agent_material_model_names WHERE owner_id=? AND name=?', [owner, name]);
    } else {
      ctx.db.run('INSERT OR IGNORE INTO agent_material_model_names(owner_id,name) VALUES(?,?)', [owner, name]);
    }
  }
}

export function clearedMaterialNames(ctx: AppContext, owner: string, names: string[]): Set<string> {
  return new Set(
    ctx.db
      .all<{
        name: string;
      }>('SELECT name FROM agent_material_model_names WHERE owner_id=? AND name IN (SELECT value FROM json_each(?))', [owner, JSON.stringify(names)])
      .map((row) => row.name),
  );
}

export async function projectMaterialPreview(ctx: AppContext, owner: string, name: string, bytes: Buffer) {
  if (protectedMaterialName(ctx, owner, name)) return null;
  const document = /\.(?:pdf|docx|pptx)$/i.test(name);
  if (
    (!document && bytes.length > 64 * 1024) ||
    !/\.(?:pdf|docx|pptx|md|markdown|txt|csv|tsv|json|js|jsx|ts|tsx|py|java|c|h|cc|cpp|hpp|go|rs|sql|tex)$/i.test(name)
  )
    return null;
  if (!acceptableContents(name, bytes)) return null;
  const text = await readMaterialText(name, bytes);
  if (
    !text ||
    !acceptableContents('excerpt.txt', Buffer.from(text)) ||
    pathOrCommunication.test(text) ||
    protectedText(ctx, owner, text)
  )
    return null;
  let preview: string;
  let kind: 'table' | 'text' = 'text';
  if (/\.(?:csv|tsv)$/i.test(name)) {
    const header = text.split(/\r?\n/, 1)[0]!;
    if (!/^[\p{L}\p{N} \t,._%()（），-]{1,320}$/u.test(header)) return null;
    preview = header;
    kind = 'table';
  } else if (/\.json$/i.test(name)) {
    try {
      const value = JSON.parse(text) as unknown;
      const entry = Array.isArray(value) ? value[0] : value;
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
      preview = Object.keys(entry).slice(0, 24).join('、').slice(0, 320);
      kind = 'table';
    } catch {
      return null;
    }
  } else {
    preview = text.slice(0, 1200);
  }
  // Comparing preview lines also catches an excerpt copied from the middle of a real
  // message inside a longer document with unrelated paragraphs.
  const lines = preview
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length >= 8);
  if (lines.length > 48 || lines.some((line) => protectedText(ctx, owner, line))) return null;
  return { kind, preview };
}
