import { describe, expect, it } from 'vitest';
import { canStroll, CONVERSATION_BODIES, deliveredMore, DOZE_AFTER_MS, FLINCH_MS, HANDOVER_MS, HOP_MS, propFor, resolvePose, RUN_IN_MS, settleLength, shouldYawn, SORRY_MS,
  type Face, type PebbleSignals } from './pebbleBehavior';
import { celebrateLift, frameAt } from './pebbleFrames';
import { faceRects, plinthRects } from './pebblePixels';
import { RIG } from './pebbleRig.generated';
import { routeImportFile } from '../homeFileRouting';

const calm: PebbleSignals = { now: 1_000_000, sending: false, running: false, deliveries: 0, hour: 14, lastInteraction: 999_000,
  pokeAt: 0, completedAt: 0, yawnAt: 0, handoverAt: 0 };

describe('小石 rig and pixels', () => {
  it('packs every animated part, inside the sprite, without overlapping in the atlas', () => {
    const names = ['roof', 'head', 'armL', 'armR', 'body', 'legL', 'legR', 'backpack', 'hold', 'sprout', 'pin'];
    expect(Object.keys(RIG.layers).sort()).toEqual([...names].sort());
    const spans = Object.values(RIG.layers).map(l => [l.sx, l.sx + l.sw] as const).sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < spans.length; i++) expect(spans[i]![0]).toBeGreaterThanOrEqual(spans[i - 1]![1]);
    for (const l of Object.values(RIG.layers)) {
      expect(l.x).toBeGreaterThanOrEqual(0);
      expect(l.x + l.w).toBeLessThanOrEqual(RIG.size[0]);
      expect(l.y + l.h).toBeLessThanOrEqual(RIG.size[1]);
      // Every layer keeps the same texture resolution, so parts never look sharper or softer than each other.
      expect(l.sw / l.w).toBeCloseTo(RIG.layers.body.sw / RIG.layers.body.w, 1);
    }
    expect(RIG.baseline).toBeGreaterThan(RIG.box.top);
    expect(RIG.center).toBeGreaterThan(RIG.box.left);
    expect(RIG.center).toBeLessThan(RIG.box.right);
  });

  it('plays frames for their own durations, loops walking and holds the last frame of a one-shot', () => {
    const walk = { frames: 4, durations: [130, 130, 130, 130], loop: true };
    expect([0, 129, 130, 519, 520, 650].map(t => frameAt(walk, t).index)).toEqual([0, 0, 1, 3, 0, 1]);
    const yawn = { frames: 5, durations: [260, 320, 700, 380, 540], loop: false };
    expect(frameAt(yawn, 900).index).toBe(2);
    expect(frameAt(yawn, 5000)).toEqual({ index: 4, done: true });
  });

  it('lifts a celebration only across its airborne frames, peaking at the top frame', () => {
    const jump = { durations: [130, 120, 170, 140, 240], airborne: [1, 4] as [number, number] };
    expect(celebrateLift(jump, 0)).toBe(0);
    expect(celebrateLift(jump, 129)).toBe(0);
    expect(celebrateLift(jump, 570)).toBe(0);
    const peak = (130 + 560) / 2;
    expect(celebrateLift(jump, peak)).toBeCloseTo(1, 5);
    expect(frameAt({ frames: 5, durations: jump.durations, loop: false }, peak).index).toBe(2);
    expect(celebrateLift({ durations: [100, 100] }, 50)).toBe(0);
  });

  it('draws every face on the screen and keeps the faces distinct', () => {
    const faces: Face[] = ['smile', 'sleepy', 'happy', 'blink', 'closed', 'surprised', 'yawn', 'typing'];
    const [cx, cy] = RIG.face.center;
    const drawn = faces.map(face => JSON.stringify(faceRects(face, RIG.face.center, RIG.face.eyeGap)));
    expect(new Set(drawn).size).toBe(faces.length);
    // Everything stays on the screen (about 133 × 89 units around its centre), even when looking aside.
    for (const face of faces) for (const [x, y, w, h] of faceRects(face, RIG.face.center, RIG.face.eyeGap, 1, 1)) {
      expect(x).toBeGreaterThan(cx - 66); expect(x + w).toBeLessThan(cx + 66);
      expect(y).toBeGreaterThan(cy - 44); expect(y + h).toBeLessThan(cy + 44);
    }
    // Gaze nudges the eyes by whole cells of the face grid.
    const [ex] = faceRects('smile', RIG.face.center, RIG.face.eyeGap)[0]!, [gx] = faceRects('smile', RIG.face.center, RIG.face.eyeGap, 1, 0)[0]!;
    expect(gx - ex).toBe(RIG.face.cell);
  });

  it('builds the same outlined plinth every time', () => {
    const once = plinthRects(220, 20), twice = plinthRects(220, 20);
    expect(once).toEqual(twice);
    expect(once.some(([, color]) => color === '#3a2a20')).toBe(true);
    const xs = once.map(([[x, , w]]) => [x, x + w]).flat();
    expect(Math.max(...xs) - Math.min(...xs)).toBeLessThanOrEqual(66 * 6 + 1);
  });
});

