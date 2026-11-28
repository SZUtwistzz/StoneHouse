import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { Get } from '../../live/api';
import { useMotionAllowed } from '../homelab/marks';
import { useWidth } from '../viz/charts';
import { COASTS, ISLAND_DASHES } from './coast';
import { CHART_RATIO, EXTENT, HOME, LA, along, bow, chartRegionPoint, greatCircle, inInset, packetSeconds, pathOf, project, type Pt } from './geo';

export type Overview = Get<'/v1/homelab/proxy'>;
export type RouteView = Overview['routes'][number];
type Kind = RouteView['hops'][number]['kind'];

/** Below this width the chart turns into a vertical schematic (Shenzhen on top, Los Angeles below). */
const VERTICAL_BELOW = 560;

type Placed = { key: string; kind: Kind; name: string; pt: Pt; alert: boolean };
type Line = { route: RouteView; points: Pt[]; d: string };
type Geometry = {
  width: number; height: number; vertical: boolean;
  home: Pt; nodes: Placed[]; lines: Line[];
  inset: { cx: number; cy: number; r: number };
};

// ---------------------------------------------------------------- geometry

function landingNodes(routes: RouteView[]) {
  const seen = new Map<string, RouteView['hops'][number]>();
  for (const r of routes) for (const h of r.hops) if (inInset(h.regionCode) && !seen.has(h.nodeKey)) seen.set(h.nodeKey, h);
  const order = { vps: 0, airport: 1, residential: 2 } as const;
  return [...seen.values()].sort((a, b) => order[a.kind] - order[b.kind] || a.name.localeCompare(b.name, 'zh'));
}

function entryNodes(routes: RouteView[]) {
  const seen = new Map<string, RouteView['hops'][number]>();
  for (const r of routes) for (const h of r.hops) if (!inInset(h.regionCode) && !seen.has(h.nodeKey)) seen.set(h.nodeKey, h);
  return [...seen.values()];
}

/**
 * Cubic from a to b that leaves downward and arrives from above, or from the left when `fromLeft`
 * (so chains landing low in the inset don't run through the marks stacked above them).
 * Sampled so packets and labels can walk it.
 */
function verticalCurve(a: Pt, b: Pt, fromLeft = false, steps = 32): Pt[] {
  const dy = (b.y - a.y) * 0.5;
  const c1 = { x: a.x, y: a.y + dy };
  const c2 = fromLeft ? { x: b.x - 70, y: b.y } : { x: b.x, y: b.y - dy };
  return Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps;
    const u = 1 - t;
    return {
      x: u ** 3 * a.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t ** 3 * b.x,
      y: u ** 3 * a.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t ** 3 * b.y,
    };
  });
}

function wideGeometry(routes: RouteView[], alerting: Set<string>, width: number): Geometry {
  const height = Math.max(300, Math.round(width / CHART_RATIO));
  const p = (ll: readonly [number, number]) => project(ll, width, height);
  const la = p(LA);
  const r = Math.max(52, Math.min(72, width * 0.06));
  const inset = { cx: la.x, cy: la.y, r };
  const landing = landingNodes(routes);
  const slot = new Map(landing.map((h, i) => [h.nodeKey, {
    x: inset.cx - r * 0.42,
    y: inset.cy + (landing.length === 1 ? 0 : -r * 0.5 + (r * (i / (landing.length - 1)))),
  }]));
  // Two entry nodes in the same city stack a few pixels apart.
  const home = p(HOME);
  const used = new Map<string, number>();
  const entry = new Map(entryNodes(routes).map(h => {
    let at = p(chartRegionPoint(h.regionCode));
    // Hong Kong is next door to Shenzhen: nudge it off the home mark so both stay legible.
    if (Math.hypot(at.x - home.x, at.y - home.y) < 16) at = { x: home.x + 16, y: home.y + 14 };
    const n = used.get(h.regionCode) ?? 0;
    used.set(h.regionCode, n + 1);
    return [h.nodeKey, { x: at.x + n * 12, y: at.y + n * 12 }];
  }));
  const lines = routes.map((route, i) => {
    const amount = (i - (routes.length - 1) / 2) * Math.max(10, width * 0.014);
    const pts: Pt[] = [home];
    let geo: readonly [number, number] = HOME;
    for (const h of route.hops) {
      const target = slot.get(h.nodeKey);
      const last = pts[pts.length - 1]!;
      if (target && geo === LA) { pts.push(target); continue; }
      const end: readonly [number, number] = target ? LA : chartRegionPoint(h.regionCode);
      let leg = greatCircle(geo, end).map(p);
      if (target) {
        leg = leg.filter(q => Math.hypot(q.x - inset.cx, q.y - inset.cy) > r);
        leg.push(target);
      } else {
        leg[leg.length - 1] = entry.get(h.nodeKey)!;
      }
      leg[0] = last;
      const long = Math.hypot(leg[leg.length - 1]!.x - last.x, leg[leg.length - 1]!.y - last.y) > 80;
      pts.push(...(long ? bow(leg, amount) : leg).slice(1));
      geo = target ? LA : end;
    }
    return { route, points: pts, d: pathOf(pts) };
  });
  return { width, height, vertical: false, home, nodes: placeNodes(routes, alerting, slot, entry), lines, inset };
}

