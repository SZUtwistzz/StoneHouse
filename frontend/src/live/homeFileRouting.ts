export type ImportRoute = 'bill' | 'timetable' | 'attachment';

/** Matches the server's per-file attachment cap. */
export const ATTACHMENT_MAX_BYTES = 8 * 1024 * 1024;

type PngReader = (file: File) => Promise<{ boxes: unknown[] }>;
const readPng: PngReader = async file => (await import('./szuPng')).readSzuPng(file);

/**
 * Decide where a file the owner hands to 小石 goes: bills to the ledger review, timetables to the campus import
 * page, everything else is attached to the next message. Nothing is read beyond what this check needs.
 */
export async function routeImportFile(file: File, read: PngReader = readPng): Promise<ImportRoute> {
  const name = file.name.toLowerCase();
  if (/\.(csv|xlsx|xls|zip)$/.test(name)) return 'bill';
  if (name.endsWith('.ics') || file.type === 'text/calendar') return 'timetable';
  if (name.endsWith('.png') || file.type === 'image/png') {
    try { return (await read(file)).boxes.length ? 'timetable' : 'attachment'; } catch { return 'attachment'; }
  }
  return 'attachment';
}
