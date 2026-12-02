import { createPortal } from 'react-dom';
import { type Get } from '../api';
import { RIG } from './pebbleRig.generated';

export type Look = Get<'/v1/settings'>['housebot'];
export type PebbleMode = 'stage' | 'perch' | 'preview';
/** What 小石 is doing on its own at night: nothing, tidying up (dozing at the desk), or holding an urgent reminder. */
export type NightActivity = 'idle' | 'dreaming' | 'urgent';

export interface PebbleProps {
  /** The element 小石 is drawn into: the stage anchor, the perch on the composer, or the wardrobe preview. */
  host: HTMLElement | null;
  mode: PebbleMode;
  look: Look;
  deliveries: number;
  working: boolean;
  activity?: NightActivity;
  onReceive: () => void;
}

/** How 小石 is announced, whichever way it is drawn. */
export const pebbleLabel = (count: number, working: boolean, activity?: NightActivity) => activity === 'urgent' ? '小石有紧急提醒'
  : activity === 'dreaming' ? '小石正在夜间整理' : count ? `捧着 ${count} 份成品的小石` : working ? '正在忙的小石' : '小石';

/** 小石 as a still picture: standing, or holding the finished work. */
export function HouseBotFigure({ count = 0, working = false, activity }: { count?: number; working?: boolean; activity?: NightActivity }) {
  const [w, h] = RIG.size;
  return <span className={'housebot-figure' + (working ? ' is-working' : '')} role="img" aria-label={pebbleLabel(count, working, activity)}>
    <img className="housebot-sprite" src={count ? RIG.stills.hold : RIG.stills.idle} width={Math.round(w * 1.5)} height={Math.round(h * 1.5)} alt="" />
    {activity === 'urgent' && <span className="housebot-urgent-mark" aria-hidden="true">!</span>}
  </span>;
}

/** 小石 still (no canvas, or while the animated figure loads). */
export function PebbleSprite({ host, mode, deliveries, working, activity, onReceive }: PebbleProps) {
  if (!host) return null;
  const figure = <HouseBotFigure count={deliveries} working={working} activity={activity} />;
  return createPortal(deliveries && mode !== 'preview'
    ? <button type="button" className={'pebble-sprite pebble-hit is-' + mode} onClick={onReceive}
      aria-label={'接过小石手里的成品，' + deliveries + ' 份成品'}>{figure}</button>
    : <span className={'pebble-sprite is-' + mode}>{figure}</span>, host);
}
