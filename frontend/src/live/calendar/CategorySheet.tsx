import { useState, type KeyboardEvent } from 'react';
import { Trash2 } from 'lucide-react';
import { useResource, write, type Get } from '../api';
import { Button, IconButton, Sheet } from '../../components/ui';
import { ColorPicker } from './EventSheet';
import { COLOR_ORDER, toneClass, type ColorKey } from './model';

type Category = Get<'/v1/calendar/categories'>['items'][number];
const composing = (e: KeyboardEvent) => e.nativeEvent.isComposing || e.keyCode === 229;

function Row({ c, onError }: { c: Category; onError: (m: string) => void }) {
  const [name, setName] = useState(c.name);
  const [confirm, setConfirm] = useState(false);
  const patch = (body: { name?: string; color?: ColorKey }) =>
    write('PATCH', `/v1/calendar/categories/${encodeURIComponent(c.id)}`, body).catch((e: Error) => { onError(e.message); setName(c.name); });
  const commitName = () => { if (name.trim() && name.trim() !== c.name) void patch({ name: name.trim() }); else setName(c.name); };
  return <li className="cal-cat-row">
    <span className={`cal-dot ${toneClass(c.color)}`} aria-hidden="true" />
    <input className="input cal-cat-name" aria-label={`${c.name} 的名称`} value={name} maxLength={12}
      onChange={e => setName(e.target.value)} onBlur={commitName}
      onKeyDown={e => { if (e.key === 'Enter' && !composing(e)) { e.preventDefault(); commitName(); } }} />
    <ColorPicker value={c.color} onChange={color => void patch({ color })} />
    {confirm
      ? <span className="cal-cat-confirm">
        <Button size="sm" variant="danger" onClick={() => void write('DELETE', `/v1/calendar/categories/${encodeURIComponent(c.id)}`).catch((e: Error) => onError(e.message))}>删除</Button>
        <Button size="sm" variant="ghost" onClick={() => setConfirm(false)}>取消</Button>
      </span>
      : <IconButton size="sm" icon={Trash2} label={`删除分类「${c.name}」`} onClick={() => setConfirm(true)} />}
  </li>;
}

/** Rename, recolour, add or remove categories. Removing one keeps its events under「其他」. */
export function CategorySheet({ onClose }: { onClose: () => void }) {
  const result = useResource<Get<'/v1/calendar/categories'>>('/v1/calendar/categories');
  const items = result.data?.items ?? [];
  const [draft, setDraft] = useState<{ name: string; color: ColorKey }>({ name: '', color: 'c4' });
  const [error, setError] = useState('');
  const add = () => {
    if (!draft.name.trim()) return;
    void write('POST', '/v1/calendar/categories', { name: draft.name.trim(), color: draft.color })
      .then(() => setDraft({ name: '', color: COLOR_ORDER[(items.length + 1) % 8]! }), (e: Error) => setError(e.message));
  };
  return <Sheet title="日程分类" onClose={onClose}>
    <p className="cal-muted">课程的颜色固定。删除分类后，里面的日程会归到「其他」。</p>
    <ul className="cal-cat-list">{items.map(c => <Row key={c.id + c.name + c.color} c={c} onError={setError} />)}</ul>
    <div className="cal-newcat">
      <input className="input" aria-label="新分类名称" placeholder="新分类，例如 实习" maxLength={12} value={draft.name}
        onChange={e => setDraft({ ...draft, name: e.target.value })}
        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); if (!composing(e)) add(); } }} />
      <ColorPicker value={draft.color} onChange={color => setDraft({ ...draft, color })} />
      <Button size="sm" onClick={add} disabled={!draft.name.trim()}>添加</Button>
    </div>
    {error && <p className="cal-form-error" role="alert">{error}</p>}
  </Sheet>;
}
