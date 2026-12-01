import { lazy, Suspense, useEffect, useState, type MutableRefObject } from 'react';
import type { HomeSignals } from '../../components/assistant';
import { PHONE_QUERY, useMediaQuery } from '../../components/ui';
import { PebbleSprite, type PebbleProps } from './PebbleActor';

export type PebbleSceneProps = PebbleProps & {
  sending: boolean;
  running: boolean;
  /** Beijing hour and date from the workbench clock. */
  hour: number;
  dateKey: string;
  /** The board has loaded, so a later rise in deliveries is news (a hop), not the first count. */
  ready: boolean;
  signals?: MutableRefObject<HomeSignals>;
};

const Pebble2D = lazy(() => import('./Pebble2D'));

/**
 * 小石. The still sprite paints at once; the animated 2D figure loads when the browser is idle and takes over after its
 * first frame. A browser without a 2D canvas keeps the sprite.
 */
export function Pebble(props: PebbleSceneProps) {
  const [capable] = useState(() => typeof window !== 'undefined' && typeof CanvasRenderingContext2D !== 'undefined');
  const [load, setLoad] = useState(false);
  const [failed, setFailed] = useState(false);
  const reduced = useMediaQuery('(prefers-reduced-motion: reduce)');
  const phone = useMediaQuery(PHONE_QUERY);
  useEffect(() => {
    if (!capable) return;
    const idle = window.requestIdleCallback;
    if (idle) { const id = idle(() => setLoad(true), { timeout: 800 }); return () => window.cancelIdleCallback(id); }
    const timer = window.setTimeout(() => setLoad(true), 200);
    return () => window.clearTimeout(timer);
  }, [capable]);
  const sprite = <PebbleSprite {...props} />;
  if (!capable || !load || failed) return sprite;
  return <Suspense fallback={sprite}><Pebble2D {...props} reduced={reduced} phone={phone} onFail={() => setFailed(true)} /></Suspense>;
}
