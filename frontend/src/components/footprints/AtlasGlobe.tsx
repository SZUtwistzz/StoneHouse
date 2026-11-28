import { lazy, Suspense, useEffect, useState } from 'react';
import earthUrl from '../../assets/earth/earth-blue-marble-2048.jpg';
import { useMotionAllowed } from '../homelab/marks';
import { canWebGL } from '../viz/webgl';
import type { GlobeArc, GlobeCity, GlobeMoment } from './LifeGlobe';
import '../routes/globe.css';

const LifeGlobe = lazy(() => import('./LifeGlobe'));
const media = (q: string) => typeof matchMedia === 'function' && matchMedia(q).matches;

export interface AtlasGlobeProps {
  cities: GlobeCity[];
  arcs: GlobeArc[];
  moments: GlobeMoment[];
  diveTo: [number, number] | null;
  onPickTrip: (tripId: string) => void;
  onPickCity: (cityId: string) => void;
  onMomentsDone: (keys: string[]) => void;
  onDove: () => void;
}

/** Flat stand-in when there's no WebGL: the same satellite image, cities as dots, trips as lines. */
function FlatAtlas({ cities, arcs, onPickCity }: Pick<AtlasGlobeProps, 'cities' | 'arcs' | 'onPickCity'>) {
  const x = (lng: number) => lng + 180;
  const y = (lat: number) => 90 - lat;
  return <div className="fp-flat">
    <img src={earthUrl} alt="" className="fp-flat-earth" />
    <svg viewBox="0 0 360 180" preserveAspectRatio="none" className="fp-flat-art" aria-hidden="true">
      {arcs.map(a => <path key={a.id} className={'fp-flat-arc' + (a.upcoming ? ' is-upcoming' : '')} vectorEffect="non-scaling-stroke"
        d={`M${x(a.from[0])},${y(a.from[1])} Q${(x(a.from[0]) + x(a.to[0])) / 2},${Math.min(y(a.from[1]), y(a.to[1])) - 8} ${x(a.to[0])},${y(a.to[1])}`} />)}
    </svg>
    <ul className="fp-flat-cities">{cities.map(c => <li key={c.id}>
      <button type="button" className={'fp-flat-city' + (c.isHome ? ' is-home' : '')}
        ref={el => { el?.style.setProperty('--x', String(x(c.center[0]) / 360)); el?.style.setProperty('--y', String(y(c.center[1]) / 180)); }}
        onClick={() => onPickCity(c.id)} aria-label={c.isHome ? `${c.name}，常驻` : `${c.name}，${c.days} 天`}><span>{c.name}</span></button>
    </li>)}</ul>
  </div>;
}

/** The 一生 window: starry globe, or the flat map when WebGL is missing or fails. */
export function AtlasGlobe(props: AtlasGlobeProps) {
  const motion = useMotionAllowed();
  const [webgl] = useState(canWebGL);
  const [failed, setFailed] = useState(false);
  const [caption, setCaption] = useState<GlobeMoment | null>(null);
  const quality = media('(max-width: 760px), (pointer: coarse)') ? 'low' : 'high';
  const touch = media('(pointer: coarse)');
  const three = webgl && !failed;
  const { moments, onMomentsDone } = props;

  // The flat map has no camera to fly: open a trip straight away.
  const { diveTo, onDove } = props;
  useEffect(() => { if (!three && diveTo) onDove(); }, [three, diveTo, onDove]);

  // Without the globe (or with reduced motion handled inside it) the moment is a still caption.
  useEffect(() => {
    if (three || !moments.length) return;
    setCaption(moments[0]!);
    onMomentsDone(moments.map(m => m.key));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [three]);

  return <section className="globe-card fp-globe" aria-label="去过的城市与旅程">
    {three
      ? <Suspense fallback={<div className="globe-stage fp-globe-stage is-loading" role="status"><span className="sr-only">正在载入地球</span></div>}>
          <LifeGlobe {...props} motion={motion} quality={quality} onFail={() => setFailed(true)}
            onCaption={setCaption}
            onMomentsDone={(keys) => { onMomentsDone(keys); window.setTimeout(() => setCaption(null), motion ? 2600 : 6000); }} />
        </Suspense>
      : <FlatAtlas cities={props.cities} arcs={props.arcs} onPickCity={props.onPickCity} />}
    {caption && <div className="fp-moment" role="status"><strong>{caption.label}</strong><span>{caption.detail}</span></div>}
    <div className="globe-foot">
      <p className="globe-legend">
        <span className="fp-key is-city">去过的城市</span>
        <span className="fp-key is-trip">旅程</span>
        <span className="fp-key is-upcoming">即将出发</span>
      </p>
      <p className="globe-caption">{three ? (touch ? '拖动旋转 · 双指缩放 · 点航线看旅程' : '拖动旋转 · ⌘ + 滚轮缩放 · 点航线看旅程') : '点城市查看'}</p>
    </div>
  </section>;
}
