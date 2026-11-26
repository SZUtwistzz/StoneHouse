import { Link } from 'react-router-dom';
import { relativeTime } from '../ui';
import { criticalDisk, isTrend, level, percentOf, type DeviceItem, type Profile } from './deviceProfile';
import { DeviceGlyph, Meter, Sparkline } from './marks';

type Row = { device: DeviceItem; profile: Profile };

function CpuCell({ d }: { d: DeviceItem }) {
  if (d.cpuPercent == null) return <span className="hl-muted">—</span>;
  if (isTrend(d.cpuSpark)) {
    const peak = Math.max(...d.cpuSpark.map(p => p.value));
    return <div className="hl-cpu">
      <span className="hl-num">{d.cpuPercent}%</span>
      <Sparkline points={d.cpuSpark} label={`近 1 小时处理器，当前 ${d.cpuPercent}%，峰值 ${peak}%`} />
    </div>;
  }
  const when = relativeTime(d.lastSeenAt);
  return <div className="hl-stale"><span className="hl-num">{d.cpuPercent}%</span>{when && <span className="hl-muted">上次采样 {when}</span>}</div>;
}

function MemoryCell({ d, stale }: { d: DeviceItem; stale: boolean }) {
  if (!d.memory) return <span className="hl-muted">—</span>;
  const pct = percentOf(d.memory.usedGb, d.memory.totalGb);
  return <div className={stale ? 'hl-gauge hl-stale' : 'hl-gauge'}>
    <span className="hl-num">{d.memory.label}</span>
    <Meter percent={pct} label={`内存已用 ${Math.round(pct)}%`} />
  </div>;
}

function StorageCell({ d }: { d: DeviceItem }) {
  if (!d.disk) return <span className="hl-muted">—</span>;
  const pct = percentOf(d.disk.usedGb, d.disk.totalGb);
  if (d.disks.length > 1) {
    const tight = criticalDisk(d.disks);
    const barTone = tight ? level(tight.usedPercent) : level(pct);
    const summaryTone = level(pct);
    return <div className="hl-gauge">
      <span className={'hl-num is-' + summaryTone}>{d.disk.freeLabel}</span>
      <Meter
        percent={pct}
        tone={barTone}
        label={`存储总已用 ${Math.round(pct)}%，${d.disk.label}${tight ? `；${tight.name} 已用 ${Math.round(tight.usedPercent)}%` : ''}`}
      />
      {tight
        ? <span className={'hl-disk-note is-' + level(tight.usedPercent)}>{tight.name} · {tight.freeLabel}</span>
        : <span className="hl-muted">{d.disks.length} 个卷</span>}
    </div>;
  }
  return <div className="hl-gauge">
    <span className={'hl-num is-' + level(pct)}>{d.disk.freeLabel}</span>
    <Meter percent={pct} label={`存储已用 ${Math.round(pct)}%，${d.disk.label}`} />
  </div>;
}

/** Dense device list: one ruled row per device, readings in fixed columns. */
export function DeviceTable({ rows }: { rows: Row[] }) {
  return <div className="hl-table" role="list" aria-label="设备">
    <div className="hl-table-head" aria-hidden="true">
      <span>设备</span><span>网络</span><span>处理器</span><span>内存</span><span>存储</span><span />
    </div>
    {rows.map(({ device: d, profile: p }) => {
      if (p.ghost) {
        return <div className="hl-row is-ghost" role="listitem" key={d.id}>
          <div className="hl-id"><DeviceGlyph kind={d.kind} ghost /><div><span className="hl-name">{d.name}</span><span className="hl-sub">{d.kindLabel}</span></div></div>
          <div className="hl-ghost-note">还没接入 · <Link className="hl-row-link" to={d.href}>查看接入方法</Link></div>
        </div>;
      }
      const stale = !isTrend(d.cpuSpark) && d.cpuPercent != null;
      return <div className={'hl-row' + (d.pendingEvents > 0 ? ' has-alert' : '')} role="listitem" key={d.id}>
        <div className="hl-id">
          <DeviceGlyph kind={d.kind} />
          <div>
            <Link className="hl-name hl-row-link" to={d.href}>{d.name}</Link>
            <span className="hl-sub">{p.identity}</span>
          </div>
        </div>
        <div className="hl-link">
          <span className={'hl-conn is-' + p.connection}><i aria-hidden="true" />{p.linkLabel}</span>
          {d.lastUpdatedLabel && <span className="hl-muted">{d.lastUpdatedLabel}</span>}
        </div>
        <div className="hl-cell" data-label="处理器"><span className="sr-only">处理器</span><CpuCell d={d} /></div>
        <div className="hl-cell" data-label="内存"><span className="sr-only">内存</span><MemoryCell d={d} stale={stale} /></div>
        <div className="hl-cell" data-label="存储"><span className="sr-only">存储</span><StorageCell d={d} /></div>
        <div className="hl-alert-cell">
          {d.pendingEvents > 0 && <Link className="hl-alert" to={`/events?device=${encodeURIComponent(d.id)}&status=pending`}>{d.pendingEvents} 条告警</Link>}
        </div>
      </div>;
    })}
  </div>;
}
