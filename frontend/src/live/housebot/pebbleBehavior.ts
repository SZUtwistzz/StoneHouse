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
  /** What the running lookup is about, so 小石 holds the matching prop. */
  prop?: Prop | null;
  /** The owner is typing in the composer. */
  listening?: boolean;
  /** A reply just ended (or failed, or a delivery arrived): 小石 hands it over, apologises, or runs in with it. */
  settle?: Settle | null;
}

export type Prop = 'book' | 'mail' | 'calc';
export type SettleKind = 'offer' | 'sorry' | 'run';
export interface Settle { kind: SettleKind; at: number }

export type Arms = 'rest' | 'hold' | 'rummage' | 'offer';
export type Body = 'breathe' | 'hop' | 'flinch' | 'yawn' | 'stretch' | 'look' | 'doze' | 'lift' | 'walk'
  | 'think' | 'offer' | 'listen' | 'sorry' | 'run' | Prop;
export interface PebblePose { arms: Arms; body: Body; face: Face | 'rest'; smoke: boolean; zzz: boolean; stars: boolean; folders: 0 | 1 | 2 }

export const OFFER_MS = 420;
export const FLINCH_MS = 380;
export const HOP_MS = 900;
export const YAWN_MS = 2200;
export const IDLE_ACT_MS = 45_000;
export const IDLE_ACT_LENGTH = 2600;
export const DOZE_AFTER_MS = 60_000;
/** Handing a finished reply over beside it; the strip's third frame holds the paper out (the hitstop). */
export const HANDOVER_MS = 1700;
export const SORRY_MS = 1900;
/** Running from the composer to a delivery that just arrived, before handing it over. */
export const RUN_IN_MS = 900;
/** How long 小石 stays beside a reply for each settle, so the page knows when to bring it back to the composer. */
export const settleLength = (kind: SettleKind) => kind === 'sorry' ? SORRY_MS : kind === 'run' ? RUN_IN_MS + HANDOVER_MS : HANDOVER_MS;

/**
 * The prop for a lookup, from its step title (the owner-facing Chinese line; tool names never reach the page):
 * mail and messages get the envelope, money and sums the calculator, everything else the book.
 */
export function propFor(title: string | null | undefined): Prop {
  if (!title) return 'book';
  if (/邮件|消息|收件箱|会话/.test(title)) return 'mail';
  if (/账|订阅|计算|金额/.test(title)) return 'calc';
  return 'book';
}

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
  const settle = s.settle && since(s.now, s.settle.at) < settleLength(s.settle.kind) ? s.settle : null;
  if (settle) {
    const body: Body = settle.kind === 'sorry' ? 'sorry' : settle.kind === 'run' && s.now - settle.at < RUN_IN_MS ? 'run' : 'offer';
    return { ...base, smoke: false, arms: 'rest', body, face: 'rest' };
  }
  if (since(s.now, s.completedAt) < HOP_MS) return { ...base, arms: holding, body: 'hop', face: 'happy', stars: true };
  if (since(s.now, s.yawnAt) < YAWN_MS) return { ...base, arms: holding, body: 'yawn', face: 'yawn' };
  if (s.activity === 'urgent') return { ...base, arms: holding, body: 'look', face: 'surprised' };
  if (s.activity === 'dreaming' && !s.sending) return { ...base, arms: holding, body: 'doze', face: 'closed', zzz: true };
  const idle = s.now - s.lastInteraction;
  if (isNight(s.hour) && idle > DOZE_AFTER_MS && !s.sending) return { ...base, arms: folders ? 'hold' : 'rest', body: 'doze', face: 'closed', zzz: true };
  if (s.sending && s.phase === 'thinking') return { ...base, arms: holding, body: 'think', face: 'rest' };
  if (s.sending && s.phase === 'tool') return { ...base, arms: holding, body: s.prop ?? 'book', face: 'rest' };
  if (s.sending) return { ...base, arms: holding, body: 'breathe', face: 'typing' };
  if (s.phase === 'preview' && !s.running) return { ...base, arms: 'hold', body: 'breathe', face: 'smile' };
  if (s.listening && !folders) return { ...base, arms: 'rest', body: 'listen', face: 'rest' };
  if (s.walking && !folders && !s.running) return { ...base, arms: 'rest', body: 'walk', face: 'rest' };
  if (idle >= IDLE_ACT_MS && idle % IDLE_ACT_MS < IDLE_ACT_LENGTH && !folders && !s.running)
    return Math.floor(idle / IDLE_ACT_MS) % 2
      ? { ...base, arms: 'rest', body: 'stretch', face: 'closed' }
      : { ...base, arms: 'rest', body: 'look', face: 'rest' };
  return { ...base, arms: holding, body: 'breathe', face: 'rest' };
}

/** Hand-drawn moments of the conversation. They play even while 小石 holds finished work (the strip has no folders). */
export const CONVERSATION_BODIES: ReadonlySet<Body> = new Set<Body>(['think', 'offer', 'sorry', 'run', 'book', 'mail', 'calc']);

/** Whether 小石 may wander a few steps right now. */
export const canStroll = (pose: PebblePose) => pose.body === 'breathe' && pose.arms === 'rest' && !pose.smoke;

/** The first visit of each Beijing day (from 06:00) gets a yawn. */
export const shouldYawn = (dateKey: string, lastYawned: string | null, hour: number) => !!dateKey && hour >= 6 && dateKey !== lastYawned;

/** A delivery arrived while the page was open (never on first load). */
export const deliveredMore = (previous: number | null, next: number) => previous !== null && next > previous;
