/**
 * Booking emails → trip legs. Only mail from known booking senders is looked
 * at; its body is read through the normal read-only mail path (unread state is
 * untouched) and parsed here with plain rules. Nothing is sent to any model.
 * A refund / cancellation mail marks the matching ticket cancelled, so it
 * never lights anything up.
 *
 * The rules cover the common Chinese templates (12306, airlines, Ctrip /
 * Trip.com, Qunar, Fliggy, Booking.com). Anything they can't read is skipped.
 */
import type { AppContext } from '../../context.js';
import { newId } from '../../platform/ids.js';
import { readMailBody } from '../mail/sync.js';
import { CITIES, cityById, type City } from './gazetteer.js';
import { syncCelebrations } from './stats.js';
import { refreshTrips } from './trips.js';

export const bookingMailMigration = {
  id: 'footprints_booking_mail',
  sql: `
CREATE TABLE footprint_mail_seen (
  owner_id   TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  mail_id    TEXT NOT NULL,
  state      TEXT NOT NULL CHECK (state IN ('queued','parsed','skipped','failed')),
  legs       INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (owner_id, mail_id)
);
`,
};

const SENDERS = [
  '12306.cn', 'csair.com', 'airchina.com.cn', 'airchina.com', 'ceair.com', 'hnair.com', 'xiamenair.com', 'shenzhenair.com',
  'sichuanair.com', 'juneyaoair.com', 'springairlines.com', 'cathaypacific.com', 'ctrip.com', 'trip.com', 'qunar.com',
  'fliggy.com', 'alitrip.com', 'tongcheng.com', 'ly.com', 'booking.com', 'agoda.com', 'expedia.com', 'hotels.com',
];

export function isBookingSender(fromEmail: string): boolean {
  const domain = fromEmail.toLowerCase().split('@')[1] ?? '';
  return SENDERS.some((d) => domain === d || domain.endsWith('.' + d));
}

const IATA: Record<string, string> = {
  SZX: 'shenzhen', CAN: 'guangzhou', PEK: 'beijing', PKX: 'beijing', PVG: 'shanghai', SHA: 'shanghai', CTU: 'chengdu', TFU: 'chengdu',
  CKG: 'chongqing', HGH: 'hangzhou', NKG: 'nanjing', WUH: 'wuhan', CSX: 'changsha', XIY: 'xian', KMG: 'kunming', XMN: 'xiamen',
  SYX: 'sanya', HAK: 'haikou', TAO: 'qingdao', DLC: 'dalian', HRB: 'harbin', URC: 'urumqi', LXA: 'lhasa', KWL: 'guilin',
  HKG: 'hongkong', MFM: 'macau', TPE: 'taipei', NRT: 'tokyo', HND: 'tokyo', KIX: 'osaka', ICN: 'seoul', SIN: 'singapore',
  BKK: 'bangkok', KUL: 'kualalumpur', LAX: 'losangeles', SFO: 'sanfrancisco', JFK: 'newyork', LHR: 'london', CDG: 'paris',
};

/** 「深圳北」「北京首都」「东京成田」「Shanghai Hongqiao (SHA)」 → a known city. */
export function cityOf(label: string): City | null {
  const code = /\b([A-Z]{3})\b/.exec(label)?.[1];
  if (code && IATA[code]) return cityById(IATA[code]) ?? null;
  const name = label.replace(/\s+/g, '');
  const hit = [...CITIES].sort((a, b) => b.name.length - a.name.length).find((c) => name.startsWith(c.name) || name.includes(c.name));
  return hit ?? null;
}

export interface ParsedLeg {
  mode: 'flight' | 'train' | 'hotel';
  code: string;
  fromLabel: string;
  toLabel: string;
  fromCity: string | null;
  toCity: string;
  departAt: number;
  arriveAt: number | null;
  status: 'booked' | 'cancelled';
}

const CANCEL = /退票|已退|退款成功|已取消|取消成功|订单取消|cancell?ed|refund/i;
const CN_DATE = /(\d{4})\s*[年\-/.]\s*(\d{1,2})\s*[月\-/.]\s*(\d{1,2})\s*日?/;

function bj(y: string, m: string, d: string, hh = '12', mm = '00'): number {
  return Date.parse(`${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}T${hh.padStart(2, '0')}:${mm}:00+08:00`);
}

function text(subject: string, body: string): string {
  return `${subject}\n${body}`
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/[ \t　]+/g, ' ')
    .slice(0, 20_000);
}

