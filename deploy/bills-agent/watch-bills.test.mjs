import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  assertPrivateWorkbenchUrl,
  extractBillsFromZip,
  loadState,
  parseCliArgs,
  processOnce,
} from './watch-bills.mjs';

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'stonehouse-bills-agent-'));
}

async function startMockWorkbench(handler) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const body = raw ? JSON.parse(raw) : null;
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      const result = handler({ method: req.method, url: req.url, body });
      res.writeHead(result.status ?? 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(result.body));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

describe('deploy/bills-agent/watch-bills.mjs', () => {
  let tmpDir;
  beforeEach(() => {
    tmpDir = makeTmpDir();
  });
  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('rejects public domains and allows only loopback private entry URLs', () => {
    assert.equal(assertPrivateWorkbenchUrl('http://127.0.0.1:5175/'), 'http://127.0.0.1:5175');
    assert.equal(assertPrivateWorkbenchUrl('http://localhost:5175'), 'http://localhost:5175');
    assert.throws(() => assertPrivateWorkbenchUrl('https://stonehousedesk.cn'), /禁止通过公网/);
    assert.throws(() => assertPrivateWorkbenchUrl('http://43.156.91.27:5175'), /禁止通过公网/);
  });

  it('parses CLI flags for --once / --watch / --dry-run', () => {
    const opts = parseCliArgs(['--dir', '/tmp/inbox', '--watch', '--interval', '20', '--dry-run'], {});
    assert.equal(opts.dir, '/tmp/inbox');
    assert.equal(opts.mode, 'watch');
    assert.equal(opts.intervalSec, 20);
    assert.equal(opts.dryRun, true);
    assert.equal(opts.baseUrl, 'http://127.0.0.1:5175');
  });

  it('auto-confirms when reconciliation.matched === true and deduplicates by SHA-256 fingerprint on repeat runs', async () => {
    const inbox = path.join(tmpDir, 'inbox');
    const statePath = path.join(tmpDir, 'state.json');
    fs.mkdirSync(inbox);
    fs.writeFileSync(path.join(inbox, 'alipay-nov.csv'), 'mock-alipay-csv-content', 'utf8');

    const mock = await startMockWorkbench(({ url }) => {
      if (url === '/v1/ledger/imports') {
        return {
          status: 201,
          body: {
            id: 'limp_1',
            source: 'alipay',
            sourceLabel: '支付宝',
            fileName: 'alipay-nov.csv',
            status: 'previewed',
            newCount: 2,
            duplicateCount: 0,
            expenseLabel: '¥136.45',
            incomeLabel: '¥50.00',
            reconciliation: {
              hasOfficialSummary: true,
              matched: true,
              mode: 'settled',
              summaryLabel: '与官方账单头核对一致（差 ¥0.00）',
              discrepancies: [],
            },
          },
        };
      }
      if (url === '/v1/ledger/imports/limp_1/confirm') {
        return {
          status: 200,
          body: {
            id: 'limp_1',
            source: 'alipay',
            sourceLabel: '支付宝',
            status: 'confirmed',
            newCount: 2,
            duplicateCount: 0,
            expenseLabel: '¥136.45',
            incomeLabel: '¥50.00',
          },
        };
      }
      return { status: 404, body: { error: { message: 'not found' } } };
    });

    try {
      const logs = [];
      // 1. Dry-run previews only, does NOT confirm, does NOT mark confirmed
      const dry = await processOnce({
        dir: inbox,
        baseUrl: mock.baseUrl,
        statePath,
        dryRun: true,
        log: (m) => logs.push(m),
      });
      assert.equal(dry.dryRunMatched, 1);
      assert.equal(dry.confirmed, 0);
      assert.equal(mock.requests.length, 1);
      assert.equal(mock.requests[0].url, '/v1/ledger/imports');

      // 2. Real run previews + confirms
      const run1 = await processOnce({
        dir: inbox,
        baseUrl: mock.baseUrl,
        statePath,
        dryRun: false,
        log: (m) => logs.push(m),
      });
      assert.equal(run1.confirmed, 1);
      assert.equal(mock.requests.length, 3);
      assert.equal(mock.requests[2].url, '/v1/ledger/imports/limp_1/confirm');

      // 3. Repeat run skips by SHA-256 fingerprint with 0 new HTTP requests
      const run2 = await processOnce({
        dir: inbox,
        baseUrl: mock.baseUrl,
        statePath,
        dryRun: false,
        log: (m) => logs.push(m),
      });
      assert.equal(run2.skippedAlreadyImported, 1);
      assert.equal(run2.confirmed, 0);
      assert.equal(mock.requests.length, 3);
    } finally {
      await mock.close();
    }
  });

  it('pauses without confirming when reconciliation.matched === false (1-cent discrepancy)', async () => {
    const inbox = path.join(tmpDir, 'inbox');
    const statePath = path.join(tmpDir, 'state.json');
    fs.mkdirSync(inbox);
    fs.writeFileSync(path.join(inbox, 'mismatch.csv'), 'mock-mismatch-csv', 'utf8');

    const mock = await startMockWorkbench(({ url }) => {
      if (url === '/v1/ledger/imports') {
        return {
          status: 201,
          body: {
            id: 'limp_bad',
            source: 'alipay',
            sourceLabel: '支付宝',
            status: 'previewed',
            newCount: 1,
            duplicateCount: 0,
            expenseLabel: '¥36.45',
            reconciliation: {
              hasOfficialSummary: true,
              matched: false,
              mode: 'mismatch',
              summaryLabel: '与官方账单头存在差异，请核对明细后再确认入账',
              discrepancies: ['支出金额差异：官方 ¥36.46，解析 ¥36.45（差 -¥0.01）'],
            },
          },
        };
      }
      throw new Error(`Unexpected request: ${url}`);
    });

    try {
      const logs = [];
      const res = await processOnce({
        dir: inbox,
        baseUrl: mock.baseUrl,
        statePath,
        log: (m) => logs.push(m),
      });
      assert.equal(res.pausedForReview, 1);
      assert.equal(res.confirmed, 0);
      assert.equal(mock.requests.length, 1);
      assert.match(logs.join('\n'), /¥0\.01/);
      const state = loadState(statePath);
      const entry = Object.values(state.files)[0];
      assert.equal(entry.status, 'pending_review');
      assert.equal(entry.matched, false);
    } finally {
      await mock.close();
    }
  });

  it('extracts password-protected ZIP in memory without writing password or plaintext bill to disk', async () => {
    const secretPassword = 'TestZipPass2026!';
    const srcDir = path.join(tmpDir, 'src');
    const inbox = path.join(tmpDir, 'inbox');
    const statePath = path.join(tmpDir, 'state.json');
    fs.mkdirSync(srcDir);
    fs.mkdirSync(inbox);
    const csvName = 'alipay_record_sample.csv';
    const csvContent = '支付宝交易明细\n交易时间,收/支,金额\n2026-11-18 12:00:00,支出,12.34\n';
    fs.writeFileSync(path.join(srcDir, csvName), csvContent, 'utf8');
    const zipPath = path.join(inbox, 'alipay_protected.zip');
    execFileSync('zip', ['-j', '-P', secretPassword, zipPath, path.join(srcDir, csvName)], { stdio: 'ignore' });

    // Without password -> helpful error
    assert.throws(() => extractBillsFromZip(zipPath, ''), /解压密码/);

    // With password -> extracts exact CSV bytes in memory
    const extracted = extractBillsFromZip(zipPath, secretPassword);
    assert.equal(extracted.length, 1);
    assert.equal(extracted[0].fileName, csvName);
    assert.equal(extracted[0].content.toString('utf8'), csvContent);

    // End-to-end via processOnce: password never appears in state.json or logs, no temp csv left in inbox
    const mock = await startMockWorkbench(({ url }) => {
      if (url === '/v1/ledger/imports') {
        return {
          status: 201,
          body: {
            id: 'limp_zip',
            source: 'alipay',
            sourceLabel: '支付宝',
            status: 'previewed',
            newCount: 1,
            duplicateCount: 0,
            expenseLabel: '¥12.34',
            incomeLabel: '¥0.00',
            reconciliation: { hasOfficialSummary: true, matched: true, mode: 'settled', summaryLabel: '一致', discrepancies: [] },
          },
        };
      }
      return {
        status: 200,
        body: { id: 'limp_zip', source: 'alipay', sourceLabel: '支付宝', status: 'confirmed', newCount: 1, duplicateCount: 0, expenseLabel: '¥12.34', incomeLabel: '¥0.00' },
      };
    });

    try {
      const logs = [];
      const res = await processOnce({
        dir: inbox,
        baseUrl: mock.baseUrl,
        statePath,
        zipPassword: secretPassword,
        log: (m) => logs.push(m),
      });
      assert.equal(res.confirmed, 1);
      assert.deepEqual(fs.readdirSync(inbox), ['alipay_protected.zip']);
      const stateRaw = fs.readFileSync(statePath, 'utf8');
      assert.equal(stateRaw.includes(secretPassword), false);
      assert.equal(logs.join('\n').includes(secretPassword), false);
    } finally {
      await mock.close();
    }
  });
});
