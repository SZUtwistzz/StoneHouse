import type { AppContext } from '../../context.js';
import { Errors } from '../../platform/errors.js';
import type { SourceRef } from '../ai/source-access.js';
import { indexSources, retentionStatus } from '../ai/source-retention.js';
import { checksum } from './materials-files.js';

export function indexSkillPreview(ctx: AppContext, owner: string, id: string) {
  ctx.db.tx(() => {
    const row = ctx.db.get<{ payload_json: string }>(
      "SELECT payload_json FROM ai_proposals WHERE owner_id=? AND id=? AND tool_name='promote_to_skill'",
      [owner, id],
    );
    if (!row) throw Errors.notFound('个人技能预览');
    const preview = JSON.parse(row.payload_json) as {
      slug: string;
      expectedSkillId: string | null;
      expectedVersion: number;
      version: number;
      _sourceRefs: SourceRef[];
    };
    indexSources(ctx, owner, 'skill_preview', id, preview._sourceRefs);
    // A chat can prepare a preview before yielding to the owner or another worker and persist it afterwards.
    const current = ctx.db.get<{
      id: string;
      version: number;
      disabled: number;
    }>('SELECT id,version,disabled FROM personal_agent_skills WHERE owner_id=? AND slug=?', [owner, preview.slug]);
    const last = ctx.db.get<{ version: number }>(
      'SELECT version FROM personal_agent_skill_versions WHERE owner_id=? AND slug_hash=?',
      [owner, checksum(preview.slug)],
    );
    const withdrawn = retentionStatus(ctx, owner, preview._sourceRefs) === 'revoked';
    if (
      withdrawn ||
      current?.disabled ||
      (current?.id ?? null) !== preview.expectedSkillId ||
      (current?.version ?? 0) !== preview.expectedVersion ||
      (last?.version ?? 0) + 1 !== preview.version
    ) {
      ctx.db.run(scrubPreview + ' AND id=?', [
        withdrawn ? '来源当前不可用' : '个人技能预览已取消',
        ctx.clock.now(),
        owner,
        id,
      ]);
      ctx.events.record(owner, 'assistant.updated', 'proposal', id);
    }
  });
}

const scrubPreview = `UPDATE ai_proposals SET status=CASE WHEN status IN ('pending','expired') THEN 'cancelled' ELSE status END,
  summary=?,diff_json='[]',payload_json=json_object('_sourceRefs',json_extract(payload_json,'$._sourceRefs')),updated_at=?
  WHERE owner_id=? AND tool_name='promote_to_skill'`;

export function cancelSkillPreviews(ctx: AppContext, owner: string, slug: string) {
  const cancelled = ctx.db.all<{ id: string }>(
    scrubPreview + " AND status IN ('pending','expired') AND payload_json->>'$.slug'=? RETURNING id",
    ['个人技能预览已取消', ctx.clock.now(), owner, slug],
  );
  if (!cancelled.length) return;
  const conversations = ctx.db.all<{ conversation_id: string }>(
    `SELECT DISTINCT t.conversation_id FROM assistant_conversation_turns t, json_each(t.response_json,'$.proposals') p
      WHERE t.owner_id=? AND p.value->>'id' IN (SELECT value FROM json_each(?))`,
    [owner, JSON.stringify(cancelled.map((row) => row.id))],
  );
  for (const row of conversations)
    ctx.events.record(owner, 'assistant.conversation.updated', 'assistant_conversation', row.conversation_id);
}

export function removeSkill(ctx: AppContext, owner: string, id: string, slug: string) {
  cancelSkillPreviews(ctx, owner, slug);
  if (ctx.db.run('DELETE FROM personal_agent_skills WHERE owner_id=? AND id=?', [owner, id]).changes)
    ctx.events.record(owner, 'assistant.updated', 'personal_skill', id);
}

export function purgeSkillSource(ctx: AppContext, owner: string, id: string, target: 'skill' | 'skill_preview') {
  if (target === 'skill') {
    const row = ctx.db.get<{ slug: string; source_refs: string }>(
      'SELECT slug,source_refs FROM personal_agent_skills WHERE owner_id=? AND id=?',
      [owner, id],
    );
    if (row && retentionStatus(ctx, owner, JSON.parse(row.source_refs)) === 'revoked')
      ctx.db.tx(() => removeSkill(ctx, owner, id, row.slug));
    return;
  }
  const row = ctx.db.get<{ payload_json: string }>(
    "SELECT payload_json FROM ai_proposals WHERE owner_id=? AND id=? AND tool_name='promote_to_skill'",
    [owner, id],
  );
  if (row && retentionStatus(ctx, owner, JSON.parse(row.payload_json)._sourceRefs ?? []) === 'revoked') {
    const updated = ctx.db.run(
      scrubPreview +
        " AND id=? AND (diff_json<>'[]' OR payload_json->>'$.slug' IS NOT NULL OR status IN ('pending','expired'))",
      ['来源当前不可用', ctx.clock.now(), owner, id],
    );
    if (updated.changes) ctx.events.record(owner, 'assistant.updated', 'proposal', id);
  }
}