function verticalGeometry(routes: RouteView[], alerting: Set<string>, width: number): Geometry {
  const height = 480;
  const home = { x: width / 2, y: 44 };
  const r = Math.min(width * 0.3, 92);
  const inset = { cx: width / 2, cy: height - r - 34, r };
  const landing = landingNodes(routes);
  const slot = new Map(landing.map((h, i) => [h.nodeKey, {
    x: inset.cx - r * 0.38,
    y: inset.cy + (landing.length === 1 ? 0 : -r * 0.45 + (r * 0.9 * i) / (landing.length - 1)),
  }]));
  const entries = entryNodes(routes).sort((a, b) => chartRegionPoint(a.regionCode)[0] - chartRegionPoint(b.regionCode)[0]);
  const entry = new Map(entries.map((h, i) => [h.nodeKey, { x: 32 + ((width - 64) * (i + 0.5)) / entries.length, y: 150 }]));
  const lines = routes.map(route => {
    const pts: Pt[] = [home];
    for (const h of route.hops) {
      const from = pts[pts.length - 1]!;
      const to = slot.get(h.nodeKey) ?? entry.get(h.nodeKey)!;
      const inside = slot.has(h.nodeKey) && Math.abs(from.y - inset.cy) < r;
      pts.push(...(inside ? [to] : verticalCurve(from, to, slot.has(h.nodeKey)).slice(1)));
    }
    return { route, points: pts, d: pathOf(pts) };
  });
  return { width, height, vertical: true, home, nodes: placeNodes(routes, alerting, slot, entry), lines, inset };
}

function placeNodes(routes: RouteView[], alerting: Set<string>, slot: Map<string, Pt>, entry: Map<string, Pt>): Placed[] {
  const seen = new Map<string, Placed>();
  for (const route of routes) for (const h of route.hops) {
    if (seen.has(h.nodeKey)) continue;
    seen.set(h.nodeKey, { key: h.nodeKey, kind: h.kind, name: h.name, pt: slot.get(h.nodeKey) ?? entry.get(h.nodeKey)!, alert: alerting.has(h.serviceKey) });
  }
  return [...seen.values()];
}

// ---------------------------------------------------------------- drawing

function Glyph({ kind, at }: { kind: Kind | 'home'; at: Pt }) {
  const t = `translate(${at.x.toFixed(1)} ${at.y.toFixed(1)})`;
  if (kind === 'home') return <g className="rt-glyph is-home" transform={t}><circle r={8} className="rt-glyph-halo" /><circle r={3.6} /></g>;
  if (kind === 'airport') return <g className="rt-glyph" transform={t}><rect x={-4.5} y={-4.5} width={9} height={9} transform="rotate(45)" /></g>;
  if (kind === 'vps') return <g className="rt-glyph" transform={t}><rect x={-5} y={-5} width={10} height={10} rx={1} /><rect x={-2} y={-2} width={4} height={4} className="rt-glyph-core" /></g>;
  return <g className="rt-glyph" transform={t}><circle r={5.2} /><circle r={2} className="rt-glyph-core" /></g>;
}

