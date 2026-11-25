// In-browser reader for the official Alipay / WeChat Pay bill ZIP. Loaded on demand (dynamic import) by BillImport.
// Supports stored / deflated entries and traditional ZIP encryption (what both apps produce). Everything stays in
// memory: the password is used once and never stored; only the chosen CSV / XLSX bytes leave this module.

export const ZIP_LIMITS = {
  /** Size of the picked ZIP itself. */
  archiveBytes: 10 * 1024 * 1024,
  /** One bill file once expanded (same as a directly picked file). */
  fileBytes: 10 * 1024 * 1024,
  /** Everything expanded from one picked ZIP, nested ZIPs included. */
  expandedBytes: 24 * 1024 * 1024,
  /** Entries listed across the ZIP and any nested ZIP. */
  entries: 32,
  /** The picked ZIP is level 1; one nested ZIP (level 2) is allowed. */
  depth: 2,
} as const;

export type ZipErrorKind = 'corrupt' | 'unsupported' | 'limit' | 'wrong_password' | 'empty';
export class ZipError extends Error {
  constructor(public kind: ZipErrorKind, message: string) {
    super(message);
    this.name = 'ZipError';
  }
}

export interface BillFile { name: string; bytes: Uint8Array }
export interface ZipSummary { encrypted: boolean }

const UNZIP_FIRST = '请先在「文件」App 中解压，再选择其中的 CSV 或 XLSX 账单';
const isBill = (name: string) => /\.(csv|xlsx)$/i.test(name);
const isZip = (name: string) => /\.zip$/i.test(name);
const baseName = (name: string) => name.slice(name.lastIndexOf('/') + 1);
const ignored = (name: string) => name.endsWith('/') || name.startsWith('__MACOSX/') || baseName(name).startsWith('.');

interface Entry {
  name: string; flags: number; method: number; modTime: number; crc: number;
  compressedSize: number; size: number; localOffset: number;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
const crcByte = (crc: number, byte: number) => (CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8)) >>> 0;
function crc32(data: Uint8Array) {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) crc = crcByte(crc, data[i]!);
  return (crc ^ 0xffffffff) >>> 0;
}

function decodeName(raw: Uint8Array, utf8: boolean) {
  if (!utf8) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(raw); }
    catch { /* not UTF-8: Chinese Windows tools write GBK names */ }
    try { return new TextDecoder('gbk').decode(raw); } catch { /* fall through */ }
  }
  return new TextDecoder('utf-8').decode(raw);
}

