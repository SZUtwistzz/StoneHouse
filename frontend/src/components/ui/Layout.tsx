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

export type SkeletonVariant = 'rows' | 'text' | 'tiles' | 'page' | 'split' | 'today';

const range = (n: number) => Array.from({ length: Math.max(1, n) }, (_, i) => i);
const Bar = ({ k = '' }: { k?: string }) => <span className={'ui-sk' + (k ? ' ui-sk--' + k : '')} />;
const SkRows = ({ n }: { n: number }) => <span className="ui-sk-rows">{range(n).map(i => <span key={i} className="ui-sk-row">
  <span className="ui-sk-row-text"><Bar k="title" /><Bar k="sub" /></span><Bar k="meta" />
</span>)}</span>;
const SkText = ({ n }: { n: number }) => <span className="ui-sk-text">{range(n).map(i => <Bar key={i} k="line" />)}</span>;
const SkHead = () => <span className="ui-sk-head"><Bar k="h1" /><Bar k="lede" /></span>;

/**
 * Loading placeholder shaped like what is coming, so nothing jumps when it arrives: list rows, prose, tiles,
 * a whole page (header + rows), a list beside a reader, or the Today layout. Warm paper blocks with one soft
 * light sweeping across all of them; it fades in only after a beat, so fast answers never flash. Keeps a
 * readable status for screen readers and text queries.
 */
export function Skeleton({ label = '正在读取…', lines = 3, variant = 'rows' }: {
  label?: string; lines?: number; variant?: SkeletonVariant;
}) {
  let body: ReactNode;
  switch (variant) {
    case 'text': body = <SkText n={lines} />; break;
    case 'tiles': body = <span className="ui-sk-tiles">{range(lines).map(i => <span key={i} className="ui-sk-tile"><Bar k="tile-title" /><Bar k="tile-value" /><Bar k="sub" /></span>)}</span>; break;
    case 'page': body = <><SkHead /><SkRows n={lines} /></>; break;
    case 'split': body = <span className="ui-sk-split"><SkRows n={lines} /><span className="ui-sk-reader"><Bar k="h2" /><SkText n={4} /></span></span>; break;
    case 'today': body = <>
      <span className="ui-sk-head ui-sk-head--today"><Bar k="display" /><Bar k="lede" /></span>
      <span className="ui-sk-today">
        <span className="ui-sk-timeline">{range(4).map(i => <span key={i} className="ui-sk-slot"><Bar k="time" /><span className="ui-sk-dot" /><span className="ui-sk-row-text"><Bar k="title" /><Bar k="sub" /></span></span>)}</span>
        <span className="ui-sk-side"><Bar k="section" /><SkRows n={2} /><Bar k="section" /><SkRows n={3} /></span>
      </span>
    </>; break;
    default: body = <SkRows n={lines} />;
  }
  return <div className={`ui-skeleton ui-skeleton--${variant}`} role="status">
    <span className="sr-only">{label}</span>
    <div aria-hidden="true">{body}</div>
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
