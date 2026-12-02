import type { AppContext } from '../../context.js';
import { addDays, bjDateAt, bjParts, parseHHmm } from '../../platform/time.js';
import { getDaySettings } from './day-settings.js';
import { noticeId, pendingWatchUrgencyUntil, quietWindowEnd } from './quiet.js';

export const morningNotice = '夜间的更新已整理好，打开 HouseBot 查看。';
export const assistantDeliveryLeaseMs = 90_000;

const active = `FROM ops_assistant_deliveries d JOIN personal_agent_outbox e ON e.id=d.outbox_id
  JOIN ops_assistant_devices s ON s.id=d.device_id AND s.owner_id=e.owner_id AND s.sealed IS NOT NULL
  WHERE d.state IN ('pending','scheduled') AND d.digest_id IS NULL`;

function withdrawClosedSuggestions(ctx: AppContext, owner: string, now: number): void {
  ctx.db.run(`UPDATE ops_assistant_deliveries SET state='withdrawn',lease_until=0 WHERE state IN ('pending','scheduled')
    AND outbox_id IN (SELECT e.id FROM personal_agent_outbox e WHERE e.owner_id=? AND e.suggestion_key IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM personal_agent_suggestions s JOIN ai_proposals p ON p.owner_id=s.owner_id AND p.id=s.proposal_id
        WHERE s.owner_id=e.owner_id AND s.logical_key=e.suggestion_key AND p.status='pending' AND p.expires_at>?))`, [owner,now]);
  ctx.db.run(`UPDATE ops_assistant_deliveries AS d SET state='withdrawn' WHERE state='scheduled' AND digest_id IS NULL
    AND outbox_id IN (SELECT id FROM personal_agent_outbox WHERE owner_id=? AND kind='digest')
    AND NOT EXISTS (SELECT 1 FROM ops_assistant_deliveries m WHERE m.digest_id=d.id AND m.state IN ('pending','scheduled'))`, [owner]);
}

// Fan out at event creation. Only phones with their own outstanding delivery can
// join a digest; registering a phone never replays another device's history.
function prepareDigests(ctx: AppContext, owner: string, now: number, transportNow: number) {
  const db = ctx.db;
  const held = active + " AND e.owner_id=? AND e.quiet_until>0 AND e.kind!='digest' AND d.lease IS NULL";
  const devices = db.all<{device_id: string; window_end: number; due_at: number}>(
    'SELECT d.device_id,MAX(e.quiet_until) AS window_end,MAX(d.due_at) AS due_at ' + held + ' GROUP BY d.device_id', [owner]);
  for (const device of devices) {
    // A relay disconnected for several mornings gets one catch-up digest.
    const windowId = noticeId(owner, 'digest:' + device.window_end);
    const prior = db.get<{id:string; outbox_id:string; lease:string|null}>(`SELECT d.id,d.outbox_id,d.lease ${active}
      AND e.owner_id=? AND d.device_id=? AND e.kind='digest' ORDER BY e.created_at,d.id LIMIT 1`, [owner,device.device_id]);
    const outbox = prior?.outbox_id ?? windowId;
    const id = prior?.id ?? noticeId(outbox, device.device_id).slice(0,32);
    db.run(`INSERT OR IGNORE INTO personal_agent_outbox(id,owner_id,task_id,message,created_at,kind,quiet_until)
      VALUES(?,?,NULL,?,?,'digest',0)`, [outbox,owner,morningNotice,now]);
    db.run(`INSERT OR IGNORE INTO ops_assistant_deliveries(id,outbox_id,device_id,state,due_at)
      VALUES(?,?,?,'scheduled',?)`, [id,outbox,device.device_id,device.due_at]);
    if (prior) db.run('UPDATE ops_assistant_deliveries SET due_at=MAX(due_at,?) WHERE id=?', [device.due_at,id]);
    const digest = db.get<{state: string; accepted_at: number | null}>(
      'SELECT state,accepted_at FROM ops_assistant_deliveries WHERE id=?', [id])!;
    if (digest.state === 'withdrawn') {
      // Pending work may join after its original lease finally reports a failure.
      // Reuse the morning's delivery ID, keeping the retry timer and any outstanding lease.
      db.run("UPDATE ops_assistant_deliveries SET state='scheduled',due_at=MAX(due_at,?) WHERE id=?", [device.due_at,id]);
      db.run("UPDATE ops_assistant_deliveries SET digest_id=NULL,digest_joined_in_flight_at=NULL WHERE digest_id=? AND state='withdrawn'", [id]);
      db.run('UPDATE personal_agent_outbox SET delivered_at=NULL WHERE id=?', [outbox]);
      digest.state = 'scheduled';
    }
    // A previous day's digest might already have reached Apple while the tunnel was
    // down. A cached acceptance predating this join only covers the older members.
    const joinedInFlight = prior?.lease && outbox !== windowId ? transportNow : null;
    db.run(`UPDATE ops_assistant_deliveries SET digest_id=?,digest_joined_in_flight_at=?,state=?,accepted_at=? WHERE id IN
      (SELECT d.id ${held} AND d.device_id=?)`, [id,joinedInFlight,digest.state,digest.accepted_at,owner,device.device_id]);
  }
}