function spoken(r: RouteView) {
  return [r.name, r.statusLabel, r.latencyMs != null ? `${Math.round(r.latencyMs)} 毫秒` : '暂无采样', r.lossLabel ? `丢包 ${r.lossLabel}` : null].filter(Boolean).join('，');
}

function Graticule({ width, height }: { width: number; height: number }) {
  const lons = Array.from({ length: 15 }, (_, i) => 110 + i * 10).filter(l => l < EXTENT.east);
  const lats = [10, 20, 30, 40, 50];
  const x = (lon: number) => project([lon, 0], width, height).x;
  const y = (lat: number) => project([EXTENT.west, lat], width, height).y;
  return <g className="rt-grid" aria-hidden="true">
    {lons.map(l => <path key={l} d={`M${x(l).toFixed(1)} 0V${height}`} className={l === 180 ? 'is-dateline' : ''} />)}
    {lats.map(l => <path key={l} d={`M0 ${y(l).toFixed(1)}H${width}`} />)}
    {lats.map(l => <text key={'t' + l} x={6} y={y(l) - 4} className="rt-grid-tick">{l}°</text>)}
    <text x={x(180) + 5} y={14} className="rt-grid-tick">180°</text>
  </g>;
}

function Coast({ width, height }: { width: number; height: number }) {
  const p = (ll: readonly [number, number]) => project(ll, width, height);
  return <g className="rt-coast" aria-hidden="true">
    {COASTS.map((c, i) => <path key={i} d={pathOf(c.points.map(p)) + (c.closed ? 'Z' : '')} className={c.closed ? 'is-island' : ''} />)}
    {ISLAND_DASHES.map((ll, i) => { const q = p(ll); return <path key={'a' + i} d={`M${(q.x - 3).toFixed(1)} ${q.y.toFixed(1)}h6`} />; })}
  </g>;
}

