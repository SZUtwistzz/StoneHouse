import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { Secret, TOTP } from 'otpauth';
const timeLimit = 30 * 60 * 1000;
const stylesheet = `
html{background:#f6f3ee;color:#24211d;font:16px system-ui,sans-serif}
body{margin:0;padding:24px}
main{max-width:30rem;margin:2rem auto;background:#fffefa;border:1px solid #e3ddd4;border-radius:16px;padding:clamp(1rem,5vw,2rem)}
h1{margin:0 0 .7rem;font-size:clamp(1.5rem,4vw,2rem)}
p{line-height:1.6}
img{display:block;max-width:100%;margin:auto}
summary{cursor:pointer;color:#93402b;min-height:44px;align-content:center}
code{display:block;overflow-wrap:anywhere;padding:.7rem;background:#f6f3ee}
form{margin-top:1rem}
label{display:block;font-weight:600;margin-bottom:.5rem}
input,button{font:inherit;height:48px;box-sizing:border-box;border-radius:8px}
input{width:100%;border:1px solid #887a6b;background:white;padding:0 .8rem;letter-spacing:.3em}
button{border:0;background:#a54d34;color:white;padding:0 1.1rem;margin-top:.8rem;font-weight:600}
button:focus-visible,summary:focus-visible,input:focus-visible{outline:2px solid #a54d34;outline-offset:2px}
.error{color:#923927}
`;

function document(content: string) {
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>绑定 Stone House 手机验证器</title><style>' + stylesheet + '</style></head><body><main>' + content + '</main></body></html>';
}

function message(text: string) {
  return document('<h1>Stone House</h1><p>' + text + '</p>');
}

type PreflightResult = 'ready' | 'existing' | 'failed';
type InstallResult = 'written' | 'existing' | 'failed';
interface EnrollmentOptions {
  preflight: () => Promise<PreflightResult>;
  install: (seed: Buffer, signal: AbortSignal) => Promise<InstallResult>;
  secret?: Secret;
  now?: () => number;
  lifetime?: number;
}

