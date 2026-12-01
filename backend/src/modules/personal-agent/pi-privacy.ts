import { isIP } from 'node:net';
import type { AppContext } from '../../context.js';
import { isForbiddenAddress } from '../../connectors/web/fetcher.js';
import { checkHardBlockedIntent } from '../ai/tools.js';
import { personalRecord } from '../ai/personal-reads.js';
import type { Evidence } from './pi-workspace.js';
import { taskModelAccess } from '../tasks/model-privacy.js';
import type { AssignmentContext, ReviewInput } from './protocol.js';
import { credentialUrl } from '../ai/redact-secrets.js';
import { credential, privateLink } from './pi-guard.js';

export { protectedText, protectedInput } from './pi-guard.js';

// A delegated original is resolved from the server's task pointer. An absent or
// mismatched original grants no access to a historical task title or instruction.
export function taskOriginal(ctx: AppContext,ownerId:string,id:string):Evidence|null|undefined {
  const pointer=ctx.db.get<{href:string;account:string;blocked:number}>(`SELECT t.source->>'href' AS href,
    t.source->>'connectionId' AS account,a.private_input AS blocked FROM tasks t
    JOIN personal_agent_tasks a ON a.task_id=t.id AND a.owner_id=t.owner_id
    WHERE t.owner_id=? AND t.id=? AND t.source->>'type' IN ('email','message')`,[ownerId,id]);
  if(!pointer) return undefined;
  if(pointer.blocked) return null;
  try {
    const original=personalRecord(ctx,ownerId,pointer.href);
    return original?.sourceRefs?.[0]?.accountId===pointer.account ? original : null;
  } catch { return null; }
}

export function privateTask(ctx: AppContext, ownerId: string, task: AssignmentContext,original=taskOriginal(ctx,ownerId,task.id)): boolean {
  return !!checkHardBlockedIntent(task.title + ' ' + task.instruction) ||
    (original===undefined ? taskModelAccess(ctx,ownerId,task.id)==='private' : !original);
}

export function publicPageUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (
      u.protocol !== 'https:' ||
      credentialUrl(u) ||
      (u.port && u.port !== '443') ||
      !host.includes('.') ||
      /(?:^|\.)(?:localhost|local|internal|test|invalid|home|lan|arpa)$/.test(host) ||
      (isIP(host) !== 0 && isForbiddenAddress(host)) ||
      host === 'stonehousedesk.cn' ||
      host.endsWith('.stonehousedesk.cn') ||
      privateLink.test(raw) ||
      [...u.searchParams.keys()].some((k) => /token|secret|auth|signature|session|credential|key/i.test(k)) ||
      credential.test(raw)
    )
      return null;
    u.hash = '';
    return u.href;
  } catch {
    return null;
  }
}

// Entity IDs from synchronization events can be upstream email addresses, location samples,
// conversation IDs or private URLs. Only local IDs of publishable record types are useful here.
export function projectEvent(event: ReviewInput['events'][number]) {
  const type = /^[a-z][a-z0-9_.-]{0,70}$/i.test(event.type) ? event.type : 'workspace.updated';
  const entityType = /^[a-z][a-z_.-]{0,40}$/i.test(event.entityType) ? event.entityType : 'workspace';
  const includeId =
    ['assignment', 'course', 'task', 'area', 'portfolio'].includes(entityType) && /^[\w-]{1,90}$/.test(event.entityId);
  return {
    seq: event.seq,
    type,
    entityType,
    createdAt: event.createdAt,
    ...(includeId ? { entityId: event.entityId } : {}),
  };
}
