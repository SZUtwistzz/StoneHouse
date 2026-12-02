import { isIP } from 'node:net';
import type { AppContext } from '../../context.js';
import { isForbiddenAddress } from '../../connectors/web/fetcher.js';
import { checkHardBlockedIntent } from '../ai/tools.js';
import { taskOriginal } from './dream-task-source.js';
import { taskModelAccess } from '../tasks/model-privacy.js';
import type { AssignmentContext, ReviewInput } from './protocol.js';
import { credentialUrl } from '../ai/redact-secrets.js';
import { credential, privateLink } from './pi-guard.js';

export { protectedText, protectedInput } from './pi-guard.js';

export { taskOriginal } from './dream-task-source.js';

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
