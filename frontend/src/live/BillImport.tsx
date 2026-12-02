import { useEffect, useRef, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import type { paths } from '../../../contracts/api-types';
import { ApiError, actionKey, invalidate, write } from './api';
import { Badge, Button, Checkbox, Disclosure, IconButton, type BadgeTone } from '../components/ui';
import { centsLabel } from '../components/viz/geometry';
import type { BillFile } from './billZip';
import './BillImport.css';

type Preview = paths['/v1/ledger/imports']['post']['responses'][201]['content']['application/json'];
type Payload = { fileName: string; contentBase64: string };
type Stage =
  | 'reading' | 'password' | 'unzipping' | 'choose' | 'previewing' | 'preview_unknown'
  | 'ready' | 'confirming' | 'confirm_unknown' | 'done' | 'discarding' | 'discard_unknown' | 'discarded' | 'failed';

interface Item {
  id: string;
  label: string;
  archive: string | null;
  stage: Stage;
  error: string;
  candidates: string[];
  preview: Preview | null;
  picked: boolean;
  inspected: boolean;
  /** Retry keys: one per file and per write action, reused only when the same request is sent again. */
  keys: { preview: string; confirm: string; discard: string };
}

/** Bytes, Base64 and archive contents stay here, outside React state, and are dropped on close or logout. */
interface Secret { zip?: Uint8Array; candidates?: BillFile[]; payload?: Payload }

const MAX_BILL_BYTES = 10 * 1024 * 1024;
/** Twelve monthly exports make a year. */
const MAX_ITEMS = 12;

export interface LedgerView { period: 'month' | 'quarter' | 'year'; anchor: string; label: string }

/** The smallest month / quarter / year that holds every imported file (each preview names its own). */
export function coveringView(previews: Preview[]): LedgerView | null {
  const spans = previews.map(p => p.coverage).filter((c): c is NonNullable<Preview['coverage']> => !!c);
  if (!spans.length) return null;
  const views = previews.map(p => p.suggestedView).filter((v): v is LedgerView => !!v);
  if (views.length === spans.length && views.every(v => v.period === views[0]!.period && v.anchor === views[0]!.anchor)) return views[0]!;
  const from = spans.map(c => c.from).sort()[0]!;
  const to = spans.map(c => c.to).sort().at(-1)!;
  const quarter = (d: string) => `${d.slice(0, 4)}-Q${Math.ceil(Number(d.slice(5, 7)) / 3)}`;
  if (from.slice(0, 7) === to.slice(0, 7)) return { period: 'month', anchor: from.slice(0, 7), label: `${from.slice(0, 4)} 年 ${Number(from.slice(5, 7))} 月` };
  if (quarter(from) === quarter(to)) return { period: 'quarter', anchor: quarter(to), label: `${to.slice(0, 4)} 年第 ${quarter(to).slice(6)} 季度` };
  return { period: 'year', anchor: to.slice(0, 4), label: `${to.slice(0, 4)} 年` };
}

function coverageLine(c: NonNullable<Preview['coverage']>) {
  const months = c.months.length > 1 && c.months.length <= 12 ? ' · ' + c.months.map(m => `${Number(m.month.slice(5))} 月 ${m.count} 笔`).join('，') : '';
  return `账单时间：${c.label}${months}`;
}
export const BILL_ACCEPT = '.csv,.xlsx,.zip,text/csv,text/comma-separated-values,application/zip,application/x-zip-compressed,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const official = (p: Preview | null) => !!p?.reconciliation?.hasOfficialSummary && p.reconciliation.matched;
const mismatched = (p: Preview | null) => !!p?.reconciliation?.hasOfficialSummary && !p.reconciliation.matched;
const uncertain = (e: unknown) => !(e instanceof ApiError) || e.status === 0 || e.status === 408 || e.status >= 500 || e.code === 'IDEMPOTENCY_IN_PROGRESS';
const message = (e: unknown, fallback: string) => e instanceof Error && e.message ? e.message : fallback;

function readBytes(file: File) {
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => reader.result instanceof ArrayBuffer ? resolve(new Uint8Array(reader.result)) : reject(new Error('文件读取失败'));
    reader.onerror = () => reject(new Error('文件读取失败'));
    reader.readAsArrayBuffer(file);
  });
}

