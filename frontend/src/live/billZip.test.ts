import { describe, expect, it } from 'vitest';
import { extractBills, inspectZip, ZIP_LIMITS, ZipError } from './billZip';
// @ts-expect-error untyped JS test fixture
import { makeZip } from '../test/billFixtures.js';

const bytes = (b: Uint8Array) => new Uint8Array(b);
const text = (b: Uint8Array) => new TextDecoder().decode(b);
async function failure(run: () => unknown): Promise<ZipError> {
  try { await run(); } catch (e) { if (e instanceof ZipError) return e; throw e; }
  throw new Error('expected a ZipError');
}

describe('官方账单 ZIP 浏览器内解压', () => {
  it('读取未加密 ZIP，忽略系统附带文件，内层 XLSX 视为一份文件', async () => {
    const zip = bytes(makeZip([
      { name: '__MACOSX/._支付宝.csv', data: 'x' },
      { name: '账单/支付宝交易明细.csv', data: 'a,b\n1,2\n' },
      { name: '微信支付账单.xlsx', data: 'PK-fake-xlsx', method: 0 },
      { name: '说明.txt', data: 'ignore' },
    ]));
    expect(inspectZip(zip)).toEqual({ encrypted: false });
    const files = await extractBills(zip);
    expect(files.map(f => f.name)).toEqual(['支付宝交易明细.csv', '微信支付账单.xlsx']);
    expect(text(files[0]!.bytes)).toBe('a,b\n1,2\n');
    expect(text(files[1]!.bytes)).toBe('PK-fake-xlsx');
  });

  it('加密 ZIP：无密码或错误密码可重试，正确密码解出原文', async () => {
    const zip = bytes(makeZip([{ name: 'alipay.csv', data: '交易时间,金额\n2026-11-18,1.00\n' }], { password: '135790' }));
    expect(inspectZip(zip)).toEqual({ encrypted: true });
    expect((await failure(() => extractBills(zip))).kind).toBe('wrong_password');
    expect((await failure(() => extractBills(zip, '000000'))).kind).toBe('wrong_password');
    const [file] = await extractBills(zip, '135790');
    expect(text(file!.bytes)).toContain('2026-11-18,1.00');
  });

  it('暂不支持的加密方式提示先在文件 App 解压', async () => {
    const zip = bytes(makeZip([{ name: 'wechat.xlsx', data: 'x' }], { aes: true }));
    const error = await failure(() => inspectZip(zip));
    expect(error.kind).toBe('unsupported');
    expect(error.message).toContain('「文件」App 中解压');
  });

  it('限制条目数、展开字节与嵌套层数', async () => {
    const many = bytes(makeZip(Array.from({ length: ZIP_LIMITS.entries + 1 }, (_, i) => ({ name: `f${i}.csv`, data: 'a' }))));
    expect((await failure(() => extractBills(many))).kind).toBe('limit');

    const big = bytes(makeZip([{ name: 'big.csv', data: new Uint8Array(ZIP_LIMITS.fileBytes + 1).fill(0x41) }]));
    expect(big.length).toBeLessThan(100_000);
    const tooBig = await failure(() => extractBills(big));
    expect(tooBig.kind).toBe('limit');
    expect(tooBig.message).toContain('10 MB');

    const inner = makeZip([{ name: 'inner.csv', data: 'a,b\n' }]);
    const nested = bytes(makeZip([{ name: 'level2.zip', data: inner, method: 0 }]));
    expect((await extractBills(nested)).map(f => f.name)).toEqual(['inner.csv']);
    const deeper = bytes(makeZip([{ name: 'level2.zip', data: makeZip([{ name: 'level3.zip', data: inner, method: 0 }]), method: 0 }]));
    expect((await failure(() => extractBills(deeper))).kind).toBe('limit');
  });

  it('损坏或没有账单的压缩包给出明确提示', async () => {
    expect((await failure(() => inspectZip(new Uint8Array([0x50, 0x4b, 3, 4])))).message).toContain('ZIP');
    const empty = bytes(makeZip([{ name: 'readme.txt', data: 'hi' }]));
    expect((await failure(() => extractBills(empty))).kind).toBe('empty');
  });
});
