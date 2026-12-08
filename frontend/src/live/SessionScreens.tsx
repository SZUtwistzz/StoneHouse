import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Check, Copy, Eye, EyeOff, Moon, SunMedium } from 'lucide-react';
import { StoneHouseMark } from '../components/StoneHouseMark';
import { Button, IconButton, Progress } from '../components/ui';
import { APPEARANCE_KEY, applyStoredTheme, rememberAppearance, resolveTheme } from '../components/theme';
import { DappledSunlightCanvas } from './login/DappledSunlightCanvas';
import { getBeijingDaypart, type Daypart } from './sessionTransition';
import './Session.css';

/* Views only. Session.tsx owns every request, the login body and the event stream. */

function useLiveDaypart(): Daypart {
  const [daypart, setDaypart] = useState<Daypart>(() => getBeijingDaypart());
  useEffect(() => {
    const timer = window.setInterval(() => setDaypart(getBeijingDaypart()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return daypart;
}

function usePreLoginTheme() {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    if (typeof document !== 'undefined' && (document.documentElement.dataset.theme === 'dark' || document.documentElement.dataset.theme === 'light')) {
      return document.documentElement.dataset.theme;
    }
    try { return resolveTheme(localStorage.getItem(APPEARANCE_KEY)); } catch { return 'light'; }
  });

  const toggle = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    rememberAppearance(next);
    applyStoredTheme();
    setTheme(next);
  };

  return { theme, toggle };
}

/** Single quiet theme button anchored in the top-right safe area. */
function ThemeToggle({ theme, onToggle }: { theme: 'light' | 'dark'; onToggle: () => void }) {
  return (
    <div className="session-corner-action">
      <IconButton
        className="session-theme-btn"
        icon={theme === 'dark' ? SunMedium : Moon}
        size="sm"
        label={theme === 'dark' ? '切换到浅色外观' : '切换到深色外观'}
        tooltip={false}
        onClick={onToggle}
      />
    </div>
  );
}

/** Accessible single-input 6-cell frosted porcelain OTP (preserves iOS autofill and screen readers). */
function OtpCells({
  inputRef,
  value,
  invalid,
  shakeKey,
  errorId,
  unlocking,
  onChange,
}: {
  inputRef: React.RefObject<HTMLInputElement | null>;
  value: string;
  invalid: boolean;
  shakeKey: number | undefined;
  errorId: string;
  unlocking: boolean;
  onChange: (value: string) => void;
}) {
  const [focused, setFocused] = useState(false);
  const activeIndex = Math.min(value.length, 5);

  return (
    <div
      className={`session-otp-shell${focused ? ' is-focused' : ''}${invalid ? ' is-invalid' : ''}${value.length === 6 ? ' is-complete' : ''}${unlocking ? ' is-unlocking' : ''}`}
      data-shake={shakeKey}
      onClick={() => inputRef.current?.focus()}
    >
      <input
        ref={inputRef}
        key="otp"
        className="session-otp-native"
        autoFocus
        required
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]{6}"
        maxLength={6}
        aria-invalid={invalid ? true : undefined}
        aria-describedby={invalid ? errorId : undefined}
        value={value}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onChange={e => onChange(e.target.value)}
      />
      <div className="session-otp-cells" aria-hidden="true">
        {[0, 1, 2, 3, 4, 5].map(idx => {
          const digit = value[idx] ?? '';
          const isCurrent = focused && idx === activeIndex && !unlocking;
          const isFilled = digit !== '';
          return (
            <span
              key={idx}
              className={`session-otp-cell${isCurrent ? ' is-active' : ''}${isFilled ? ' is-filled' : ''}`}
            >
              {isFilled ? (
                <span key={`${idx}-${digit}`} className="session-otp-digit tabular">{digit}</span>
              ) : isCurrent ? (
                <span className="session-otp-caret" />
              ) : null}
            </span>
          );
        })}
      </div>
    </div>
  );
}

