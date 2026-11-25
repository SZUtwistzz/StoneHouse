/**
 * Parsers for bill exports from 支付宝 and 微信支付 (CSV & XLSX). Both put a few lines of account
 * metadata above the real header row; we locate the header by its column names.
 * Amounts become integer cents; times are Beijing time.
 */
import { inflateRawSync } from 'node:zlib';

export interface ParsedBillRow {
  externalRef: string;
  occurredAt: number;
  type: 'expense' | 'income';
  amountCents: number;
  title: string;
  counterparty: string;
  category: string;
  account: string;
  note: string;
}

export interface ReconciliationSummary {
  totalCount: number | null;
  expenseCount: number | null;
  expenseCents: number | null;
  incomeCount: number | null;
  incomeCents: number | null;
  neutralCount: number | null;
  neutralCents: number | null;
}

export interface BillReconciliation {
  hasOfficialSummary: boolean;
  matched: boolean;
  mode: 'settled' | 'all_rows' | 'unavailable' | 'mismatch';
  official: ReconciliationSummary;
  parsed: {
    totalCount: number;
    importedCount: number;
    skippedCount: number;
    expenseCount: number;
    expenseCents: number;
    incomeCount: number;
    incomeCents: number;
    allExpenseCount: number;
    allExpenseCents: number;
    allIncomeCount: number;
    allIncomeCents: number;
    neutralCount: number;
    neutralCents: number;
  };
  diff: {
    totalCount: number;
    expenseCents: number;
    incomeCents: number;
    neutralCents: number;
  };
  summaryLabel: string;
  discrepancies: string[];
}

export interface BillParseResult {
  source: 'alipay' | 'wechatpay';
  rows: ParsedBillRow[];
  skipped: Array<{ reason: string; count: number }>;
  reconciliation: BillReconciliation;
}

export class BillParseError extends Error {}

export const BILL_MISMATCH_LABEL = '与官方账单头存在差异，请核对明细并重新导出账单';

const MAX_ZIP_ENTRIES = 500;
const MAX_XLSX_ENTRY_BYTES = 32 * 1024 * 1024;
const MAX_XLSX_TOTAL_BYTES = 50 * 1024 * 1024;

function isZipMagic(buf: Buffer): boolean {
  return buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05 || buf[2] === 0x07);
}

function isOle2Magic(buf: Buffer): boolean {
  return (
    buf.length >= 8 &&
    buf[0] === 0xd0 &&
    buf[1] === 0xcf &&
    buf[2] === 0x11 &&
    buf[3] === 0xe0 &&
    buf[4] === 0xa1 &&
    buf[5] === 0xb1 &&
    buf[6] === 0x1a &&
    buf[7] === 0xe1
  );
}

export function decodeBill(buf: Buffer): string {
  if (buf.length === 0) throw new BillParseError('账单文件为空');
  if (isOle2Magic(buf)) {
    throw new BillParseError('检测到加密的 Excel 文件或旧版 .xls 文件，请先另存为未加密的 .xlsx 或 .csv 后再导入');
  }
  if (isZipMagic(buf)) {
    throw new BillParseError('检测到压缩包（ZIP），请先使用支付宝或微信支付提供的解压密码解压出其中的 CSV 或 XLSX 文件后再导入');
  }
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(3));
    } catch {
      return new TextDecoder('gb18030').decode(buf.subarray(3));
    }
  }
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf.subarray(2));
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf.subarray(2));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder('gb18030').decode(buf); // Alipay exports are GBK/GB18030
  }
}

interface ZipEntry {
  name: string;
  flags: number;
  method: number;
  compSize: number;
  uncompSize: number;
  localHeaderOffset: number;
}

function readZipEntries(buf: Buffer): Map<string, ZipEntry> | null {
  if (buf.length < 22) return null;
  const minPos = Math.max(0, buf.length - 65557);
  let eocdPos = -1;
  for (let pos = buf.length - 22; pos >= minPos; pos--) {
    if (buf.readUInt32LE(pos) === 0x06054b50) {
      const commentLen = buf.readUInt16LE(pos + 20);
      if (pos + 22 + commentLen === buf.length) {
        eocdPos = pos;
        break;
      }
    }
  }
  if (eocdPos < 0) return null;
  const entryCount = buf.readUInt16LE(eocdPos + 10);
  const cdSize = buf.readUInt32LE(eocdPos + 12);
  const cdOffset = buf.readUInt32LE(eocdPos + 16);
  if (entryCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) return null;
  if (entryCount > MAX_ZIP_ENTRIES || cdOffset + cdSize > eocdPos) return null;

  const entries = new Map<string, ZipEntry>();
  let off = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) return null;
    const flags = buf.readUInt16LE(off + 8);
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const uncompSize = buf.readUInt32LE(off + 24);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localHeaderOffset = buf.readUInt32LE(off + 42);
    if (off + 46 + nameLen + extraLen + commentLen > buf.length) return null;
    const name = buf
      .subarray(off + 46, off + 46 + nameLen)
      .toString('utf8')
      .replace(/\\/g, '/')
      .replace(/^\/+/, '');
    entries.set(name.toLowerCase(), { name, flags, method, compSize, uncompSize, localHeaderOffset });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function extractZipEntry(buf: Buffer, entry: ZipEntry, budget: { remaining: number }): Buffer {
  if ((entry.flags & 0x1) !== 0) throw new BillParseError('XLSX 文件已加密，请先取消密码保护后再导入');
  if (entry.uncompSize > MAX_XLSX_ENTRY_BYTES || entry.uncompSize > budget.remaining) {
    throw new BillParseError('账单工作表过大，请缩小导出时间范围后重试');
  }
  const lh = entry.localHeaderOffset;
  if (lh + 30 > buf.length || buf.readUInt32LE(lh) !== 0x04034b50) {
    throw new BillParseError('XLSX 文件结构损坏，请重新导出后再试');
  }
  const localNameLen = buf.readUInt16LE(lh + 26);
  const localExtraLen = buf.readUInt16LE(lh + 28);
  const dataStart = lh + 30 + localNameLen + localExtraLen;
  const dataEnd = dataStart + entry.compSize;
  if (dataEnd > buf.length) throw new BillParseError('XLSX 文件不完整，请重新导出后再试');
  const compressed = buf.subarray(dataStart, dataEnd);
  let out: Buffer;
  if (entry.method === 0) {
    out = compressed;
  } else if (entry.method === 8) {
    try {
      out = inflateRawSync(compressed, { maxOutputLength: Math.min(MAX_XLSX_ENTRY_BYTES, budget.remaining) });
    } catch {
      throw new BillParseError('XLSX 文件损坏或解压后过大，请重新导出后再试');
    }
  } else {
    throw new BillParseError('不支持的 XLSX 压缩方式，请使用微信支付原始导出文件');
  }
  budget.remaining -= out.length;
  if (budget.remaining < 0) throw new BillParseError('账单文件解压后过大，请缩小导出时间范围后重试');
  return out;
}

