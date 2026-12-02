import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Collapsible } from '@base-ui/react/collapsible';
import { ChevronRight } from 'lucide-react';

/**
 * Ink checkbox with a drawn tick: a restyled native `<input type="checkbox">`, so labels, `disabled`, forms and
 * keyboard behave exactly like the platform. The whole row is the click target. Pass `ariaLabel` when the
 * accessible name should differ from the visible text (or there is no visible text).
 */
export function Checkbox({ checked, onChange, children, disabled, id, name, ariaLabel, title, className = '' }: {
  checked: boolean; onChange: (checked: boolean) => void; children?: ReactNode;
  disabled?: boolean; id?: string; name?: string; ariaLabel?: string; title?: string; className?: string;
}) {
  return <label className={`ui-check${disabled ? ' is-disabled' : ''}${className ? ' ' + className : ''}`} title={title}>
    <CheckboxBox checked={checked} onChange={onChange} disabled={disabled} id={id} name={name} ariaLabel={ariaLabel} />
    {children != null && <span className="ui-check-label">{children}</span>}
  </label>;
}

/** Just the box, for a row that lays out its own `<label>` (several columns beside the box). */
export function CheckboxBox({ checked, onChange, disabled, id, name, ariaLabel }: {
  checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean; id?: string; name?: string; ariaLabel?: string;
}) {
  return <span className="ui-check-box">
    <input type="checkbox" className="ui-check-input" checked={checked} disabled={disabled} id={id} name={name}
      aria-label={ariaLabel} onChange={event => onChange(event.target.checked)} />
    <svg className="ui-check-mark" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M2.5 6.3 5 8.6 9.6 3.6" /></svg>
  </span>;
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
