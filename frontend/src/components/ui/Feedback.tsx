import { Meter as BaseMeter } from '@base-ui/react/meter';
import { Progress as BaseProgress } from '@base-ui/react/progress';
import type { HTMLAttributes, ReactNode } from 'react';
import { CircleAlert, Info, TriangleAlert } from 'lucide-react';

/**
 * Ink arc spinner (the system activity indicator): one round-capped stroke that turns steadily while its
 * length breathes in and out over a faint track. Decorative unless `label` is given, in which case it is a
 * status that screen readers announce. With reduced motion it rests as a still three-quarter arc.
 */
export function Spinner({ size = 'sm', label, className = '' }: { size?: 'sm' | 'md' | 'lg'; label?: string; className?: string }) {
  const arc = <svg className={`ui-spinner ui-spinner--${size}${className ? ' ' + className : ''}`} viewBox="0 0 24 24" aria-hidden="true">
    <circle className="ui-spinner-track" cx="12" cy="12" r="9" />
    <circle className="ui-spinner-arc" cx="12" cy="12" r="9" pathLength="100" />
  </svg>;
  if (!label) return arc;
  return <span className="ui-spinner-status" role="status">{arc}<span className="sr-only">{label}</span></span>;
}

/**
 * 小石 at work: the Stone House gable drawn in one ink stroke, over and over, and the threshold warming each time
 * the house closes. Used wherever the assistant is thinking or looking something up. Decorative.
 */
export function ThinkingMark({ size = 16, className = '' }: { size?: number; className?: string }) {
  return <svg className={`ui-thinking${className ? ' ' + className : ''}`} viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
    <path className="ui-thinking-track" d={GABLE} />
    <path className="ui-thinking-ink" d={GABLE} pathLength="100" />
    <path className="ui-thinking-door" d="M9.8 20.8 10.8 17.9h2.4l1 2.9z" />
  </svg>;
}

const GABLE = 'M9.6 19.6H5.2V10.9L12 5.2l6.8 5.7v8.7h-4.4';

export type BarTone = 'neutral' | 'ok' | 'warn' | 'danger' | 'muted';

/** Task progress (an upload, a sync, a submission count). `value={null}` is an indeterminate sweep. */
export function Progress({ value, max = 100, label, size = 'sm', tone = 'neutral', className = '' }: {
  value: number | null; max?: number; label: string; size?: 'sm' | 'lg'; tone?: BarTone; className?: string;
}) {
  return <BaseProgress.Root value={value} max={max} aria-label={label}
    className={`ui-bar ui-bar--${size} ui-bar--${tone}${className ? ' ' + className : ''}`}>
    <BaseProgress.Track className="ui-bar-track"><BaseProgress.Indicator className="ui-bar-fill" /></BaseProgress.Track>
  </BaseProgress.Root>;
}

/** A reading inside a known range (memory, storage, traffic share), not task progress. */
export function Meter({ value, max = 100, label, size = 'sm', tone = 'neutral', className = '' }: {
  value: number; max?: number; label: string; size?: 'sm' | 'lg'; tone?: BarTone; className?: string;
}) {
  return <BaseMeter.Root value={value} max={max} aria-label={label} title={label}
    className={`ui-bar ui-bar--${size} ui-bar--${tone}${className ? ' ' + className : ''}`}>
    <BaseMeter.Track className="ui-bar-track"><BaseMeter.Indicator className="ui-bar-fill" /></BaseMeter.Track>
  </BaseMeter.Root>;
}

const ALERT_ICONS = { danger: CircleAlert, warn: TriangleAlert, info: Info } as const;

/**
 * The one way to say something went wrong or needs a decision, in place of a bare box with an error string and a
 * button. One plain line (an optional bold `title` above it), and at most one or two actions on the right.
 * `onRetry` adds the usual「重新读取」button. `danger` and `warn` are announced as alerts, `info` as a status.
 */
export function InlineAlert({ tone = 'danger', title, children, action, onRetry, retryLabel = '重新读取', className = '', ...rest }: {
  tone?: 'danger' | 'warn' | 'info'; title?: ReactNode; children?: ReactNode; action?: ReactNode;
  onRetry?: () => void; retryLabel?: string; className?: string;
} & Omit<HTMLAttributes<HTMLDivElement>, 'title' | 'children' | 'role'>) {
  const Icon = ALERT_ICONS[tone];
  return <div className={`ui-alert ui-alert--${tone}${className ? ' ' + className : ''}`} role={tone === 'info' ? 'status' : 'alert'} {...rest}>
    <Icon className="ui-alert-icon" size={16} strokeWidth={1.9} aria-hidden="true" />
    <div className="ui-alert-text">
      {title && <strong className="ui-alert-title">{title}</strong>}
      {children}
    </div>
    {(action || onRetry) && <div className="ui-alert-actions">
      {action}
      {onRetry && <button type="button" className="btn btn-sm" onClick={onRetry}>{retryLabel}</button>}
    </div>}
  </div>;
}