/** First paint while the session is checked: the mark breathing on bare paper, and a hairline rail after a beat. */
export function ConnectingScreen() {
  return (
    <div className="session-boot">
      <StoneHouseMark size={52} className="session-boot-mark" />
      <Progress className="session-boot-rail" value={null} label="正在连接工作台" />
      <p className="sr-only" role="status">正在连接工作台</p>
    </div>
  );
}

/** Act 3 exit veil: diagonal warm daylight de-blurs & dissolves while the primed workspace converges beneath. */
export function LoginExitCurtain() {
  const daypart = useLiveDaypart();
  return (
    <div className="session-exit-curtain" data-daypart={daypart} aria-hidden="true">
      <div className="curtain-sanctuary-veil">
        <div className="curtain-sanctuary-beam" />
      </div>
    </div>
  );
}

function UtilityShell({ children }: { children: ReactNode }) {
  const daypart = useLiveDaypart();
  const { theme, toggle } = usePreLoginTheme();
  return (
    <div className="session-screen session-screen--utility" data-daypart={daypart}>
      <DappledSunlightCanvas daypart={daypart} theme={theme} unlocking={false} pulseCount={0} />
      <ThemeToggle theme={theme} onToggle={toggle} />
      <main className="session-utility-main">
        <div className="session-utility-col">{children}</div>
      </main>
    </div>
  );
}

export function OfflineScreen({ message, onRetry }: { message: string; onRetry: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  async function retry() {
    setBusy(true);
    try { await onRetry(); } finally { setBusy(false); }
  }
  return (
    <UtilityShell>
      <div className="session-utility-hero">
        <StoneHouseMark size={38} />
        <h1 className="session-title">暂时连不上工作台</h1>
        <p className="session-lede" role="alert">{message || '网络或服务暂时不可用，稍后再试。'}</p>
      </div>
      <Button variant="primary" className="session-submit" onClick={() => void retry()} busy={busy}>重新连接</Button>
    </UtilityShell>
  );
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
    try { await navigator.clipboard.writeText(SETUP_COMMAND); setCopied(true); } catch { /* selection fallback */ }
  }
  return (
    <UtilityShell>
      <div className="session-utility-hero">
        <StoneHouseMark size={38} />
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
    </UtilityShell>
  );
}

