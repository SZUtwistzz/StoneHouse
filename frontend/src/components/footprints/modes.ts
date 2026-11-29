/**
 * How a route is drawn by travel mode, and how a stay is drawn by category.
 * Colours are read on the dark map and on paper.
 */
import {
  Activity, BedDouble, Bike, Briefcase, CarFront, Coffee, Dumbbell, Footprints, GraduationCap, House, MapPin, Plane,
  ShoppingBag, Star, Stethoscope, TrainFront, Trees, UtensilsCrossed, type LucideIcon,
} from 'lucide-react';

export type Mode = 'walk' | 'run' | 'cycle' | 'drive' | 'flight';
export type Category = 'home' | 'school' | 'food' | 'cafe' | 'shop' | 'sight' | 'park' | 'transit' | 'hotel' | 'work' | 'sport' | 'health' | 'place';

export const MODE_COLOR: Record<Mode, string> = {
  walk: '#3DDC97',
  run: '#FF9F5A',
  cycle: '#3CC8F0',
  drive: '#6E9BFF',
  flight: '#C79BFF',
};
export const MODE_ICON: Record<Mode, LucideIcon> = { walk: Footprints, run: Activity, cycle: Bike, drive: CarFront, flight: Plane };

export const CATEGORY_ICON: Record<Category, LucideIcon> = {
  home: House, school: GraduationCap, food: UtensilsCrossed, cafe: Coffee, shop: ShoppingBag, sight: Star, park: Trees,
  transit: TrainFront, hotel: BedDouble, work: Briefcase, sport: Dumbbell, health: Stethoscope, place: MapPin,
};

/** Pin colour per category (white glyph on top). */
export const CATEGORY_COLOR: Record<Category, string> = {
  home: '#8B93A7', school: '#7C6CF2', food: '#E9A23B', cafe: '#B98A62', shop: '#E06C9F', sight: '#E8C547', park: '#4CAF7A',
  transit: '#4C8DF6', hotel: '#5BA8A0', work: '#7A8699', sport: '#F07A4A', health: '#E25C5C', place: '#9AA3B5',
};
