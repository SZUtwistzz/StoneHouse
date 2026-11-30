import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Check, ChevronDown, type LucideIcon } from 'lucide-react';
import { Popover } from './Popover';

export interface SelectOption<T extends string> { value: T; label: string; hint?: ReactNode }

/**
 * Single choice from a short list, in place of a native `<select>`. Looks like the date and time fields
 * (same field, same chevron) and opens the same anchored list on desktop / bottom drawer on phones.
 * Select-only combobox: focus stays on the trigger and the active option is announced through
 * aria-activedescendant. Esc closes the list before any sheet underneath (the Popover registers it).
 */
export function Select<T extends string>({ value, onChange, options, id, ariaLabel, label, placeholder = '请选择',
  icon: Icon, disabled, className = '' }: {
  value: T; onChange: (value: T) => void; options: Array<SelectOption<T>>;
  /** Pair with a visible `<label htmlFor>`; otherwise pass `ariaLabel`. */
  id?: string; ariaLabel?: string;
  /** Drawer heading on phones; defaults to `ariaLabel`. */
  label?: string; placeholder?: string; icon?: LucideIcon; disabled?: boolean; className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const list = useRef<HTMLDivElement | null>(null);
  const listId = useId();
  const optionId = (index: number) => `${listId}-o${index}`;
  const selectedIndex = options.findIndex(o => o.value === value);
  const current = options[selectedIndex];

  const show = (index = selectedIndex) => { setActive(Math.max(0, index)); setOpen(true); };
  const pick = (index: number) => {
    const option = options[index];
    if (option) onChange(option.value);
    setOpen(false);
  };

  useEffect(() => {
    if (!open) return;
    list.current?.querySelector<HTMLElement>(`#${CSS.escape(optionId(active))}`)?.scrollIntoView({ block: 'nearest' });
  }, [open, active]); // eslint-disable-line react-hooks/exhaustive-deps

  /** First option after the active one whose label starts with the typed character. */
  const seek = (char: string) => {
    const from = open ? active : selectedIndex;
    for (let step = 1; step <= options.length; step += 1) {
      const index = (from + step + options.length) % options.length;
      if (options[index]!.label.toLowerCase().startsWith(char.toLowerCase())) return index;
    }
    return -1;
  };

  function onKey(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.nativeEvent.isComposing) return;
    const last = options.length - 1;
    const keys: Record<string, () => void> = open ? {
      ArrowDown: () => setActive(i => Math.min(last, i + 1)), ArrowUp: () => setActive(i => Math.max(0, i - 1)),
      Home: () => setActive(0), End: () => setActive(last),
      Enter: () => pick(active), ' ': () => pick(active),
    } : {
      ArrowDown: () => show(), ArrowUp: () => show(), Enter: () => show(), ' ': () => show(),
    };
    const run = keys[event.key];
    if (run) { event.preventDefault(); run(); return; }
    if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const index = seek(event.key);
      if (index >= 0) { event.preventDefault(); show(index); }
    }
  }

  return <>
    <button ref={trigger} id={id} type="button" role="combobox" disabled={disabled}
      aria-label={ariaLabel} aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? listId : undefined}
      aria-activedescendant={open ? optionId(active) : undefined}
      className={`ui-picker ui-select${current ? '' : ' is-empty'}${className ? ' ' + className : ''}`}
      onClick={() => (open ? setOpen(false) : show())} onKeyDown={onKey}
      onBlur={event => {
        const next = event.relatedTarget as Node | null;
        if (open && next && !list.current?.contains(next)) setOpen(false);
      }}>
      {Icon && <Icon size={15} aria-hidden="true" className="ui-picker-icon" />}
      <span className="ui-picker-text">{current ? current.label : placeholder}</span>
      <ChevronDown size={14} aria-hidden="true" className="ui-picker-chevron" />
    </button>
    <Popover open={open} anchor={trigger} onClose={() => setOpen(false)} label={label ?? ariaLabel ?? placeholder}
      role="none" focusInside={false} matchWidth className="ui-select-pop">
      <div ref={list} id={listId} role="listbox" aria-label={label ?? ariaLabel} className="ui-select-list">
        {options.map((option, index) => <div key={option.value} id={optionId(index)} role="option"
          aria-selected={option.value === value} className={`ui-select-option${index === active ? ' is-active' : ''}`}
          onMouseDown={event => event.preventDefault()} onMouseMove={() => { if (index !== active) setActive(index); }}
          onClick={() => pick(index)}>
          <Check size={14} strokeWidth={2.2} aria-hidden="true" className="ui-select-check" />
          <span className="ui-select-label">{option.label}</span>
          {option.hint && <span className="ui-select-hint">{option.hint}</span>}
        </div>)}
      </div>
    </Popover>
  </>;
}
