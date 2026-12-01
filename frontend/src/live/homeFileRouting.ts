import { BILL_ACCEPT } from './BillImport';

export type ImportRoute = 'bill' | 'timetable' | 'unsupported';

/** Everything the HouseBot composer can take: bills, and timetables to carry to the campus import page. */
export const HOME_IMPORT_ACCEPT = BILL_ACCEPT + ',.xls,.ics,text/calendar,.png,image/png';

type PngReader = (file: File) => Promise<{ boxes: unknown[] }>;
const readPng: PngReader = async file => (await import('./szuPng')).readSzuPng(file);

/** Decide where a file the owner hands to 小石 goes. Nothing is read beyond what this check needs. */
export async function routeImportFile(file: File, read: PngReader = readPng): Promise<ImportRoute> {
  const name = file.name.toLowerCase();
  if (/\.(csv|xlsx|xls|zip)$/.test(name)) return 'bill';
  if (name.endsWith('.ics') || file.type === 'text/calendar') return 'timetable';
  if (name.endsWith('.png') || file.type === 'image/png') {
    try { return (await read(file)).boxes.length ? 'timetable' : 'unsupported'; } catch { return 'unsupported'; }
  }
  return 'unsupported';
}
