import type { HTMLAttributes, ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';

export type PageWidth = 'read' | 'default' | 'wide' | 'full';

/** Centered page container. `full` is for edge-to-edge layouts (messages, timetable). */
export function Page({ width = 'default', className = '', children }: {
  width?: PageWidth; className?: string; children: ReactNode;
}) {
  return <div className={`ui-page ui-page--${width}${className ? ' ' + className : ''}`}>{children}</div>;
}

/** Serif page title with optional eyebrow, subtitle and actions. The icon is optional and quiet. */
export function PageHeader({ eyebrow, title, subtitle, actions, icon: Icon, titleId }: {
  eyebrow?: ReactNode; title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; icon?: LucideIcon; titleId?: string;
}) {
  return <header className="ui-page-header">
    <div className="ui-page-header-main">
      {eyebrow && <p className="ui-eyebrow">{eyebrow}</p>}
      <h1 className="ui-page-title" id={titleId}>{Icon && <Icon className="ui-page-title-icon" size={22} strokeWidth={1.6} aria-hidden="true" />}{title}</h1>
      {subtitle && <div className="ui-page-subtitle">{subtitle}</div>}
    </div>
    {actions && <div className="ui-page-actions">{actions}</div>}
  </header>;
}

/** A titled block separated by whitespace, not a box. */
export function Section({ title, action, children, id, className = '' }: {
  title?: ReactNode; action?: ReactNode; children: ReactNode; id?: string; className?: string;
}) {
  const headingId = id ? `${id}-title` : undefined;
  return <section className={`ui-section${className ? ' ' + className : ''}`} id={id} aria-labelledby={title ? headingId : undefined}>
    {(title || action) && <div className="ui-section-head">
      {title && <h2 className="ui-section-title" id={headingId}>{title}</h2>}
      {action && <div className="ui-section-action">{action}</div>}
    </div>}
    {children}
  </section>;
}

/** Bordered card for objects (a device, a project, a collection item) and highlighted states. */
export function Surface({ as: Tag = 'div', tone = 'plain', className = '', children, ...rest }: {
  as?: 'div' | 'article' | 'section' | 'li'; tone?: 'plain' | 'accent' | 'subtle'; className?: string; children: ReactNode;
} & HTMLAttributes<HTMLElement>) {
  return <Tag className={`ui-surface ui-surface--${tone}${className ? ' ' + className : ''}`} {...rest}>{children}</Tag>;
}

/** Honest empty state: serif title, one sentence, at most one action. */
export function EmptyState({ title, description, action, icon: Icon }: {
  title: ReactNode; description?: ReactNode; action?: ReactNode; icon?: LucideIcon;
}) {
  return <div className="ui-empty">
    {Icon && <Icon className="ui-empty-icon" size={28} strokeWidth={1.5} aria-hidden="true" />}
    <p className="ui-empty-title">{title}</p>
    {description && <p className="ui-empty-desc">{description}</p>}
    {action && <div className="ui-empty-action">{action}</div>}
  </div>;
}

/** Loading placeholder. Keeps a readable status text for screen readers and text queries. */
export function Skeleton({ label = '正在读取…', lines = 3, variant = 'rows' }: {
  label?: string; lines?: number; variant?: 'rows' | 'text' | 'tiles';
}) {
  return <div className={`ui-skeleton ui-skeleton--${variant}`} role="status">
    <span className="sr-only">{label}</span>
    <div aria-hidden="true">{Array.from({ length: lines }, (_, i) => <span key={i} className="ui-skeleton-bar" />)}</div>
  </div>;
}

/** Numeric tile for ledger, finance, health and homelab summaries. */
export function StatTile({ label, value, detail, tone = 'neutral' }: {
  label: ReactNode; value: ReactNode; detail?: ReactNode; tone?: 'neutral' | 'ok' | 'warn' | 'danger' | 'accent';
}) {
  return <div className={`ui-stat ui-stat--${tone}`}>
    <span className="ui-stat-label">{label}</span>
    <span className="ui-stat-value">{value}</span>
    {detail && <span className="ui-stat-detail">{detail}</span>}
  </div>;
}
