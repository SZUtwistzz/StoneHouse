import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { ArrowLeft, Check, Copy, Eye, EyeOff, Lock } from 'lucide-react';
import { StoneHouseMark } from '../components/StoneHouseMark';
import { Badge, Button, IconButton, Progress } from '../components/ui';
import './Session.css';

/* Views only. Session.tsx owns every request, the login body and the event stream. */

function Wordmark({ size = 'lg' }: { size?: 'lg' | 'sm' }) {
  return <div className={`session-wordmark session-wordmark--${size}`}>
    <StoneHouseMark size={size === 'lg' ? 44 : 28} />
    <span className="session-wordmark-text">Stone House</span>
  </div>;
}

/** Decorative brand column (desktop ≥ 1100px). Fictional sample cards only — never real data. */
function BrandPanel() {
  return <aside className="session-brand-panel" aria-hidden="true">
    <div className="session-brand-inner">
      <p className="session-quote">打开今天，<br />三秒看清下一步。</p>
      <div className="session-sample-stack">
        <div className="session-sample session-sample--urgent">
          <span className="session-sample-time">13:50 截止</span>
          <span className="session-sample-title">数据库实验三</span>
          <span className="session-sample-meta">畅课作业 · 老师刚刚改了截止时间</span>
        </div>
        <div className="session-sample">
          <span className="session-sample-time">14:00</span>
          <span className="session-sample-title">计算机网络 · N203</span>
          <span className="session-sample-meta">14:00–15:35</span>
        </div>
        <div className="session-sample">
          <span className="session-sample-time">等你回复</span>
          <span className="session-sample-title">Lina ·「设计评审」</span>
          <span className="session-sample-meta">飞书 · 12 分钟前</span>
        </div>
      </div>
      <span className="session-sample-note">示意</span>
    </div>
  </aside>;
}

function Frame({ children, footer = true }: { children: ReactNode; footer?: boolean }) {
  return <div className="session-screen">
    <main className="session-main">
      <div className="session-column">
        {children}
        {footer && <footer className="session-footer">
          <p><Lock size={13} aria-hidden="true" />仅本人可登录 · 数据存于加密卷</p>
          <p>工作台 · stonehousedesk.cn</p>
        </footer>}
      </div>
    </main>
    <BrandPanel />
  </div>;
}

/** First paint while the session is checked: the mark breathing on bare paper, and a hairline rail after a beat. */
export function ConnectingScreen() {
  return <div className="session-boot">
    <StoneHouseMark size={52} className="session-boot-mark" />
    <Progress className="session-boot-rail" value={null} label="正在连接工作台" />
    <p className="sr-only" role="status">正在连接工作台</p>
  </div>;
}

