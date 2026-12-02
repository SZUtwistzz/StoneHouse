import { createPortal } from 'react-dom';
import { HouseBotFigure, type Look, type NightActivity } from '../HouseBotAppearance';

export type PebbleMode = 'stage' | 'perch';

export interface PebbleProps {
  /** The element 小石 is drawn into: the stage anchor, or the perch on the composer. */
  host: HTMLElement | null;
  mode: PebbleMode;
  look: Look;
  deliveries: number;
  working: boolean;
  activity?: NightActivity;
  onReceive: () => void;
}

/** 小石 as the original still sprite (no canvas, or while the animated figure loads). */
export function PebbleSprite({ host, mode, look, deliveries, working, activity, onReceive }: PebbleProps) {
  if (!host) return null;
  const figure = <HouseBotFigure look={look} count={deliveries} working={working} activity={activity} />;
  return createPortal(deliveries
    ? <button type="button" className={'pebble-sprite pebble-hit is-' + mode} onClick={onReceive}
      aria-label={'接过小石手里的成品，' + deliveries + ' 份成品'}>{figure}</button>
    : <span className={'pebble-sprite is-' + mode}>{figure}</span>, host);
}
