// Monthly bill import against the real in-process workbench (Fastify + SQLite, no mocked responses), from the
// ledger page and from the assistant panel. Samples are synthetic and redacted (see billFixtures.js).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { makeApp } from '../../../backend/test/helpers';
import { LiveContext } from '../live/api';
import { FinancePage, LedgerPage } from '../live/Life';
import { AiAssistant } from '../live/AiAssistant';
import { AssistantProvider, AssistantTopbarButton } from '../components/assistant';
import { alipayCsv, csvFile, makeZip, wechatCsv, wechatMismatchCsv, zipFile } from './billFixtures';

let server;
let requests;
/** Per-request hook: return 'drop' to let the server handle the request and then lose its response. */
let intercept;

function serve() {
  vi.stubGlobal('fetch', async (url, init = {}) => {
    const method = init.method ?? 'GET';
    requests.push({ path: url, method, headers: init.headers ?? {}, body: init.body });
    const reply = await server.app.inject({ method, url, headers: init.headers, payload: init.body });
    if (intercept?.(url, method) === 'drop') throw new TypeError('Failed to fetch');
    return new Response(reply.payload, { status: reply.statusCode, headers: reply.headers });
  });
}

function openLedger() {
  return render(<LiveContext value={{ ownerId: 'owner-local', localSimulation: true }}><MemoryRouter initialEntries={['/ledger']}><Routes>
    <Route path="/ledger" element={<LedgerPage />} />
  </Routes></MemoryRouter></LiveContext>);
}

function openWorkbench(path = '/finance') {
  return render(<LiveContext value={{ ownerId: 'owner-local', localSimulation: true }}><MemoryRouter initialEntries={[path]}>
    <AssistantProvider pathname={path} pageLabel="财务概览">
      <main className="main-content"><Routes>
        <Route path="/ledger" element={<LedgerPage />} /><Route path="/finance" element={<FinancePage />} />
      </Routes></main>
      <AssistantTopbarButton shortcut="⌘J" />
      <AiAssistant />
    </AssistantProvider>
  </MemoryRouter></LiveContext>);
}

const pick = (input, ...files) => fireEvent.change(input, { target: { files } });
const card = (name) => screen.getByRole('heading', { name, level: 3 }).closest('li');
const importWrites = (suffix) => requests.filter(r => r.method === 'POST' && r.path.startsWith('/v1/ledger/imports') && r.path.endsWith(suffix));
const optIn = (name) => {
  const item = within(card(name));
  fireEvent.click(item.getByText(/查看明细/));
  fireEvent.click(item.getByRole('checkbox', { name: '选入本次导入' }));
};
const novemberExpense = async () => (await server.get('/v1/ledger/summary?month=2026-11')).body.expense.cents;
const storageText = () => [sessionStorage, localStorage].flatMap(s => Object.keys(s).map(k => k + '=' + s.getItem(k))).join('\n');

