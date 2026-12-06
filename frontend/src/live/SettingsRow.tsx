import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import './Settings.css';

/** One setting: its name on the left, the control on the right. `hint` is for the rare row that needs a second line. */
export function SettingRow({ label, hint, children, className = '' }: {
  label: ReactNode; hint?: ReactNode; children?: ReactNode; className?: string;
}) {
  return <div className={`set-row${className ? ' ' + className : ''}`}>
    <div className="set-row-label"><span>{label}</span>{hint && <small>{hint}</small>}</div>
    {children != null && <div className="set-row-control">{children}</div>}
  </div>;
}

/** A row that opens another page; the whole row is the target. */
export function SettingLink({ to, label, hint, meta }: { to: string; label: ReactNode; hint?: ReactNode; meta?: ReactNode }) {
  return <Link to={to} className="set-row set-row--link">
    <div className="set-row-label"><span>{label}</span>{hint && <small>{hint}</small>}</div>
    <div className="set-row-control">{meta}<ChevronRight size={15} aria-hidden="true" className="set-row-chevron" /></div>
  </Link>;
}

/** Rows under an optional small heading. */
export function SettingGroup({ title, action, children }: { title?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return <div className="set-group">
    {(title || action) && <div className="set-group-head">{title && <h3>{title}</h3>}{action}</div>}
    <div className="set-group-rows">{children}</div>
  </div>;
}