function toBase64(bytes: Uint8Array) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function fromPreview(p: Preview): Partial<Item> {
  return {
    preview: p, label: p.fileName, error: '',
    stage: p.status === 'previewed' ? 'ready' : p.status === 'confirmed' ? 'done' : 'discarded',
    picked: p.status === 'previewed' && official(p),
  };
}

function badge(item: Item): [string, BadgeTone] {
  switch (item.stage) {
    case 'password': return ['需要解压码', 'warn'];
    case 'choose': return ['选择账单', 'neutral'];
    case 'preview_unknown': case 'confirm_unknown': case 'discard_unknown': return ['结果待核对', 'warn'];
    case 'ready': return mismatched(item.preview) ? ['核对有差异', 'danger'] : official(item.preview) ? ['已核对', 'ok'] : ['待你核对', 'neutral'];
    case 'done': return ['已导入', 'ok'];
    case 'discarded': return ['已放弃', 'neutral'];
    case 'failed': return ['未能读取', 'danger'];
    case 'confirming': return ['正在导入…', 'neutral'];
    case 'discarding': return ['正在放弃…', 'neutral'];
    case 'unzipping': return ['正在解压…', 'neutral'];
    case 'previewing': return ['正在预览…', 'neutral'];
    default: return ['正在读取…', 'neutral'];
  }
}

/**
 * Owner-initiated bill import (any span: a month, a quarter, a year) shared by the ledger page and the assistant panel.
 * It only talks to the ledger import endpoints: nothing here reaches the assistant conversation, the model or browser storage.
 */
