/**
 * Connector boundary. Every external source (畅课, 飞书, 微信, Gmail, IMAP, GitHub, Homelab…)
 * is an adapter behind one of these interfaces. Business modules never call a provider SDK
 * directly, so a mock and a real adapter are interchangeable per connection row
 * (`connections.adapter`), and fault injection works identically in tests and demos.
 */

export interface ConnectionHandle {
  id: string;
  ownerId: string;
  provider: string;
  adapter: string;
  externalAccountId: string;
  config: Record<string, unknown>;
  /** Decrypted credentials, only materialised inside adapter calls. */
  credentials: string | null;
}

export interface VerifyResult {
  ok: boolean;
  errorCode?: 'AUTH_EXPIRED' | 'AUTH_REVOKED' | 'UNREACHABLE' | 'UNKNOWN';
  canRead?: boolean;
  canSendAsSelf?: boolean;
}

/** A transient failure that should be retried (network down, 5xx, rate limited). */
export class TransientSourceError extends Error {
  constructor(message: string, readonly code = 'TRANSIENT') {
    super(message);
  }
}

/** Credentials no longer work; the connection must be re-authorised by the owner. */
export class AuthSourceError extends Error {
  constructor(message: string, readonly code: 'AUTH_EXPIRED' | 'AUTH_REVOKED' = 'AUTH_EXPIRED') {
    super(message);
  }
}

// ---------- Learning platform (畅课 / LMS) ----------

export interface LmsCourse {
  externalCourseId: string;
  name: string;
}

export interface LmsAssignment {
  externalId: string;
  externalCourseId: string;
  courseName: string;
  title: string;
  description: string;
  /** epoch ms; null when the platform gives no deadline */
  deadlineAt: number | null;
  deadlinePrecision: 'datetime' | 'date' | 'none';
  platformStatus: 'pending' | 'submitted' | 'unknown';
  attachments: { name: string; size: string }[];
  sourceUrl: string;
}

export interface LmsAdapter {
  kind: 'lms';
  verify(conn: ConnectionHandle): Promise<VerifyResult>;
  listCourses(conn: ConnectionHandle): Promise<LmsCourse[]>;
  /** May throw per course; the sync engine records the failure for that scope only. */
  listAssignments(conn: ConnectionHandle, externalCourseId: string): Promise<LmsAssignment[]>;
}

// ---------- Chat channels (微信 / QQ / 飞书) ----------

export interface ChatSendRequest {
  /** Provider message id to which a user explicitly replies in a thread. */
  threadRootId?: string;
  expectedThreadId?: string;
  externalConversationId: string;
  clientMessageId: string;
  text: string;
}

export type ChatSendResult =
  | { outcome: 'accepted'; externalMessageId: string; acceptedAt: number }
  | { outcome: 'rejected'; code: string; message: string; retryable: boolean };

export type ChatLookupResult =
  | { outcome: 'delivered'; externalMessageId: string; deliveredAt: number }
  | { outcome: 'not_delivered' }
  | { outcome: 'unknown' };

/** Thrown by `send` when the request may or may not have reached the platform. */
export class DeliveryUnknownError extends Error {
  constructor(message = 'delivery outcome unknown') {
    super(message);
  }
}

export interface ChatAdapter {
  kind: 'chat';
  verify(conn: ConnectionHandle): Promise<VerifyResult>;
  send(conn: ConnectionHandle, req: ChatSendRequest): Promise<ChatSendResult>;
  /** Check the original conversation for a message we may have sent. */
  lookupDelivery(conn: ConnectionHandle, req: { externalConversationId: string; clientMessageId: string; text: string; sentAfter: number }): Promise<ChatLookupResult>;
}

// ---------- Code host (GitHub) ----------

export interface CodeProfile {
  login: string;
  name: string | null;
  avatarUrl: string | null;
  bio: string | null;
  htmlUrl: string;
}

export interface CodeRepo {
  externalId: string;
  fullName: string;
  name: string;
  description: string;
  htmlUrl: string;
  language: string | null;
  stars: number;
  pushedAt: number | null;
  isFork: boolean;
  archived: boolean;
}

export interface CodeHostAdapter {
  kind: 'code';
  getProfile(conn: ConnectionHandle): Promise<CodeProfile>;
  /** Public repositories only. A repo missing from the result was removed or made private. */
  listPublicRepos(conn: ConnectionHandle): Promise<CodeRepo[]>;
}

export type Adapter = LmsAdapter | ChatAdapter | CodeHostAdapter;

export class AdapterRegistry {
  private readonly adapters = new Map<string, Adapter>();

  register(name: string, adapter: Adapter): void {
    this.adapters.set(name, adapter);
  }

  lms(name: string): LmsAdapter {
    const a = this.adapters.get(name);
    if (!a || a.kind !== 'lms') throw new Error(`No LMS adapter "${name}"`);
    return a;
  }

  chat(name: string): ChatAdapter {
    const a = this.adapters.get(name);
    if (!a || a.kind !== 'chat') throw new Error(`No chat adapter "${name}"`);
    return a;
  }

  code(name: string): CodeHostAdapter {
    const a = this.adapters.get(name);
    if (!a || a.kind !== 'code') throw new Error(`No code-host adapter "${name}"`);
    return a;
  }

  /** Which adapter new connections of a provider use (mock until the real one is wired in). */
  readonly preferred = new Map<string, string>();

  get(name: string): Adapter | undefined {
    return this.adapters.get(name);
  }
}
