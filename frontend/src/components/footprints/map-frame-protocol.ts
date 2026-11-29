import type { MapConfig } from './amap';
import type { DayFocus, DayMapProps, TripMapProps } from './FootprintMap';

export type Scene =
  | { kind: 'day'; day: DayMapProps['day'] }
  | { kind: 'trip'; days: TripMapProps['days']; bbox: TripMapProps['bbox'] };
export type Focus = DayFocus | number;
export type InitResult = { status: string; info?: string; infocode?: string; version?: string };
export type ToMap =
  | { type: 'config'; config: MapConfig }
  | { type: 'scene'; scene: Scene }
  | { type: 'focus'; focus: Focus }
  | { type: 'init-result'; callback: string; result: InitResult };
export type FromMap =
  | { type: 'pick'; id: string }
  | { type: 'init'; query: string; callback: string };

export const noMap: MapConfig = { provider: 'none', key: null, serviceHost: '', style: '' };
export const sdkCallback = /^jsonp_[0-9]+_[0-9]+_$/;
