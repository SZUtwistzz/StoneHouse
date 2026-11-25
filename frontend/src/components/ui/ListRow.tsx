import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';

/**
 * A divider-separated row: leading icon/avatar, title, secondary line, trailing meta and actions.
 * When `to` or `onClick` is given the main area is the single interactive target; `actions`
 * sit beside it (never nested inside the link or button).
 */
export function ListRow({ leading, title, subtitle, meta, actions, to, state, onClick, selected, label, className = '' }: {
  leading?: ReactNode; title: ReactNode; subtitle?: ReactNode; meta?: ReactNode; actions?: ReactNode;
  to?: string; state?: unknown; onClick?: () => void; selected?: boolean; label?: string; className?: string;
}) {
  const body = <>
    {leading && <span className="ui-row-leading">{leading}</span>}
    <span className="ui-row-text">
      <span className="ui-row-title">{title}</span>
      {subtitle && <span className="ui-row-subtitle">{subtitle}</span>}
    </span>
    {meta && <span className="ui-row-meta">{meta}</span>}
  </>;
  const main = to ? <Link className="ui-row-main" to={to} state={state} aria-label={label} aria-current={selected ? 'true' : undefined}>{body}</Link>
    : onClick ? <button type="button" className="ui-row-main" onClick={onClick} aria-label={label} aria-pressed={selected}>{body}</button>
    : <div className="ui-row-main">{body}</div>;
  return <div className={`ui-row${selected ? ' is-selected' : ''}${to || onClick ? ' is-interactive' : ''}${className ? ' ' + className : ''}`}>
    {main}
    {actions && <div className="ui-row-actions">{actions}</div>}
  </div>;
}

export function ListGroup({ children, label }: { children: ReactNode; label?: string }) {
  return <div className="ui-list" role={label ? 'group' : undefined} aria-label={label}>{children}</div>;
}
