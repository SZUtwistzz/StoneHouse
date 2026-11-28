import { WORKBENCH_HTTPS_ORIGIN } from '../../config.js';

export type MailProvider = 'gmail' | 'qqmail' | 'netease' | 'szu_exmail';
export type GoogleClient = { clientId: string; clientSecret: string };
export type MailCredentials =
  | { provider: 'gmail'; email: string; refreshToken: string }
  | { provider: Exclude<MailProvider, 'gmail'>; email: string; authCode: string };

export type MailHeader = {
  externalId: string;
  threadExternalId?: string;
  fromName: string;
  fromEmail: string;
  subject: string;
  preview: string;
  receivedAt: number;
  unread: boolean;
  attachments: { name: string; size: string }[];
};

export type MailChanges = {
  /** Snapshot includes all current IDs in the requested window; a delta contains explicit changes only. */
  snapshot: boolean;
  messages: MailHeader[];
  removed: string[];
  cursor: string;
};

export type MailContent = { body: string; attachments: MailHeader['attachments'] };

export interface MailGateway {
  verifyImap(credentials: Extract<MailCredentials, { authCode: string }>, signal?: AbortSignal): Promise<void>;
  exchangeGoogle(
    code: string,
    verifier: string,
    signal?: AbortSignal,
    redirectUri?: string,
  ): Promise<{ email: string; refreshToken: string }>;
  revokeGoogle(refreshToken: string): Promise<boolean>;
  sync(credentials: MailCredentials, cursor: string | null, sinceMs: number, signal?: AbortSignal): Promise<MailChanges>;
  readBody(credentials: MailCredentials, externalId: string, signal?: AbortSignal): Promise<MailContent>;
}

export class MailProviderError extends Error {
  constructor(readonly kind: 'auth' | 'temporary' | 'gone', message: string) { super(message); }
}

export const GOOGLE_MAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
export const PUBLIC_WORKBENCH = process.env.STONE_HOUSE_CLOUD === '1' && process.env.STONE_HOUSE_PUBLIC === '1';
export const MAIL_ORIGIN = PUBLIC_WORKBENCH ? WORKBENCH_HTTPS_ORIGIN
  : process.env.STONE_HOUSE_CLOUD === '1' ? 'http://localhost:5175' : 'http://127.0.0.1:5174';
export const MAIL_COOKIE = 'sh_mail_session';
export const GOOGLE_CALLBACK_PATH = '/v1/mail/oauth/google/callback';
export const GOOGLE_CALLBACK = MAIL_ORIGIN + GOOGLE_CALLBACK_PATH;