function hasXlsxStructure(entries: Map<string, ZipEntry>): boolean {
  if (entries.has('xl/workbook.xml')) return true;
  for (const key of entries.keys()) {
    if (key.startsWith('xl/worksheets/') && key.endsWith('.xml')) return true;
  }
  return false;
}

function decodeXml(s: string): string {
  return s
    .replace(/_x00([01][0-9A-Fa-f])_/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|(amp|lt|gt|quot|apos));/g, (m, hex?: string, dec?: string, named?: string) => {
      if (hex) return String.fromCodePoint(parseInt(hex, 16));
      if (dec) return String.fromCodePoint(Number(dec));
      if (named === 'amp') return '&';
      if (named === 'lt') return '<';
      if (named === 'gt') return '>';
      if (named === 'quot') return '"';
      if (named === 'apos') return "'";
      return m;
    });
}

function xmlAttr(attrs: string, name: string): string {
  const re = new RegExp(`(?:^|\\s)(?:[A-Za-z0-9_]+:)?${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
  const m = re.exec(attrs);
  return m ? decodeXml(m[1] ?? m[2] ?? '') : '';
}

function extractXmlTextRuns(fragment: string): string {
  const noRuby = fragment.replace(/<(?:[A-Za-z0-9_]+:)?rPh\b[^>]*>[\s\S]*?<\/(?:[A-Za-z0-9_]+:)?rPh>/g, '');
  let out = '';
  const re = /<(?:[A-Za-z0-9_]+:)?t\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?t>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(noRuby)) !== null) {
    out += decodeXml(m[1] ?? '');
  }
  return out;
}

function parseSharedStrings(xml: string): string[] {
  const strings: string[] = [];
  const re = /<(?:[A-Za-z0-9_]+:)?si\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?si>|<(?:[A-Za-z0-9_]+:)?si\b[^>]*\/>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    strings.push(m[1] ? extractXmlTextRuns(m[1]) : '');
  }
  return strings;
}

function isDateFormatCode(code: string): boolean {
  const stripped = code
    .replace(/"[^"]*"/g, '')
    .replace(/\\./g, '')
    .replace(/\[[^\]]*\]/g, '');
  return /[yYdD]/.test(stripped) && /[mMhHsS]/.test(stripped);
}

function parseDateStyleIndices(stylesXml: string): Set<number> {
  const customDateFmtIds = new Set<number>();
  const numFmtRe = /<(?:[A-Za-z0-9_]+:)?numFmt\b([^>]*)\/?>/g;
  let m: RegExpExecArray | null;
  while ((m = numFmtRe.exec(stylesXml)) !== null) {
    const id = Number(xmlAttr(m[1] ?? '', 'numFmtId'));
    const code = xmlAttr(m[1] ?? '', 'formatCode');
    if (Number.isInteger(id) && isDateFormatCode(code)) customDateFmtIds.add(id);
  }
  const dateStyleIdx = new Set<number>();
  const cellXfsMatch = /<(?:[A-Za-z0-9_]+:)?cellXfs\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?cellXfs>/.exec(stylesXml);
  if (!cellXfsMatch) return dateStyleIdx;
  const xfRe = /<(?:[A-Za-z0-9_]+:)?xf\b([^>]*)(?:\/>|>[\s\S]*?<\/(?:[A-Za-z0-9_]+:)?xf>)/g;
  let idx = 0;
  while ((m = xfRe.exec(cellXfsMatch[1] ?? '')) !== null) {
    const fmtId = Number(xmlAttr(m[1] ?? '', 'numFmtId'));
    const isBuiltinDate = (fmtId >= 14 && fmtId <= 22) || (fmtId >= 45 && fmtId <= 47);
    if (isBuiltinDate || customDateFmtIds.has(fmtId)) dateStyleIdx.add(idx);
    idx++;
  }
  return dateStyleIdx;
}

function excelSerialToTimeStr(serial: number, date1904: boolean): string | null {
  if (!Number.isFinite(serial)) return null;
  const minSerial = date1904 ? 35064 : 36526; // 2000-01-01
  const maxSerial = date1904 ? 71953 : 73415; // 2100-12-31
  if (serial < minSerial || serial > maxSerial) return null;
  const baseMs = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const d = new Date(baseMs + Math.round(serial * 86400) * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

function colRefToIndex(ref: string): number {
  const m = /^([A-Za-z]+)\d+$/.exec(ref);
  if (!m) return -1;
  let idx = 0;
  for (const ch of m[1]!.toUpperCase()) {
    idx = idx * 26 + (ch.charCodeAt(0) - 64);
  }
  return idx - 1;
}

function resolveWorkbookTarget(target: string): string {
  const clean = target.replace(/\\/g, '/');
  if (clean.startsWith('/')) return clean.replace(/^\/+/, '').toLowerCase();
  const parts = ['xl', ...clean.split('/')];
  const resolved: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') resolved.pop();
    else resolved.push(part);
  }
  return resolved.join('/').toLowerCase();
}

function parseWorksheetXml(
  xml: string,
  sharedStrings: string[],
  dateStyleIndices: Set<number>,
  date1904: boolean,
): string[][] {
  const rows: string[][] = [];
  const rowRe = /<(?:[A-Za-z0-9_]+:)?row\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?row>/g;
  const cellRe =
    /<(?:[A-Za-z0-9_]+:)?c\b([^>]*)\/>|<(?:[A-Za-z0-9_]+:)?c\b([^>]*)>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?c>/g;
  let rm: RegExpExecArray | null;
  while ((rm = rowRe.exec(xml)) !== null) {
    const rowBody = rm[1] ?? '';
    const cells: string[] = [];
    let nextCol = 0;
    cellRe.lastIndex = 0;
    let cm: RegExpExecArray | null;
    while ((cm = cellRe.exec(rowBody)) !== null) {
      const isSelfClosing = cm[1] !== undefined;
      const attrs = cm[1] ?? cm[2] ?? '';
      const body = cm[3] ?? '';
      const ref = xmlAttr(attrs, 'r');
      const colIdx = ref ? colRefToIndex(ref) : nextCol;
      const targetCol = colIdx >= 0 ? colIdx : nextCol;
      nextCol = targetCol + 1;
      if (isSelfClosing) continue;

      const t = xmlAttr(attrs, 't');
      let val = '';
      if (t === 's') {
        const vm = /<(?:[A-Za-z0-9_]+:)?v\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?v>/.exec(body);
        const idx = vm ? Number(vm[1]?.trim()) : -1;
        val = idx >= 0 && idx < sharedStrings.length ? (sharedStrings[idx] ?? '') : '';
      } else if (t === 'inlineStr') {
        const ism = /<(?:[A-Za-z0-9_]+:)?is\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?is>/.exec(body);
        val = ism ? extractXmlTextRuns(ism[1] ?? '') : '';
      } else if (t === 'str') {
        const vm = /<(?:[A-Za-z0-9_]+:)?v\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?v>/.exec(body);
        val = vm ? decodeXml(vm[1] ?? '') : '';
      } else if (t === 'b') {
        const vm = /<(?:[A-Za-z0-9_]+:)?v\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?v>/.exec(body);
        val = vm?.[1]?.trim() === '1' ? 'TRUE' : 'FALSE';
      } else if (t === 'e') {
        val = '';
      } else {
        const vm = /<(?:[A-Za-z0-9_]+:)?v\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?v>/.exec(body);
        const raw = vm ? (vm[1] ?? '').trim() : '';
        const styleAttr = xmlAttr(attrs, 's');
        const styleIdx = styleAttr ? Number(styleAttr) : -1;
        if (raw && styleIdx >= 0 && dateStyleIndices.has(styleIdx)) {
          val = excelSerialToTimeStr(Number(raw), date1904) ?? raw;
        } else if (raw && /^\d+\.\d{5,}$/.test(raw)) {
          const n = Number(raw);
          val = Number.isFinite(n) && Math.abs(n * 100 - Math.round(n * 100)) < 1e-6 ? (Math.round(n * 100) / 100).toFixed(2) : raw;
        } else {
          val = raw;
        }
      }
      while (cells.length < targetCol) cells.push('');
      cells[targetCol] = val.replace(/[\t\u200B]/g, '').trim();
    }
    if (cells.length) rows.push(cells);
  }
  return rows;
}

function extractXlsxSheets(buf: Buffer, entries: Map<string, ZipEntry>): { sheets: string[][][]; date1904: boolean } {
  const budget = { remaining: MAX_XLSX_TOTAL_BYTES };
  const readText = (key: string): string | null => {
    const entry = entries.get(key.toLowerCase());
    if (!entry) return null;
    return extractZipEntry(buf, entry, budget).toString('utf8');
  };

  const sharedStringsXml = readText('xl/sharedStrings.xml');
  const sharedStrings = sharedStringsXml ? parseSharedStrings(sharedStringsXml) : [];
  const stylesXml = readText('xl/styles.xml');
  const dateStyleIndices = stylesXml ? parseDateStyleIndices(stylesXml) : new Set<number>();
  const workbookXml = readText('xl/workbook.xml');
  const date1904 = workbookXml ? /<(?:[A-Za-z0-9_]+:)?workbookPr\b[^>]*date1904\s*=\s*(?:"1"|'1'|"true"|'true')/i.test(workbookXml) : false;

  const sheetPaths: string[] = [];
  if (workbookXml) {
    const relsXml = readText('xl/_rels/workbook.xml.rels');
    const relMap = new Map<string, string>();
    if (relsXml) {
      const relRe = /<(?:[A-Za-z0-9_]+:)?Relationship\b([^>]*)\/?>/g;
      let rm: RegExpExecArray | null;
      while ((rm = relRe.exec(relsXml)) !== null) {
        const id = xmlAttr(rm[1] ?? '', 'Id');
        const target = xmlAttr(rm[1] ?? '', 'Target');
        if (id && target) relMap.set(id, resolveWorkbookTarget(target));
      }
    }
    const sheetRe = /<(?:[A-Za-z0-9_]+:)?sheet\b([^>]*)\/?>/g;
    let sm: RegExpExecArray | null;
    while ((sm = sheetRe.exec(workbookXml)) !== null) {
      const rid = xmlAttr(sm[1] ?? '', 'id');
      const target = rid ? relMap.get(rid) : undefined;
      if (target && entries.has(target)) sheetPaths.push(target);
    }
  }
  if (!sheetPaths.length) {
    for (const key of [...entries.keys()].sort()) {
      if (key.startsWith('xl/worksheets/') && key.endsWith('.xml')) sheetPaths.push(key);
    }
  }

  const sheets: string[][][] = [];
  for (const path of sheetPaths) {
    const sheetXml = readText(path);
    if (!sheetXml) continue;
    sheets.push(parseWorksheetXml(sheetXml, sharedStrings, dateStyleIndices, date1904));
  }
  return { sheets, date1904 };
}

/** RFC 4180-ish CSV line splitter (quotes, escaped quotes, CRLF). */
export function parseCsv(text: string): string[][] {
  const clean = text.startsWith('\uFEFF') ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let q = false;
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i]!;
    if (q) {
      if (c === '"' && clean[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') q = false;
      else field += c;
    } else if (c === '"' && field.trim() === '') {
      field = '';
      q = true;
    } else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && clean[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.map((r) => r.map((f) => f.replace(/[\t\u200B]/g, '').trim()));
}

function toCents(raw: string): number {
  const v = raw.replace(/[¥￥,元\s]/g, '').replace(/^\+/, '');
  if (!/^\d+(\.\d{1,2})?$/.test(v)) throw new BillParseError(`金额格式不对：${raw}`);
  const [y, f = ''] = v.split('.');
  const cents = Number(y) * 100 + Number(f.padEnd(2, '0'));
  if (!Number.isSafeInteger(cents)) throw new BillParseError(`金额超出范围：${raw}`);
  return cents;
}

function toTime(raw: string, xlsxDate1904?: boolean): number {
  let text = raw;
  if (xlsxDate1904 !== undefined && /^\d+(?:\.\d+)?$/.test(raw)) {
    const converted = excelSerialToTimeStr(Number(raw), xlsxDate1904);
    if (converted) text = converted;
  }
  const m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(text);
  if (!m) throw new BillParseError(`时间格式不对：${raw}`);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6] ?? '0');
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    throw new BillParseError(`时间格式不对：${raw}`);
  }
  const p = (n: number) => String(n).padStart(2, '0');
  const ts = Date.parse(`${m[1]}-${p(month)}-${p(day)}T${p(hour)}:${p(minute)}:${p(second)}+08:00`);
  if (!Number.isFinite(ts)) throw new BillParseError(`时间格式不对：${raw}`);
  return ts;
}

const KEYWORDS: Array<[RegExp, string]> = [
  [/食堂|餐|外卖|美团|饿了么|咖啡|奶茶|面包|小吃|饭|肯德基|麦当劳|瑞幸|星巴克|喜茶/, '餐饮'],
  [/地铁|公交|滴滴|出行|铁路|12306|打车|单车|航空|机票|加油|交通卡/, '交通'],
  [/会员|订阅|iCloud|云存储|网盘|音乐|视频VIP|Apple|App Store|Spotify|Netflix/i, '订阅'],
  [/超市|便利店|日用|生活用品|物业|水费|电费|燃气|话费|充值缴费/, '日用'],
  [/淘宝|京东|拼多多|天猫|商城|服饰|数码|旗舰店/, '购物'],
  [/书|课程|学费|教材|打印|考试/, '学习'],
];

const ALIPAY_CATEGORY: Record<string, string> = {
  餐饮美食: '餐饮',
  交通出行: '交通',
  爱车养车: '交通',
  日用百货: '日用',
  充值缴费: '日用',
  生活服务: '日用',
  住房物业: '日用',
  服饰装扮: '购物',
  数码电器: '购物',
  家居家装: '购物',
  母婴亲子: '购物',
  美容美发: '日用',
  文化休闲: '娱乐',
  运动户外: '娱乐',
  酒店旅游: '娱乐',
  教育培训: '学习',
  医疗健康: '医疗',
};

export function guessCategory(text: string, type: 'expense' | 'income'): string {
  if (type === 'income') {
    if (/退款/.test(text)) return '退款';
    if (/红包/.test(text)) return '红包';
    if (/工资|薪资|薪酬/.test(text)) return '工资';
    if (/奖学金|助学金/.test(text)) return '奖学金';
    if (/生活费/.test(text)) return '生活费';
    return '其他收入';
  }
  return KEYWORDS.find(([re]) => re.test(text))?.[1] ?? '其他';
}

function cleanRef(raw: string): string {
  return raw.replace(/^'/, '').replace(/\s+/g, '');
}

function isScientificNotationRef(ref: string): boolean {
  return /^\d+(?:\.\d+[eE][+-]?\d+|[eE][+-]\d+)$/.test(ref);
}

function findBillHeaderIndex(rows: string[][]): number {
  return rows.findIndex((r) => (r.includes('交易时间') || r.includes('交易创建时间')) && r.includes('收/支'));
}

function tryToCents(raw: string): number | null {
  try {
    return toCents(raw);
  } catch {
    return null;
  }
}

function formatCentsYuan(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}¥${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

function parseOfficialSummary(metaRows: string[][]): ReconciliationSummary {
  const summary: ReconciliationSummary = {
    totalCount: null,
    expenseCount: null,
    expenseCents: null,
    incomeCount: null,
    incomeCents: null,
    neutralCount: null,
    neutralCents: null,
  };
  for (const row of metaRows) {
    // An unquoted thousands separator in a CSV summary splits one amount across cells.
    // Keep commas between digits while treating the other column boundaries as spaces.
    const line = row.filter((c) => c.trim() !== '').join(',').replace(/(?<!\d),|,(?!\d)/g, ' ').trim();
    if (!line) continue;
    if (summary.totalCount === null) {
      const mTotal = /共\s*(\d+)\s*笔(?:记录)?/.exec(line);
      if (mTotal) summary.totalCount = Number(mTotal[1]);
    }
    if (summary.incomeCents === null) {
      const mInc = /(?:已)?收入\s*[:：]\s*(\d+)\s*笔\s*[¥￥]?\s*([\d,]+(?:\.\d{1,2})?)\s*元?/.exec(line);
      if (mInc) {
        const cents = tryToCents(mInc[2]!);
        if (cents !== null) {
          summary.incomeCount = Number(mInc[1]);
          summary.incomeCents = cents;
        }
      }
    }
    if (summary.expenseCents === null) {
      const mExp = /(?:已)?支出\s*[:：]\s*(\d+)\s*笔\s*[¥￥]?\s*([\d,]+(?:\.\d{1,2})?)\s*元?/.exec(line);
      if (mExp) {
        const cents = tryToCents(mExp[2]!);
        if (cents !== null) {
          summary.expenseCount = Number(mExp[1]);
          summary.expenseCents = cents;
        }
      }
    }
    if (summary.neutralCents === null) {
      const mNeu = /(?:中性交易|不计收支)\s*[:：]\s*(\d+)\s*笔\s*[¥￥]?\s*([\d,]+(?:\.\d{1,2})?)\s*元?/.exec(line);
      if (mNeu) {
        const cents = tryToCents(mNeu[2]!);
        if (cents !== null) {
          summary.neutralCount = Number(mNeu[1]);
          summary.neutralCents = cents;
        }
      }
    }
  }
  return summary;
}

function buildReconciliation(
  source: 'alipay' | 'wechatpay',
  official: ReconciliationSummary,
  parsed: BillReconciliation['parsed'],
): BillReconciliation {
  const hasOfficialSummary =
    official.totalCount !== null ||
    official.expenseCents !== null ||
    official.incomeCents !== null ||
    official.neutralCents !== null;

  if (!hasOfficialSummary) {
    return {
      hasOfficialSummary: false,
      matched: false,
      mode: 'unavailable',
      official,
      parsed,
      diff: { totalCount: 0, expenseCents: 0, incomeCents: 0, neutralCents: 0 },
      summaryLabel: '文件头未包含官方收支汇总，请核对预览明细后确认',
      discrepancies: [],
    };
  }

  const evaluate = (mode: 'settled' | 'all_rows') => {
    const expCount = mode === 'settled' ? parsed.expenseCount : parsed.allExpenseCount;
    const expCents = mode === 'settled' ? parsed.expenseCents : parsed.allExpenseCents;
    const incCount = mode === 'settled' ? parsed.incomeCount : parsed.allIncomeCount;
    const incCents = mode === 'settled' ? parsed.incomeCents : parsed.allIncomeCents;
    const discrepancies: string[] = [];

    const totalCountDiff = official.totalCount !== null ? parsed.totalCount - official.totalCount : 0;
    if (official.totalCount !== null && totalCountDiff !== 0) {
      discrepancies.push(`总笔数差异：官方 ${official.totalCount} 笔，解析 ${parsed.totalCount} 笔（差 ${totalCountDiff > 0 ? '+' : ''}${totalCountDiff} 笔）`);
    }

    const expenseCentsDiff = official.expenseCents !== null ? expCents - official.expenseCents : 0;
    if (official.expenseCents !== null && expenseCentsDiff !== 0) {
      discrepancies.push(
        `支出金额差异：官方 ${formatCentsYuan(official.expenseCents)}，解析 ${formatCentsYuan(expCents)}（差 ${formatCentsYuan(expenseCentsDiff)}）`,
      );
    }
    if (official.expenseCount !== null && expCount !== official.expenseCount) {
      discrepancies.push(`支出笔数差异：官方 ${official.expenseCount} 笔，解析 ${expCount} 笔`);
    }

    const incomeCentsDiff = official.incomeCents !== null ? incCents - official.incomeCents : 0;
    if (official.incomeCents !== null && incomeCentsDiff !== 0) {
      discrepancies.push(
        `收入金额差异：官方 ${formatCentsYuan(official.incomeCents)}，解析 ${formatCentsYuan(incCents)}（差 ${formatCentsYuan(incomeCentsDiff)}）`,
      );
    }
    if (official.incomeCount !== null && incCount !== official.incomeCount) {
      discrepancies.push(`收入笔数差异：官方 ${official.incomeCount} 笔，解析 ${incCount} 笔`);
    }

    const neutralCentsDiff = official.neutralCents !== null ? parsed.neutralCents - official.neutralCents : 0;
    if (official.neutralCents !== null && neutralCentsDiff !== 0) {
      discrepancies.push(
        `不计收支/中性交易金额差异：官方 ${formatCentsYuan(official.neutralCents)}，解析 ${formatCentsYuan(parsed.neutralCents)}（差 ${formatCentsYuan(neutralCentsDiff)}）`,
      );
    }
    if (official.neutralCount !== null && parsed.neutralCount !== official.neutralCount) {
      discrepancies.push(`不计收支/中性交易笔数差异：官方 ${official.neutralCount} 笔，解析 ${parsed.neutralCount} 笔`);
    }

    const score =
      Math.abs(expenseCentsDiff) +
      Math.abs(incomeCentsDiff) +
      Math.abs(neutralCentsDiff) +
      Math.abs(totalCountDiff) * 100 +
      discrepancies.length * 10;

    return {
      mode,
      matched: discrepancies.length === 0,
      diff: {
        totalCount: totalCountDiff,
        expenseCents: expenseCentsDiff,
        incomeCents: incomeCentsDiff,
        neutralCents: neutralCentsDiff,
      },
      discrepancies,
      score,
    };
  };

  const primaryMode: 'settled' | 'all_rows' = source === 'wechatpay' ? 'all_rows' : 'settled';
  const secondaryMode: 'settled' | 'all_rows' = primaryMode === 'settled' ? 'all_rows' : 'settled';
  const primary = evaluate(primaryMode);
  const secondary = evaluate(secondaryMode);

  if (primary.matched) {
    return {
      hasOfficialSummary: true,
      matched: true,
      mode: primary.mode,
      official,
      parsed,
      diff: primary.diff,
      summaryLabel: '与官方账单头核对一致（差 ¥0.00）',
      discrepancies: [],
    };
  }
  if (secondary.matched) {
    return {
      hasOfficialSummary: true,
      matched: true,
      mode: secondary.mode,
      official,
      parsed,
      diff: secondary.diff,
      summaryLabel: '与官方账单头核对一致（差 ¥0.00）',
      discrepancies: [],
    };
  }

  const chosen = secondary.score < primary.score ? secondary : primary;
  return {
    hasOfficialSummary: true,
    matched: false,
    mode: 'mismatch',
    official,
    parsed,
    diff: chosen.diff,
    summaryLabel: BILL_MISMATCH_LABEL,
    discrepancies: chosen.discrepancies,
  };
}

const HARD_SKIP_STATUS_RE =
  /关闭|失败|等待付款|待付款|未支付|已撤销|已全额退款|对方已退还|已全额退还|已过期退还|已退还|已退回|拒收|待对方收款|等待对方收款/;

const INTERNAL_REPAYMENT_RE = /(?:花呗|信用卡|白条|借呗).*(?:还款|自动还款|主动还款)|^(?:信用卡还款|花呗还款)$/;

function parseBillRows(
  all: string[][],
  hint: 'auto' | 'alipay' | 'wechatpay' = 'auto',
  options: { xlsxDate1904?: boolean } = {},
): BillParseResult {
  const headerIdx = findBillHeaderIndex(all);
  if (headerIdx < 0) throw new BillParseError('没有找到账单表头，请导出「支付宝」或「微信支付」的 CSV 或 XLSX 账单');
  const header = all[headerIdx]!;
  const col = (...names: string[]) => {
    for (const name of names) {
      const exact = header.findIndex((h) => h === name);
      if (exact >= 0) return exact;
    }
    for (const name of names) {
      const prefix = header.findIndex((h) => h.startsWith(name));
      if (prefix >= 0) return prefix;
    }
    return -1;
  };
  const cell = (r: string[], idx: number) => (idx >= 0 ? (r[idx] ?? '') : '');
  const isWechat = col('交易单号') >= 0 && col('商品') >= 0 && col('当前状态') >= 0;
  const source = hint === 'auto' ? (isWechat ? 'wechatpay' : 'alipay') : hint;

  const timeCol = col('交易时间', '交易创建时间');
  const dirCol = col('收/支');
  const statusCol = source === 'wechatpay' ? col('当前状态') : col('交易状态');
  const counterpartyCol = col('交易对方');
  const goodsCol = source === 'wechatpay' ? col('商品') : col('商品说明', '商品名称', '商品');
  const refCol = source === 'wechatpay' ? col('交易单号') : col('交易订单号', '交易号');
  const merchantRefCol = source === 'wechatpay' ? col('商户单号') : col('商家订单号');
  const amountCol = col('金额', '金额(元)', '金额（元）');
  const categoryCol = col('交易分类', '交易类型', '类型');
  const accountCol = source === 'wechatpay' ? col('支付方式') : col('收/付款方式');
  const noteCol = col('备注');

  const bodyRows = all.slice(headerIdx + 1);
  let footerStart = bodyRows.length;
  for (let i = 0; i < bodyRows.length; i++) {
    if (/^-{3,}/.test(bodyRows[i]![0] ?? '')) {
      footerStart = i;
      break;
    }
  }
  const metaRows = [...all.slice(0, headerIdx), ...bodyRows.slice(footerStart + 1)];
  const officialSummary = parseOfficialSummary(metaRows);

  interface RawCandidate {
    idx: number;
    row: string[];
    timeRaw: string;
    dir: string;
    status: string;
    rawCategory: string;
    goods: string;
    counterparty: string;
    rawRef: string;
    baseRef: string;
    merchantRef: string;
    validMerchantRef: string;
    amountRaw: string;
    safeCents: number | null;
    note: string;
  }

  const candidates: RawCandidate[] = [];
  for (let i = 0; i < footerStart; i++) {
    const r = bodyRows[i]!;
    const timeRaw = cell(r, timeCol);
    if (r.length < 5 || !timeRaw) continue;
    const rawRef = cleanRef(cell(r, refCol));
    const merchantRef = cleanRef(cell(r, merchantRefCol));
    const validMerchantRef = merchantRef && merchantRef !== '/' && merchantRef !== '-' ? merchantRef : '';
    const amountRaw = cell(r, amountCol);
    candidates.push({
      idx: candidates.length,
      row: r,
      timeRaw,
      dir: cell(r, dirCol),
      status: cell(r, statusCol),
      rawCategory: cell(r, categoryCol),
      goods: cell(r, goodsCol),
      counterparty: cell(r, counterpartyCol),
      rawRef,
      baseRef: rawRef ? rawRef.split('_')[0]! : '',
      merchantRef,
      validMerchantRef,
      amountRaw,
      safeCents: tryToCents(amountRaw),
      note: cell(r, noteCol),
    });
  }

  // Pass 1: Cross-pair refunds & returned transfers so partial refunds are never dropped and full refunds never create phantom income.
  const incomeRefundByBaseRef = new Map<string, { totalCents: number; indices: number[] }>();
  const incomeRefundByMerchantRef = new Map<string, { totalCents: number; indices: number[] }>();
  const fullRefundExpenseByBaseRef = new Map<string, number[]>();
  const fullRefundExpenseByMerchantRef = new Map<string, number[]>();
  const returnedTransferExpenses = new Set<string>();

  for (const c of candidates) {
    if (c.safeCents === null) continue;
    if (c.dir === '收入' && !HARD_SKIP_STATUS_RE.test(c.status)) {
      const looksLikeRefund = /退款/.test(c.status) || /退款/.test(c.rawCategory) || /^退款/.test(c.goods);
      if (looksLikeRefund) {
        if (c.baseRef && c.baseRef !== '/' && c.baseRef !== '-') {
          const cur = incomeRefundByBaseRef.get(c.baseRef) ?? { totalCents: 0, indices: [] };
          cur.totalCents += c.safeCents;
          cur.indices.push(c.idx);
          incomeRefundByBaseRef.set(c.baseRef, cur);
        }
        if (c.validMerchantRef) {
          const cur = incomeRefundByMerchantRef.get(c.validMerchantRef) ?? { totalCents: 0, indices: [] };
          cur.totalCents += c.safeCents;
          cur.indices.push(c.idx);
          incomeRefundByMerchantRef.set(c.validMerchantRef, cur);
        }
      }
    } else if (c.dir === '支出') {
      if (/已全额退款|交易关闭/.test(c.status)) {
        if (c.baseRef && c.baseRef !== '/' && c.baseRef !== '-') {
          fullRefundExpenseByBaseRef.set(c.baseRef, [...(fullRefundExpenseByBaseRef.get(c.baseRef) ?? []), c.safeCents]);
        }
        if (c.validMerchantRef) {
          fullRefundExpenseByMerchantRef.set(c.validMerchantRef, [
            ...(fullRefundExpenseByMerchantRef.get(c.validMerchantRef) ?? []),
            c.safeCents,
          ]);
        }
      }
      if (/对方已退还|已全额退还|已过期退还/.test(c.status)) {
        returnedTransferExpenses.add(`${c.counterparty}|${c.safeCents}`);
      }
    }
  }

  const keepPartialRefundExpenseIndices = new Set<number>();
  const pairedFullRefundIncomeIndices = new Set<number>();

  for (const c of candidates) {
    if (c.dir === '支出' && /退款成功/.test(c.status) && !HARD_SKIP_STATUS_RE.test(c.status) && c.safeCents !== null) {
      const paired =
        (c.baseRef ? incomeRefundByBaseRef.get(c.baseRef) : undefined) ??
        (c.validMerchantRef ? incomeRefundByMerchantRef.get(c.validMerchantRef) : undefined);
      if (paired && paired.totalCents > 0) {
        if (paired.totalCents < c.safeCents) {
          // Partial refund: keep original expense so net = expense - refund
          keepPartialRefundExpenseIndices.add(c.idx);
        } else {
          // Full refund pair: skip both expense and paired income refund so net = 0
          for (const rIdx of paired.indices) pairedFullRefundIncomeIndices.add(rIdx);
        }
      }
    }
  }

  for (const c of candidates) {
    if (c.dir === '收入' && !HARD_SKIP_STATUS_RE.test(c.status) && c.safeCents !== null) {
      const looksLikeRefund = /退款/.test(c.status) || /退款/.test(c.rawCategory) || /^退款/.test(c.goods);
      if (!looksLikeRefund) continue;
      const byBase = c.baseRef ? fullRefundExpenseByBaseRef.get(c.baseRef) : undefined;
      const byMerch = c.validMerchantRef ? fullRefundExpenseByMerchantRef.get(c.validMerchantRef) : undefined;
      if (byBase?.includes(c.safeCents) || byMerch?.includes(c.safeCents)) {
        pairedFullRefundIncomeIndices.add(c.idx);
      }
    }
  }

  const skipped = new Map<string, number>();
  const skip = (reason: string) => skipped.set(reason, (skipped.get(reason) ?? 0) + 1);
  const rows: ParsedBillRow[] = [];
  const validLabel = (s: string) => (s && s !== '/' && s !== '-' ? s : '');

  let importedExpenseCount = 0;
  let importedExpenseCents = 0;
  let importedIncomeCount = 0;
  let importedIncomeCents = 0;
  let skippedExpenseCount = 0;
  let skippedExpenseCents = 0;
  let skippedIncomeCount = 0;
  let skippedIncomeCents = 0;
  let skippedNeutralCount = 0;
  let skippedNeutralCents = 0;

  // Track refund refs already emitted so multiple distinct partial refunds on the same Alipay order don't collide
  const emittedRefundSigByRef = new Map<string, string>();

  for (const c of candidates) {
    const { dir, status, rawCategory, goods, counterparty, rawRef, merchantRef, amountRaw, safeCents, timeRaw, note } = c;
    if (dir !== '支出' && dir !== '收入') {
      skippedNeutralCount++;
      skippedNeutralCents += safeCents ?? 0;
      if (/退款|退还/.test(status) || /退款|退还/.test(rawCategory) || /^退款/.test(goods)) {
        skip('不计收支（退款）');
      } else if (
        /零钱通|理财通|余额宝|理财|基金|余利宝/.test(rawCategory) ||
        /零钱通|理财通|余额宝/.test(counterparty) ||
        /零钱通|余额宝/.test(goods)
      ) {
        skip('不计收支（零钱通、理财等）');
      } else {
        skip('不计收支（转账、提现等）');
      }
      continue;
    }

    const type: 'expense' | 'income' = dir === '支出' ? 'expense' : 'income';
    const skipTyped = (reason: string) => {
      skip(reason);
      if (type === 'expense') {
        skippedExpenseCount++;
        skippedExpenseCents += safeCents ?? 0;
      } else {
        skippedIncomeCount++;
        skippedIncomeCents += safeCents ?? 0;
      }
    };

    if (type === 'expense' && INTERNAL_REPAYMENT_RE.test(`${rawCategory} ${goods}`)) {
      skipTyped('内部资金划转（还款防重复计入）');
      continue;
    }

    const isIncomeRefund = type === 'income' && /退款成功/.test(status);
    const isAlipayIncomeRefund = source === 'alipay' && isIncomeRefund;

    if (type === 'income' && pairedFullRefundIncomeIndices.has(c.idx)) {
      skipTyped('已全额退款（配对冲销）');
      continue;
    }

    if (
      type === 'income' &&
      safeCents !== null &&
      returnedTransferExpenses.has(`${counterparty}|${safeCents}`) &&
      (/转账[-－]?退还|转账退款/.test(rawCategory) || /转账退还/.test(goods) || /转账退还/.test(note))
    ) {
      skipTyped('转账退还（配对冲销）');
      continue;
    }

    if (
      HARD_SKIP_STATUS_RE.test(status) ||
      (/退款成功/.test(status) && !isIncomeRefund && !keepPartialRefundExpenseIndices.has(c.idx))
    ) {
      skipTyped(`状态为「${status}」`);
      continue;
    }

    if (!rawRef || rawRef === '/' || rawRef === '-') {
      skipTyped('缺少交易单号');
      continue;
    }
    if (isScientificNotationRef(rawRef)) {
      throw new BillParseError(
        `检测到交易单号「${rawRef}」已变为科学计数法（长单号精度已丢失），请直接导入微信支付或支付宝原始导出的 XLSX / CSV 文件，勿用 Excel 重新保存`,
      );
    }

    const amountCents = toCents(amountRaw);
    if (amountCents === 0) {
      skipTyped('金额为 0（无实际收支）');
      continue;
    }

    const occurredAt = toTime(timeRaw, options.xlsxDate1904);
    let ref =
      isAlipayIncomeRefund && !rawRef.includes('_')
        ? merchantRef && merchantRef !== '/' && merchantRef !== '-' && merchantRef !== rawRef
          ? `${rawRef}#refund:${merchantRef}`
          : `${rawRef}#refund`
        : rawRef;
    if (isAlipayIncomeRefund) {
      const sig = `${occurredAt}|${amountCents}`;
      const prevSig = emittedRefundSigByRef.get(ref);
      if (prevSig && prevSig !== sig) {
        ref = `${ref}@${occurredAt}`;
      }
      emittedRefundSigByRef.set(ref, sig);
    }

    const category =
      source === 'alipay' && ALIPAY_CATEGORY[rawCategory] && type === 'expense'
        ? ALIPAY_CATEGORY[rawCategory]!
        : isIncomeRefund || (type === 'income' && (/退款/.test(status) || /退款/.test(rawCategory) || /^退款/.test(goods)))
          ? '退款'
          : guessCategory(`${rawCategory} ${counterparty} ${goods}`, type);
    const rawAccount = cell(c.row, accountCol);
    const account = (rawAccount && rawAccount !== '/' ? rawAccount : source === 'wechatpay' ? '微信支付' : '支付宝').slice(0, 40);
    rows.push({
      externalRef: ref,
      occurredAt,
      type,
      amountCents,
      title: (validLabel(goods) || validLabel(counterparty) || validLabel(rawCategory) || (type === 'expense' ? '支出' : '收入')).slice(0, 60),
      counterparty,
      category,
      account,
      note: [counterparty, note].filter((x) => x && x !== '/').join(' · ').slice(0, 500),
    });
    if (type === 'expense') {
      importedExpenseCount++;
      importedExpenseCents += amountCents;
    } else {
      importedIncomeCount++;
      importedIncomeCents += amountCents;
    }
  }

  const skippedCount = skippedExpenseCount + skippedIncomeCount + skippedNeutralCount;
  const reconciliation = buildReconciliation(source, officialSummary, {
    totalCount: rows.length + skippedCount,
    importedCount: rows.length,
    skippedCount,
    expenseCount: importedExpenseCount,
    expenseCents: importedExpenseCents,
    incomeCount: importedIncomeCount,
    incomeCents: importedIncomeCents,
    allExpenseCount: importedExpenseCount + skippedExpenseCount,
    allExpenseCents: importedExpenseCents + skippedExpenseCents,
    allIncomeCount: importedIncomeCount + skippedIncomeCount,
    allIncomeCents: importedIncomeCents + skippedIncomeCents,
    neutralCount: skippedNeutralCount,
    neutralCents: skippedNeutralCents,
  });

  return { source, rows, skipped: [...skipped].map(([reason, count]) => ({ reason, count })), reconciliation };
}