export function OfflineScreen({ message, onRetry }: { message: string; onRetry: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  async function retry() {
    setBusy(true);
    try { await onRetry(); } finally { setBusy(false); }
  }
  return <Frame>
    <div className="session-hero">
      <Wordmark size="sm" />
      <h1 className="session-title">暂时连不上工作台</h1>
      <p className="session-lede" role="alert">{message || '网络或服务暂时不可用，稍后再试。'}</p>
    </div>
    <Button variant="primary" className="session-submit" onClick={() => void retry()} busy={busy}>重新连接</Button>
  </Frame>;
}

const SETUP_COMMAND = 'npm --prefix backend run mail:setup';

export function SetupScreen({ onContinue }: { onContinue: () => void }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  async function copy() {
    try { await navigator.clipboard.writeText(SETUP_COMMAND); setCopied(true); } catch { /* selection fallback: the command stays selectable */ }
  }
  return <Frame>
    <div className="session-hero">
      <Wordmark size="sm" />
      <h1 className="session-title">设置本机工作台密码</h1>
      <p className="session-lede">第一次在这台 Mac 上使用，需要先设一个只属于你的登录密码。</p>
    </div>
    <ol className="session-steps">
      <li><span className="session-step-num">1</span><span>在项目目录打开终端</span></li>
      <li><span className="session-step-num">2</span><span>运行下面的命令，按提示设置密码</span>
        <div className="session-command">
          <code>{SETUP_COMMAND}</code>
          <button type="button" className="session-copy" onClick={() => void copy()} aria-live="polite">
            {copied ? <><Check size={14} aria-hidden="true" />已复制</> : <><Copy size={14} aria-hidden="true" />复制</>}
          </button>
        </div>
      </li>
      <li><span className="session-step-num">3</span><span>回到这里继续登录</span></li>
    </ol>
    <Button variant="primary" className="session-submit" onClick={onContinue}>已设置密码，继续登录</Button>
  </Frame>;
}

export function LoginScreen({ simulation, password, onPassword, otp, onOtp, requireCode, busy, failure, onSubmit, onBack }: {
  simulation: boolean; password: string; onPassword: (value: string) => void; otp: string; onOtp: (value: string) => void;
  requireCode: boolean; busy: boolean; failure: string; onSubmit: (password: string) => void; onBack: () => void;
}) {
  const [visible, setVisible] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const [shake, setShake] = useState(0);
  const passwordRef = useRef<HTMLInputElement | null>(null);
  const codeRef = useRef<HTMLInputElement | null>(null);
  const autoSubmitted = useRef('');
  const errorId = useId();
  const capsId = useId();

  // After a failed attempt: keep focus in the field that needs fixing and select it.
  useEffect(() => {
    if (!failure || busy) return;
    setShake(n => n + 1);
    const field = requireCode ? codeRef.current : passwordRef.current;
    field?.focus();
    field?.select();
  }, [failure, busy, requireCode]);
  useEffect(() => { if (!requireCode) autoSubmitted.current = ''; }, [requireCode]);
  // Auto-submit once six digits are committed, so the session's login() reads the full code.
  useEffect(() => {
    if (!requireCode || busy || otp.length !== 6 || autoSubmitted.current === otp) return;
    autoSubmitted.current = otp;
    onSubmit(password);
  }, [requireCode, busy, otp, password, onSubmit]);

  const caps = (event: KeyboardEvent<HTMLInputElement>) => setCapsLock(event.getModifierState?.('CapsLock') ?? false);

  if (simulation) return <Frame>
    <div className="session-hero">
      <Wordmark />
      <p className="session-lede">你的中央客厅</p>
      <Badge tone="info">本地联调 · 模拟来源</Badge>
    </div>
    <Button variant="primary" className="session-submit" busy={busy} onClick={() => onSubmit('stonehouse-demo')}>进入模拟工作台</Button>
    {failure && <p className="session-error" role="alert">{failure}</p>}
  </Frame>;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    onSubmit(password);
  }

  function changeCode(value: string) {
    onOtp(value.replace(/\D/g, '').slice(0, 6));
  }

  return <Frame>
    {requireCode ? <>
      <button type="button" className="session-back" onClick={onBack}><ArrowLeft size={15} aria-hidden="true" />返回</button>
      <div className="session-hero">
        <h1 className="session-title">输入验证码</h1>
        <p className="session-lede">打开手机上的验证器 App，输入 Stone House 的 6 位验证码。</p>
      </div>
    </> : <div className="session-hero">
      <Wordmark />
      <p className="session-lede">你的中央客厅</p>
    </div>}
    <form className="session-form" onSubmit={submit} noValidate={false}>
      {requireCode ? <label className="session-field">
        <span className="session-label">手机验证器的 6 位验证码</span>
        <input ref={codeRef} key="otp" className={`session-input session-code${failure ? ' is-invalid' : ''}`} data-shake={failure ? shake % 2 : undefined}
          autoFocus required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6}
          aria-invalid={failure ? true : undefined} aria-describedby={failure ? errorId : undefined}
          value={otp} onChange={e => changeCode(e.target.value)} />
      </label> : <label className="session-field">
        <span className="session-label">账户密码</span>
        <span className="session-input-wrap">
          <input ref={passwordRef} key="password" className={`session-input${failure ? ' is-invalid' : ''}`} data-shake={failure ? shake % 2 : undefined}
            type={visible ? 'text' : 'password'} required autoFocus autoComplete="current-password"
            aria-invalid={failure ? true : undefined}
            aria-describedby={[failure ? errorId : '', capsLock ? capsId : ''].filter(Boolean).join(' ') || undefined}
            value={password} onChange={e => onPassword(e.target.value)} onKeyDown={caps} onKeyUp={caps} onBlur={() => setCapsLock(false)} />
          <IconButton className="session-reveal" icon={visible ? EyeOff : Eye} label={visible ? '隐藏密码' : '显示密码'} tooltip={false}
            aria-pressed={visible} onClick={() => { setVisible(v => !v); passwordRef.current?.focus(); }} />
        </span>
      </label>}
      {capsLock && !requireCode && <p className="session-hint" id={capsId}>大写锁定已开启</p>}
      {failure && <p className="session-error" id={errorId} role="alert">{failure}</p>}
      <Button type="submit" variant="primary" className="session-submit" busy={busy}>登录</Button>
    </form>
  </Frame>;
}
