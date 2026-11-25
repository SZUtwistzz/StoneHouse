import { existsSync, linkSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { Secret, TOTP } from 'otpauth';
import { askHidden } from './prompt.js';

if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('请在自己的交互式终端绑定手机。');
const path = '/data/owner-totp';
if (existsSync(path)) {
  console.log('手机验证器已绑定。');
} else {
  const totp = new TOTP({ issuer: 'Stone House', label: 'stonehousedesk.cn', secret: new Secret({ size: 20 }) });
  console.log('在手机验证器里选择手动添加，名称填 Stone House，类型选基于时间。设置密钥如下，请在自己手机上输入。');
  console.log(totp.secret.base32);
  const token = (await askHidden('请输入手机显示的 6 位验证码，按回车确认：')).trim();
  if (!/^\d{6}$/.test(token) || totp.validate({ token, window: 1 }) === null) {
    throw new Error('验证码未匹配，绑定未生效。请删除刚才的手机条目并重新开始。');
  }
  const pending = path + '.' + randomUUID();
  writeFileSync(pending, totp.secret.base32, { flag: 'wx', mode: 0o400 });
  try { linkSync(pending, path); } finally { unlinkSync(pending); }
  console.log('手机验证器绑定成功。请关闭这个终端窗口。');
}
