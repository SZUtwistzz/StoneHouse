import type { AppContext } from '../../context.js';
import { protectedInput } from '../personal-agent/pi-guard.js';

/** Compare locally, returning only a Boolean. Never put a matched private record in a prompt or log. */
export function protectedAssistantText(ctx: AppContext, ownerId: string, text: string): boolean {
  if (!text) return false;
  if (protectedInput(ctx, ownerId, text)) return true;
  const params = { owner: ownerId, text };
  return !!(
    ctx.db.get(`SELECT 1 FROM footprint_places WHERE owner_id=$owner AND (kind IN ('home','dorm') OR blur=1)
      AND (instr($text,id) OR (length(trim(name))>=2 AND instr($text,trim(name)))) LIMIT 1`, params) ||
    ctx.db.get(`SELECT 1 FROM inbox_items i LEFT JOIN connections c ON c.id=i.source->>'connectionId'
      WHERE i.owner_id=$owner AND i.source->>'type' IN ('message','email') AND COALESCE(c.is_demo,0)=0 AND
      ((length(trim(i.body_preview))>=8 AND (instr($text,substr(trim(i.body_preview),1,32))
        OR (length($text)>=12 AND instr(i.body_preview,$text)))) OR
       (length(trim(i.title))>=5 AND instr($text,trim(i.title)))) LIMIT 1`, params)
  );
}

// Withhold protected records individually so a private entry cannot hide an unrelated public result.
export function modelToolData(ctx: AppContext, ownerId: string, data: unknown): unknown {
  const safe = (value: unknown) => !protectedAssistantText(ctx, ownerId, JSON.stringify(value));
  if (safe(data)) return data;
  if (!data || typeof data !== 'object') return { withheld: true };
  if (Array.isArray(data)) return data.filter(safe);
  const projected: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (Array.isArray(value)) projected[key] = value.filter(safe);
    else if (safe(value)) projected[key] = value;
  }
  return safe(projected) ? projected : { withheld: true };
}
