import { Meter as BaseMeter } from '@base-ui/react/meter';
import { Progress as BaseProgress } from '@base-ui/react/progress';

const SPOKES = Array.from({ length: 12 }, (_, i) => i);

/**
 * Twelve-spoke ink spinner (the system activity indicator). Decorative unless `label` is given,
 * in which case it is a status that screen readers announce.
 */
export function Spinner({ size = 'sm', label, className = '' }: { size?: 'sm' | 'md' | 'lg'; label?: string; className?: string }) {
  const spokes = <span className={`ui-spinner ui-spinner--${size}${className ? ' ' + className : ''}`} aria-hidden="true">
    {SPOKES.map(i => <i key={i} />)}
  </span>;
  if (!label) return spokes;
  return <span className="ui-spinner-status" role="status">{spokes}<span className="sr-only">{label}</span></span>;
}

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