export async function startEnrollment({ preflight, install, secret, now = Date.now, lifetime = timeLimit }: EnrollmentOptions) {
  const state = await preflight();
  if (state === 'existing') throw new Error('手机验证器已经绑定。');
  if (state !== 'ready') throw new Error('无法确认新加坡服务器的加密卷。');
  const seed = secret ?? new Secret({ size: 20 });
  const totp = new TOTP({ issuer: 'Stone House', label: '个人工作台', secret: seed });
  const path = '/e/' + randomBytes(16).toString('base64url');
  const writeController = new AbortController();
  let deadline = '';
  const csrf = randomBytes(24).toString('hex');
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let host = '';
  let attempts = 0;
  let blockedUntil = 0;
  let installing = false;
  let stopped = false;

  const send = (res: ServerResponse, status: number, body: string) => {
    res.writeHead(status, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      Pragma: 'no-cache',
      // Chromium serializes a native form POST's Origin as null under no-referrer.
      'Referrer-Policy': 'same-origin',
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    });
    res.end(body);
  };
  const render = async (res: ServerResponse, status = 200, error = '') => {
    const qr = await QRCode.toDataURL(totp.toString(), { width: 256, margin: 3 });
    if (stopped || installing) return send(res, 409, message('此页面已关闭。'));
    const feedback = error ? '<p class="error" role="alert">' + error + '</p>' : '';
    send(res, status, document(
      '<h1>绑定手机验证器</h1>' +
      '<p>在 iPhone 打开 Microsoft Authenticator，点「+」→「其他帐户」，扫描这台 Mac 上的二维码。若已安装 Google Authenticator，也可点「+」→「扫描二维码」。</p>' +
      '<p>如果已在 iPhone 的「密码」里保存工作台条目，也可用相机扫描，按提示为该条目设置验证码。</p>' +
      '<p>回到这台 Mac 的页面，输入手机当前显示的 6 位验证码，再点「验证并绑定」。</p>' +
      '<p>页面有效至本机时间 ' + deadline + '。如果扫过已经过期的二维码，请先删除手机上的对应旧条目。</p>' +
      '<img width="256" height="256" src="' + qr + '" alt="Stone House 手机验证器二维码">' +
      '<details><summary>手动输入密钥</summary><p>类型选基于时间，名称填 Stone House。</p><code>' + seed.base32 + '</code></details>' +
      feedback + '<form method="post" action="' + path + '" autocomplete="off">' +
      '<input type="hidden" name="csrf" value="' + csrf + '">' +
      '<label for="otp">手机验证码</label><input id="otp" name="otp" type="text" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="off" required>' +
      '<button type="submit">验证并绑定</button></form>',
    ));
  };
  const stop = () => {
    if (stopped) return;
    stopped = true;
    writeController.abort();
    seed.bytes.fill(0);
    clearTimeout(expiry);
    server.close();
  };
  async function handle(req: IncomingMessage, res: ServerResponse) {
    if (req.headers.host !== host) return send(res, 403, message('请从本机链接打开。'));
    if (req.url !== path || stopped) return send(res, 404, message('这个绑定页面已关闭或地址不正确。'));
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'none' && site !== 'same-origin') return send(res, 403, message('请从本机链接打开。'));
    if (installing) return send(res, 409, message('正在保存绑定结果。'));
    if (req.method === 'GET') return render(res);
    if (req.method !== 'POST') return send(res, 405, message('请用页面上的绑定按钮。'));
    if (req.headers.origin !== 'http://' + host || !/^application\/x-www-form-urlencoded(?:;|$)/i.test(req.headers['content-type'] ?? '')) {
      return send(res, 403, message('请从本机页面提交验证码。'));
    }
    if (now() < blockedUntil) return render(res, 429, '请等待几秒，再输入手机当前显示的验证码。');
    let size = 0;
    const chunks: Buffer[] = [];
    for await (const part of req) {
      size += part.length;
      if (size > 512) return send(res, 413, message('请只输入手机上的 6 位验证码。'));
      chunks.push(part);
    }
    if (stopped || installing) return send(res, 409, message('此页面已关闭或正在保存。'));
    const body = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
    for (const part of chunks) part.fill(0);
    const received = Buffer.from(body.get('csrf') ?? '', 'ascii');
    if (received.length !== csrf.length || !timingSafeEqual(received, Buffer.from(csrf, 'ascii')) || body.getAll('csrf').length !== 1 || body.getAll('otp').length !== 1) {
      return send(res, 403, message('请重新打开本机绑定页面。'));
    }
    if (now() < blockedUntil) return render(res, 429, '请等待几秒，再输入手机当前显示的验证码。');
    const code = body.get('otp') ?? '';
    if (!/^\d{6}$/.test(code) || totp.validate({ token: code, window: 1, timestamp: now() }) === null) {
      attempts++;
      blockedUntil = now() + Math.min(30000, 1250 * 2 ** (attempts - 1));
      if (attempts >= 8) {
        send(res, 429, message('验证次数过多，本次绑定已结束。'));
        stop();
        return;
      }
      return render(res, 400, '验证码没有匹配。请核对手机上的条目，并使用当前显示的验证码。');
    }
    installing = true;
    const bytes = Buffer.from(seed.base32, 'ascii');
    let outcome: InstallResult = 'failed';
    try { outcome = await install(bytes, writeController.signal); } catch { /* Response only reports status. */ }
    finally { bytes.fill(0); installing = false; }
    if (stopped) return send(res, 409, message('本次绑定页面已关闭。'));
    if (outcome === 'written' || outcome === 'existing') {
      send(res, 200, message(outcome === 'written' ? '手机验证器已绑定。现在可以关闭此页。' : '服务器已有手机验证器绑定，请使用原有条目。'));
      stop();
      return;
    }
    return render(res, 503, '服务器暂时无法确认保存结果。请稍后使用手机当前显示的验证码再试。');
  }
  const server = createServer({ maxHeaderSize: 8192, requestTimeout: 15000 }, (req, res) => {
    void handle(req, res).catch(() => {
      if (!res.headersSent) send(res, 500, message('绑定页面暂时不可用。'));
      else res.destroy();
    });
  });
  server.on('clientError', (_error, socket) => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  }).catch(error => { stop(); throw error; });
  host = '127.0.0.1:' + (server.address() as AddressInfo).port;
  deadline = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(new Date(Date.now() + lifetime));
  expiry = setTimeout(stop, lifetime);
  return { url: 'http://' + host + path, stop };
}

const remoteWriter = readFileSync(new URL('../../deploy/write-authenticator.py', import.meta.url), 'utf8');
const shellQuote = (value: string) => "'" + value.replaceAll("'", "'\"'\"'") + "'";

function singapore(mode: 'check'): Promise<PreflightResult>;
function singapore(mode: 'write', bytes: Buffer, signal: AbortSignal): Promise<InstallResult>;
function singapore(mode: 'check' | 'write', bytes?: Buffer, signal?: AbortSignal): Promise<PreflightResult | InstallResult> {
  const command = 'mountpoint -q /srv/stone-house-private && [ "$(findmnt -n -o SOURCE -T /srv/stone-house-private/data)" = /dev/mapper/stone-house-mail ] && exec sudo -n python3 -c ' + shellQuote(remoteWriter) + ' ' + mode;
  return new Promise(resolve => {
    const child = spawn('/usr/bin/ssh', [
      '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=8',
      '-o', 'ServerAliveInterval=5', '-o', 'ServerAliveCountMax=2',
      '-i', join(homedir(), '.ssh', 'stone-house-sg'), 'ubuntu@43.156.91.27', command,
    ], { stdio: ['pipe', 'ignore', 'ignore'], timeout: 20000, signal });
    child.stdin.on('error', () => {});
    child.once('error', () => resolve('failed'));
    child.once('close', (code) => resolve(code === 17 ? 'existing' : code === 0 ? (mode === 'write' ? 'written' : 'ready') : 'failed'));
    child.stdin.end(bytes);
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  try {
    const run = await startEnrollment({ preflight: () => singapore('check'), install: (bytes, signal) => singapore('write', bytes, signal) });
    process.once('SIGINT', run.stop);
    process.once('SIGTERM', run.stop);
    console.log(run.url);
  } catch (error) {
    console.error(error instanceof Error ? error.message : '无法启动本机绑定页面。');
    process.exitCode = 1;
  }
}
