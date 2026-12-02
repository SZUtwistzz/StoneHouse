import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { Errors } from '../../platform/errors.js';
import { errorResponses, ifMatchVersion } from '../../platform/http.js';
import { IdParams } from '../shared.js';
import { getProposal, insertProposal, ProposalViewSchema } from '../ai/assistant.js';
import { deleteSkill, listOwnerSkills, PersonalSkill, setSkillDisabled, SkillPromotionInput } from './skills.js';
import { previewSkill } from './skill-proposals.js';

export function registerSkillRoutes(app: FastifyInstance, ctx: AppContext) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const path = '/v1/assistant/skills';
  const tags = ['assistant'];
  const params = z.object({ slug: SkillPromotionInput.shape.slug });
  r.get(path, {
    schema: {
      tags,
      summary: '查看本人的个人技能及已确认的脚本',
      response: { 200: z.object({ items: z.array(PersonalSkill) }), ...errorResponses },
    },
    handler: async (req) => ({ items: listOwnerSkills(ctx, req.ownerId) }),
  });
  r.patch(path + '/:slug', {
    config: {
      replayResource: (owner, id) => {
        const current = listOwnerSkills(ctx, owner).find((row) => row.id === id);
        if (!current) throw Errors.notFound('个人技能');
        return current;
      },
    },
    schema: {
      tags,
      params,
      summary: '按当前版本启用或停用个人技能',
      body: z.strictObject({ disabled: z.boolean(), version: z.int().positive() }),
      response: { 200: PersonalSkill, ...errorResponses },
    },
    handler: async (req) => setSkillDisabled(ctx, req.ownerId, req.params.slug, req.body.disabled, req.body.version),
  });
  r.delete(path + '/:slug', {
    schema: {
      tags,
      params,
      summary: '删除指定版本的个人技能，并取消待确认的升级',
      headers: z.object({ 'if-match': z.string().min(1) }),
      response: { 200: z.object({ deleted: z.literal(true) }), ...errorResponses },
    },
    handler: async (req) => {
      const version = ifMatchVersion(req);
      if (version === null || version < 1) throw Errors.validation('请重新获取技能的版本。');
      deleteSkill(ctx, req.ownerId, req.params.slug, version);
      return { deleted: true as const };
    },
  });
  r.post('/v1/assistant/tasks/:id/skills/preview', {
    config: { replayResource: (owner, id) => getProposal(ctx, owner, id) },
    schema: {
      tags,
      params: IdParams,
      summary: '预览将原待办成功运行的脚本保存为个人技能',
      body: SkillPromotionInput,
      response: { 200: ProposalViewSchema, ...errorResponses },
    },
    handler: async (req) =>
      ctx.db.tx(() => insertProposal(ctx, req.ownerId, previewSkill(ctx, req.ownerId, req.params.id, req.body))),
  });
}
