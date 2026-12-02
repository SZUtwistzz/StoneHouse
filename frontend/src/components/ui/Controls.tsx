import { forwardRef, useId, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { m } from 'motion/react';
import type { LucideIcon } from 'lucide-react';
import { Spinner } from './Feedback';
import { MotionScope, SPRING } from './motion';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'soft';

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant; size?: 'sm' | 'md'; busy?: boolean; icon?: LucideIcon;
};

/** Shared button. Reuses the global `.btn` system so there is only one set of button styles. */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', busy = false, icon: Icon, className = '', children, disabled, type = 'button', ...rest }, ref,
) {
  const classes = ['btn', variant === 'secondary' ? '' : `btn-${variant}`, size === 'sm' ? 'btn-sm' : '', busy ? 'is-busy' : '', className]
    .filter(Boolean).join(' ');
  return <button ref={ref} type={type} className={classes} disabled={disabled || busy} aria-busy={busy || undefined} {...rest}>
    {busy ? <Spinner /> : Icon && <Icon size={size === 'sm' ? 14 : 16} aria-hidden="true" />}
    {children}
  </button>;
});

type IconButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
  label: string; icon: LucideIcon; size?: 'sm' | 'md'; tooltip?: string | false; active?: boolean;
};

/** Icon-only button: always has an accessible name and a visible tooltip; 44px touch target on phones. */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, icon: Icon, size = 'md', tooltip, active, className = '', type = 'button', ...rest }, ref,
) {
  const tip = tooltip === false ? undefined : tooltip ?? label;
  return <button ref={ref} type={type} aria-label={label} data-tooltip={tip}
    className={`ui-icon-btn ui-icon-btn--${size}${active ? ' is-active' : ''}${className ? ' ' + className : ''}`} {...rest}>
    <Icon size={size === 'sm' ? 15 : 17} strokeWidth={1.8} aria-hidden="true" />
  </button>;
});

export type BadgeTone = 'neutral' | 'accent' | 'ok' | 'warn' | 'danger' | 'info';

const STATUS_TONES: ReadonlySet<BadgeTone> = new Set(['ok', 'warn', 'danger', 'info']);

/** Status label (≤ 4 字). Status tones lead with a dot unless `dot={false}`; neutral and accent stay plain unless asked. */
export function Badge({ tone = 'neutral', children, title, dot }: {
  tone?: BadgeTone; children: ReactNode; title?: string; dot?: boolean;
}) {
  const showDot = dot ?? STATUS_TONES.has(tone);
  return <span className={`ui-badge ui-badge--${tone}`} title={title}>{showDot && <span className="ui-badge-dot" aria-hidden="true" />}{children}</span>;
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="ui-kbd">{children}</kbd>;
}

/** Visual tooltip for a non-button element; the wrapped content must carry its own accessible name. */
export function Tooltip({ text, children }: { text: string; children: ReactNode }) {
  return <span className="ui-tooltip-anchor" data-tooltip={text}>{children}</span>;
}

export interface SegmentOption<T extends string> { value: T; label: ReactNode; count?: number; alert?: boolean; alertLabel?: string }

/**
 * Single-choice filter. Buttons with aria-pressed inside a labelled group. The raised thumb under the choice
 * slides to the next one like a physical switch (shared layout, no overshoot); with reduced motion it just moves.
 */
export function Segmented<T extends string>({ options, value, onChange, label, size = 'md' }: {
  options: Array<SegmentOption<T>>; value: T; onChange: (value: T) => void; label: string; size?: 'sm' | 'md';
}) {
  const thumb = useId();
  return <MotionScope><div className={`ui-segmented ui-segmented--${size}`} role="group" aria-label={label}>
    {options.map(option => {
      const selected = option.value === value;
      return <button key={option.value} type="button" aria-pressed={selected}
        className={selected ? 'is-selected' : ''} onClick={() => onChange(option.value)}>
        {selected && <m.span layoutId={thumb} className="ui-segmented-thumb" transition={SPRING} aria-hidden="true" />}
        <span className="ui-segmented-label">{option.label}</span>
        {option.count !== undefined && <>{' '}<span className="ui-segmented-count">{option.count}</span></>}
        {option.alert && <span className="ui-segmented-alert" role="img" aria-label={option.alertLabel ?? '有异常'} />}
      </button>;
    })}
  </div></MotionScope>;
}
