import { toBeijingParts } from './dateTime';

/** Hour from a backend "HH:mm" label (e.g. today's nowLabel); falls back to the Beijing clock. */
export function hourFromLabel(label?: string | null): number {
  const match = label ? /(\d{1,2}):(\d{2})/.exec(label) : null;
  if (match) return Number(match[1]);
  return toBeijingParts(new Date().toISOString())?.hour ?? 12;
}

/** 早上好 / 下午好 / 晚上好, with the owner's name when known. Display only. */
export function greeting(name: string | null | undefined, hour = hourFromLabel()) {
  const part = hour < 5 ? '晚上好' : hour < 12 ? '早上好' : hour < 18 ? '下午好' : '晚上好';
  return name ? `${part}，${name}` : part;
}