function trains(t: string, status: ParsedLeg['status']): ParsedLeg[] {
  const out: ParsedLeg[] = [];
  // e.g. 2026年07月08日 G2963次 深圳北站-成都东站 08:12开 / 深圳北站开往成都东站
  // The travel date is the one right before the train number (a purchase date may come earlier).
  const re = /(\d{4})年(\d{1,2})月(\d{1,2})日[^\n年]{0,12}?([GDCZTKYS]\d{1,5})次[^\n]{0,30}?([\u4e00-\u9fa5]{2,8}?)站?\s*(?:-|—|–|→|至|开往|到)\s*([\u4e00-\u9fa5]{2,8}?)站/g;
  for (const m of t.matchAll(re)) {
    const to = cityOf(m[6]!);
    if (!to) continue;
    const time = /(\d{1,2}):(\d{2})\s*开/.exec(t.slice(m.index! + m[0].length, m.index! + m[0].length + 24));
    out.push({
      mode: 'train', code: m[4]!, fromLabel: m[5]!, toLabel: m[6]!, fromCity: cityOf(m[5]!)?.id ?? null, toCity: to.id,
      departAt: bj(m[1]!, m[2]!, m[3]!, time?.[1] ?? '08', time?.[2] ?? '00'), arriveAt: null, status,
    });
  }
  return out;
}

function flights(t: string, status: ParsedLeg['status']): ParsedLeg[] {
  const out: ParsedLeg[] = [];
  // e.g. 航班 CZ3101 深圳宝安-北京首都 2026-10-01 08:30 / 起飞 2026年10月1日 08:30
  const re = /\b([A-Z][A-Z0-9]|[A-Z0-9][A-Z])\s?(\d{3,4})\b[^\n]{0,30}?([一-龥]{2,10}|[A-Z]{3})\s*(?:-|—|–|→|至|到)\s*([一-龥]{2,10}|[A-Z]{3})[^\n]{0,40}?(\d{4})\s*[年\-/.]\s*(\d{1,2})\s*[月\-/.]\s*(\d{1,2})\s*日?\s*(\d{1,2}):(\d{2})/g;
  for (const m of t.matchAll(re)) {
    const to = cityOf(m[4]!);
    if (!to) continue;
    out.push({
      mode: 'flight', code: `${m[1]} ${m[2]}`, fromLabel: m[3]!, toLabel: m[4]!, fromCity: cityOf(m[3]!)?.id ?? null, toCity: to.id,
      departAt: bj(m[5]!, m[6]!, m[7]!, m[8]!, m[9]!), arriveAt: null, status,
    });
  }
  return out;
}

function hotels(t: string, status: ParsedLeg['status']): ParsedLeg[] {
  const checkIn = /入住(?:日期|时间)?[：:\s]*([^\n]{0,20})/.exec(t)?.[1];
  const checkOut = /(?:离店|退房)(?:日期|时间)?[：:\s]*([^\n]{0,20})/.exec(t)?.[1];
  const a = checkIn ? CN_DATE.exec(checkIn) : null;
  const b = checkOut ? CN_DATE.exec(checkOut) : null;
  if (!a) return [];
  const name = /(?:酒店名称|酒店|住宿)[：:]\s*([^\n]{2,40})/.exec(t)?.[1]?.trim() ?? '';
  const address = /(?:地址|酒店地址)[：:]\s*([^\n]{2,80})/.exec(t)?.[1] ?? '';
  const city = cityOf(address) ?? cityOf(name);
  if (!city) return [];
  return [{
    mode: 'hotel', code: '', fromLabel: '', toLabel: name.slice(0, 40) || '酒店', fromCity: null, toCity: city.id,
    departAt: bj(a[1]!, a[2]!, a[3]!, '14'), arriveAt: b ? bj(b[1]!, b[2]!, b[3]!, '12') : null, status,
  }];
}

export function parseBooking(subject: string, body: string): ParsedLeg[] {
  const t = text(subject, body);
  const status: ParsedLeg['status'] = CANCEL.test(subject) || CANCEL.test(t.slice(0, 400)) ? 'cancelled' : 'booked';
  const legs = [...trains(t, status), ...flights(t, status)];
  if (!legs.length) legs.push(...hotels(t, status));
  const seen = new Set<string>();
  return legs.filter((l) => {
    const k = legKey(l);
    if (seen.has(k)) return false;
    seen.add(k);
    return Number.isFinite(l.departAt);
  });
}

