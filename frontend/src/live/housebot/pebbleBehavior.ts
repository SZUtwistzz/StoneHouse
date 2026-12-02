/** 小石's faces, drawn on its screen by the renderer. */
export type Face = 'smile' | 'sleepy' | 'happy' | 'blink' | 'closed' | 'surprised' | 'yawn' | 'typing';

/** What 小石 knows about the world at one moment. Times are ms on one clock (performance.now in the renderer). */
export interface PebbleSignals {
  now: number;
  sending: boolean;
  running: boolean;
  activity?: 'idle' | 'dreaming' | 'urgent';
  deliveries: number;
  /** Beijing hour, 0–23. */
  hour: number;
  lastInteraction: number;
  pokeAt: number;
  completedAt: number;
  yawnAt: number;
  handoverAt: number;
  /** Picked up by the owner and dangling. */
  lifted?: boolean;
  /** Taking a few steps on the stage. */
  walking?: boolean;
  /** The conversation's own rhythm, from the composer. */
  phase?: 'thinking' | 'tool' | 'reply' | 'preview' | null;
}

export type Arms = 'rest' | 'hold' | 'rummage' | 'offer';
export type Body = 'breathe' | 'hop' | 'flinch' | 'yawn' | 'stretch' | 'look' | 'doze' | 'lift' | 'walk';
export interface PebblePose { arms: Arms; body: Body; face: Face | 'rest'; smoke: boolean; zzz: boolean; stars: boolean; folders: 0 | 1 | 2 }

export const OFFER_MS = 420;
export const FLINCH_MS = 380;
export const HOP_MS = 900;
export const YAWN_MS = 2200;
export const IDLE_ACT_MS = 45_000;
export const IDLE_ACT_LENGTH = 2600;
export const DOZE_AFTER_MS = 60_000;

/** Late night in Beijing: 小石 dozes on the job (the work carries on) until the owner does something. */
export const isNight = (hour: number) => hour >= 23 || hour < 6;

const since = (now: number, at: number) => (at ? now - at : Infinity);

/** Resolve the pose: being held wins, then brief reactions, then dozing, then work, then idle habits. */
export function resolvePose(s: PebbleSignals): PebblePose {
  const folders = Math.min(2, Math.max(0, s.deliveries)) as 0 | 1 | 2;
  const holding: Arms = folders ? 'hold' : s.running ? 'rummage' : 'rest';
  const smoke = s.sending;
  const base = { smoke, zzz: false, stars: false, folders };
  if (s.lifted) return { ...base, arms: folders ? 'hold' : 'rest', body: 'lift', face: 'surprised' };
  if (since(s.now, s.handoverAt) < OFFER_MS && folders) return { ...base, arms: 'offer', body: 'breathe', face: 'happy' };
  if (since(s.now, s.pokeAt) < FLINCH_MS) return { ...base, arms: folders ? 'hold' : 'rest', body: 'flinch', face: 'surprised' };
  if (since(s.now, s.completedAt) < HOP_MS) return { ...base, arms: holding, body: 'hop', face: 'happy', stars: true };
  if (since(s.now, s.yawnAt) < YAWN_MS) return { ...base, arms: holding, body: 'yawn', face: 'yawn' };
  if (s.activity === 'urgent') return { ...base, arms: holding, body: 'look', face: 'surprised' };
  if (s.activity === 'dreaming' && !s.sending) return { ...base, arms: holding, body: 'doze', face: 'closed', zzz: true };
  const idle = s.now - s.lastInteraction;
  if (isNight(s.hour) && idle > DOZE_AFTER_MS && !s.sending) return { ...base, arms: folders ? 'hold' : 'rest', body: 'doze', face: 'closed', zzz: true };
  if (s.sending && s.phase === 'thinking') return { ...base, arms: holding, body: 'look', face: 'rest' };
  if (s.sending && s.phase === 'tool') return { ...base, arms: folders ? 'hold' : 'rummage', body: 'breathe', face: 'typing' };
  if (s.sending) return { ...base, arms: holding, body: 'breathe', face: 'typing' };
  if (s.phase === 'preview' && !s.running) return { ...base, arms: 'hold', body: 'breathe', face: 'smile' };
  if (s.walking && !folders && !s.running) return { ...base, arms: 'rest', body: 'walk', face: 'rest' };
  if (idle >= IDLE_ACT_MS && idle % IDLE_ACT_MS < IDLE_ACT_LENGTH && !folders && !s.running)
    return Math.floor(idle / IDLE_ACT_MS) % 2
      ? { ...base, arms: 'rest', body: 'stretch', face: 'closed' }
      : { ...base, arms: 'rest', body: 'look', face: 'rest' };
  return { ...base, arms: holding, body: 'breathe', face: 'rest' };
}

/** Whether 小石 may wander a few steps right now. */
export const canStroll = (pose: PebblePose) => pose.body === 'breathe' && pose.arms === 'rest' && !pose.smoke;

/** The first visit of each Beijing day (from 06:00) gets a yawn. */
export const shouldYawn = (dateKey: string, lastYawned: string | null, hour: number) => !!dateKey && hour >= 6 && dateKey !== lastYawned;

/** A delivery arrived while the page was open (never on first load). */
export const deliveredMore = (previous: number | null, next: number) => previous !== null && next > previous;
