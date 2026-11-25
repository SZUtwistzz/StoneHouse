import { z } from 'zod';

export const MAX_MEDIA_BYTES = 8 * 1024 * 1024;
export const QqId = z.string().regex(/^[1-9][0-9]{4,11}$/);
export const MediaIndex = z.number().int().min(0).max(31);
const TextPart = z.strictObject({ type: z.literal('text'), text: z.string().max(8000) });
const ImagePart = z.strictObject({ type: z.literal('image'), index: MediaIndex });
export const InboundParts = z
  .array(z.discriminatedUnion('type', [TextPart, ImagePart]))
  .min(1)
  .max(128)
  .refine((parts) => {
    let images = 0;
    let length = 0;
    for (const part of parts) {
      if (part.type === 'text') length += part.text.length;
      else if (part.index !== images++) return false;
    }
    return length <= 8000;
  }, '图文顺序或长度无效');
export type Part = z.infer<typeof InboundParts>[number];
export const ViewPart = z.discriminatedUnion('type', [
  TextPart,
  ImagePart.extend({
    status: z.enum(['ready', 'pending', 'unavailable']),
    url: z.string().optional(),
    thumbnailUrl: z.string().optional(),
    width: z.number().int().positive().optional(),
    height: z.number().int().positive().optional(),
  }),
]);
export const MediaRef = z.strictObject({
  chatType: z.enum(['direct', 'group']),
  conversationExternalId: QqId,
  messageExternalId: z.string().min(1).max(200),
});
export const MediaTarget = MediaRef.extend({ accountId: QqId });
export const MediaUpload = MediaTarget.extend({
  kind: z.enum(['image', 'avatar']),
  index: MediaIndex,
  data: z
    .string()
    .min(1)
    .max(4 * Math.ceil(MAX_MEDIA_BYTES / 3)),
});
export const AvatarJobTarget = z.strictObject({
  kind: z.enum(['group', 'user', 'self']),
  targetId: QqId,
});
export const AvatarUpload = z.strictObject({
  accountId: QqId,
  kind: z.enum(['group', 'user', 'self']),
  targetId: QqId,
  data: z
    .string()
    .min(1)
    .max(4 * Math.ceil(MAX_MEDIA_BYTES / 3)),
});
