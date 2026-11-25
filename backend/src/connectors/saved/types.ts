import { sha256 } from '../../platform/crypto.js';
export type SavedProvider = 'youtube' | 'x' | 'zhihu';
export type SavedApp = { clientId: string; clientSecret?: string; redirectUri: string };
export type SavedToken = { accessToken: string; refreshToken?: string; expiresAt: number; clientFingerprint?: string };
export type SavedTarget = { id: string; name: string };
export type SavedEntry = { id: string; url: string; title: string; author?: string | null; summary?: string };
export type SavedPage = { items: SavedEntry[]; next: string | null };

export interface SavedAdapter {
  authorize(app: SavedApp, state: string, challenge: string): string;
  exchange(app: SavedApp, code: string, verifier: string): Promise<SavedToken>;
  refresh(app: SavedApp, refreshToken: string): Promise<SavedToken>;
  revoke?(app: SavedApp, token: SavedToken): Promise<void>;
  identity(accessToken: string): Promise<{ id: string; name: string }>;
  targets(accessToken: string): Promise<SavedTarget[]>;
  page(accessToken: string, target: string, cursor: string | null): Promise<SavedPage>;
}

export type SavedSources = Partial<Record<SavedProvider, { app: SavedApp; adapter: SavedAdapter }>>;

export class SavedSourceError extends Error {
  constructor(readonly kind: 'auth' | 'temporary' | 'quota' | 'target' | 'billing', readonly retryAfterMs?: number,
    readonly rejectedAccessToken = false) {
    super(kind);
  }
}

export function savedClientFingerprint(provider: SavedProvider, app: SavedApp): string {
  return sha256(JSON.stringify([provider, provider === 'zhihu' ? app.clientSecret : app.clientId]));
}

export function retryAfterDelay(headers: Headers): number | undefined {
  const value = headers.get('retry-after');
  if (!value) return;
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isSafeInteger(ms) ? Math.max(0, ms) : undefined;
}
