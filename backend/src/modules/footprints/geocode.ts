/**
 * Names and categories for stays via 高德逆地理编码, cached per ~50 m cell so a
 * place is looked up once. Called only from a background job — page reads
 * never wait on 高德. Home / dorm areas are never sent (the caller checks
 * blur zones first). The REST key comes from AMAP_REST_KEY and is never logged.
 */
import type { AppContext } from '../../context.js';
import { fetchAmap } from './amap.js';

export type Category = 'home' | 'school' | 'food' | 'cafe' | 'shop' | 'sight' | 'park' | 'transit' | 'hotel' | 'work' | 'sport' | 'health' | 'place';

export const CATEGORY_LABEL: Record<Category, string> = {
  home: '家', school: '学校', food: '餐厅', cafe: '咖啡', shop: '购物', sight: '景点', park: '公园',
  transit: '交通', hotel: '酒店', work: '公司', sport: '运动', health: '医院', place: '地点',
};

/** Local POI kinds (demo / offline table) → category. */
export function categoryOfKind(kind: string): Category {
  const map: Record<string, Category> = {
    food: 'food', cafe: 'cafe', school: 'school', library: 'school', park: 'park', sport: 'sport', transit: 'transit',
    museum: 'sight', temple: 'sight', landmark: 'sight', street: 'sight', hotel: 'hotel', shop: 'shop', work: 'work', health: 'health',
  };
  return map[kind] ?? 'place';
}

/** 高德 POI typecode (6 digits) → category. */
export function categoryOfTypecode(code: string): Category {
  if (code.startsWith('0505')) return 'cafe';
  if (code.startsWith('1101')) return 'park';
  const two = code.slice(0, 2);
  const map: Record<string, Category> = {
    '05': 'food', '06': 'shop', '08': 'sport', '09': 'health', '10': 'hotel', '11': 'sight', '14': 'school', '15': 'transit', '17': 'work', '12': 'work',
  };
  return map[two] ?? 'place';
}

/**
 * 高德 POI type names, as reverse geocoding returns them for nearby places
 * (「科教文化服务;学校;高等院校」, 「餐饮服务;咖啡厅;星巴克咖啡」) → category.
 */
export function categoryOfTypeName(type: string): Category {
  if (type.includes('咖啡')) return 'cafe';
  const head = type.split(';')[0] ?? '';
  if (head === '风景名胜') return type.includes('公园') ? 'park' : 'sight';
  if (head === '商务住宅') return type.includes('楼宇') || type.includes('产业园') ? 'work' : 'place';
  const map: Record<string, Category> = {
    餐饮服务: 'food', 购物服务: 'shop', 体育休闲服务: 'sport', 医疗保健服务: 'health', 住宿服务: 'hotel',
    科教文化服务: 'school', 交通设施服务: 'transit', 公司企业: 'work', 汽车服务: 'place', 生活服务: 'place',
  };
  return map[head] ?? 'place';
}

/** ~50 m grid cell. */
export function cellOf(lat: number, lng: number): string {
  return `${Math.round(lat * 2000)}:${Math.round(lng * 2000)}`;
}

export function cachedPlace(ctx: AppContext, ownerId: string, lat: number, lng: number): { name: string; category: Category } | null {
  const row = ctx.db.get<{ name: string; category: Category }>('SELECT name, category FROM footprint_geocode WHERE owner_id = ? AND cell = ?', [ownerId, cellOf(lat, lng)]);
  return row && row.name ? row : null;
}

export const GEOCODE_JOB = 'footprints.geocode';
export const geocodeEnabled = () => !!process.env.AMAP_REST_KEY;

/** Queue a lookup for a stay that has no name yet (deduplicated per cell). */
export function requestGeocode(ctx: AppContext, ownerId: string, lat: number, lng: number): void {
  if (!geocodeEnabled()) return;
  const cell = cellOf(lat, lng);
  if (ctx.db.get('SELECT 1 FROM footprint_geocode WHERE owner_id = ? AND cell = ?', [ownerId, cell])) return;
  ctx.jobs.enqueue(GEOCODE_JOB, { lat, lng }, { ownerId, dedupeKey: `geocode:${ownerId}:${cell}`, maxAttempts: 3 });
}

// ---------------------------------------------------------------- WGS-84 → GCJ-02 (needed by 高德 inside mainland China)

