import { useMemo, useState } from 'react';
import { itemSize, rotate, topicSize, type StarGraph, type StarItem, type StarTopic, type Vec3 } from './layout';

export interface StarMapProps {
  graph: StarGraph;
  layout: { topics: Vec3[]; items: Vec3[] };
  /** Topic the page is filtered to (camera focus in 3D, highlight in 2D). */
  focusTopic: string | null;
  /** Topic hovered in the chip row below the map. */
  hotTopic: string | null;
  onTopic: (topic: StarTopic | null) => void;
  onOpen: (item: StarItem) => void;
  onActive: (text: string | null) => void;
}

const W = 1000, H = 520;

/** Static 2D projection of the same layout: reduced motion, no WebGL, while the 3D chunk loads, and tests. */
export default function StarMap2D({ graph, layout, focusTopic, hotTopic, onTopic, onOpen, onActive }: StarMapProps) {
  const [hover, setHover] = useState<{ kind: 'topic' | 'item'; i: number } | null>(null);
  const proj = useMemo(() => {
    const rot = (p: Vec3) => rotate(p, 0.55, 0.32);
    const all = [...layout.topics, ...layout.items].map(rot);
    const span = Math.max(1, ...all.map(p => Math.max(Math.abs(p[0]) / (W / 2 - 60), Math.abs(p[1]) / (H / 2 - 50))));
    const to = (p: Vec3) => ({ x: W / 2 + p[0] / span, y: H / 2 - p[1] / span, z: p[2], k: 1 / span });
    return { topics: layout.topics.map(p => to(rot(p))), items: layout.items.map(p => to(rot(p))) };
  }, [layout]);
  const lit = useMemo(() => {
    const topic = hover?.kind === 'topic' ? graph.topics[hover.i]!.id : hotTopic ?? focusTopic;
    if (hover?.kind === 'item') return { items: new Set([hover.i]), topics: new Set(graph.items[hover.i]!.topics) };
    if (!topic) return null;
    return { items: new Set(graph.items.map((it, i) => (it.topics.includes(topic) ? i : -1)).filter(i => i >= 0)), topics: new Set([topic]) };
  }, [hover, hotTopic, focusTopic, graph]);
  const zMax = Math.max(1, ...proj.items.map(p => Math.abs(p.z)), ...proj.topics.map(p => Math.abs(p.z)));
  const depth = (z: number) => 0.55 + 0.45 * ((z / zMax + 1) / 2);
  const itemOrder = graph.items.map((_, i) => i).sort((a, b) => proj.items[a]!.z - proj.items[b]!.z);
  const enter = (h: typeof hover) => {
    setHover(h);
    if (!h) return onActive(null);
    if (h.kind === 'topic') { const t = graph.topics[h.i]!; onActive(`${t.name} · ${t.count} 条收藏`); }
    else { const it = graph.items[h.i]!; onActive(`${it.title} · ${it.meta}`); }
  };
  return <svg className="star2d" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid meet" role="group" aria-label="收藏知识星图">
    <defs>
      <filter id="star2d-glow" x="-100%" y="-100%" width="300%" height="300%"><feGaussianBlur stdDeviation="6" /></filter>
    </defs>
    <g className="star2d-links">{graph.links.map((l, n) => {
      const a = proj.items[l.item]!, b = proj.topics[l.topic]!;
      const on = !lit || (lit.items.has(l.item) && lit.topics.has(graph.topics[l.topic]!.id));
      return <line key={n} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={graph.topics[l.topic]!.color} className={on ? 'is-on' : 'is-dim'} />;
    })}</g>
    <g>{itemOrder.map(i => {
      const it = graph.items[i]!, p = proj.items[i]!;
      const r = itemSize(it.weight) * 0.9 * depth(p.z);
      const dim = lit && !lit.items.has(i);
      return <g key={it.id} className={`star2d-item is-${it.state}${dim ? ' is-dim' : ''}${hover?.kind === 'item' && hover.i === i ? ' is-hot' : ''}`}
        transform={`translate(${p.x.toFixed(1)} ${p.y.toFixed(1)})`} role="link" tabIndex={0} aria-label={`${it.title}，${it.meta}`}
        onPointerEnter={() => enter({ kind: 'item', i })} onPointerLeave={() => enter(null)} onFocus={() => enter({ kind: 'item', i })} onBlur={() => enter(null)}
        onClick={() => onOpen(it)} onKeyDown={e => { if (e.key === 'Enter') onOpen(it); }}>
        <circle className="star2d-halo" r={r * 2.4} fill={it.color} filter="url(#star2d-glow)" />
        <circle className="star2d-body" r={r} fill={it.color} stroke={it.color} />
      </g>;
    })}</g>
    <g>{graph.topics.map((t, i) => {
      const p = proj.topics[i]!;
      const r = topicSize(t.count) * 0.75;
      const dim = lit && !lit.topics.has(t.id);
      return <g key={t.id} className={`star2d-topic${dim ? ' is-dim' : ''}${focusTopic === t.id ? ' is-focus' : ''}`} transform={`translate(${p.x.toFixed(1)} ${p.y.toFixed(1)})`}
        role="button" tabIndex={0} aria-pressed={focusTopic === t.id} aria-label={`主题 ${t.name}，${t.count} 条收藏`}
        onPointerEnter={() => enter({ kind: 'topic', i })} onPointerLeave={() => enter(null)} onFocus={() => enter({ kind: 'topic', i })} onBlur={() => enter(null)}
        onClick={() => onTopic(focusTopic === t.id ? null : t)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onTopic(focusTopic === t.id ? null : t); } }}>
        <circle r={r * 2.6} fill={t.color} className="star2d-topic-halo" filter="url(#star2d-glow)" />
        <circle r={r} fill={t.color} className="star2d-topic-core" />
        <text y={r + 18} className="star2d-label">{t.name}</text>
      </g>;
    })}</g>
  </svg>;
}