export function useBillImport({ onViewLedger, card = false }: { onViewLedger: (view: LedgerView | null) => void; card?: boolean }) {
  const [items, setItems] = useState<Item[]>([]);
  const [confirming, setConfirming] = useState(false);
  const [notice, setNotice] = useState('');
  const input = useRef<HTMLInputElement | null>(null);
  const mode = useRef<'replace' | 'add'>('replace');
  const secrets = useRef(new Map<string, Secret>());
  const epoch = useRef(0);
  const latest = useRef(items);
  latest.current = items;

  const secret = (id: string) => {
    let value = secrets.current.get(id);
    if (!value) secrets.current.set(id, value = {});
    return value;
  };
  const update = (id: string, patch: Partial<Item>, run: number) => {
    if (run !== epoch.current) return;
    setItems(list => list.map(item => item.id === id ? { ...item, ...patch } : item));
  };

  function reset() {
    epoch.current++;
    secrets.current.clear();
    setItems([]);
    setConfirming(false);
    setNotice('');
    if (input.current) input.current.value = '';
  }

  // Logout or an expired session: drop files, archive contents and previews at once.
  useEffect(() => {
    window.addEventListener('stonehouse-session-expired', reset);
    return () => { window.removeEventListener('stonehouse-session-expired', reset); reset(); };
  }, []);

  function pick(add = false) {
    mode.current = add ? 'add' : 'replace';
    input.current?.click();
  }

  function addFiles(files: File[]) {
    if (!files.length) return;
    const add = mode.current === 'add';
    if (!add) reset();
    const run = epoch.current;
    const room = MAX_ITEMS - (add ? latest.current.length : 0);
    setNotice(files.length > room ? `一次最多导入 ${MAX_ITEMS} 份账单，多出的文件没有加入` : '');
    const fresh = files.slice(0, Math.max(0, room)).map(file => ({
      file,
      item: {
        id: actionKey(), label: file.name, archive: null, stage: 'reading', error: '', candidates: [], preview: null, picked: false, inspected: false,
        keys: { preview: actionKey(), confirm: actionKey(), discard: actionKey() },
      } satisfies Item,
    }));
    setItems(list => [...(add ? list : []), ...fresh.map(f => f.item)]);
    fresh.forEach(({ file, item }) => void load(item, file, run));
  }

  async function load(item: Item, file: File, run: number) {
    try {
      const lower = file.name.toLowerCase();
      if (file.size === 0) throw new Error('账单文件为空，请重新选择');
      if (lower.endsWith('.xls')) throw new Error('暂不支持旧版 .xls 文件，请直接导入微信支付原始导出的 .xlsx 或 .csv 账单');
      if (file.size > MAX_BILL_BYTES) throw new Error('账单文件超过 10 MB，请缩小导出时间范围后重试');
      if (lower.endsWith('.zip')) {
        const [bytes, zip] = await Promise.all([readBytes(file), import('./billZip')]);
        const summary = zip.inspectZip(bytes);
        if (run !== epoch.current) return;
        secret(item.id).zip = bytes;
        update(item.id, { archive: file.name }, run);
        if (summary.encrypted) update(item.id, { stage: 'password' }, run);
        else await unzip(item, '', run);
        return;
      }
      const bytes = await readBytes(file);
      await preview(item, { fileName: file.name, contentBase64: toBase64(bytes) }, run);
    } catch (e) {
      update(item.id, { stage: 'failed', error: message(e, '文件读取失败') }, run);
    }
  }

  async function unzip(item: Item, password: string, run: number) {
    const bytes = secrets.current.get(item.id)?.zip;
    if (!bytes) return;
    update(item.id, { stage: 'unzipping', error: '' }, run);
    try {
      const zip = await import('./billZip');
      try {
        const files = await zip.extractBills(bytes, password);
        if (run !== epoch.current) return;
        const held = secret(item.id);
        held.zip = undefined;
        if (files.length === 1) await preview(item, { fileName: files[0]!.name, contentBase64: toBase64(files[0]!.bytes) }, run);
        else {
          held.candidates = files;
          update(item.id, { stage: 'choose', candidates: files.map(f => f.name) }, run);
        }
      } catch (e) {
        if (e instanceof zip.ZipError && e.kind === 'wrong_password') {
          update(item.id, { stage: 'password', error: password ? '解压码不对，请重新输入' : '' }, run);
        } else throw e;
      }
    } catch (e) {
      secrets.current.delete(item.id);
      update(item.id, { stage: 'failed', error: message(e, '压缩包无法读取') }, run);
    }
  }

  function choose(item: Item, index: number) {
    const held = secrets.current.get(item.id);
    const file = held?.candidates?.[index];
    if (!held || !file) return;
    held.candidates = undefined;
    void preview(item, { fileName: file.name, contentBase64: toBase64(file.bytes) }, epoch.current);
  }

  async function preview(item: Item, payload: Payload, run: number) {
    if (run !== epoch.current) return;
    secret(item.id).payload = payload;
    update(item.id, { stage: 'previewing', label: payload.fileName, candidates: [], error: '' }, run);
    try {
      const result = await write<Preview>('POST', '/v1/ledger/imports', payload, { key: item.keys.preview, refresh: false });
      if (run !== epoch.current) return;
      secrets.current.delete(item.id);
      update(item.id, fromPreview(result), run);
    } catch (e) {
      if (uncertain(e)) return update(item.id, { stage: 'preview_unknown', error: '' }, run);
      secrets.current.delete(item.id);
      const text = e instanceof ApiError && e.status === 413 ? '账单文件太大，请缩小导出时间范围后重试' : message(e, '账单无法识别');
      update(item.id, { stage: 'failed', error: text }, run);
    }
  }

  async function confirmOne(item: Item, run: number) {
    if (!item.preview) return false;
    update(item.id, { stage: 'confirming', error: '' }, run);
    try {
      const result = await write<Preview>('POST', '/v1/ledger/imports/' + item.preview.id + '/confirm', undefined, { key: item.keys.confirm, refresh: false });
      update(item.id, fromPreview(result), run);
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.code === 'BILL_RECONCILIATION_MISMATCH') {
        const reconciliation = item.preview.reconciliation;
        update(item.id, {
          stage: 'ready', picked: false, error: e.message,
          preview: { ...item.preview, reconciliation: reconciliation ? { ...reconciliation, hasOfficialSummary: true, matched: false } : reconciliation },
        }, run);
      } else if (e instanceof ApiError && e.code === 'IMPORT_DISCARDED') {
        update(item.id, { stage: 'discarded', picked: false, error: '这份账单已放弃，请重新选择文件' }, run);
      } else if (uncertain(e)) {
        update(item.id, { stage: 'confirm_unknown', error: '' }, run);
      } else {
        update(item.id, { stage: 'ready', error: message(e, '导入未完成，请重试') }, run);
      }
      return false;
    }
  }

  async function confirmAll() {
    if (confirming) return;
    const run = epoch.current;
    const targets = latest.current.filter(item => item.stage === 'ready' && item.picked && !mismatched(item.preview));
    if (!targets.length) return;
    setConfirming(true);
    let wrote = false;
    for (const item of targets) {
      if (run !== epoch.current) break;
      wrote = await confirmOne(item, run) || wrote;
    }
    if (run !== epoch.current) return;
    setConfirming(false);
    if (wrote) invalidate();
  }

  async function retry(item: Item) {
    const run = epoch.current;
    if (item.stage === 'preview_unknown') {
      const payload = secrets.current.get(item.id)?.payload;
      if (payload) await preview(item, payload, run);
    } else if (item.stage === 'confirm_unknown') {
      if (await confirmOne(item, run)) invalidate();
    } else if (item.stage === 'discard_unknown') {
      await discard(item);
    }
  }

  async function discard(item: Item) {
    if (!item.preview) return;
    const run = epoch.current;
    update(item.id, { stage: 'discarding', picked: false, error: '' }, run);
    try {
      const result = await write<Preview>('POST', '/v1/ledger/imports/' + item.preview.id + '/discard', undefined, { key: item.keys.discard, refresh: false });
      update(item.id, fromPreview(result), run);
    } catch (e) {
      if (uncertain(e)) update(item.id, { stage: 'discard_unknown' }, run);
      else update(item.id, { stage: 'ready', error: message(e, '放弃未完成，请重试') }, run);
    }
  }

  const setPicked = (item: Item, picked: boolean) => setItems(list => list.map(it => it.id === item.id ? { ...it, picked } : it));
  const inspect = (item: Item) => { if (!item.inspected) setItems(list => list.map(it => it.id === item.id ? { ...it, inspected: true } : it)); };

  const ready = items.filter(item => item.stage === 'ready' || item.stage === 'confirming');
  const toSubmit = items.filter(item => item.stage === 'ready' && item.picked && !mismatched(item.preview)).length;
  const done = items.filter(item => item.stage === 'done' && item.preview);
  const awaiting = items.filter(item => item.stage === 'confirm_unknown' || item.stage === 'confirming').length;
  const remaining = items.length - done.length - awaiting;
  const busy = confirming || items.some(item => ['reading', 'unzipping', 'previewing', 'discarding'].includes(item.stage));
  const landing = coveringView(done.map(item => item.preview!));

  const view: ReactNode = <>
    <label className="sr-only">账单文件
      <input ref={input} type="file" multiple accept={BILL_ACCEPT} tabIndex={-1}
        onChange={e => { const files = Array.from(e.target.files ?? []); e.target.value = ''; addFiles(files); }} />
    </label>
    {items.length > 0 && <section className={'bill-import' + (card ? ' viz-card' : '')} aria-label="导入账单">
      <div className="bill-import-head">
        <h2 className="bill-import-title">导入账单</h2>
        <div className="bill-import-tools">
          {items.length < MAX_ITEMS && <Button size="sm" variant="ghost" disabled={confirming} onClick={() => pick(true)}>再添加一份</Button>}
          <IconButton icon={X} size="sm" label="关闭导入" onClick={reset} />
        </div>
      </div>
      <p className="bill-import-note">支持支付宝 CSV、微信支付 XLSX / CSV 与官方 ZIP，一个月、一个季度或一整年都可以，一次最多 {MAX_ITEMS} 份。请直接选择原始文件，勿用 Excel 另存，以免长交易单号丢失精度。</p>
      {notice && <p className="bill-import-note" role="status">{notice}</p>}
      <ul className="bill-import-list">
        {items.map(item => <BillCard key={item.id} item={item} busy={confirming}
          onPassword={pw => void unzip(item, pw, epoch.current)} onChoose={index => choose(item, index)}
          onRetry={() => void retry(item)} onDiscard={() => void discard(item)}
          onPick={picked => setPicked(item, picked)} onInspect={() => inspect(item)} />)}
      </ul>
      {ready.length > 0 && <div className="bill-import-actions">
        <Button variant="primary" busy={confirming} disabled={!toSubmit || busy} onClick={() => void confirmAll()}>
          {items.length > 1 ? `确认导入 ${toSubmit} 份` : '确认导入'}
        </Button>
        {items.length > 1 && <span className="bill-import-meta">只提交勾选的账单，每份单独入账</span>}
      </div>}
      {done.length > 0 && <div className="bill-import-receipt">
        <p>已导入 {done.length} 份{done.length === items.length ? '账单' : ''}{awaiting > 0 && `，${awaiting} 份结果待核对`}{remaining > 0 && `，另有 ${remaining} 份未导入`}：
          {done.map(item => `${item.preview!.sourceLabel}新增 ${item.preview!.newCount} 笔`).join('，')}</p>
        <Button size="sm" onClick={() => onViewLedger(landing)}>{landing ? `查看${landing.label}` : '查看账本'}</Button>
      </div>}
    </section>}
  </>;

  const add = (files: File[]) => { mode.current = 'replace'; addFiles(files); };
  return { pick: () => pick(false), add, reset, active: items.length > 0, items, view };
}

