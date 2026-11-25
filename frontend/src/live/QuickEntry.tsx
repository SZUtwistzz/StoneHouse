import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { CalendarClock, ChevronDown, Wallet } from 'lucide-react';
import { useResource, write, type Get } from './api';
import { Button, Segmented, Sheet, Skeleton } from '../components/ui';
import { SubIcon } from '../components/viz/charts';
import { categorySlot } from '../components/viz/geometry';
import { useCreate } from './LifeUI';
import './QuickEntry.css';

const ledger = '/v1/ledger/transactions';
type Tx = Get<'/v1/ledger/transactions/{id}'>;
type Saved = Tx & { similar?: { label: string; category: string; count: number } | null };
type Categories = Get<'/v1/ledger/categories'>;
type Presets = Get<'/v1/ledger/presets'>;
type Parsed = { type: 'expense' | 'income'; amountCents: number | null; title: string; category: string; categoryReason: string; account: string; occurredAt: string; missing: string[] };
type Kind = Tx['type'];
type Field = 'type' | 'amount' | 'title' | 'category' | 'time' | 'account';

const yuanText = (cents: number) => (cents % 100 ? (cents / 100).toFixed(2) : String(cents / 100));
const toCents = (text: string) => { const v = Number(text); return Number.isFinite(v) && v > 0 ? Math.round(v * 100) : 0; };
const addDays = (date: string, n: number) => { const d = new Date(date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

/** 「今天 12:37」「昨天 19:00」「11 月 3 日 19:30」 from a Beijing ISO time. */
function timeLabel(iso: string, today: string) {
  const date = iso.slice(0, 10);
  const hm = iso.slice(11, 16);
  if (date === today) return `今天 ${hm}`;
  if (date === addDays(today, -1)) return `昨天 ${hm}`;
  if (date === addDays(today, -2)) return `前天 ${hm}`;
  const md = `${Number(date.slice(5, 7))} 月 ${Number(date.slice(8))} 日`;
  return date.slice(0, 4) === today.slice(0, 4) ? `${md} ${hm}` : `${date.slice(0, 4)} 年 ${md} ${hm}`;
}

/** Loads what the form needs, then shows it in a sheet over the ledger. */
export function QuickEntrySheet({ txId, onClose, onSaved }: { txId?: string; onClose: () => void; onSaved: (tx: Tx, again: boolean) => void }) {
  const cats = useResource<Categories>('/v1/ledger/categories');
  const presets = useResource<Presets>(txId ? null : '/v1/ledger/presets');
  const tx = useResource<Tx>(txId ? `${ledger}/${encodeURIComponent(txId)}` : null);
  const clock = useResource<Get<'/v1/health'>>('/v1/health');
  const ready = cats.data && clock.data && (txId ? tx.data : presets.data);
  const error = cats.error || clock.error || (txId ? tx.error : presets.error);
  return <Sheet title={txId ? '编辑账单' : '记一笔'} onClose={onClose}>
    {ready
      ? <QuickEntryForm key={txId ?? 'new'} cats={cats.data!} presets={presets.data} tx={tx.data ?? undefined} now={clock.data!.now} onClose={onClose} onSaved={onSaved} />
      : error ? <p role="alert" className="records-error">{error}</p> : <Skeleton lines={4} />}
  </Sheet>;
}

function QuickEntryForm({ cats, presets, tx, now, onClose, onSaved }: {
  cats: Categories; presets: Presets | null; tx?: Tx; now: string; onClose: () => void; onSaved: (tx: Tx, again: boolean) => void;
}) {
  const today = now.slice(0, 10);
  const editing = !!tx;
  const [text, setText] = useState('');
  const [type, setType] = useState<Kind>(tx?.type ?? 'expense');
  const [amount, setAmount] = useState(tx ? yuanText(tx.amountCents) : '');
  const [title, setTitle] = useState(tx?.title ?? '');
  const [category, setCategory] = useState(tx?.category ?? '');
  const [reason, setReason] = useState('');
  const [time, setTime] = useState((tx?.occurredAt ?? now).slice(0, 16));
  const [account, setAccount] = useState(tx?.account ?? '');
  const [note, setNote] = useState(tx?.note ?? '');
  const [panel, setPanel] = useState<'category' | 'time' | 'account' | null>(null);
  const [touched, setTouched] = useState<Set<Field>>(() => new Set(editing ? ['type', 'amount', 'title', 'category', 'time', 'account'] : []));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState('');
  const [similar, setSimilar] = useState<{ tx: Saved; label: string; category: string; count: number } | null>(null);
  const amountInput = useRef<HTMLInputElement | null>(null);
  const lineInput = useRef<HTMLInputElement | null>(null);
  const seq = useRef(0);
  const locked = useRef(false);
  const create = useCreate();
  const touch = (f: Field) => setTouched(prev => (prev.has(f) ? prev : new Set(prev).add(f)));
  const list = cats[type];

  // The sheet opens before this form has loaded; put the caret where typing starts.
  useEffect(() => { (editing ? amountInput : lineInput).current?.focus(); }, [editing]);
  const shownCategory = list.includes(category) ? category : list.includes('其他') ? '其他' : list[list.length - 1]!;

  // Parse the one-liner on the server (merchant memory lives there); never overwrite a field the owner has set by hand.
  useEffect(() => {
    if (editing) return;
    const value = text.trim();
    if (!value) return;
    const mine = ++seq.current;
    const timer = setTimeout(() => {
      write<Parsed>('POST', '/v1/ledger/quick-parse', { text: value, ...(touched.has('type') ? { type } : {}) }, { refresh: false })
        .then(p => {
          if (mine !== seq.current) return;
          if (!touched.has('type')) setType(p.type);
          if (!touched.has('amount')) setAmount(p.amountCents ? yuanText(p.amountCents) : '');
          if (!touched.has('title')) setTitle(p.title);
          if (!touched.has('category')) { setCategory(p.category); setReason(p.categoryReason); }
          if (!touched.has('time')) setTime(p.occurredAt.slice(0, 16));
          if (!touched.has('account') && p.account) setAccount(p.account);
        })
        .catch(() => { /* offline or slow: the fields below still work by hand */ });
    }, 200);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-parse on text or a manual type switch only
  }, [text, type, editing]);

  function resetForNext() {
    setText(''); setAmount(''); setTitle(''); setCategory(''); setReason(''); setNote(''); setPanel(null);
    setTime(now.slice(0, 16)); setTouched(new Set());
    lineInput.current?.focus();
  }

  async function save(again: boolean) {
    if (locked.current) return;
    const cents = toCents(amount);
    if (!cents) { setError('还差金额'); amountInput.current?.focus(); return; }
    setError('');
    locked.current = true;
    setBusy(true);
    const body = {
      type, amountCents: cents, category: shownCategory, title: (title.trim() || shownCategory).slice(0, 60), account: account.trim().slice(0, 40), note,
      occurredAt: tx && time === tx.occurredAt.slice(0, 16) ? tx.occurredAt : `${time}:00+08:00`,
    };
    try {
      if (tx) {
        const next = await write<Saved>('PUT', `${ledger}/${tx.id}`, body, { version: tx.version });
        if (next.similar) setSimilar({ tx: next, ...next.similar });
        else onSaved(next, false);
      } else {
        const next = await create<Tx>(ledger, body);
        if (again) {
          setSaved(`已记下 ${next.title} ${next.amountYuanLabel}`);
          resetForNext();
          onSaved(next, true);
        } else onSaved(next, false);
      }
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : '没有保存成功，请重试');
    } finally { locked.current = false; setBusy(false); }
  }

  async function applyToSimilar() {
    if (!similar) return;
    setBusy(true);
    try {
      await write('POST', `${ledger}/${similar.tx.id}/apply-category`);
      onSaved(similar.tx, false);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : '没有改成功，请重试');
      setBusy(false);
    }
  }

  // Enter submits from any single-line field, except while an IME is still composing.
  function onKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    if (event.key !== 'Enter') return;
    if (event.nativeEvent.isComposing || event.keyCode === 229) { event.preventDefault(); return; }
    if ((event.target as HTMLElement).tagName === 'TEXTAREA') return;
    event.preventDefault();
    void save(event.metaKey || event.ctrlKey);
  }

  if (similar) return <div className="qe-similar" role="status">
    <p>已记住：以后「{similar.label}」都归为<strong>{similar.category}</strong>。</p>
    <p className="qe-muted">还有 {similar.count} 笔同一商户的记录不是{similar.category}，要一起改吗？金额不会变。</p>
    {error && <p role="alert" className="records-error">{error}</p>}
    <div className="qe-actions">
      <Button variant="ghost" disabled={busy} onClick={() => onSaved(similar.tx, false)}>先不用</Button>
      <Button variant="primary" busy={busy} onClick={() => void applyToSimilar()}>一起改 {similar.count} 笔</Button>
    </div>
  </div>;

  return <form className="qe" onSubmit={(e: FormEvent) => { e.preventDefault(); void save(false); }} onKeyDown={onKeyDown}>
    <div className="qe-top">
      <Segmented<Kind> size="sm" label="收支" value={type} onChange={v => { touch('type'); setType(v); if (!cats[v].includes(category)) { setCategory(''); setTouched(prev => { const n = new Set(prev); n.delete('category'); return n; }); } }}
        options={[{ value: 'expense', label: '支出' }, { value: 'income', label: '收入' }]} />
      {saved && <span className="qe-saved" role="status">{saved}</span>}
    </div>

    {!editing && <input ref={lineInput} data-autofocus className="qe-line" value={text} maxLength={200} aria-label="一句话记一笔"
      placeholder="午饭 麦当劳 32 微信" autoComplete="off" enterKeyHint="done" onChange={e => setText(e.target.value)} />}

    <div className="qe-card">
      <div className="qe-amount">
        <span className="qe-currency" aria-hidden="true">{type === 'expense' ? '−¥' : '+¥'}</span>
        <input ref={amountInput} aria-label="金额（元）" inputMode="decimal" placeholder="0" value={amount} aria-invalid={error === '还差金额' || undefined}
          onChange={e => { touch('amount'); setAmount(e.target.value.replace(/[^\d.]/g, '').replace(/^(\d*\.\d{0,2}).*$/, '$1')); }} />
      </div>
      {error === '还差金额' && <p className="qe-hint" role="alert">还差金额</p>}
      <input className="qe-title" value={title} maxLength={60} aria-label="标题" placeholder={`买了什么（不填就记为「${shownCategory}」）`}
        onChange={e => { touch('title'); setTitle(e.target.value); }} />

      <div className="qe-chips">
        <button type="button" className="qe-chip" aria-expanded={panel === 'category'} onClick={() => setPanel(p => (p === 'category' ? null : 'category'))}>
          <SubIcon name={shownCategory} slot={categorySlot(shownCategory)} size="sm" /><span>{shownCategory}</span><ChevronDown size={13} aria-hidden="true" />
          <span className="sr-only">，更改分类</span>
        </button>
        <button type="button" className="qe-chip" aria-expanded={panel === 'time'} onClick={() => setPanel(p => (p === 'time' ? null : 'time'))}>
          <CalendarClock size={14} aria-hidden="true" /><span className="tabular">{timeLabel(time, today)}</span><ChevronDown size={13} aria-hidden="true" />
          <span className="sr-only">，更改时间</span>
        </button>
        <button type="button" className="qe-chip" aria-expanded={panel === 'account'} onClick={() => setPanel(p => (p === 'account' ? null : 'account'))}>
          <Wallet size={14} aria-hidden="true" /><span>{account || '账户'}</span><ChevronDown size={13} aria-hidden="true" />
          <span className="sr-only">，更改账户</span>
        </button>
      </div>
      {reason && !touched.has('category') && !editing && <p className="qe-muted">
        {reason === '按你以前的记录' ? '分类按你以前的记录' : reason === '没有认出' ? '没认出分类，点上面的分类选一个' : '分类是按名字猜的，点一下就能改'}</p>}

      {panel === 'category' && <div className="qe-cats" role="radiogroup" aria-label="分类">
        {list.map(c => <button key={c} type="button" role="radio" aria-checked={c === shownCategory} className="qe-cat"
          onClick={() => { touch('category'); setCategory(c); setPanel(null); }}>
          <SubIcon name={c} slot={categorySlot(c)} size="sm" /><span>{c}</span></button>)}
      </div>}

      {panel === 'time' && <div className="qe-panel">
        <div className="qe-quick">{[['今天', 0], ['昨天', -1], ['前天', -2]].map(([label, n]) => {
          const date = addDays(today, n as number);
          return <button key={label} type="button" className="qe-pill" aria-pressed={time.slice(0, 10) === date}
            onClick={() => { touch('time'); setTime(`${date}T${n === 0 && time.slice(0, 10) !== today ? now.slice(11, 16) : time.slice(11, 16)}`); }}>{label}</button>;
        })}</div>
        <label className="qe-field"><span>精确时间</span>
          <input className="input" type="datetime-local" value={time} onChange={e => { if (e.target.value) { touch('time'); setTime(e.target.value); } }} /></label>
      </div>}

      {panel === 'account' && <div className="qe-panel">
        {(presets?.accounts.length ?? 0) > 0 && <div className="qe-quick">{presets!.accounts.map(a => <button key={a} type="button" className="qe-pill" aria-pressed={a === account}
          onClick={() => { touch('account'); setAccount(a); setPanel(null); }}>{a}</button>)}</div>}
        <label className="qe-field"><span>其他账户</span>
          <input className="input" value={account} maxLength={40} placeholder="比如 校园卡" onChange={e => { touch('account'); setAccount(e.target.value); }} /></label>
      </div>}
    </div>

    {!editing && (presets?.recent.length ?? 0) > 0 && !text && <div className="qe-recent">
      <span className="qe-muted">常记</span>
      {presets!.recent.map(r => <button key={r.type + r.title} type="button" className="qe-pill" onClick={() => {
        setText(''); setType(r.type); setAmount(yuanText(r.amountCents)); setTitle(r.title); setCategory(r.category); setAccount(r.account); setReason('');
        setTouched(new Set<Field>(['type', 'amount', 'title', 'category', 'account'])); amountInput.current?.focus();
      }}>{r.title} <span className="tabular">{r.amountLabel.replace(/\.00$/, '')}</span></button>)}
    </div>}

    <details className="qe-more" open={!!note || undefined}>
      <summary>备注</summary>
      <textarea className="textarea" value={note} maxLength={500} aria-label="备注" onChange={e => setNote(e.target.value)} />
    </details>

    {error && error !== '还差金额' && <p role="alert" className="records-error">{error}</p>}
    <div className="qe-actions">
      {editing
        ? <Button variant="ghost" onClick={onClose}>取消</Button>
        : <Button variant="ghost" disabled={busy} onClick={() => void save(true)}>记下并再记一笔</Button>}
      <Button type="submit" variant="primary" busy={busy}>{editing ? '保存' : '记下'}</Button>
    </div>
  </form>;
}
