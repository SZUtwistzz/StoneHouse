import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { read, type Get } from '../../live/api';
import type { MapConfig } from './amap';
import { DayMap as DayFallback, TripMap as TripFallback, type DayMapProps, type TripMapProps } from './FootprintMap';
import type { DrawSegment, LngLat } from './draw';
import { noMap, sdkCallback, type Focus, type FromMap, type InitResult, type Scene, type ToMap } from './map-frame-protocol';

export type { DayFocus } from './FootprintMap';

// Only the map geometry crosses the frame boundary. The SDK has no use for collection times.
function geometry(segments: DrawSegment[]): DrawSegment[] {
  return segments.map(({ mode, points }) => ({ mode, points: points.map(([, lon, lat]) => [0, lon, lat]) }));
}

function MapFrame({ scene, focus, label, onPick, fallback }: {
  scene: Scene; focus: Focus; label: string; onPick?: (id: string) => void; fallback: ReactNode;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [port, setPort] = useState<MessagePort | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const pick = useRef(onPick);
  pick.current = onPick;
  useEffect(() => {
    let active: MessagePort | undefined;
    const deadline = window.setTimeout(() => setUnavailable(true), 15000);
    function connect(event: MessageEvent) {
      if (active || event.origin !== 'null' || event.source !== frame.current?.contentWindow || event.data !== 'footprint-map-ready' || event.ports.length !== 1) return;
      window.clearTimeout(deadline);
      active = event.ports[0];
      setPort(active);
    }
    window.addEventListener('message', connect);
    return () => { window.removeEventListener('message', connect); window.clearTimeout(deadline); active?.close(); };
  }, []);
  useEffect(() => {
    if (!port) return;
    let current = true;
    const config = read<MapConfig>('/v1/life/map').catch(() => noMap);
    void config.then(value => { if (current) port.postMessage({ type: 'config', config: value } satisfies ToMap); });
    port.onmessage = async ({ data }: MessageEvent<FromMap>) => {
      if (data?.type === 'pick' && typeof data.id === 'string') { pick.current?.(data.id); return; }
      if (data?.type !== 'init' || typeof data.query !== 'string' || data.query.length > 4096 || !sdkCallback.test(data.callback)) return;
      const cfg = await config;
      const query = new URLSearchParams(data.query);
      if (!current || !cfg.key || query.get('key') !== cfg.key) return;
      query.delete('callback');
      query.delete('jscode');
      // The child may ask only for the SDK's bootstrap response, never an arbitrary URL or API.
      const initPath = '/v1/life/amap-service/v3/log/init?' + query;
      let result = await read<InitResult>(initPath).catch(() => ({ status: '0' }));
      if (current && result?.status !== '1') {
        await new Promise(resolve => window.setTimeout(resolve, 400));
        if (current) result = await read<InitResult>(initPath).catch(() => ({ status: '0' }));
      }
      if (current) port.postMessage({ type: 'init-result', callback: data.callback, result } satisfies ToMap);
    };
    return () => { current = false; port.onmessage = null; };
  }, [port]);
  useEffect(() => { port?.postMessage({ type: 'scene', scene } satisfies ToMap); }, [port, scene]);
  useEffect(() => { port?.postMessage({ type: 'focus', focus } satisfies ToMap); }, [port, focus]);
  if (unavailable) return fallback;
  return <iframe ref={frame} className={`fp-map fp-map-frame${scene.kind === 'trip' ? ' fp-map--trip' : ''}`}
    title={label} aria-label={label} src="/footprint-map.html" sandbox="allow-scripts" referrerPolicy="no-referrer"
    onError={() => setUnavailable(true)} onLoad={() => frame.current?.contentWindow?.postMessage('footprint-map-connect', '*')} />;
}

type FootprintDay = Get<'/v1/life/footprints/day'>;

function currentPosition(day: FootprintDay): LngLat | null {
  if (!day.isToday) return null;
  const point = day.track.segments.at(-1)?.points.at(-1);
  const stay = day.stays.at(-1);
  if (stay && (!point || stay.endMinute >= point[0])) return stay.blurred ? null : stay.center;
  return point ? [point[1], point[2]] : null;
}

export function DayMap(props: Omit<DayMapProps, 'day'> & { day: FootprintDay }) {
  const { day, focus, onPickStay, label } = props;
  const scene = useMemo<Extract<Scene, { kind: 'day' }>>(() => ({ kind: 'day', day: {
    date: day.date, isToday: day.isToday, currentPosition: currentPosition(day),
    track: { bbox: day.track.bbox, segments: geometry(day.track.segments) },
    stays: day.stays.map(({ id, name, center, blurred, category }) => ({ id, name, center, blurred, category })),
    halos: day.halos.map(({ center, radiusM, label }) => ({ center, radiusM, label })),
  } }), [day]);
  return <MapFrame scene={scene} focus={focus} label={label}
    onPick={id => { if (day.stays.some(stay => stay.id === id && !stay.blurred)) onPickStay(id); }}
    fallback={<DayFallback {...props} day={scene.day} config={noMap} />} />;
}

export function TripMap(props: TripMapProps) {
  const { days, bbox, focus, label } = props;
  const scene = useMemo<Scene>(() => ({ kind: 'trip', bbox, days: days.map(({ dayIndex, segments }) => ({ dayIndex, segments: geometry(segments) })) }), [days, bbox]);
  return <MapFrame scene={scene} focus={focus} label={label} fallback={<TripFallback {...props} config={noMap} />} />;
}