function BillCard({ item, busy, onPassword, onChoose, onRetry, onDiscard, onPick, onInspect }: {
  item: Item; busy: boolean; onPassword: (password: string) => void; onChoose: (index: number) => void;
  onRetry: () => void; onDiscard: () => void; onPick: (picked: boolean) => void; onInspect: () => void;
}) {
  const [label, tone] = badge(item);
  const pendingMessage = {
    preview_unknown: '预览结果待核对，网络恢复后重新核对。',
    confirm_unknown: '导入结果待核对，重新核对不会重复入账。',
    discard_unknown: '放弃结果待核对，网络恢复后重新核对。',
  } as const;
  const p = item.preview;
  const reconciliation = p?.reconciliation;
  const mismatch = mismatched(p);
  const matched = official(p);
  const totalPrefix = p?.status === 'confirmed' ? '入账' : '预计';
  const showTotals = p && (p.status === 'previewed' || p.status === 'confirmed');
  const sums = reconciliation?.hasOfficialSummary ? reconciliation.official : null;
  const fileTotals = sums && [
    sums.expenseCents !== null ? `支出${sums.expenseCount !== null ? ` ${sums.expenseCount} 笔` : ''} ${centsLabel(sums.expenseCents)}` : '',
    sums.incomeCents !== null ? `收入${sums.incomeCount !== null ? ` ${sums.incomeCount} 笔` : ''} ${centsLabel(sums.incomeCents)}` : '',
  ].filter(Boolean).join(' · ');

  return <li className="bill-import-item" data-stage={item.stage}>
    <div className="bill-import-item-head">
      <h3>{item.label}</h3>
      <Badge tone={tone}>{label}</Badge>
    </div>
    {item.archive && item.archive !== item.label && <p className="bill-import-meta">来自压缩包 {item.archive}</p>}

    {(item.stage === 'password' || item.stage === 'unzipping') && <form className="bill-import-password" onSubmit={e => {
      e.preventDefault();
      const field = e.currentTarget.elements.namedItem('zip-password') as HTMLInputElement | null;
      const value = field?.value ?? '';
      if (field) field.value = '';
      if (value) onPassword(value);
    }}>
      <label className="field"><span className="field-label">{item.archive} 的解压码</span>
        <input name="zip-password" type="password" className="input" autoComplete="off" autoCapitalize="off" spellCheck={false}
          disabled={item.stage === 'unzipping'} onKeyDown={e => { if (e.key === 'Enter' && e.nativeEvent.isComposing) e.preventDefault(); }} /></label>
      <Button type="submit" size="sm" busy={item.stage === 'unzipping'}>解压</Button>
      <p className="bill-import-meta">解压码见支付宝或微信支付发来的账单通知，只在这台设备上用于解压。</p>
    </form>}

    {item.stage === 'choose' && <fieldset className="bill-import-choose">
      <legend>压缩包里有 {item.candidates.length} 份账单，选一份导入</legend>
      {item.candidates.map((name, index) => <Button key={name + index} size="sm" onClick={() => onChoose(index)}>{name}</Button>)}
    </fieldset>}

    {(item.stage === 'preview_unknown' || item.stage === 'confirm_unknown' || item.stage === 'discard_unknown') && <div className="bill-import-pending">
      <p>{pendingMessage[item.stage]}</p>
      <Button size="sm" onClick={onRetry}>重新核对</Button>
    </div>}

    {p && <>
      <p className="bill-import-meta">来源：{p.sourceLabel} · 识别 {p.totalRows} 笔</p>
      {p.coverage && <p className="bill-import-meta" data-coverage>{coverageLine(p.coverage)}</p>}
      <p role="status">{p.status === 'confirmed' ? '已导入' : p.status === 'discarded' ? '已放弃' : '预计新增'} {p.newCount} 笔 · 重复 {p.duplicateCount} 笔</p>
      {showTotals && <p className="bill-import-meta">{totalPrefix}支出 {p.expenseLabel}{p.incomeLabel ? ` · ${totalPrefix}收入 ${p.incomeLabel}` : ''}</p>}
      {fileTotals && <p className="bill-import-meta">账单文件合计（官方汇总）：{fileTotals}</p>}
      {matched && <p className="bill-import-meta" data-reconcile="matched">✓ {reconciliation!.summaryLabel}</p>}
      {mismatch && <div className="card-subtle" role="alert" data-reconcile="mismatch">
        <strong>⚠ {reconciliation!.summaryLabel}</strong>
        {reconciliation!.discrepancies.length > 0 && <ul>{reconciliation!.discrepancies.map((d, i) => <li key={i}>{d}</li>)}</ul>}
      </div>}
      {p.status === 'previewed' && !reconciliation?.hasOfficialSummary && <p className="bill-import-meta" data-reconcile="unavailable">
        {reconciliation?.summaryLabel ?? '文件头未包含官方收支汇总，请核对预览明细后确认'}</p>}
      {p.skipped.map(s => <p className="bill-import-meta" key={s.reason}>{s.reason} · {s.count} 笔</p>)}
      {p.status === 'previewed' && <>
        {(p.sample.length > 0 || !reconciliation?.hasOfficialSummary) && <SampleFold key={String(mismatch)} open={mismatch} onInspect={onInspect}
          summary={`查看明细（${p.sample.length > 0 ? `前 ${p.sample.length} 笔` : '0 笔'}）`}>
          {p.sample.length ? <ul>{p.sample.map((t, i) => <li key={i}>{t.title} · {t.category} · {t.amountLabel}{t.duplicate && ' · 重复'}</li>)}</ul> : <p>这份账单没有可入账的明细。</p>}
        </SampleFold>}
        <div className="bill-import-item-actions">
          <Checkbox checked={item.picked} disabled={busy || mismatch || (!matched && !item.inspected) || item.stage !== 'ready'}
            onChange={onPick}>选入本次导入</Checkbox>
          <Button size="sm" variant="ghost" disabled={busy || item.stage !== 'ready'} onClick={onDiscard}>放弃导入</Button>
        </div>
        {!matched && !mismatch && !item.inspected && <p className="bill-import-meta">这份账单没有官方汇总，展开明细核对后才能选入。</p>}
      </>}
    </>}
    {item.error && <p role="alert" className="records-error">{item.error}</p>}
  </li>;
}

/** The preview's sample rows. Starts open when totals do not reconcile; opening it, by hand or on a mismatch, counts as inspecting. */
function SampleFold({ open, onInspect, summary, children }: { open: boolean; onInspect: () => void; summary: string; children: ReactNode }) {
  useEffect(() => { if (open) onInspect(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return <Disclosure className="bill-import-details" summary={summary} defaultOpen={open} onOpenChange={next => { if (next) onInspect(); }}>{children}</Disclosure>;
}
