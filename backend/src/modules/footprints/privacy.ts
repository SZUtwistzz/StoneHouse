/**
 * Home / dorm blurring. Points inside a blurred place never leave the server;
 * the UI gets a soft halo whose centre is shifted so it covers the place
 * without pinpointing it.
 */
import type { AppContext } from '../../context.js';
import { haversine, hash32, offset, round5 } from './geo.js';

export interface PlaceRow {
  id: string;
  name: string;
  lat: number;
  lng: number;
  radius_m: number;
  kind: 'home' | 'dorm' | 'custom';
  blur: number;
  version: number;
  updated_at: number;
}

export const BLUR_RADIUS_M = 200;
const SHIFT_M = 60;

export interface Zone { place: PlaceRow; radiusM: number; halo: { lat: number; lng: number; radiusM: number; label: string } }

export function placesOf(ctx: AppContext, ownerId: string): PlaceRow[] {
  return ctx.db.all<PlaceRow>('SELECT * FROM footprint_places WHERE owner_id = ? ORDER BY created_at', [ownerId]);
}

export function zonesOf(places: PlaceRow[]): Zone[] {
  return places
    .filter((p) => p.blur)
    .map((place) => {
      const radiusM = Math.max(BLUR_RADIUS_M, place.radius_m);
      const h = hash32(place.id);
      const angle = ((h % 360) * Math.PI) / 180;
      const dist = SHIFT_M * (0.4 + ((h >>> 9) % 60) / 100);
      const c = offset(place.lat, place.lng, Math.cos(angle) * dist, Math.sin(angle) * dist);
      return { place, radiusM, halo: { lat: round5(c.lat), lng: round5(c.lng), radiusM: radiusM + SHIFT_M, label: place.name } };
    });
}

export function zoneAt(zones: Zone[], lat: number, lng: number): Zone | null {
  return zones.find((z) => haversine(z.place.lat, z.place.lng, lat, lng) <= z.radiusM) ?? null;
}
