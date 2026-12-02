import { z } from 'zod';

export const ChatUpdateSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('progress'), label: z.string() }),
  z.strictObject({ type: z.literal('delta'), text: z.string() }),
]);

export type ChatUpdate = z.infer<typeof ChatUpdateSchema>;
