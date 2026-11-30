import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { errorResponses } from '../../platform/http.js';

export function getSetting<T>(ctx: AppContext, ownerId: string, key: string, fallback: T): T {
  const row = ctx.db.get<{ value: string }>('SELECT value FROM owner_settings WHERE owner_id = ? AND key = ?', [ownerId, key]);
  if (!row) return fallback;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return fallback;
  }
}

export function setSetting(ctx: AppContext, ownerId: string, key: string, value: unknown): void {
  ctx.db.run(
    `INSERT INTO owner_settings (owner_id, key, value, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(owner_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    [ownerId, key, JSON.stringify(value), Date.now()],
  );
}

/** Personal preferences shared across devices (page 45). Device-only things (window size …) stay on the client. */
export const PreferencesSchema = z.object({
  appearance: z.enum(['light', 'dark', 'system']).default('light'),
  housebot: z.object({
    color: z.enum(['clay', 'moss', 'slate']),
    expression: z.enum(['smile', 'sleepy', 'happy']),
    accessories: z.array(z.enum(['sprout', 'pin'])).max(2),
  }).default({ color: 'clay', expression: 'smile', accessories: [] }),
  readerFontSize: z.number().int().min(14).max(26).default(17),
  shortcutPlatform: z.enum(['auto', 'mac', 'win']).default('auto'),
  notifications: z
    .object({
      courseReminders: z.boolean().default(true),
      deadlineReminders: z.boolean().default(true),
      replyReminders: z.boolean().default(true),
      renewalReminders: z.boolean().default(true),
      quietHours: z.object({ from: z.string().regex(/^\d{2}:\d{2}$/), to: z.string().regex(/^\d{2}:\d{2}$/) }).nullable().default(null),
    })
    .default({ courseReminders: true, deadlineReminders: true, replyReminders: true, renewalReminders: true, quietHours: null }),
  defaultReminders: z
    .object({ courseMinutes: z.number().int().min(0).max(1440).nullable().default(15), assignmentMinutes: z.number().int().min(0).max(20160).nullable().default(120) })
    .default({ courseMinutes: 15, assignmentMinutes: 120 }),
});
export type Preferences = z.infer<typeof PreferencesSchema>;

export function getPreferences(ctx: AppContext, ownerId: string): Preferences {
  return PreferencesSchema.parse(getSetting(ctx, ownerId, 'preferences', {}));
}

export function registerSettingsRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  r.get('/v1/settings', {
    schema: { tags: ['settings'], summary: '本人偏好（45），跨设备同步', response: { 200: PreferencesSchema, ...errorResponses } },
    handler: async (req) => getPreferences(ctx, req.ownerId),
  });
  r.patch('/v1/settings', {
    schema: {
      tags: ['settings'],
      summary: '修改偏好（只传要改的字段；notifications 等对象整体替换）',
      body: z.object({
        appearance: PreferencesSchema.shape.appearance.unwrap().optional(),
        housebot: PreferencesSchema.shape.housebot.unwrap().optional(),
        readerFontSize: PreferencesSchema.shape.readerFontSize.unwrap().optional(),
        shortcutPlatform: PreferencesSchema.shape.shortcutPlatform.unwrap().optional(),
        notifications: PreferencesSchema.shape.notifications.unwrap().optional(),
        defaultReminders: PreferencesSchema.shape.defaultReminders.unwrap().optional(),
      }),
      response: { 200: PreferencesSchema, ...errorResponses },
    },
    handler: async (req) =>
      ctx.db.tx(() => {
        const next = PreferencesSchema.parse({ ...getPreferences(ctx, req.ownerId), ...Object.fromEntries(Object.entries(req.body).filter(([, v]) => v !== undefined)) });
        setSetting(ctx, req.ownerId, 'preferences', next);
        ctx.events.record(req.ownerId, 'settings.updated', 'settings', 'preferences', { fields: Object.keys(req.body) });
        return next;
      }),
  });
}