export function parseBill(text: string, hint: 'auto' | 'alipay' | 'wechatpay' = 'auto'): BillParseResult {
  return parseBillRows(parseCsv(text), hint);
}

export function parseBillBuffer(buf: Buffer, hint: 'auto' | 'alipay' | 'wechatpay' = 'auto'): BillParseResult {
  if (buf.length === 0) throw new BillParseError('账单文件为空');
  if (isOle2Magic(buf)) {
    throw new BillParseError('检测到加密的 Excel 文件或旧版 .xls 文件，请先另存为未加密的 .xlsx 或 .csv 后再导入');
  }
  if (isZipMagic(buf)) {
    const entries = readZipEntries(buf);
    if (!entries || !hasXlsxStructure(entries)) {
      throw new BillParseError('检测到压缩包（ZIP），请先使用支付宝或微信支付提供的解压密码解压出其中的 CSV 或 XLSX 文件后再导入');
    }
    const { sheets, date1904 } = extractXlsxSheets(buf, entries);
    const matched = sheets.find((sheet) => findBillHeaderIndex(sheet) >= 0);
    if (!matched) {
      throw new BillParseError('没有找到账单表头，请导出「支付宝」或「微信支付」的 CSV 或 XLSX 账单');
    }
    return parseBillRows(matched, hint, { xlsxDate1904: date1904 });
  }
  return parseBill(decodeBill(buf), hint);
}
