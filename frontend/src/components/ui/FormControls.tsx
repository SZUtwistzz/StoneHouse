import { useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Collapsible } from '@base-ui/react/collapsible';
import { ChevronRight } from 'lucide-react';

type BoxProps = {
  checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean; id?: string; name?: string; ariaLabel?: string;
};

/**
 * Ink checkbox with a drawn tick: a restyled native `<input type="checkbox">`, so labels, `disabled`, forms and
 * keyboard behave exactly like the platform. The whole row is the click target. Pass `ariaLabel` when the
 * accessible name should differ from the visible text (or there is no visible text).
 */
export function Checkbox({ checked, onChange, children, disabled, id, name, ariaLabel, title, className = '' }: BoxProps & {
  children?: ReactNode; title?: string; className?: string;
}) {
  return <label className={`ui-check${disabled ? ' is-disabled' : ''}${className ? ' ' + className : ''}`} title={title}>
    <span className="ui-check-box"><BoxInput checked={checked} onChange={onChange} disabled={disabled} id={id} name={name} ariaLabel={ariaLabel} /></span>
    {children != null && <span className="ui-check-label">{children}</span>}
  </label>;
}

/**
 * Just the box, for a row that lays out its own text beside it. Inside a caller's `<label>` it is a plain span;
 * `standalone` (a task or assignment row with no label around it) makes the box its own label with an invisible
 * 44pt hit area on phones. `size="md"` is the list-row box; `tooltip` names the action on hover.
 */
export function CheckboxBox({ size = 'sm', standalone = false, tooltip, className = '', ...box }: BoxProps & {
  size?: 'sm' | 'md'; standalone?: boolean; tooltip?: string; className?: string;
}) {
  const Tag = standalone ? 'label' : 'span';
  return <Tag className={`ui-check-box ui-check-box--${size}${standalone ? ' is-standalone' : ''}${box.disabled ? ' is-disabled' : ''}${className ? ' ' + className : ''}`}
    data-tooltip={tooltip}>
    <BoxInput {...box} />
  </Tag>;
}

function BoxInput({ checked, onChange, disabled, id, name, ariaLabel }: BoxProps) {
  // Only a tick the person just made pops and rings; boxes that load already checked stay still.
  const [pop, setPop] = useState(false);
  return <>
    <input type="checkbox" className={`ui-check-input${pop ? ' is-pop' : ''}`} checked={checked} disabled={disabled} id={id} name={name}
      aria-label={ariaLabel} onAnimationEnd={() => setPop(false)}
      onChange={event => { setPop(event.target.checked); onChange(event.target.checked); }} />
    <svg className="ui-check-mark" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 6.3 5 8.6 9.6 3.6" /></svg>
  </>;
}

/** On/off setting that takes effect at once, in place of a checkbox plus a save button. */
export function Switch({ checked, onChange, disabled, ariaLabel }: {
  checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean; ariaLabel: string;
}) {
  return <input type="checkbox" role="switch" className="ui-switch" checked={checked} disabled={disabled}
    aria-label={ariaLabel} onChange={event => onChange(event.target.checked)} />;
}

/** A section that opens and closes under a plain-language trigger, in place of a bare `<details>`. */
export function Disclosure({ summary, children, open, defaultOpen, onOpenChange, className = '' }: {
  summary: ReactNode; children: ReactNode; open?: boolean; defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void; className?: string;
}) {
  return <Collapsible.Root className={`ui-disclosure${className ? ' ' + className : ''}`} open={open} defaultOpen={defaultOpen}
    onOpenChange={next => onOpenChange?.(next)}>
    <Collapsible.Trigger className="ui-disclosure-trigger">
      <ChevronRight size={15} aria-hidden="true" className="ui-disclosure-chevron" />
      <span>{summary}</span>
    </Collapsible.Trigger>
    <Collapsible.Panel className="ui-disclosure-panel">
      <div className="ui-disclosure-body">{children}</div>
    </Collapsible.Panel>
  </Collapsible.Root>;
}

type ChipProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type'> & {
  selected: boolean;
  /** A tone class (e.g. a calendar `cal-tone-*`) that supplies --tone-dot / --tone-bg / --tone-fg: shows a dot and fills with the tone. */
  tone?: string;
};

/** Toggle pill. Plain chips fill with ink and slide in a tick; tone chips keep their colour dot and fill with the tone. */
export function Chip({ selected, tone, className = '', children, ...rest }: ChipProps) {
  return <button type="button" aria-pressed={selected}
    className={`ui-chip${tone ? ' ui-chip--tone ' + tone : ''}${className ? ' ' + className : ''}`} {...rest}>
    {tone
      ? <span className="ui-chip-dot" aria-hidden="true" />
      : <svg className="ui-chip-tick" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M2.5 6.3 5 8.6 9.6 3.6" /></svg>}
    {children}
  </button>;
}

/** A wrapping row of chips under one group name. */
export function ChipGroup({ label, children, className = '' }: { label: string; children: ReactNode; className?: string }) {
  return <div className={`ui-chips${className ? ' ' + className : ''}`} role="group" aria-label={label}>{children}</div>;
}