describe('小石 behaviour', () => {
  it('works, holds and rummages according to the board', () => {
    expect(resolvePose(calm)).toMatchObject({ arms: 'rest', body: 'breathe', face: 'rest', smoke: false });
    expect(resolvePose({ ...calm, sending: true })).toMatchObject({ smoke: true, face: 'typing' });
    expect(resolvePose({ ...calm, deliveries: 1 })).toMatchObject({ arms: 'hold', folders: 1 });
    expect(resolvePose({ ...calm, deliveries: 5 })).toMatchObject({ arms: 'hold', folders: 2 });
    expect(resolvePose({ ...calm, running: true }).arms).toBe('rummage');
  });

  it('dangles when picked up and only strolls when free', () => {
    expect(resolvePose({ ...calm, lifted: true, sending: true })).toMatchObject({ body: 'lift', face: 'surprised' });
    expect(resolvePose({ ...calm, walking: true }).body).toBe('walk');
    expect(resolvePose({ ...calm, walking: true, deliveries: 1 }).body).toBe('breathe');
    expect(canStroll(resolvePose(calm))).toBe(true);
    expect(canStroll(resolvePose({ ...calm, sending: true }))).toBe(false);
    expect(canStroll(resolvePose({ ...calm, deliveries: 2 }))).toBe(false);
  });

  it('keeps folders while dreaming and visibly attends to a verified urgent event', () => {
    expect(resolvePose({ ...calm, hour:4, deliveries:1, activity:'dreaming' })).toMatchObject({body:'doze',face:'closed',zzz:true,folders:1});
    expect(resolvePose({ ...calm, hour:4, deliveries:2, activity:'urgent' })).toMatchObject({body:'look',face:'surprised',folders:2});
  });

  it('follows the conversation: ponders, looks things up with a prop, writes, then holds up a preview', () => {
    expect(resolvePose({ ...calm, sending: true, phase: 'thinking' })).toMatchObject({ body: 'think', smoke: true });
    expect(resolvePose({ ...calm, sending: true, phase: 'tool' }).body).toBe('book');
    expect(resolvePose({ ...calm, sending: true, phase: 'tool', prop: 'mail' }).body).toBe('mail');
    expect(resolvePose({ ...calm, sending: true, phase: 'tool', prop: 'calc', deliveries: 1 })).toMatchObject({ body: 'calc', folders: 1 });
    expect(resolvePose({ ...calm, sending: true, phase: 'reply' })).toMatchObject({ body: 'breathe', face: 'typing' });
    expect(resolvePose({ ...calm, phase: 'preview' })).toMatchObject({ arms: 'hold', face: 'smile', smoke: false });
    expect(resolvePose({ ...calm, phase: 'preview', pokeAt: calm.now - 10 }).body).toBe('flinch');
  });

  it('picks the prop from the step title the owner sees', () => {
    expect(['检索已授权邮件', '查看近期消息', '查看收件箱', '查找会话'].map(propFor)).toEqual(['mail', 'mail', 'mail', 'mail']);
    expect(['读取近期账本', '核对订阅', '运行沙箱计算'].map(propFor)).toEqual(['calc', 'calc', 'calc']);
    expect(['核对课表', '查找公开资料', '翻阅以往对话', null].map(propFor)).toEqual(['book', 'book', 'book', 'book']);
  });

  it('listens while the owner types, unless it is busy replying or holding finished work', () => {
    expect(resolvePose({ ...calm, listening: true }).body).toBe('listen');
    expect(resolvePose({ ...calm, listening: true, sending: true, phase: 'thinking' }).body).toBe('think');
    expect(resolvePose({ ...calm, listening: true, deliveries: 1 }).body).toBe('breathe');
  });

  it('hands a reply over, apologises for a failed one, and runs in with a delivery before handing it over', () => {
    const at = (kind: 'offer' | 'sorry' | 'run', ago: number) => resolvePose({ ...calm, deliveries: 1, settle: { kind, at: calm.now - ago } });
    expect(at('offer', 100)).toMatchObject({ body: 'offer', smoke: false });
    expect(at('offer', HANDOVER_MS + 1).body).toBe('breathe');
    expect(at('sorry', SORRY_MS - 1).body).toBe('sorry');
    expect(at('run', RUN_IN_MS - 1).body).toBe('run');
    expect(at('run', RUN_IN_MS + 1).body).toBe('offer');
    expect(at('run', settleLength('run') + 1).body).toBe('breathe');
    // Being picked up still wins over any of it.
    expect(resolvePose({ ...calm, lifted: true, settle: { kind: 'offer', at: calm.now } }).body).toBe('lift');
    expect(CONVERSATION_BODIES.has('offer') && !CONVERSATION_BODIES.has('walk')).toBe(true);
  });

  it('lets a poke win briefly, then settles; a new delivery earns a hop', () => {
    expect(resolvePose({ ...calm, pokeAt: calm.now - 10, sending: true })).toMatchObject({ body: 'flinch', face: 'surprised' });
    expect(resolvePose({ ...calm, pokeAt: calm.now - FLINCH_MS - 1 }).body).toBe('breathe');
    expect(resolvePose({ ...calm, completedAt: calm.now - 100 })).toMatchObject({ body: 'hop', stars: true });
    expect(resolvePose({ ...calm, completedAt: calm.now - HOP_MS - 1 }).stars).toBe(false);
  });

  it('dozes late at night only after a quiet minute and wakes on any interaction', () => {
    const night = { ...calm, hour: 1, lastInteraction: calm.now - DOZE_AFTER_MS - 1 };
    expect(resolvePose(night)).toMatchObject({ body: 'doze', zzz: true, face: 'closed' });
    expect(resolvePose({ ...night, lastInteraction: calm.now }).body).toBe('breathe');
    expect(resolvePose({ ...night, hour: 14 }).body).not.toBe('doze');
    expect(resolvePose({ ...night, sending: true }).body).toBe('breathe');
  });

  it('yawns once per Beijing day and hops only for deliveries that arrive while open', () => {
    expect(resolvePose({ ...calm, yawnAt: calm.now - 100 })).toMatchObject({ body: 'yawn', face: 'yawn' });
    expect(shouldYawn('2026-11-30', '2026-11-29', 8)).toBe(true);
    expect(shouldYawn('2026-11-30', '2026-11-30', 9)).toBe(false);
    expect(shouldYawn('2026-11-30', null, 3)).toBe(false);
    expect(deliveredMore(null, 2)).toBe(false);
    expect(deliveredMore(1, 2)).toBe(true);
    expect(deliveredMore(2, 1)).toBe(false);
  });
});

describe('HouseBot helpers', () => {
  it('routes files by type without reading more than a PNG check', async () => {
    const file = (name: string, type = '') => new File(['x'], name, { type });
    expect(await routeImportFile(file('支付宝.csv'))).toBe('bill');
    expect(await routeImportFile(file('微信.xlsx'))).toBe('bill');
    expect(await routeImportFile(file('账单.zip'))).toBe('bill');
    expect(await routeImportFile(file('秋季.ics'))).toBe('timetable');
    expect(await routeImportFile(file('课表.png', 'image/png'), async () => ({ boxes: [{}] }))).toBe('timetable');
    expect(await routeImportFile(file('自拍.png', 'image/png'), async () => ({ boxes: [] }))).toBe('unsupported');
    expect(await routeImportFile(file('坏图.png'), async () => { throw new Error('bad'); })).toBe('unsupported');
    expect(await routeImportFile(file('合同.pdf', 'application/pdf'))).toBe('unsupported');
  });
});