function readEntries(bytes: Uint8Array): Entry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xffff); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new ZipError('corrupt', 'ZIP 文件无法读取，请重新下载官方账单后再试');
  const count = view.getUint16(eocd + 10, true);
  const cdSize = view.getUint32(eocd + 12, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (count === 0xffff || cdOffset === 0xffffffff) throw new ZipError('unsupported', '这个压缩包格式暂不支持，' + UNZIP_FIRST);
  if (count > ZIP_LIMITS.entries) throw new ZipError('limit', `压缩包里的文件超过 ${ZIP_LIMITS.entries} 个，${UNZIP_FIRST}`);
  if (cdOffset + cdSize > bytes.length) throw new ZipError('corrupt', 'ZIP 文件不完整，请重新下载官方账单后再试');
  const entries: Entry[] = [];
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (p + 46 > bytes.length || view.getUint32(p, true) !== 0x02014b50) throw new ZipError('corrupt', 'ZIP 文件不完整，请重新下载官方账单后再试');
    const flags = view.getUint16(p + 8, true);
    const nameLength = view.getUint16(p + 28, true);
    const extraLength = view.getUint16(p + 30, true);
    const commentLength = view.getUint16(p + 32, true);
    entries.push({
      flags, method: view.getUint16(p + 10, true), modTime: view.getUint16(p + 12, true), crc: view.getUint32(p + 16, true),
      compressedSize: view.getUint32(p + 20, true), size: view.getUint32(p + 24, true), localOffset: view.getUint32(p + 42, true),
      name: decodeName(bytes.subarray(p + 46, p + 46 + nameLength), (flags & 0x800) !== 0),
    });
    p += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** Traditional PKWARE encryption: three CRC-driven keys. */
function zipCrypto(password: Uint8Array) {
  let k0 = 0x12345678, k1 = 0x23456789, k2 = 0x34567890;
  const update = (byte: number) => {
    k0 = crcByte(k0, byte);
    k1 = (Math.imul((k1 + (k0 & 0xff)) >>> 0, 134775813) + 1) >>> 0;
    k2 = crcByte(k2, k1 >>> 24);
  };
  password.forEach(update);
  return (data: Uint8Array) => {
    const out = new Uint8Array(data.length);
    for (let i = 0; i < data.length; i++) {
      const t = (k2 | 2) & 0xffff;
      const plain = data[i]! ^ ((Math.imul(t, t ^ 1) >>> 8) & 0xff);
      out[i] = plain;
      update(plain);
    }
    return out;
  };
}

async function inflate(data: Uint8Array, limit: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') throw new ZipError('unsupported', '这个浏览器暂不支持解压，' + UNZIP_FIRST);
  const stream = new DecompressionStream('deflate-raw');
  const writer = stream.writable.getWriter();
  writer.write(data as Uint8Array<ArrayBuffer>).catch(() => undefined);
  writer.close().catch(() => undefined);
  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    let step: ReadableStreamReadResult<Uint8Array>;
    try { step = await reader.read(); }
    catch { throw new ZipError('corrupt', 'inflate'); }
    if (step.done) break;
    total += step.value.length;
    if (total > limit) {
      reader.cancel().catch(() => undefined);
      throw new ZipError('limit', `解压后超过 ${limit / 1024 / 1024} MB，请缩小导出时间范围后重试`);
    }
    chunks.push(step.value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; }
  return out;
}

interface Budget { expanded: number; entries: number }

async function expand(bytes: Uint8Array, entry: Entry, password: Uint8Array | null, budget: Budget, limit: number) {
  if (entry.flags & 0x40 || entry.method === 99) throw new ZipError('unsupported', '这个压缩包的加密方式暂不支持，' + UNZIP_FIRST);
  if (entry.method !== 0 && entry.method !== 8) throw new ZipError('unsupported', '这个压缩包的压缩方式暂不支持，' + UNZIP_FIRST);
  if (entry.size > limit || budget.expanded + entry.size > ZIP_LIMITS.expandedBytes) {
    throw new ZipError('limit', `解压后超过 ${limit / 1024 / 1024} MB，请缩小导出时间范围后重试`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const lh = entry.localOffset;
  if (lh + 30 > bytes.length || view.getUint32(lh, true) !== 0x04034b50) throw new ZipError('corrupt', 'ZIP 文件不完整，请重新下载官方账单后再试');
  const start = lh + 30 + view.getUint16(lh + 26, true) + view.getUint16(lh + 28, true);
  if (start + entry.compressedSize > bytes.length) throw new ZipError('corrupt', 'ZIP 文件不完整，请重新下载官方账单后再试');
  let data = bytes.subarray(start, start + entry.compressedSize);
  const encrypted = (entry.flags & 1) !== 0;
  if (encrypted) {
    if (!password) throw new ZipError('wrong_password', '需要解压码');
    if (data.length < 12) throw new ZipError('corrupt', 'ZIP 文件不完整，请重新下载官方账单后再试');
    const decrypt = zipCrypto(password);
    const header = decrypt(data.subarray(0, 12));
    const check = header[11]!;
    if (check !== entry.crc >>> 24 && check !== (entry.modTime >>> 8 & 0xff)) throw new ZipError('wrong_password', '解压码不对');
    data = decrypt(data.subarray(12));
  }
  let plain: Uint8Array;
  try {
    plain = entry.method === 8 ? await inflate(data, Math.min(limit, ZIP_LIMITS.expandedBytes - budget.expanded)) : data;
  } catch (e) {
    if (e instanceof ZipError && e.kind !== 'corrupt') throw e;
    throw encrypted ? new ZipError('wrong_password', '解压码不对') : new ZipError('corrupt', 'ZIP 文件已损坏，请重新下载官方账单后再试');
  }
  if (plain.length > limit) throw new ZipError('limit', `解压后超过 ${limit / 1024 / 1024} MB，请缩小导出时间范围后重试`);
  if (crc32(plain) !== entry.crc) {
    throw encrypted ? new ZipError('wrong_password', '解压码不对') : new ZipError('corrupt', 'ZIP 文件已损坏，请重新下载官方账单后再试');
  }
  budget.expanded += plain.length;
  return plain;
}

/** Reads the directory only: is a password needed? Throws for unreadable or over-limit archives. */
export function inspectZip(bytes: Uint8Array): ZipSummary {
  if (bytes.length > ZIP_LIMITS.archiveBytes) throw new ZipError('limit', '压缩包超过 10 MB，请缩小导出时间范围后重试');
  const entries = readEntries(bytes).filter(e => !ignored(e.name));
  if (entries.some(e => e.flags & 0x40 || e.method === 99)) throw new ZipError('unsupported', '这个压缩包的加密方式暂不支持，' + UNZIP_FIRST);
  return { encrypted: entries.some(e => (e.flags & 1) !== 0) };
}

/** Every CSV / XLSX bill inside the archive (an inner XLSX counts as one file; one nested ZIP level is opened). */
export async function extractBills(bytes: Uint8Array, password = '', depth = 1, budget: Budget = { expanded: 0, entries: 0 }): Promise<BillFile[]> {
  if (depth > ZIP_LIMITS.depth) throw new ZipError('limit', '压缩包嵌套太深，' + UNZIP_FIRST);
  if (bytes.length > ZIP_LIMITS.archiveBytes) throw new ZipError('limit', '压缩包超过 10 MB，请缩小导出时间范围后重试');
  const entries = readEntries(bytes);
  budget.entries += entries.length;
  if (budget.entries > ZIP_LIMITS.entries) throw new ZipError('limit', `压缩包里的文件超过 ${ZIP_LIMITS.entries} 个，${UNZIP_FIRST}`);
  const key = password ? new TextEncoder().encode(password) : null;
  const found: BillFile[] = [];
  for (const entry of entries) {
    if (ignored(entry.name)) continue;
    if (isBill(entry.name)) {
      found.push({ name: baseName(entry.name), bytes: await expand(bytes, entry, key, budget, ZIP_LIMITS.fileBytes) });
    } else if (isZip(entry.name)) {
      if (depth + 1 > ZIP_LIMITS.depth) throw new ZipError('limit', '压缩包嵌套太深，' + UNZIP_FIRST);
      const inner = await expand(bytes, entry, key, budget, ZIP_LIMITS.archiveBytes);
      try {
        found.push(...await extractBills(inner, password, depth + 1, budget));
      } catch (e) {
        // A nested archive with a different password is not something we can ask about per level.
        if (e instanceof ZipError && e.kind === 'wrong_password') throw new ZipError('unsupported', '压缩包里还有加密压缩包，' + UNZIP_FIRST);
        throw e;
      }
    }
  }
  if (!found.length) throw new ZipError('empty', '压缩包里没有 CSV 或 XLSX 账单，请确认下载的是支付宝或微信支付的账单');
  return found;
}
