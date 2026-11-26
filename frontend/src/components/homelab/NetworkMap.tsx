import { Link } from 'react-router-dom';
import { useWidth } from '../viz/charts';
import { spokenLabel, type DeviceBase, type Profile } from './deviceProfile';
import { GlyphShape, useMotionAllowed } from './marks';

type Row = { device: DeviceBase; profile: Profile };

/** Below this width the two-tier diagram becomes a one-line status chain. */
const CHAIN_BELOW = 560;
const GUTTER = 64;
const BUS_Y = 118;
const TIER_Y = { cloud: 50, carry: 186 } as const;
const HALF = 18; // glyph half-height plus air

function linkClass(p: Profile) {
  return 'hl-wire is-' + p.connection;
}

function spread<T>(items: T[], from: number, to: number) {
  return items.map((item, i) => ({ item, x: from + ((to - from) * (i + 0.5)) / items.length }));
}

/** Two tiers (cloud, carry) hanging off one private-network bus. */
function Schematic({ rows, width }: { rows: Row[]; width: number }) {
  const motion = useMotionAllowed();
  const placed = (['cloud', 'carry'] as const).flatMap(tier =>
    spread(rows.filter(r => r.profile.tier === tier), GUTTER, width - 8).map(({ item, x }) => ({ ...item, x, y: TIER_Y[tier], tier })));
  return <svg className="hl-map" width={width} height={236} viewBox={`0 0 ${width} 236`} role="group" aria-label="私有网络线路图">
    <text className="hl-map-tier" x={0} y={TIER_Y.cloud + 4}>云端</text>
    <text className="hl-map-tier" x={0} y={TIER_Y.carry + 4}>随身</text>
    <text className="hl-map-tier" x={0} y={BUS_Y + 4}>私有网络</text>
    <path className="hl-bus" d={`M${GUTTER} ${BUS_Y}H${width - 4}`} pathLength={1} />

    <g className="hl-wires">
      {placed.map(({ device: d, profile: p, x, y, tier }) => {
        if (p.ghost) return <g key={d.id} />;
        const near = tier === 'cloud' ? y + HALF : y - HALF;
        const wire = `M${x} ${near}V${BUS_Y}`;
        const mid = (near + BUS_Y) / 2;
        const note = p.connection === 'offline' ? '离线' : p.latencyLabel ? (p.connection === 'relay' ? '中继 ' : '') + p.latencyLabel : p.connection === 'relay' ? '中继' : null;
        return <g key={d.id}>
          <path className={linkClass(p)} d={wire} />
          {p.connection === 'relay' && <rect className="hl-relay" x={x - 4.5} y={BUS_Y - 4.5} width={9} height={9} transform={`rotate(45 ${x} ${BUS_Y})`} />}
          {note && <text className="hl-wire-note" x={x + 8} y={mid + 4}>{note}</text>}
          {motion && (p.connection === 'direct' || p.connection === 'report') && <circle className="hl-packet" r={2.5}>
            <animateMotion dur="3.6s" repeatCount="indefinite" begin={`-${(x % 7) * 0.5}s`} path={wire} />
          </circle>}
        </g>;
      })}
    </g>

    {placed.map(({ device: d, profile: p, x, y, tier }) => <Link key={d.id} to={d.href} className="hl-node" aria-label={spokenLabel(d, p)}>
      <rect className="hl-node-focus" x={x - 52} y={tier === 'cloud' ? y - 48 : y - 22} width={104} height={70} rx={6} />
      {d.pendingEvents > 0 && <>
        <circle className="hl-ring" cx={x} cy={y} r={24} />
        {motion && <circle className="hl-ring is-pulse" cx={x} cy={y} r={24}>
          <animate attributeName="r" values="22;32" dur="1.8s" repeatCount="indefinite" />
          <animate attributeName="opacity" values="0.7;0" dur="1.8s" repeatCount="indefinite" />
        </circle>}
      </>}
      <g transform={`translate(${x} ${y})`}><GlyphShape kind={d.kind} ghost={p.ghost} /></g>
      <text className={'hl-node-name' + (p.ghost ? ' is-ghost' : '')} x={x} y={tier === 'cloud' ? y - 32 : y + 34} textAnchor="middle">{d.name}</text>
    </Link>)}
  </svg>;
}

/** Phone-width version: every device sits on the bus in one row; the stub under each glyph is its link style. */
function Chain({ rows, width }: { rows: Row[]; width: number }) {
  const bus = 48;
  const placed = spread(rows, 8, width - 8);
  const slot = (width - 16) / Math.max(1, rows.length) - 8;
  // Fit the label to its slot: Latin glyphs are about 7px wide at 12px, CJK about 12px.
  const short = (name: string) => {
    let used = 0;
    for (let i = 0; i < name.length; i++) {
      used += name.charCodeAt(i) < 256 ? 7 : 12;
      if (used > slot) return name.slice(0, Math.max(1, i - 1)).trimEnd() + '…';
    }
    return name;
  };
  return <svg className="hl-map is-chain" width={width} height={80} viewBox={`0 0 ${width} 80`} role="group" aria-label="私有网络线路图">
    <path className="hl-bus" d={`M8 ${bus}H${width - 8}`} pathLength={1} />
    {placed.map(({ item: { device: d, profile: p }, x }) => <Link key={d.id} to={d.href} className="hl-node" aria-label={spokenLabel(d, p)}>
      <rect className="hl-node-focus" x={x - 24} y={2} width={48} height={74} rx={6} />
      {!p.ghost && <path className={linkClass(p)} d={`M${x} 35V${bus}`} />}
      {p.connection === 'relay' && <rect className="hl-relay" x={x - 3.5} y={bus - 3.5} width={7} height={7} transform={`rotate(45 ${x} ${bus})`} />}
      {d.pendingEvents > 0 && <circle className="hl-ring" cx={x} cy={21} r={17} />}
      <g transform={`translate(${x} 21) scale(0.72)`}><GlyphShape kind={d.kind} ghost={p.ghost} /></g>
      <text className={'hl-node-name is-small' + (p.ghost ? ' is-ghost' : '')} x={x} y={70} textAnchor="middle">{short(d.name)}</text>
    </Link>)}
  </svg>;
}

export function NetworkMap({ rows }: { rows: Row[] }) {
  const [ref, width] = useWidth<HTMLDivElement>(960);
  return <div className="hl-map-wrap" ref={ref}>
    {width < CHAIN_BELOW ? <Chain rows={rows} width={width} /> : <Schematic rows={rows} width={width} />}
  </div>;
}