export function LoginScreen({
  simulation,
  unlocking,
  returnedFromSignOut,
  password,
  onPassword,
  otp,
  onOtp,
  requireCode,
  busy,
  failure,
  onSubmit,
  onBack,
}: {
  simulation: boolean;
  unlocking: boolean;
  returnedFromSignOut: boolean;
  password: string;
  onPassword: (value: string) => void;
  otp: string;
  onOtp: (value: string) => void;
  requireCode: boolean;
  busy: boolean;
  failure: string;
  onSubmit: (password: string) => void;
  onBack: () => void;
}) {
  const daypart = useLiveDaypart();
  const { theme, toggle } = usePreLoginTheme();
  const [visible, setVisible] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const [shake, setShake] = useState(0);
  const [pulseCount, setPulseCount] = useState(0);

  // Local simulation interactive preview: lets local dev preview password shake, 6-cell TOTP & louver entry.
  const [previewAuth, setPreviewAuth] = useState(false);
  const [previewStep, setPreviewStep] = useState<'password' | 'otp'>('password');
  const [previewPassword, setPreviewPassword] = useState('');
  const [previewOtp, setPreviewOtp] = useState('');
  const [previewFailure, setPreviewFailure] = useState('');

  const passwordRef = useRef<HTMLInputElement | null>(null);
  const codeRef = useRef<HTMLInputElement | null>(null);
  const autoSubmitted = useRef('');
  const errorId = useId();
  const capsId = useId();

  const isPreview = simulation && previewAuth;
  const effectiveRequireCode = isPreview ? previewStep === 'otp' : requireCode;
  const effectivePassword = isPreview ? previewPassword : password;
  const effectiveOtp = isPreview ? previewOtp : otp;
  const effectiveFailure = isPreview ? previewFailure : failure;

  useEffect(() => {
    if (!effectiveFailure || busy) return;
    setShake(n => n + 1);
    const field = effectiveRequireCode ? codeRef.current : passwordRef.current;
    field?.focus();
    field?.select();
  }, [effectiveFailure, busy, effectiveRequireCode]);

  useEffect(() => { if (!effectiveRequireCode) autoSubmitted.current = ''; }, [effectiveRequireCode]);

  useEffect(() => {
    if (!effectiveRequireCode || busy || unlocking || effectiveOtp.length !== 6 || autoSubmitted.current === effectiveOtp) return;
    autoSubmitted.current = effectiveOtp;
    if (isPreview) {
      if (effectiveOtp === '000000') {
        setPreviewFailure('验证码已过期或已使用，请输入新的 6 位数字。');
        setPreviewOtp('');
        autoSubmitted.current = '';
        return;
      }
      setPreviewFailure('');
      onSubmit('stonehouse-demo');
      return;
    }
    onSubmit(password);
  }, [effectiveRequireCode, busy, unlocking, effectiveOtp, isPreview, password, onSubmit]);

  const caps = (event: KeyboardEvent<HTMLInputElement>) => setCapsLock(event.getModifierState?.('CapsLock') ?? false);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || unlocking) return;
    if (isPreview) {
      if (previewStep === 'password') {
        if (!previewPassword.trim()) return;
        if (previewPassword.trim().toLowerCase() === 'wrong') {
          setPreviewFailure('密码不正确，请重试。');
          return;
        }
        setPreviewFailure('');
        setPreviewStep('otp');
        return;
      }
      if (previewOtp.length === 6) {
        if (previewOtp === '000000') {
          setPreviewFailure('验证码已过期或已使用，请输入新的 6 位数字。');
          setPreviewOtp('');
          return;
        }
        setPreviewFailure('');
        onSubmit('stonehouse-demo');
      }
      return;
    }
    onSubmit(password);
  }

  function handlePasswordChange(value: string) {
    setPulseCount(c => c + 1);
    if (isPreview) { setPreviewPassword(value); if (previewFailure) setPreviewFailure(''); }
    else onPassword(value);
  }

  function handleOtpChange(value: string) {
    setPulseCount(c => c + 1);
    const clean = value.replace(/\D/g, '').slice(0, 6);
    if (isPreview) { setPreviewOtp(clean); if (previewFailure) setPreviewFailure(''); }
    else onOtp(clean);
  }

  function handleBack() {
    if (isPreview) { setPreviewStep('password'); setPreviewOtp(''); setPreviewFailure(''); return; }
    onBack();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing && event.key === 'Enter') {
      event.preventDefault();
      return;
    }
    caps(event);
  }

  const hasPassword = effectivePassword.length > 0;

  return (
    <div
      className={`session-screen${unlocking ? ' is-unlocking' : ''}${returnedFromSignOut ? ' is-returned' : ''}`}
      data-daypart={daypart}
    >
      <DappledSunlightCanvas daypart={daypart} theme={theme} unlocking={unlocking} pulseCount={pulseCount} />
      <ThemeToggle theme={theme} onToggle={toggle} />

      <main className="stage-sanctuary">
        <div className="sanctuary-editorial">
          {simulation && !previewAuth ? (
            <div className="sanctuary-body">
              <div className="sanctuary-brand-lockup">
                <StoneHouseMark size={38} />
                <h1 className="sanctuary-title">Stone House</h1>
              </div>
              <div className="session-sim-stack">
                <Button
                  variant="primary"
                  className={`session-submit session-submit--sanctuary${unlocking ? ' is-unlocking' : ''}`}
                  busy={busy && !unlocking}
                  onClick={() => onSubmit('stonehouse-demo')}
                >
                  {unlocking ? <><Check size={16} aria-hidden="true" />欢迎回来</> : '进入模拟工作台'}
                </Button>
                <button type="button" className="session-preview-link" onClick={() => setPreviewAuth(true)}>
                  密码登录
                </button>
                {failure && <p className="session-error" role="alert">{failure}</p>}
              </div>
            </div>
          ) : effectiveRequireCode ? (
            <div key="sanctuary-otp" className="sanctuary-body session-step--forward">
              <button type="button" className="session-back sanctuary-back" onClick={handleBack}>
                <ArrowLeft size={15} aria-hidden="true" />返回
              </button>
              <h1 className="sanctuary-step-title">输入验证码</h1>
              <form className="session-form" onSubmit={submit} noValidate={false}>
                <label className="session-field">
                  <span className="sr-only">手机验证器的 6 位验证码</span>
                  <OtpCells
                    inputRef={codeRef}
                    value={effectiveOtp}
                    invalid={Boolean(effectiveFailure)}
                    shakeKey={effectiveFailure ? shake % 2 : undefined}
                    errorId={errorId}
                    unlocking={unlocking}
                    onChange={handleOtpChange}
                  />
                </label>
                {effectiveFailure && <p className="session-error" id={errorId} role="alert">{effectiveFailure}</p>}
                <Button
                  type="submit"
                  variant="primary"
                  className={`session-submit session-submit--sanctuary${unlocking ? ' is-unlocking' : ''}`}
                  busy={busy && !unlocking}
                >
                  {unlocking ? <><Check size={16} aria-hidden="true" />验证通过</> : '登录'}
                </Button>
              </form>
            </div>
          ) : (
            <div key="sanctuary-pw" className="sanctuary-body session-step--back">
              <div className="sanctuary-brand-lockup">
                <StoneHouseMark size={38} />
                <h1 className="sanctuary-title">Stone House</h1>
              </div>
              <form className="sanctuary-form" onSubmit={submit} noValidate={false}>
                <div
                  className={`sanctuary-bar${effectiveFailure ? ' is-invalid' : ''}${hasPassword ? ' has-value' : ''}${unlocking ? ' is-unlocking' : ''}`}
                  data-shake={effectiveFailure ? shake % 2 : undefined}
                >
                  <label className="sanctuary-bar-field">
                    <span className="sr-only">账户密码</span>
                    <input
                      ref={passwordRef}
                      key="password"
                      className="sanctuary-bar-input"
                      type={visible ? 'text' : 'password'}
                      required
                      autoFocus
                      autoComplete="current-password"
                      placeholder="输入密码"
                      aria-invalid={effectiveFailure ? true : undefined}
                      aria-describedby={[effectiveFailure ? errorId : '', capsLock ? capsId : ''].filter(Boolean).join(' ') || undefined}
                      value={effectivePassword}
                      onBlur={() => setCapsLock(false)}
                      onChange={e => handlePasswordChange(e.target.value)}
                      onKeyDown={handleKeyDown}
                      onKeyUp={caps}
                    />
                  </label>
                  <div className="sanctuary-bar-actions">
                    <IconButton
                      className={`sanctuary-bar-reveal${hasPassword ? ' is-present' : ''}`}
                      icon={visible ? EyeOff : Eye}
                      label={visible ? '隐藏密码' : '显示密码'}
                      tooltip={false}
                      aria-pressed={visible}
                      onClick={() => { setVisible(v => !v); passwordRef.current?.focus(); }}
                    />
                    <button
                      type="submit"
                      className={`sanctuary-bar-submit${hasPassword ? ' is-ready' : ''}${unlocking ? ' is-unlocking' : ''}`}
                      disabled={busy && !unlocking}
                      aria-label="登录"
                    >
                      {unlocking ? <Check size={17} strokeWidth={2.2} aria-hidden="true" /> : <ArrowRight size={17} strokeWidth={2} aria-hidden="true" />}
                    </button>
                  </div>
                </div>
                {capsLock && <p className="session-hint" id={capsId}>大写锁定已开启</p>}
                {effectiveFailure && <p className="session-error" id={errorId} role="alert">{effectiveFailure}</p>}
              </form>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
