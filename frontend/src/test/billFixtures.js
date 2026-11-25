// Synthetic, redacted monthly bills and ZIP archives for the bill import tests. No real merchant, account or order data.
import { deflateRawSync } from 'node:zlib';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
const crcByte = (crc, byte) => (CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)) >>> 0;
export const crc32 = (data) => {
  let crc = 0xffffffff;
  for (const byte of data) crc = crcByte(crc, byte);
  return (crc ^ 0xffffffff) >>> 0;
};

/** Traditional PKWARE encryption (what `zip -P` writes), used to build password-protected fixtures. */
function encrypt(password, data, checkByte) {
  let k0 = 0x12345678, k1 = 0x23456789, k2 = 0x34567890;
  const update = (byte) => {
    k0 = crcByte(k0, byte);
    k1 = (Math.imul((k1 + (k0 & 0xff)) >>> 0, 134775813) + 1) >>> 0;
    k2 = crcByte(k2, k1 >>> 24);
  };
  for (const byte of Buffer.from(password, 'utf8')) update(byte);
  const header = Buffer.alloc(12, 0x5a);
  header[11] = checkByte;
  const plain = Buffer.concat([header, data]);
  const out = Buffer.alloc(plain.length);
  for (let i = 0; i < plain.length; i++) {
    const t = (k2 | 2) & 0xffff;
    out[i] = plain[i] ^ ((Math.imul(t, t ^ 1) >>> 8) & 0xff);
    update(plain[i]);
  }
  return out;
}

/**
 * entries: [{ name, data, method = 8 }]. options.password encrypts every entry; options.aes marks entries as
 * WinZip AES (method 99) to exercise the unsupported-variant path.
 */
export function makeZip(entries, { password, aes = false } = {}) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const raw = Buffer.isBuffer(entry.data) || entry.data instanceof Uint8Array ? Buffer.from(entry.data) : Buffer.from(entry.data, 'utf8');
    const method = aes ? 99 : entry.method ?? 8;
    const crc = crc32(raw);
    let body = method === 8 ? deflateRawSync(raw) : raw;
    if (password && !aes) body = encrypt(password, body, crc >>> 24);
    const flags = 0x800 | (password || aes ? 1 : 0);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    const localBlock = Buffer.concat([local, name, body]);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([central, name]));
    locals.push(localBlock);
    offset += localBlock.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const ALIPAY_HEAD = '交易时间,交易分类,交易对方,对方账号,商品说明,收/支,金额,收/付款方式,交易状态,交易订单号,商家订单号,备注';
const WECHAT_HEAD = '交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号,商户单号,备注';

/** Alipay CSV with an official summary header that matches its rows (expense ¥36.45, income ¥25.00). */
export function alipayCsv({ expenseHeader = '36.45', ref = '77' } = {}) {
  return [
    '支付宝（中国）网络技术有限公司  电子客户回单',
    '共2笔记录',
    '已收入：1笔 25.00元',
    `已支出：1笔 ${expenseHeader}元`,
    ALIPAY_HEAD,
    `2026-11-18 19:20:05,餐饮美食,虚构小馆,m***,晚餐,支出,36.45,余额宝,交易成功,20261118220014887766554433${ref}\t,M1\t,`,
    `2026-11-14 16:40:00,退款,虚构书店,b***,退款-教材差价,收入,25.00,余额,退款成功,20261114220014887766554433${ref}_R1\t,M2\t,`,
  ].join('\r\n');
}

/** WeChat Pay CSV without an official summary (one ¥15.50 expense). */
export function wechatCsv(ref = '4200009001') {
  return [WECHAT_HEAD, `2026-11-18 12:05:00,商户消费,虚构食堂,午餐,支出,¥15.50,零钱,支付成功,${ref},M1,/`].join('\n');
}

/** WeChat Pay CSV whose official header is 1 cent off its rows. */
export function wechatMismatchCsv() {
  return ['支出：1笔 10.01元', WECHAT_HEAD, '2026-11-18 10:00:00,商户消费,虚构食堂,早餐,支出,10.00,零钱,支付成功,T9001,M1,/'].join('\n');
}

export const csvFile = (text, name) => new File([text], name, { type: 'text/csv' });
export const zipFile = (bytes, name) => new File([bytes], name, { type: 'application/zip' });