export function FlightMap({ routes, services, selected, linkFor }: {
  routes: RouteView[];
  services: Overview['services'];
  selected: string | null;
  linkFor: (routeKey: string) => string;
}) {
  const [ref, width] = useWidth<HTMLDivElement>(1040);
  const motion = useMotionAllowed();
  const svg = useRef<SVGSVGElement | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const alerting = useMemo(() => new Set(services.filter(s => s.alert).map(s => s.key)), [services]);
  const vertical = width < VERTICAL_BELOW;
  const g = useMemo(() => (vertical ? verticalGeometry : wideGeometry)(routes, alerting, width), [routes, alerting, width, vertical]);

  // Chains connect once, shortest first; afterwards the packets take over.
  const order = useMemo(() => [...routes].sort((a, b) => (a.latencyMs ?? 1e6) - (b.latencyMs ?? 1e6)).map(r => r.key), [routes]);
  const [drawn, setDrawn] = useState(!motion);
  useEffect(() => {
    if (!motion) { setDrawn(true); return; }
    const t = window.setTimeout(() => setDrawn(true), 700 + order.length * 80);
    return () => window.clearTimeout(t);
  }, [motion, order.length]);

  // Packets only run while the chart is on screen and the tab is visible.
  useEffect(() => {
    const el = svg.current;
    if (!el || typeof el.pauseAnimations !== 'function') return;
    let onScreen = true;
    const sync = () => (onScreen && document.visibilityState === 'visible' ? el.unpauseAnimations() : el.pauseAnimations());
    const io = typeof IntersectionObserver === 'function' ? new IntersectionObserver(([e]) => { onScreen = !!e?.isIntersecting; sync(); }) : null;
    io?.observe(el);
    document.addEventListener('visibilitychange', sync);
    return () => { io?.disconnect(); document.removeEventListener('visibilitychange', sync); };
  }, []);

  const active = hover ?? selected;
  const label = active ? g.lines.find(l => l.route.key === active) : undefined;
  const labelAt = label ? along(label.points, 0.5) : null;

  return <div className="rt-chart" ref={ref}>
    <svg ref={svg} className={'rt-map' + (g.vertical ? ' is-vertical' : '')} width={g.width} height={g.height} viewBox={`0 0 ${g.width} ${g.height}`}
      role="group" aria-label="代理链路航线图">
      {!g.vertical && <><Graticule width={g.width} height={g.height} /><Coast width={g.width} height={g.height} /></>}
      {g.vertical && <text className="rt-ocean is-vertical" x={g.width - 22} y={g.height / 2 - 40}>太平洋</text>}
      {!g.vertical && <text className="rt-ocean" {...project([186, 27], g.width, g.height)} textAnchor="middle">太 平 洋</text>}

      <g className="rt-inset" aria-hidden="true">
        <circle cx={g.inset.cx} cy={g.inset.cy} r={g.inset.r} />
        <text className="rt-place" x={g.inset.cx} y={g.inset.cy - g.inset.r - 8} textAnchor="middle">洛杉矶</text>
      </g>

      <g className="rt-lines">
        {g.lines.map(({ route: r, points, d }) => {
          const rank = order.indexOf(r.key);
          const dim = !!active && active !== r.key;
          const grade = r.status === 'down' ? '' : r.quality.grade ? ` g-${r.quality.grade}` : '';
          const cls = `rt-arc is-${r.status}${grade}${dim ? ' is-dim' : ''}${active === r.key ? ' is-active' : ''}`;
          const cut = r.status === 'down' ? along(points, 0.55) : null;
          return <Link key={r.key} to={linkFor(r.key)} className="rt-link" aria-label={spoken(r)}
            onPointerEnter={() => setHover(r.key)} onPointerLeave={() => setHover(null)} onFocus={() => setHover(r.key)} onBlur={() => setHover(null)}>
            <path className="rt-hit" d={d} />
            {drawn
              ? <path className={cls} d={d} />
              : <path className={cls + ' is-drawing'} d={d} pathLength={1}>
                  <animate attributeName="stroke-dashoffset" from="1" to="0" dur="0.7s" begin={`${rank * 0.08}s`} fill="freeze" />
                </path>}
            {cut && <path className={'rt-cut' + (dim ? ' is-dim' : '')} d={`M${cut.x - 4} ${cut.y - 4}l8 8m0 -8l-8 8`} />}
            {motion && drawn && r.status !== 'down' && r.latencyMs != null && <circle className={`rt-packet is-${r.status}${grade}${dim ? ' is-dim' : ''}`} r={2.6}>
              <animateMotion dur={`${packetSeconds(r.latencyMs)}s`} repeatCount="indefinite" path={d} />
            </circle>}
            {!motion && r.latencyLabel && !g.vertical && <text className={'rt-note' + (dim ? ' is-dim' : '')} {...offset(along(points, 0.5))}>{r.latencyLabel}</text>}
          </Link>;
        })}
      </g>

      <Glyph kind="home" at={g.home} />
      <text className="rt-place" x={g.home.x + (g.vertical ? 14 : -12)} y={g.home.y + (g.vertical ? 4 : 22)} textAnchor={g.vertical ? 'start' : 'end'}>深圳</text>
      {g.nodes.map(n => <g key={n.key}>
        {n.alert && <>
          <circle className="rt-ring" cx={n.pt.x} cy={n.pt.y} r={11} />
          {motion && <circle className="rt-ring is-pulse" cx={n.pt.x} cy={n.pt.y} r={11}>
            <animate attributeName="r" values="10;20" dur="2.4s" repeatCount="indefinite" />
            <animate attributeName="opacity" values="0.8;0" dur="2.4s" repeatCount="indefinite" />
          </circle>}
        </>}
        <Glyph kind={n.kind} at={n.pt} />
        <text className="rt-node-name" x={n.pt.x + 10} y={n.pt.y + 4}>{n.name}</text>
      </g>)}

      {label && labelAt && <g className="rt-tip" aria-hidden="true">
        <text x={labelAt.x} y={labelAt.y - 12} textAnchor="middle">{label.route.name}{label.route.latencyLabel ? ` · ${label.route.latencyLabel}` : ` · ${label.route.statusLabel}`}</text>
      </g>}
    </svg>
  </div>;
}

const offset = (p: Pt) => ({ x: p.x + 6, y: p.y - 6 });
