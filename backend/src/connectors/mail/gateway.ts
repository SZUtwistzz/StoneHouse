import { ImapFlow, type ImapFlowOptions } from 'imapflow';
import { GoogleMail } from './google.js';
import { ImapMail } from './imap.js';
import type { GoogleClient, MailCredentials, MailGateway } from './types.js';

export class ProviderMailGateway implements MailGateway {
  private readonly google: GoogleMail;
  private readonly imap: ImapMail;

  constructor(
    getGoogleClient: () => GoogleClient | null,
    services: {
      fetch?: typeof fetch;
      sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
      imap?: (options: ImapFlowOptions) => ImapFlow;
    } = {},
  ) {
    this.google = new GoogleMail(getGoogleClient, services.fetch ?? fetch, services.sleep);
    this.imap = new ImapMail(services.imap ?? ((options) => new ImapFlow(options)));
  }

  verifyImap(credentials: Extract<MailCredentials, { authCode: string }>, signal?: AbortSignal) {
    return this.imap.verify(credentials, signal);
  }
  exchangeGoogle(code: string, verifier: string, signal?: AbortSignal, redirectUri?: string) {
    return this.google.exchange(code, verifier, signal, redirectUri);
  }
  revokeGoogle(refreshToken: string) {
    return this.google.revoke(refreshToken);
  }

  sync(credentials: MailCredentials, cursor: string | null, sinceMs: number, signal?: AbortSignal) {
    return credentials.provider === 'gmail'
      ? this.google.sync(credentials, cursor, sinceMs, signal)
      : this.imap.sync(credentials, cursor, sinceMs, signal);
  }

  readBody(credentials: MailCredentials, externalId: string, signal?: AbortSignal) {
    return credentials.provider === 'gmail'
      ? this.google.readBody(credentials, externalId, signal)
      : this.imap.readBody(credentials, externalId, signal);
  }
}