const A = 6378245.0;
const EE = 0.00669342162296594323;
const outOfChina = (lat: number, lng: number) => lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271;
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
export function wgsToGcj(lat: number, lng: number): [number, number] {
  if (outOfChina(lat, lng)) return [lat, lng];
  let dLat = tLat(lng - 105, lat - 35);
  let dLng = tLng(lng - 105, lat - 35);
  const rad = (lat / 180) * Math.PI;
  let magic = Math.sin(rad);
  magic = 1 - EE * magic * magic;
  const sq = Math.sqrt(magic);
  dLat = (dLat * 180) / (((A * (1 - EE)) / (magic * sq)) * Math.PI);
  dLng = (dLng * 180) / ((A / sq) * Math.cos(rad) * Math.PI);
  return [lat + dLat, lng + dLng];
}

// ---------------------------------------------------------------- the lookup

interface RegeoPoi { name?: string; type?: string; typecode?: string; distance?: string }
interface RegeoAoi { name?: string; type?: string }
interface Regeo { status?: string; regeocode?: { pois?: RegeoPoi[]; aois?: RegeoAoi[]; addressComponent?: { building?: { name?: string | string[] }; neighborhood?: { name?: string | string[] } } } }

const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** Pick the best name: the nearest point of interest within 120 m, else the area (campus, park), else the building. */
export function pickPlace(body: Regeo): { name: string; category: Category } | null {
  const rg = body.regeocode;
  if (!rg) return null;
  const poi = (rg.pois ?? []).filter((p) => p.name && Number(p.distance ?? 999) <= 120).sort((a, b) => Number(a.distance) - Number(b.distance))[0];
  // Nearby places carry a type name; a numeric typecode (other 高德 endpoints) is used when present.
  if (poi) return { name: poi.name!.slice(0, 40), category: /^\d{6}/.test(str(poi.typecode)) ? categoryOfTypecode(str(poi.typecode)) : categoryOfTypeName(str(poi.type)) };
  const aoi = (rg.aois ?? []).find((a) => a.name);
  if (aoi) return { name: aoi.name!.slice(0, 40), category: /^\d{6}/.test(str(aoi.type)) ? categoryOfTypecode(str(aoi.type)) : categoryOfTypeName(str(aoi.type)) };
  const building = str(rg.addressComponent?.building?.name) || str(rg.addressComponent?.neighborhood?.name);
  return building ? { name: building.slice(0, 40), category: 'place' } : null;
}

export async function lookupPlace(ctx: AppContext, ownerId: string, lat: number, lng: number, fetcher = fetchAmap): Promise<void> {
  const key = process.env.AMAP_REST_KEY;
  if (!key) return;
  const cell = cellOf(lat, lng);
  if (ctx.db.get('SELECT 1 FROM footprint_geocode WHERE owner_id = ? AND cell = ?', [ownerId, cell])) return;
  const [gLat, gLng] = wgsToGcj(lat, lng);
  const url = new URL('https://restapi.amap.com/v3/geocode/regeo');
  url.searchParams.set('key', key);
  url.searchParams.set('location', `${gLng.toFixed(6)},${gLat.toFixed(6)}`);
  url.searchParams.set('extensions', 'all');
  url.searchParams.set('radius', '150');
  url.searchParams.set('roadlevel', '0');
  const res = await fetcher(url, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`regeo http ${res.status}`);
  const body = (await res.json()) as Regeo;
  if (body.status !== '1') throw new Error('regeo refused');
  const place = pickPlace(body);
  // Remember misses too, so an unnamed spot isn't asked about again.
  ctx.db.run('INSERT OR REPLACE INTO footprint_geocode (owner_id, cell, name, category, fetched_at) VALUES (?, ?, ?, ?, ?)', [
    ownerId, cell, place?.name ?? '', place?.category ?? 'place', Date.now(),
  ]);
  if (place) ctx.events.record(ownerId, 'footprint.places', 'footprint', cell);
}

export function registerGeocodeJobs(ctx: AppContext, fetcher?: typeof fetch): void {
  ctx.jobs.register<{ lat: number; lng: number }>(GEOCODE_JOB, async (job) => {
    if (job.ownerId) await lookupPlace(ctx, job.ownerId, job.payload.lat, job.payload.lng, fetcher);
  }, { concurrency: 1 });
}
