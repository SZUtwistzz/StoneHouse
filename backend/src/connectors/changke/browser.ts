import { request } from 'node:http';
import { z } from 'zod';

export const CampusCredentials = z.object({
  account: z.string().trim().min(1).max(128),
  password: z.string().min(1).max(512),
}).strict();
export type CampusCredentials = z.infer<typeof CampusCredentials>;

// Only URLs from the student's official portal may become clickable source links.
const campusUrl = z.string().url().refine(value => {
  const url = new URL(value);
  return url.origin === 'https://lms.szu.edu.cn' && !url.username && !url.password;
});
const assignment = z.object({
  externalId: z.string().min(1).max(256), externalCourseId: z.string().min(1).max(256),
  title: z.string().min(1).max(4096), courseName: z.string(), description: z.literal(''),
  attachments: z.array(z.object({ name: z.string(), size: z.string() })).max(0),
  deadlineAt: z.number().int().min(0).max(8640000000000000).nullable(),
  deadlinePrecision: z.enum(['datetime', 'date', 'none']), platformStatus: z.enum(['pending', 'submitted', 'unknown']),
  sourceUrl: campusUrl,
}).refine(a => (a.deadlinePrecision === 'none') === (a.deadlineAt === null));
export const CampusFailureReason = z.enum([
  'busy',
  'browser_unavailable',
  'invalid_state',
  'page_timeout',
  'timezone_failed',
  'filter_failed',
  'roster_failed',
  'parking_failed',
  'scrape_failed',
  'invalid_snapshot',
  'socket_unavailable',
]);
export type CampusFailureReason = z.infer<typeof CampusFailureReason>;

export const CampusWarning = z.enum([
  'home_todos_unavailable',
  'home_todos_partial',
  'home_extra_activity',
]);
export type CampusWarning = z.infer<typeof CampusWarning>;

export const CampusSnapshot = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('ok'), courses: z.array(z.object({
      externalCourseId: z.string().min(1).max(256), name: z.string().min(1).max(1024), sourceUrl: campusUrl.optional(),
      assignments: z.array(assignment).nullable(),
    })),
    warnings: z.array(CampusWarning).max(8).optional(),
  }),
  z.object({
    status: z.enum(['needs_verification', 'credentials_rejected', 'unavailable']),
    reason: CampusFailureReason.optional(),
  }),
]).refine(result => {
  if (result.status !== 'ok') return true;
  const courses = new Set<string>(), activities = new Set<string>();
  return result.courses.every(c => {
    if (courses.has(c.externalCourseId)) return false;
    courses.add(c.externalCourseId);
    return (c.assignments ?? []).every(a => {
      if (activities.has(a.externalId) || a.externalCourseId !== c.externalCourseId) return false;
      activities.add(a.externalId);
      return true;
    });
  });
});
export type CampusSnapshot = z.infer<typeof CampusSnapshot>;

const browserStatus = z.enum(['ok', 'needs_verification', 'credentials_rejected', 'unavailable']);

export interface CampusBrowser {
  status(): Promise<z.infer<typeof browserStatus>>;
  sync(credentials: CampusCredentials, allowLogin: boolean): Promise<CampusSnapshot>;
  reset(): Promise<void>;
  viewer(): Promise<string>;
}

export interface ChangkeConfig {
  browser: CampusBrowser;
  intervalMinutes: number;
  notBefore?: number;
}

export const validInterval = (value: number) => Number.isSafeInteger(value) && value >= 180 && value <= Math.floor(Number.MAX_SAFE_INTEGER / 120_000);

export class SocketCampusBrowser implements CampusBrowser {
  constructor(private readonly socketPath = '/run/stone-szu/control.sock') { }

  private call(path: string, body: object): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const unavailable = () => reject(new Error('SZU_BROWSER_UNAVAILABLE'));
      const req = request({ socketPath: this.socketPath, path, method: 'POST', headers: { 'content-type': 'application/json' } }, res => {
        if (res.statusCode !== 200) { res.resume(); unavailable(); return; }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > 8 * 1024 * 1024) { req.destroy(); unavailable(); return; }
          chunks.push(chunk);
        });
        res.on('error', unavailable);
        res.on('end', () => {
          try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
          catch { unavailable(); }
        });
      });
      const timer = setTimeout(() => { req.destroy(); unavailable(); }, path === '/sync' ? 15 * 60_000 : 60_000);
      timer.unref();
      req.once('close', () => clearTimeout(timer));
      req.on('error', unavailable);
      req.end(JSON.stringify(body));
    });
  }

  async sync(credentials: CampusCredentials, allowLogin: boolean) {
    let raw: unknown;
    try {
      raw = await this.call('/sync', { ...credentials, allowLogin });
    } catch {
      return { status: 'unavailable' as const, reason: 'socket_unavailable' as const };
    }
    const result = CampusSnapshot.safeParse(raw);
    return result.success ? result.data : { status: 'unavailable' as const, reason: 'invalid_snapshot' as const };
  }
  async status() {
    const result = z.object({status: browserStatus}).safeParse(await this.call('/status', {}));
    return result.success ? result.data.status : 'unavailable';
  }
  async reset() {
    z.object({ status: z.literal('ok') }).parse(await this.call('/reset', {}));
  }
  async viewer() {
    return z.object({ password: z.string().min(1).max(128) }).parse(await this.call('/viewer', {})).password;
  }
}

export function cloudChangke(env: NodeJS.ProcessEnv): ChangkeConfig | undefined {
  if (env.STONE_SZU_ENABLED !== '1') return undefined;
  const intervalMinutes = Number(env.STONE_SZU_INTERVAL_MINUTES);
  if (env.STONE_HOUSE_CLOUD !== '1' || env.STONE_HOUSE_PUBLIC === '1' || !validInterval(intervalMinutes))
    throw new Error('畅课需要新加坡私有工作台及至少 180 分钟的同步间隔');
  const watermark = env.STONE_SZU_NOT_BEFORE;
  const notBefore = watermark ? z.iso.datetime({ offset: true }).safeParse(watermark) : null;
  if (notBefore && (!notBefore.success || !Number.isFinite(Date.parse(notBefore.data)))) throw new Error('畅课首次读取时间须为带时区的 ISO 时间');
  return { browser: new SocketCampusBrowser(), intervalMinutes, notBefore: watermark ? Date.parse(watermark) : undefined };
}
