import { lazy, Suspense, useState } from 'react';
import { useMotionAllowed } from '../homelab/marks';
import { FlightMap, type Overview } from './FlightMap';
import { GRADE_LABEL, GRADE_ORDER } from './palette';

const Globe3D = lazy(() => import('./Globe3D'));

const canWebGL = () => {
  if (typeof window === 'undefined' || (typeof WebGL2RenderingContext === 'undefined' && typeof WebGLRenderingContext === 'undefined')) return false;
  try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') ?? c.getContext('webgl')); } catch { return false; }
};
const media = (q: string) => typeof matchMedia === 'function' && matchMedia(q).matches;

/**
 * Starry globe with every chain; the 2D chart stands in when WebGL is missing or fails.
 * Under reduced motion the globe stays still (no spin, no moving lights) but can still be dragged.
 */
export function GlobeCard({ data, selected, onSelect, linkFor }: {
  data: Overview; selected: string | null; onSelect: (key: string) => void; linkFor: (key: string) => string;
}) {
  const motion = useMotionAllowed();
  const [webgl] = useState(canWebGL);
  const [failed, setFailed] = useState(false);
  const quality = media('(max-width: 760px), (pointer: coarse)') ? 'low' : 'high';
  const touch = media('(pointer: coarse)');
  const flat = <div className="globe-flat"><FlightMap routes={data.routes} services={data.services} selected={selected} linkFor={linkFor} /></div>;
  const three = webgl && !failed;
  return <section className={'globe-card' + (data.stale ? ' is-stale' : '')} aria-label="代理链路地球仪">
    {three
      ? <Suspense fallback={<div className="globe-stage is-loading" role="status"><span className="sr-only">正在载入地球</span></div>}>
          <Globe3D routes={data.routes} services={data.services} selected={selected} motion={motion} quality={quality} onSelect={onSelect} onFail={() => setFailed(true)} />
        </Suspense>
      : flat}
    <div className="globe-foot">
      <p className="globe-legend">
        {GRADE_ORDER.map(g => <span key={g} className={'globe-key g-' + g}>{GRADE_LABEL[g]}</span>)}
        <span className="globe-key is-down">中断</span>
      </p>
      <p className="globe-caption">{three ? (touch ? '拖动旋转 · 双指缩放 · 点链路查看' : '拖动旋转 · ⌘ + 滚轮或双指捏合缩放 · 点链路查看') : '点链路查看'}；光点越慢，延迟越高</p>
    </div>
  </section>;
}