describe('月账单一键导入', () => {
  beforeEach(async () => {
    sessionStorage.clear();
    localStorage.clear();
    server = await makeApp();
    requests = [];
    intercept = undefined;
    serve();
  });
  afterEach(async () => { cleanup(); vi.unstubAllGlobals(); await server?.close(); });

  it('账本页同时选两份：有官方汇总的默认选中，缺汇总的看过明细才可选入，一次确认分别入账', async () => {
    openLedger();
    fireEvent.click(await screen.findByRole('button', { name: '导入账单' }));
    pick(screen.getByLabelText('账单文件'), csvFile(alipayCsv(), '支付宝交易明细.csv'), csvFile(wechatCsv(), '微信支付账单.csv'));

    expect(await screen.findByText('来源：支付宝 · 识别 2 笔')).toBeVisible();
    expect(await screen.findByText('来源：微信支付 · 识别 1 笔')).toBeVisible();
    const alipay = within(card('支付宝交易明细.csv'));
    const wechat = within(card('微信支付账单.csv'));
    expect(alipay.getByText('预计新增 2 笔 · 重复 0 笔')).toBeVisible();
    expect(alipay.getByText('账单文件合计（官方汇总）：支出 1 笔 ¥36.45 · 收入 1 笔 ¥25.00')).toBeVisible();
    expect(alipay.getByRole('checkbox', { name: '选入本次导入' })).toBeChecked();
    expect(wechat.getByRole('checkbox', { name: '选入本次导入' })).toBeDisabled();
    expect(wechat.getByText(/文件头未包含官方收支汇总/)).toBeVisible();
    expect(screen.getByRole('button', { name: '确认导入 1 份' })).toBeEnabled();

    optIn('微信支付账单.csv');
    fireEvent.click(screen.getByRole('button', { name: '确认导入 2 份' }));
    expect(await screen.findByText('已导入 2 份账单：支付宝新增 2 笔，微信支付新增 1 笔')).toBeVisible();
    expect(alipay.getByText('已导入 2 笔 · 重复 0 笔')).toBeVisible();
    expect(wechat.getByText('已导入 1 笔 · 重复 0 笔')).toBeVisible();
    expect(importWrites('/confirm')).toHaveLength(2);
    expect(new Set(importWrites('/confirm').map(r => r.headers['Idempotency-Key'])).size).toBe(2);
    expect(await novemberExpense()).toBe(14200 + 3645 + 1550);
    // The ledger itself refreshes (cross-month rows keep their own dates).
    expect(await screen.findByRole('link', { name: /晚餐 −¥36\.45/ })).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: /^查看\d{4} 年/ }));
    await waitFor(() => expect(screen.queryByRole('region', { name: '导入账单' })).toBeNull());

    // Importing the same two files again adds nothing.
    pick(screen.getByLabelText('账单文件'), csvFile(alipayCsv(), '支付宝交易明细.csv'), csvFile(wechatCsv(), '微信支付账单.csv'));
    expect(await within(await waitFor(() => card('支付宝交易明细.csv'))).findByText('预计新增 0 笔 · 重复 2 笔')).toBeVisible();
    expect(await within(card('微信支付账单.csv')).findByText('预计新增 0 笔 · 重复 1 笔')).toBeVisible();
  });

  it('先选一份再添加第二份，第一份预览保持不变', async () => {
    openLedger();
    const input = await screen.findByLabelText('账单文件');
    pick(input, csvFile(alipayCsv(), '支付宝交易明细.csv'));
    expect(await screen.findByText('来源：支付宝 · 识别 2 笔')).toBeVisible();
    expect(screen.getByRole('button', { name: '确认导入' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: '再添加一份' }));
    pick(input, csvFile(wechatCsv(), '微信支付账单.csv'));
    expect(await screen.findByText('来源：微信支付 · 识别 1 笔')).toBeVisible();
    expect(screen.getByText('来源：支付宝 · 识别 2 笔')).toBeVisible();
    expect(importWrites('/v1/ledger/imports')).toHaveLength(2);
    expect(screen.getByRole('button', { name: '确认导入 1 份' })).toBeEnabled();
  });

  it('加密 ZIP 在本机输入解压码，错误可原地重试，只把选中的 CSV 发给账本', async () => {
    const password = '246810';
    const zip = makeZip([{ name: '支付宝交易明细(20261101-20261130).csv', data: alipayCsv() }], { password });
    openLedger();
    pick(await screen.findByLabelText('账单文件'), zipFile(zip, 'alipay-bill.zip'));

    const field = await screen.findByLabelText('alipay-bill.zip 的解压码');
    fireEvent.change(field, { target: { value: '000000' } });
    fireEvent.click(screen.getByRole('button', { name: '解压' }));
    expect(await screen.findByText('解压码不对，请重新输入')).toBeVisible();
    expect(screen.getByLabelText('alipay-bill.zip 的解压码')).toHaveValue('');

    fireEvent.change(screen.getByLabelText('alipay-bill.zip 的解压码'), { target: { value: password } });
    fireEvent.click(screen.getByRole('button', { name: '解压' }));
    expect(await screen.findByText('来源：支付宝 · 识别 2 笔')).toBeVisible();
    expect(screen.getByText('来自压缩包 alipay-bill.zip')).toBeVisible();

    const sent = importWrites('/v1/ledger/imports');
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0].body).fileName).toBe('支付宝交易明细(20261101-20261130).csv');
    expect(requests.every(r => !JSON.stringify(r).includes(password))).toBe(true);
    expect(storageText()).not.toContain(password);
  });

  it('压缩包里有多份账单时由本人选一份；暂不支持的加密方式提示先解压', async () => {
    const zip = makeZip([
      { name: '支付宝交易明细.csv', data: alipayCsv() },
      { name: '微信支付账单.csv', data: wechatCsv() },
    ]);
    openLedger();
    const input = await screen.findByLabelText('账单文件');
    pick(input, zipFile(zip, 'bills.zip'));
    expect(await screen.findByText('压缩包里有 2 份账单，选一份导入')).toBeVisible();
    expect(importWrites('/v1/ledger/imports')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: '微信支付账单.csv' }));
    expect(await screen.findByText('来源：微信支付 · 识别 1 笔')).toBeVisible();

    pick(input, zipFile(makeZip([{ name: 'wechat.xlsx', data: 'x' }], { aes: true }), 'wechat-aes.zip'));
    expect(await screen.findByRole('alert')).toHaveTextContent('请先在「文件」App 中解压，再选择其中的 CSV 或 XLSX 账单');
  });

  it('官方汇总对不上的文件不能选入，确认只提交其余文件', async () => {
    openLedger();
    pick(await screen.findByLabelText('账单文件'), csvFile(alipayCsv(), '支付宝交易明细.csv'), csvFile(wechatMismatchCsv(), '微信支付账单.csv'));
    const wechat = within(await waitFor(() => card('微信支付账单.csv')));
    expect(await wechat.findByRole('alert')).toHaveTextContent('¥0.01');
    expect(wechat.getByRole('checkbox', { name: '选入本次导入' })).toBeDisabled();
    expect(wechat.getByText('核对有差异')).toBeVisible();
    await screen.findByText('来源：支付宝 · 识别 2 笔');
    fireEvent.click(screen.getByRole('button', { name: '确认导入 1 份' }));
    expect(await screen.findByText('已导入 1 份，另有 1 份未导入：支付宝新增 2 笔')).toBeVisible();
    expect(importWrites('/confirm')).toHaveLength(1);
    expect(await novemberExpense()).toBe(14200 + 3645);
  });

  it('一份成功、一份回包丢失：保留成功回执，只重试待核对的那一份且不重复入账', async () => {
    let dropped = false;
    intercept = (url, method) => {
      if (method !== 'POST' || !url.endsWith('/confirm') || dropped) return;
      if (url.split('/')[4] === previews.find(p => p.source === 'wechatpay')?.id) { dropped = true; return 'drop'; }
    };
    const previews = [];
    const original = globalThis.fetch;
    vi.stubGlobal('fetch', async (url, init) => {
      const response = await original(url, init);
      if (url === '/v1/ledger/imports') previews.push(await response.clone().json());
      return response;
    });

    openLedger();
    pick(await screen.findByLabelText('账单文件'), csvFile(alipayCsv(), '支付宝交易明细.csv'), csvFile(wechatCsv(), '微信支付账单.csv'));
    await screen.findByText('来源：微信支付 · 识别 1 笔');
    await screen.findByText('来源：支付宝 · 识别 2 笔');
    optIn('微信支付账单.csv');
    fireEvent.click(screen.getByRole('button', { name: '确认导入 2 份' }));

    expect(await screen.findByText('已导入 1 份，1 份结果待核对：支付宝新增 2 笔')).toBeVisible();
    expect(await novemberExpense()).toBe(14200 + 3645 + 1550);
    const wechat = within(card('微信支付账单.csv'));
    expect(wechat.getByText('结果待核对')).toBeVisible();
    expect(wechat.getByText(/重新核对不会重复入账/)).toBeVisible();

    fireEvent.click(wechat.getByRole('button', { name: '重新核对' }));
    expect(await screen.findByText('已导入 2 份账单：支付宝新增 2 笔，微信支付新增 1 笔')).toBeVisible();
    const confirms = importWrites('/confirm');
    expect(confirms).toHaveLength(3);
    expect(confirms[2].path).toBe(confirms[1].path);
    expect(confirms[2].headers['Idempotency-Key']).toBe(confirms[1].headers['Idempotency-Key']);
    expect(confirms.filter(r => r.path === confirms[0].path)).toHaveLength(1);
    expect(await novemberExpense()).toBe(14200 + 3645 + 1550);
  });

  it('放弃回包丢失后只能核对原放弃操作，不会误提交', async () => {
    let dropped = false;
    intercept = url => {
      if (url.endsWith('/discard') && !dropped) { dropped = true; return 'drop'; }
    };
    openLedger();
    pick(await screen.findByLabelText('账单文件'), csvFile(alipayCsv(), '支付宝.csv'));
    fireEvent.click(await screen.findByRole('button', { name: '放弃导入' }));
    expect(await screen.findByText('放弃结果待核对，网络恢复后重新核对。')).toBeVisible();
    expect(screen.queryByRole('button', { name: '确认导入' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重新核对' }));
    expect(await screen.findByText('已放弃')).toBeVisible();
    const attempts = importWrites('/discard');
    expect(attempts).toHaveLength(2);
    expect(attempts[0].path).toBe(attempts[1].path);
    expect(attempts[0].headers['Idempotency-Key']).toBe(attempts[1].headers['Idempotency-Key']);
    expect(importWrites('/confirm')).toHaveLength(0);
    expect(await novemberExpense()).toBe(14200);
  });

  it('无官方汇总且全为跳过项时可展开核对并取得零笔回执', async () => {
    openLedger();
    const skipped = wechatCsv().replace('支付成功', '交易关闭');
    pick(await screen.findByLabelText('账单文件'), csvFile(skipped, '无入账项.csv'));
    expect(await screen.findByText('预计新增 0 笔 · 重复 0 笔')).toBeVisible();
    expect(screen.getByRole('checkbox', { name: '选入本次导入' })).toBeDisabled();
    optIn('无入账项.csv');
    fireEvent.click(screen.getByRole('button', { name: '确认导入' }));
    expect(await screen.findByText('已导入 0 笔 · 重复 0 笔')).toBeVisible();
    expect(await novemberExpense()).toBe(14200);
  });

  it('预览回包丢失时显示结果待核对，用原键重试得到同一份预览', async () => {
    let dropped = false;
    intercept = (url, method) => {
      if (method === 'POST' && url === '/v1/ledger/imports' && !dropped) { dropped = true; return 'drop'; }
    };
    openLedger();
    pick(await screen.findByLabelText('账单文件'), csvFile(alipayCsv(), '支付宝交易明细.csv'));
    expect(await screen.findByText('结果待核对')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '重新核对' }));
    expect(await screen.findByText('来源：支付宝 · 识别 2 笔')).toBeVisible();
    const sent = importWrites('/v1/ledger/imports');
    expect(sent).toHaveLength(2);
    expect(sent[1].headers['Idempotency-Key']).toBe(sent[0].headers['Idempotency-Key']);
    expect(sent[1].body).toBe(sent[0].body);
  });

  it('关闭或登出时清掉已选文件、解压码表单与预览，不写入浏览器存储', async () => {
    const zip = makeZip([{ name: '支付宝交易明细.csv', data: alipayCsv() }], { password: '112233' });
    openLedger();
    const input = await screen.findByLabelText('账单文件');
    pick(input, zipFile(zip, 'alipay-bill.zip'));
    await screen.findByLabelText('alipay-bill.zip 的解压码');
    act(() => { window.dispatchEvent(new Event('stonehouse-session-expired')); });
    await waitFor(() => expect(screen.queryByRole('region', { name: '导入账单' })).toBeNull());

    pick(input, csvFile(alipayCsv(), '支付宝交易明细.csv'));
    await screen.findByText('来源：支付宝 · 识别 2 笔');
    fireEvent.click(screen.getByRole('button', { name: '关闭导入' }));
    expect(screen.queryByRole('region', { name: '导入账单' })).toBeNull();
    expect(storageText()).not.toMatch(/alipay-bill|支付宝交易明细|虚构小馆/);
  });

  it('助手面板未配置模型也能导入两份账单，全程不调用对话或模型', async () => {
    openWorkbench('/finance');
    fireEvent.click(await screen.findByRole('button', { name: '打开 Stone House AI 助手' }));
    const panel = within(await screen.findByRole('dialog', { name: 'Stone House AI 助手' }));
    expect(await panel.findByText(/还没有配置模型密钥|模型暂时不可用/)).toBeVisible();

    fireEvent.click(panel.getByRole('button', { name: '导入账单' }));
    pick(panel.getByLabelText('账单文件'), csvFile(alipayCsv(), '支付宝交易明细.csv'), csvFile(wechatCsv(), '微信支付账单.csv'));
    expect(await panel.findByText('来源：支付宝 · 识别 2 笔')).toBeVisible();
    expect(await panel.findByText('来源：微信支付 · 识别 1 笔')).toBeVisible();
    optIn('微信支付账单.csv');
    fireEvent.click(panel.getByRole('button', { name: '确认导入 2 份' }));
    expect(await panel.findByText('已导入 2 份账单：支付宝新增 2 笔，微信支付新增 1 笔')).toBeVisible();
    expect(await novemberExpense()).toBe(14200 + 3645 + 1550);

    // Nothing about the import went to the assistant conversation, the model or storage.
    expect(requests.filter(r => r.path.startsWith('/v1/ai/') && r.method !== 'GET')).toEqual([]);
    expect(requests.filter(r => r.path.startsWith('/v1/ai/')).every(r => !String(r.body ?? '').includes('支付宝'))).toBe(true);
    expect(storageText()).not.toMatch(/支付宝交易明细|微信支付账单|虚构小馆|contentBase64/);

    fireEvent.click(panel.getByRole('button', { name: /^查看\d{4} 年/ }));
    expect(await screen.findByRole('heading', { name: '账本', level: 1 })).toBeVisible();

    // Closing the panel clears the import; reopening starts empty.
    fireEvent.click(await screen.findByRole('button', { name: '打开 Stone House AI 助手' }));
    const reopened = within(await screen.findByRole('dialog', { name: 'Stone House AI 助手' }));
    expect(reopened.queryByRole('region', { name: '导入账单' })).toBeNull();
    expect(requests.filter(r => r.path === '/v1/ai/assistant/turn')).toEqual([]);
  });
});
