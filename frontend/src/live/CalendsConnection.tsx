import { useState, type FormEvent } from 'react';
import { useResource, write, type Get } from './api';
import { ErrorText, Field, useSubmit } from './LifeUI';
import { Badge } from '../components/ui';

/**
 * 订阅日历（Calends）connection, moved from the subscriptions page to /connections (plan §6.3).
 * Requests, bodies and order are unchanged from the former CalendsCard; only presentation moved.
 */
export const calendsUrl = '/v1/subscriptions/calends';
export type CalendsStatus = Get<'/v1/subscriptions/calends'>;

export function CalendsConnection({ onChanged = () => {} }: { onChanged?: () => void }) {
  const status = useResource<CalendsStatus>(calendsUrl);
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState('http://127.0.0.1:8787');
  const [token, setToken] = useState('');
  const [hint, setHint] = useState('');
  const submit = useSubmit();
  const data = status.data;

  async function connect(e: FormEvent) {
    e.preventDefault();
    setHint('');
    await submit.run(async () => {
      const res = await write<CalendsStatus>('POST', calendsUrl + '/connect', { url: url.trim(), token: token.trim() });
      setToken('');
      setOpen(false);
      setHint(`已连接并同步 ${res.activeCount} 项有效订阅`);
      status.reload();
      onChanged();
    });
  }

  async function syncNow() {
    setHint('');
    await submit.run(async () => {
      const res = await write<CalendsStatus>('POST', calendsUrl + '/sync', {});
      setHint(`已同步 ${res.activeCount} 项有效订阅`);
      status.reload();
      onChanged();
    });
  }

  async function disconnect() {
    setHint('');
    await submit.run(async () => {
      await write<CalendsStatus>('POST', calendsUrl + '/disconnect', { keepCached: false });
      setHint('已断开 Calends 连接');
      status.reload();
      onChanged();
    });
  }

  const tone = data?.status === 'ok' ? 'ok' : 'warn';
  const statusLabel = data?.status === 'ok' ? `正常 · ${data.activeCount} 项有效` : data?.status === 'needs_reauth' ? '需要重新连接' : '上次同步异常';
  return <section className="calends-connection" aria-labelledby="calends-title" id="calends">
    <div className="calends-head">
      <div><h2 id="calends-title">订阅日历</h2><p className="records-meta">Calends · 自动同步个人订阅与续费日</p></div>
      {data?.connected && <Badge tone={tone}>{statusLabel}</Badge>}
    </div>
    {data?.connected ? <div className="records-stack">
      <div className="records-meta">
        来源：{data.hostLabel ?? data.baseUrl}{data.lastSuccessAt && ` · 最近同步 ${data.lastSuccessAt.replace('T', ' ').slice(0, 16)}`}
      </div>
      <ErrorText text={submit.error} />
      {hint && <p role="status">{hint}</p>}
      <div className="records-row">
        <button type="button" className="btn" disabled={submit.busy} onClick={() => { void syncNow(); }}>立即同步</button>
        <button type="button" className="btn" disabled={submit.busy} onClick={() => setOpen(!open)}>{open ? '收起配置' : '更新令牌'}</button>
        <button type="button" className="btn btn-ghost" disabled={submit.busy} onClick={() => { void disconnect(); }}>断开</button>
      </div>
    </div> : <div className="records-stack">
      <p className="records-meta">通过 Calends 的只读令牌自动同步个人订阅与续费日。</p>
      {hint && <p role="status">{hint}</p>}
      <div><button type="button" className="btn" onClick={() => setOpen(!open)}>{open ? '取消连接' : '连接 Calends'}</button></div>
    </div>}
    {open && <form className="records-stack calends-form" onSubmit={e => { void connect(e); }}>
      <Field title="Calends 地址（新加坡同机默认 http://127.0.0.1:8787）">
        <input className="input" type="url" required value={url} onChange={e => setUrl(e.target.value)} placeholder="http://127.0.0.1:8787" />
      </Field>
      <Field title="Calends 只读令牌（在 Calends /connect 页面生成）">
        <input className="input" type="password" required autoComplete="off" value={token} onChange={e => setToken(e.target.value)} placeholder="sub_..." />
      </Field>
      <ErrorText text={submit.error} />
      <div><button className="btn btn-primary" disabled={submit.busy}>验证并同步</button></div>
    </form>}
  </section>;
}
