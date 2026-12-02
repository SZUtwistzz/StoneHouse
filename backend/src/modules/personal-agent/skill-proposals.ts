import type { AppContext } from '../../context.js';
import type { SourceRef } from '../ai/source-access.js';
import type { CommitResult, DryRunResult } from '../ai/tools.js';
import { commitSkillPromotion, prepareSkillPromotion, SkillPromotionInput } from './skills.js';

export const promotionTool = 'promote_to_skill';

export function previewSkill(
  ctx: AppContext,
  owner: string,
  taskId: string,
  raw: unknown,
  refs: SourceRef[] = [],
): DryRunResult {
  const args = SkillPromotionInput.parse(raw);
  const verified = prepareSkillPromotion(ctx, owner, taskId, args, refs);
  return {
    tier: 'L2',
    module: 'tasks',
    toolName: promotionTool,
    summary: verified.expectedVersion ? '更新个人技能「' + args.name + '」' : '保存个人技能「' + args.name + '」',
    diff: [
      { label: '名称', before: null, after: args.name },
      { label: '用途', before: null, after: args.description },
      {
        label: '版本',
        before: verified.expectedVersion ? String(verified.expectedVersion) : null,
        after: String(verified.version),
      },
      { label: '参数格式', before: null, after: JSON.stringify(args.paramsSchema, null, 2) },
      { label: '完整脚本', before: null, after: verified.script },
      { label: '验证输入 SHA-256', before: null, after: verified.verifiedInputSha256 },
      { label: '验证输出 SHA-256', before: null, after: verified.verifiedOutputSha256 },
    ],
    payload: { ...verified, _requestedArgs: args },
    baseVersions: { [args.slug]: verified.expectedVersion },
    itemCount: 1,
    entityHref: '/settings#ai',
  };
}

export function applySkillPreview(ctx: AppContext, owner: string, payload: Record<string, unknown>): CommitResult {
  const saved = commitSkillPromotion(ctx, owner, payload);
  return {
    summary: '已保存个人技能',
    entityType: 'personal_skill',
    entityId: saved.id,
    entityHref: '/settings#ai',
    before: { version: payload.expectedVersion },
    after: { version: saved.version },
  };
}
