import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { publicPageUrl } from '../personal-agent/pi-privacy.js';
import { privateLink } from '../personal-agent/pi-guard.js';
import { redactSecrets } from './redact-secrets.js';

export const PublicSources = z
  .array(
    z
      .string()
      .max(2048)
      .refine(
        (url) => !!publicPageUrl(url) && redactSecrets(url) === url && !privateLink.test(url),
        '请输入公开 HTTPS 网页地址',
      ),
  )
  .max(32);

export function configuredResearchUrls(ctx: AppContext, ownerId: string): string[] {
  const row = ctx.db.get<{ public_sources: string }>('SELECT public_sources FROM ai_assistant_prefs WHERE owner_id=?', [
    ownerId,
  ]);
  return row ? JSON.parse(row.public_sources) : [];
}
