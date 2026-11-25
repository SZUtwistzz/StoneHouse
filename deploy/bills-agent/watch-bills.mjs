#!/usr/bin/env node
/**
 * Stone House 账单本地零依赖自动监控与 0 分误差自动入账代理。
 *
 * 安全约束：
 * - 仅允许连接私有工作台入口（127.0.0.1 / localhost / ::1），严禁走公网域名。
 * - 支持直接扫描 .csv / .xlsx，也支持通过内存管道调用本机 unzip 解压加密 .zip（明文密码绝不落盘、不进日志）。
 * - 强制先调预览接口并校验 reconciliation.matched === true（与官方账单头 0 分误差）才自动确认入账；
 *   存在差异或缺少官方汇总头时自动暂停，等待人工在工作台核对。
 * - 通过文件内容 SHA-256 指纹持久化去重，已入账文件绝不重复导入。
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ALLOWED_BILL_EXTS = new Set(['.csv', '.xlsx']);
const MAX_BILL_BYTES = 10 * 1024 * 1024;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function assertPrivateWorkbenchUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`工作台地址格式无效：${rawUrl}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`工作台地址仅支持 http/https：${rawUrl}`);
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(
      `禁止通过公网或非本机地址（${parsed.hostname}）自动导入账单，请改用私有入口（如 http://127.0.0.1:5175）`,
    );
  }
  return parsed.toString().replace(/\/+$/, '');
}

export function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

export function loadState(statePath) {
  try {
    const raw = fs.readFileSync(statePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && parsed.files && typeof parsed.files === 'object') {
      return { version: 1, files: parsed.files };
    }
  } catch {
    // fresh state
  }
  return { version: 1, files: {} };
}

export function saveState(statePath, state) {
  const dir = path.dirname(statePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = `${statePath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmpPath, statePath);
}

export function extractBillsFromZip(zipPath, password = '') {
  let listOut;
  try {
    listOut = execFileSync('unzip', ['-Z1', zipPath], {
      encoding: 'utf8',
      maxBuffer: 4 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    throw new Error(`无法读取 ZIP 文件列表（${path.basename(zipPath)}）：${err.message}`);
  }

  const entries = listOut
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((entry) => {
      if (!entry || entry.endsWith('/')) return false;
      if (entry.startsWith('__MACOSX/') || path.basename(entry).startsWith('._')) return false;
      return ALLOWED_BILL_EXTS.has(path.extname(entry).toLowerCase());
    });

  if (entries.length === 0) {
    return [];
  }

  const results = [];
  for (const entry of entries) {
    // Always pass -P (even when empty) so macOS unzip never blocks waiting on /dev/tty for encrypted archives.
    const args = ['-p', '-P', password, zipPath, entry];
    try {
      const content = execFileSync('unzip', args, {
        maxBuffer: MAX_BILL_BYTES + 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      if (content.length === 0) {
        throw new Error(`ZIP 内账单文件为空：${entry}`);
      }
      if (content.length > MAX_BILL_BYTES) {
        throw new Error(`ZIP 内账单文件超过 10 MB：${entry}`);
      }
      results.push({
        fileName: path.basename(entry),
        sourcePath: `${zipPath}!${entry}`,
        content,
      });
    } catch (err) {
      const stderr = err.stderr ? Buffer.from(err.stderr).toString('utf8') : '';
      if (/incorrect password|password|need pwd/i.test(stderr) || err.status === 82) {
        throw new Error(
          `ZIP 文件（${path.basename(zipPath)}）需要正确的解压密码，请通过 --zip-password 或环境变量 STONE_BILLS_ZIP_PASSWORD 传入（仅内存使用，不落盘）`,
        );
      }
      throw new Error(`内存解压 ZIP 失败（${path.basename(zipPath)} / ${entry}）：${stderr.trim() || err.message}`);
    }
  }
  return results;
}

export function collectBillPayloads(watchDir, options = {}) {
  const { zipPassword = '' } = options;
  const entries = fs.readdirSync(watchDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  const payloads = [];
  const errors = [];

  for (const dirent of entries) {
    if (!dirent.isFile() || dirent.name.startsWith('.')) continue;
    const fullPath = path.join(watchDir, dirent.name);
    const ext = path.extname(dirent.name).toLowerCase();

    if (ALLOWED_BILL_EXTS.has(ext)) {
      const stat = fs.statSync(fullPath);
      if (stat.size === 0) {
        errors.push({ fileName: dirent.name, error: '账单文件为空' });
        continue;
      }
      if (stat.size > MAX_BILL_BYTES) {
        errors.push({ fileName: dirent.name, error: '账单文件超过 10 MB' });
        continue;
      }
      payloads.push({
        fileName: dirent.name,
        sourcePath: fullPath,
        content: fs.readFileSync(fullPath),
      });
    } else if (ext === '.zip') {
      try {
        const extracted = extractBillsFromZip(fullPath, zipPassword);
        if (extracted.length === 0) {
          errors.push({ fileName: dirent.name, error: 'ZIP 中未找到 .csv 或 .xlsx 账单文件' });
        } else {
          payloads.push(...extracted);
        }
      } catch (err) {
        errors.push({ fileName: dirent.name, error: err.message });
      }
    }
  }

  return { payloads, errors };
}

async function apiRequest(baseUrl, apiPath, body, { cookie = '', fetchImpl = fetch } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (cookie) headers.cookie = cookie;
  const res = await fetchImpl(`${baseUrl}${apiPath}`, {
    method: 'POST',
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // non-json response
  }
  if (!res.ok) {
    const msg = json?.error?.message || json?.message || `HTTP ${res.status}`;
    throw new Error(`工作台接口 ${apiPath} 返回 ${res.status}：${msg}`);
  }
  return json;
}

export async function processOnce(options) {
  const {
    dir,
    baseUrl: rawBaseUrl = 'http://127.0.0.1:5175',
    statePath,
    dryRun = false,
    zipPassword = '',
    cookie = '',
    fetchImpl = fetch,
    log = console.log,
  } = options;

  if (!dir) throw new Error('请通过 --dir 或环境变量 STONE_BILLS_DIR 指定账单监控目录');
  const baseUrl = assertPrivateWorkbenchUrl(rawBaseUrl);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    throw new Error(`监控目录不存在或不是文件夹：${dir}`);
  }

  const state = statePath ? loadState(statePath) : { version: 1, files: {} };
  const { payloads, errors } = collectBillPayloads(dir, { zipPassword });
  const summary = {
    scanned: payloads.length + errors.length,
    confirmed: 0,
    skippedAlreadyImported: 0,
    dryRunMatched: 0,
    pausedForReview: 0,
    failed: errors.length,
    details: [],
  };

  for (const errItem of errors) {
    log(`[error] ${errItem.fileName}: ${errItem.error}`);
    summary.details.push({ fileName: errItem.fileName, action: 'error', message: errItem.error });
  }

  for (const item of payloads) {
    const hash = sha256Hex(item.content);
    const prev = state.files[hash];
    if (prev?.status === 'confirmed') {
      summary.skippedAlreadyImported++;
      summary.details.push({
        fileName: item.fileName,
        sha256: hash,
        action: 'skipped_already_imported',
        importId: prev.importId,
      });
      continue;
    }

    try {
      const preview = await apiRequest(
        baseUrl,
        '/v1/ledger/imports',
        {
          source: 'auto',
          fileName: item.fileName,
          contentBase64: item.content.toString('base64'),
        },
        { cookie, fetchImpl },
      );

      const rec = preview?.reconciliation;
      const matched = rec?.matched === true;

      if (!matched) {
        const discrepancies = Array.isArray(rec?.discrepancies) ? rec.discrepancies : [];
        const reason = rec?.summaryLabel || '未通过 0 分官方账单头核对';
        state.files[hash] = {
          fileName: item.fileName,
          status: 'pending_review',
          importId: preview.id,
          source: preview.source,
          matched: false,
          summaryLabel: reason,
          discrepancies,
          processedAt: new Date().toISOString(),
        };
        if (statePath && !dryRun) saveState(statePath, state);
        summary.pausedForReview++;
        log(
          `[pause] ${item.fileName} (${preview.sourceLabel})：${reason}${discrepancies.length ? ' | ' + discrepancies.join('；') : ''}，已暂停自动确认，请在工作台人工核对`,
        );
        summary.details.push({
          fileName: item.fileName,
          sha256: hash,
          action: 'paused_for_review',
          importId: preview.id,
          discrepancies,
        });
        continue;
      }

      if (dryRun) {
        summary.dryRunMatched++;
        log(
          `[dry-run] ${item.fileName} (${preview.sourceLabel})：0 分核对一致，预计新增 ${preview.newCount} 笔（重复 ${preview.duplicateCount} 笔），支出 ${preview.expenseLabel}，收入 ${preview.incomeLabel ?? '¥0.00'}`,
        );
        summary.details.push({
          fileName: item.fileName,
          sha256: hash,
          action: 'dry_run_matched',
          importId: preview.id,
          newCount: preview.newCount,
          duplicateCount: preview.duplicateCount,
        });
        continue;
      }

      const confirmed = await apiRequest(
        baseUrl,
        `/v1/ledger/imports/${encodeURIComponent(preview.id)}/confirm`,
        undefined,
        { cookie, fetchImpl },
      );

      state.files[hash] = {
        fileName: item.fileName,
        status: 'confirmed',
        importId: confirmed.id,
        source: confirmed.source,
        newCount: confirmed.newCount,
        duplicateCount: confirmed.duplicateCount,
        expenseLabel: confirmed.expenseLabel,
        incomeLabel: confirmed.incomeLabel ?? '¥0.00',
        matched: true,
        processedAt: new Date().toISOString(),
      };
      if (statePath) saveState(statePath, state);
      summary.confirmed++;
      log(
        `[confirmed] ${item.fileName} (${confirmed.sourceLabel})：与官方账单头核对一致（差 ¥0.00），已入账 ${confirmed.newCount} 笔（重复 ${confirmed.duplicateCount} 笔），支出 ${confirmed.expenseLabel}，收入 ${confirmed.incomeLabel ?? '¥0.00'}`,
      );
      summary.details.push({
        fileName: item.fileName,
        sha256: hash,
        action: 'confirmed',
        importId: confirmed.id,
        newCount: confirmed.newCount,
        duplicateCount: confirmed.duplicateCount,
      });
    } catch (err) {
      summary.failed++;
      log(`[error] ${item.fileName}: ${err.message}`);
      summary.details.push({ fileName: item.fileName, sha256: hash, action: 'error', message: err.message });
    }
  }

  return summary;
}

export function parseCliArgs(argv, env = process.env) {
  const opts = {
    dir: env.STONE_BILLS_DIR || '',
    baseUrl: env.STONE_BILLS_URL || 'http://127.0.0.1:5175',
    statePath: env.STONE_BILLS_STATE || path.join(os.homedir(), '.config', 'stonehouse-bills', 'state.json'),
    mode: 'once',
    intervalSec: Number(env.STONE_BILLS_INTERVAL || '15'),
    dryRun: false,
    zipPassword: env.STONE_BILLS_ZIP_PASSWORD || '',
    cookie: env.STONE_BILLS_COOKIE || '',
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--once') opts.mode = 'once';
    else if (arg === '--watch') opts.mode = 'watch';
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--dir') opts.dir = argv[++i] ?? '';
    else if (arg === '--url') opts.baseUrl = argv[++i] ?? '';
    else if (arg === '--state') opts.statePath = argv[++i] ?? '';
    else if (arg === '--interval') opts.intervalSec = Number(argv[++i] ?? '15');
    else if (arg === '--zip-password') opts.zipPassword = argv[++i] ?? '';
    else if (arg === '--cookie') opts.cookie = argv[++i] ?? '';
    else throw new Error(`未知参数：${arg}`);
  }
  if (!Number.isFinite(opts.intervalSec) || opts.intervalSec < 2) {
    throw new Error('--interval 必须为 >= 2 的秒数');
  }
  return opts;
}

function printHelp() {
  console.log(`Stone House 账单本地自动导入代理（零依赖）

用法：
  node deploy/bills-agent/watch-bills.mjs --dir <账单目录> [选项]

选项：
  --dir <path>           监控目录（也可通过 STONE_BILLS_DIR 指定）
  --url <url>            私有工作台入口，默认 http://127.0.0.1:5175（禁止公网域名）
  --state <path>         指纹去重状态文件，默认 ~/.config/stonehouse-bills/state.json
  --once                 单次扫描并退出（默认）
  --watch                持续轮询监控目录
  --interval <sec>       --watch 模式轮询间隔（秒，默认 15）
  --dry-run              仅预览并做 0 分误差校验，不自动确认入账
  --zip-password <pwd>   可选：ZIP 解压密码（建议用 STONE_BILLS_ZIP_PASSWORD 环境变量，仅内存使用不落盘）
  --cookie <cookie>      可选：私有工作台会话 Cookie（建议用 STONE_BILLS_COOKIE 环境变量）
  -h, --help             显示帮助
`);
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }
  assertPrivateWorkbenchUrl(opts.baseUrl);

  if (opts.mode === 'once') {
    const res = await processOnce(opts);
    if (res.failed > 0) process.exitCode = 1;
    return;
  }

  let stopped = false;
  const stop = () => {
    stopped = true;
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  console.log(`[watch] 开始监控 ${opts.dir} → ${opts.baseUrl}（间隔 ${opts.intervalSec}s${opts.dryRun ? ', dry-run' : ''}）`);
  while (!stopped) {
    try {
      await processOnce(opts);
    } catch (err) {
      console.error(`[watch-error] ${err.message}`);
    }
    if (stopped) break;
    await new Promise((resolve) => setTimeout(resolve, opts.intervalSec * 1000));
  }
  console.log('[watch] 已停止');
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  main().catch((err) => {
    console.error(`[fatal] ${err.message}`);
    process.exit(1);
  });
}
