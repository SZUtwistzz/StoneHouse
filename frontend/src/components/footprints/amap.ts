/**
 * 高德地图 JS API 2.0 for the 足迹 maps. The page gets only the public JS key
 * from `/v1/life/map`; requests that need the security code go through the
 * server's `serviceHost` proxy. Routes are drawn from our own data — nothing
 * about the track is sent to 高德 beyond the area being viewed.
 */
import { read } from '../../live/api';

export interface MapConfig { provider: 'amap' | 'none'; key: string | null; serviceHost: string; style: string }

/** Minimal surface of the AMap namespace that the maps use. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AMapNS = any;

declare global {
  interface Window {
    AMap?: AMapNS;
    _AMapSecurityConfig?: { serviceHost?: string; securityJsCode?: string };
  }
}

let configPromise: Promise<MapConfig> | null = null;
export function mapConfig(): Promise<MapConfig> {
  configPromise ??= read<MapConfig>('/v1/life/map').catch(() => ({ provider: 'none' as const, key: null, serviceHost: '', style: '' }));
  return configPromise;
}

let loadPromise: Promise<AMapNS> | null = null;
/** Load the 高德 script once; resolves to `window.AMap`, rejects if it can't load. */
export function loadAmap(config: MapConfig): Promise<AMapNS> {
  if (config.provider !== 'amap' || !config.key) return Promise.reject(new Error('no map key'));
  if (window.AMap) return Promise.resolve(window.AMap);
  loadPromise ??= new Promise((resolve, reject) => {
    window._AMapSecurityConfig = { serviceHost: `${location.origin}${config.serviceHost}` };
    const s = document.createElement('script');
    s.src = `https://webapi.amap.com/maps?v=2.0&key=${encodeURIComponent(config.key!)}`;
    s.async = true;
    s.onload = () => (window.AMap ? resolve(window.AMap) : reject(new Error('map failed')));
    s.onerror = () => { loadPromise = null; reject(new Error('map failed')); };
    document.head.appendChild(s);
  });
  return loadPromise;
}

// ---------------------------------------------------------------- WGS-84 → GCJ-02 (高德 inside mainland China)

const A = 6378245.0;
const EE = 0.00669342162296594323;
const outOfChina = (lng: number, lat: number) => lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271;
function tLat(x: number, y: number) {
  let r = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  r += ((20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2) / 3;
  r += ((20 * Math.sin(y * Math.PI) + 40 * Math.sin((y / 3) * Math.PI)) * 2) / 3;
  r += ((160 * Math.sin((y / 12) * Math.PI) + 320 * Math.sin((y * Math.PI) / 30)) * 2) / 3;
  return r;
}
function tLng(x: number, y: number) {
  let r = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  r += ((20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2) / 3;
  r += ((20 * Math.sin(x * Math.PI) + 40 * Math.sin((x / 3) * Math.PI)) * 2) / 3;
  r += ((150 * Math.sin((x / 12) * Math.PI) + 300 * Math.sin((x / 30) * Math.PI)) * 2) / 3;
  return r;
}
/** [lng, lat] WGS-84 → [lng, lat] as 高德 draws it. Display only. */
export function toGcj([lng, lat]: [number, number]): [number, number] {
  if (outOfChina(lng, lat)) return [lng, lat];
  let dLat = tLat(lng - 105, lat - 35);
  let dLng = tLng(lng - 105, lat - 35);
  const rad = (lat / 180) * Math.PI;
  let magic = Math.sin(rad);
  magic = 1 - EE * magic * magic;
  const sq = Math.sqrt(magic);
  dLat = (dLat * 180) / (((A * (1 - EE)) / (magic * sq)) * Math.PI);
  dLng = (dLng * 180) / ((A / sq) * Math.cos(rad) * Math.PI);
  return [lng + dLng, lat + dLat];
}