/** Same ticket across a booking and its refund mail. */
export function legKey(l: Pick<ParsedLeg, 'mode' | 'code' | 'toCity' | 'departAt'>): string {
  const day = new Date(l.departAt + 8 * 3_600_000).toISOString().slice(0, 10);
  return l.mode === 'hotel' ? `book:hotel:${l.toCity}:${day}` : `book:${l.mode}:${l.code.replace(/\s+/g, '')}:${day}`;
}

export function saveLegs(ctx: AppContext, ownerId: string, legs: ParsedLeg[]): number {
  const now = Date.now();
  let n = 0;
  for (const l of legs) {
    const key = legKey(l);
    const existing = ctx.db.get<{ id: string; status: string }>('SELECT id, status FROM footprint_trip_legs WHERE owner_id = ? AND source_key = ?', [ownerId, key]);
    if (existing) {
      if (l.status === 'cancelled' && existing.status !== 'cancelled') {
        ctx.db.run("UPDATE footprint_trip_legs SET status = 'cancelled' WHERE id = ?", [existing.id]);
        n++;
      }
      continue;
    }
    ctx.db.run(
      `INSERT INTO footprint_trip_legs (id, owner_id, mode, code, from_city_id, to_city_id, from_label, to_label, depart_at, arrive_at, status, source_key, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [newId('leg'), ownerId, l.mode, l.code, l.fromCity, l.toCity, l.fromLabel, l.toLabel, l.departAt, l.arriveAt, l.status, key, now],
    );
    n++;
  }
  return n;
}

export const BOOKING_JOB = 'footprints.booking';
const LOOKBACK_MS = 30 * 86_400_000;

/** Queue unseen mail from booking senders (called from the maintenance loop). */
export function queueBookingMail(ctx: AppContext): number {
  const since = ctx.clock.now() - LOOKBACK_MS;
  const rows = ctx.db.all<{ id: string; owner_id: string; from_email: string }>(
    `SELECT m.id, m.owner_id, m.from_email FROM mail_messages m
       LEFT JOIN footprint_mail_seen s ON s.owner_id = m.owner_id AND s.mail_id = m.id
      WHERE s.mail_id IS NULL AND m.received_at >= ? AND m.body_state <> 'removed' AND m.from_email LIKE '%@%'
      ORDER BY m.received_at DESC LIMIT 200`,
    [since],
  );
  let queued = 0;
  ctx.db.tx(() => {
    for (const r of rows) {
      const booking = isBookingSender(r.from_email);
      ctx.db.run('INSERT OR IGNORE INTO footprint_mail_seen (owner_id, mail_id, state, updated_at) VALUES (?, ?, ?, ?)', [
        r.owner_id, r.id, booking ? 'queued' : 'skipped', Date.now(),
      ]);
      if (booking) {
        ctx.jobs.enqueue(BOOKING_JOB, { mailId: r.id }, { ownerId: r.owner_id, dedupeKey: `booking:${r.id}`, maxAttempts: 2 });
        queued++;
      }
    }
  });
  return queued;
}

export async function processBookingMail(ctx: AppContext, ownerId: string, mailId: string): Promise<number> {
  const mail = ctx.db.get<{ subject: string }>('SELECT subject FROM mail_messages WHERE id = ? AND owner_id = ?', [mailId, ownerId]);
  if (!mail) return 0;
  let body = '';
  try {
    body = (await readMailBody(ctx, ownerId, mailId)).body;
  } catch {
    ctx.db.run("UPDATE footprint_mail_seen SET state = 'failed', updated_at = ? WHERE owner_id = ? AND mail_id = ?", [Date.now(), ownerId, mailId]);
    return 0;
  }
  const legs = parseBooking(mail.subject, body);
  return ctx.db.tx(() => {
    const n = saveLegs(ctx, ownerId, legs);
    ctx.db.run(`INSERT INTO footprint_mail_seen (owner_id, mail_id, state, legs, updated_at) VALUES (?, ?, 'parsed', ?, ?)
      ON CONFLICT(owner_id, mail_id) DO UPDATE SET state = 'parsed', legs = excluded.legs, updated_at = excluded.updated_at`, [ownerId, mailId, n, Date.now()]);
    if (n) {
      refreshTrips(ctx, ownerId);
      syncCelebrations(ctx, ownerId);
      ctx.events.record(ownerId, 'footprint.trips', 'footprint', mailId);
    }
    return n;
  });
}

export function registerBookingJobs(ctx: AppContext): void {
  ctx.jobs.register<{ mailId: string }>(BOOKING_JOB, async (job) => {
    if (job.ownerId) await processBookingMail(ctx, job.ownerId, job.payload.mailId);
  }, { concurrency: 1 });
}
