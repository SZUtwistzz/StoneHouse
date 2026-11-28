/**
 * Night base map (MapLibre + self-hosted PMTiles, same origin). Loaded lazily
 * with the 足迹 page. When the tile file isn't installed the map still runs —
 * dark background only — and the overlay draws a faint grid instead.
 * No label layers: place names come from our own stays, so no glyph files or
 * third-party requests are needed.
 */
import maplibregl, { type StyleSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { Protocol } from 'pmtiles';

export const TILE_PATH = '/v1/life/tiles/basemap.pmtiles';

let protocol = false;
function ensureProtocol() {
  if (protocol) return;
  maplibregl.addProtocol('pmtiles', new Protocol().tile);
  protocol = true;
}

const NIGHT = {
  bg: '#0B1424',
  earth: '#0F1A2D',
  park: '#11233A',
  water: '#060D19',
  building: '#16243A',
  minor: '#1A2840',
  major: '#24375A',
  highway: '#2C4370',
  rail: '#22304A',
};

function nightStyle(tiles: boolean): StyleSpecification {
  const base: StyleSpecification = {
    version: 8,
    sources: {},
    layers: [{ id: 'bg', type: 'background', paint: { 'background-color': NIGHT.bg } }],
  };
  if (!tiles) return base;
  base.sources.pm = { type: 'vector', url: `pmtiles://${location.origin}${TILE_PATH}`, attribution: '© OpenStreetMap' };
  const roads = (id: string, kinds: string[], color: string, w: [number, number, number, number]) => ({
    id,
    type: 'line' as const,
    source: 'pm',
    'source-layer': 'roads',
    filter: ['in', ['get', 'kind'], ['literal', kinds]] as never,
    layout: { 'line-cap': 'round' as const, 'line-join': 'round' as const },
    paint: { 'line-color': color, 'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], w[0], w[1], w[2], w[3]] as never },
  });
  base.layers.push(
    { id: 'earth', type: 'fill', source: 'pm', 'source-layer': 'earth', paint: { 'fill-color': NIGHT.earth } },
    { id: 'park', type: 'fill', source: 'pm', 'source-layer': 'landuse', filter: ['in', ['get', 'kind'], ['literal', ['park', 'garden', 'grass', 'wood', 'forest', 'pitch', 'golf_course', 'nature_reserve']]], paint: { 'fill-color': NIGHT.park } },
    { id: 'water', type: 'fill', source: 'pm', 'source-layer': 'water', paint: { 'fill-color': NIGHT.water } },
    { id: 'buildings', type: 'fill', source: 'pm', 'source-layer': 'buildings', minzoom: 14, paint: { 'fill-color': NIGHT.building, 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 14, 0, 15.5, 0.9] } },
    roads('roads-minor', ['minor_road', 'path', 'other'], NIGHT.minor, [13, 0.4, 18, 6]),
    roads('roads-major', ['major_road'], NIGHT.major, [10, 0.6, 18, 12]),
    roads('roads-highway', ['highway'], NIGHT.highway, [8, 0.8, 18, 16]),
    { id: 'rail', type: 'line', source: 'pm', 'source-layer': 'roads', filter: ['==', ['get', 'kind'], 'rail'], paint: { 'line-color': NIGHT.rail, 'line-width': 1, 'line-dasharray': [3, 3] } },
  );
  return base;
}

let tilesKnown: Promise<boolean> | null = null;
/** One check per session: is the offline tile file installed? */
export function tilesAvailable(): Promise<boolean> {
  tilesKnown ??= fetch('/v1/life/tiles', { credentials: 'same-origin' })
    .then((r) => (r.ok ? r.json() : { items: [] }))
    .then((v: { items?: string[] }) => !!v.items?.includes('basemap.pmtiles'), () => false);
  return tilesKnown;
}

export interface BaseMap {
  map: maplibregl.Map;
  tiles: boolean;
}

export type Padding = { top: number; bottom: number; left: number; right: number };

export async function createBaseMap(container: HTMLElement, bounds: [number, number, number, number], padding: Padding): Promise<BaseMap> {
  const tiles = await tilesAvailable();
  if (tiles) ensureProtocol();
  const map = new maplibregl.Map({
    container,
    style: nightStyle(tiles),
    bounds,
    fitBoundsOptions: { padding, maxZoom: 17 },
    maxZoom: 18,
    attributionControl: tiles ? { compact: true } : false,
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
    fadeDuration: 0,
    // Scrolling the page never gets caught by the map: ⌘/Ctrl + wheel or two fingers move it.
    cooperativeGestures: true,
    locale: {
      'CooperativeGesturesHandler.WindowsHelpText': '按住 Ctrl 并滚动以缩放地图',
      'CooperativeGesturesHandler.MacHelpText': '按住 ⌘ 并滚动以缩放地图',
      'CooperativeGesturesHandler.MobileHelpText': '用两根手指移动地图',
    },
  });
  map.touchZoomRotate.disableRotation();
  return { map, tiles };
}