export interface ClaimableNotice {
  id: string; outbox_id: string; task_id: string | null; message: string; sealed: string;
  created_at: number; digest: number; urgent: boolean; sendBefore?: number;
}

// Called inside the same BEGIN IMMEDIATE transaction that issues the leases.
// Business time determines quiet hours. Transport backoff and leases use real time.
export function claimableNotices(ctx: AppContext, now: number, transportNow: number, supportsBoardAndExpiry: boolean): ClaimableNotice[] {
  const db = ctx.db;
  const owners = db.all<{owner_id:string}>('SELECT DISTINCT e.owner_id ' + active);
  const ready: ClaimableNotice[] = [];
  for (const {owner_id:owner} of owners) {
    const settings = getDaySettings(ctx,owner);
    const end = quietWindowEnd(settings,now);
    const urgentUntil = new Map<string,number>();
    withdrawClosedSuggestions(ctx,owner,now);
    const events = db.all<{id:string; task_id:string; watch_event_seq:number|null; created_at:number; quiet_until:number|null}>(
      'SELECT DISTINCT e.id,e.task_id,e.watch_event_seq,e.created_at,e.quiet_until ' + active +
      ` AND e.owner_id=? AND e.kind!='digest' AND (e.quiet_until IS NULL OR e.watch_event_seq IS NOT NULL OR (? AND e.quiet_until=0))`,
      [owner,!!end]);
    for (const event of events) {
      const expires = event.watch_event_seq === null ? undefined : pendingWatchUrgencyUntil(ctx,owner,event.task_id,event.watch_event_seq,now);
      if (expires !== undefined) urgentUntil.set(event.id,expires);
      const until = expires !== undefined ? 0 : end || event.quiet_until || quietWindowEnd(settings,event.created_at);
      if (event.quiet_until !== until) {
        db.run('UPDATE personal_agent_outbox SET quiet_until=? WHERE id=?', [until,event.id]);
        if (until) db.run("UPDATE ops_assistant_deliveries SET state='scheduled' WHERE outbox_id=? AND state='pending'", [event.id]);
      }
    }
    // Only v2 can stop a delayed submission and request immediate-only delivery from Apple.
    if (!supportsBoardAndExpiry && settings.quietEnabled) continue;
    if (!end && supportsBoardAndExpiry) prepareDigests(ctx,owner,now,transportNow);
    // A lease with an unknown outcome must keep its ID: the Guangzhou relay can
    // return an already durable Apple receipt without making a second submission.
    const eligible = end ? "e.watch_event_seq IS NOT NULL AND e.quiet_until=0"
      : supportsBoardAndExpiry ? "(e.quiet_until=0 OR d.lease IS NOT NULL)" : "e.kind='task'";
    const rows = db.all<Omit<ClaimableNotice,'urgent'|'sendBefore'>>(`SELECT d.id,d.outbox_id,e.task_id,e.message,s.sealed,e.created_at,e.kind='digest' AS digest
      ${active} AND e.owner_id=? AND d.due_at<=? AND d.lease_until<=? AND ${eligible}
      ORDER BY digest DESC,e.created_at,d.id LIMIT 8`, [owner,transportNow,transportNow]);
    let sendBefore: number | undefined;
    if (settings.quietEnabled && !end) {
      const {date,minuteOfDay} = bjParts(now), start = parseHHmm(settings.quietStart);
      const nextStart = bjDateAt(minuteOfDay < start ? date : addDays(date,1),start);
      sendBefore = transportNow + (nextStart-now);
    }
    for (const row of rows) {
      if (!end) ready.push({...row,urgent:false,sendBefore});
      else {
        const expires = urgentUntil.get(row.outbox_id);
        if (expires !== undefined) ready.push({...row,urgent:true,sendBefore:transportNow + Math.min(expires-now,assistantDeliveryLeaseMs)});
      }
    }
  }
  return ready.sort((a,b) => Number(b.urgent)-Number(a.urgent) || b.digest-a.digest || a.created_at-b.created_at || a.id.localeCompare(b.id)).slice(0,8);
}
