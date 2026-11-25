import { createContext } from 'react';
import type { paths } from '../../../contracts/api-types';
import { actionKey, ApiError, write, type Get } from './api';

export type Thread = Get<'/v1/conversations/{id}'>;
export type Draft = Thread['draft'];
export type Message = Thread['messages'][number];
export type SendRequest = paths['/v1/conversations/{id}/messages']['post']['requestBody']['content']['application/json'];
type SendIdentity = Omit<SendRequest, 'text'>;
export type PendingSend = SendIdentity & { text?: string };
type DraftContent = Pick<Draft, 'text' | 'replyToMessageId'>;
type SaveRequest = DraftContent & { baseVersion: number; key: string };
type Buffer = DraftContent & {
  version: number;
  dirty: boolean;
  saving: SaveRequest | null;
  sends: PendingSend[];
};

export const PrivateDrafts = createContext<Map<string, DraftSession> | null>(null);

function ownerBufferPrefix(owner: string) {
  return `stone-house.messaging.v1.${encodeURIComponent(owner)}.`;
}

export function bufferKey(owner: string, thread: string) {
  return ownerBufferPrefix(owner) + encodeURIComponent(thread);
}

export function loadBuffer(key: string): Buffer | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    if (value && typeof value.text === 'string' && Number.isInteger(value.version) && Array.isArray(value.sends)) return value;
  } catch { /* Storage can be unavailable in private browsing. */ }
  return null;
}

function identityFor(send: PendingSend): SendIdentity {
  return { clientMessageId: send.clientMessageId, draftVersion: send.draftVersion, replyToMessageId: send.replyToMessageId };
}

function removeStoredContent(key: string): SendIdentity[] {
  const raw = sessionStorage.getItem(key);
  if (raw === null) return [];
  let value;
  try { value = JSON.parse(raw); } catch { /* Remove unrecognized values from private draft keys below. */ }
  if (!Array.isArray(value?.sends)) {
    sessionStorage.removeItem(key);
    return [];
  }
  const sends = value.sends.filter((send: PendingSend | null) => (
    send && typeof send.clientMessageId === 'string' && /^[A-Za-z0-9_.:-]{8,128}$/.test(send.clientMessageId) &&
    Number.isInteger(send.draftVersion) && send.draftVersion >= 0 &&
    (send.replyToMessageId === undefined || (typeof send.replyToMessageId === 'string' && /^msg_[A-Za-z0-9_-]{1,96}$/.test(send.replyToMessageId)))
  )).map(identityFor);
  if (sends.length) {
    const sanitized = JSON.stringify({ sends });
    if (sanitized !== raw) sessionStorage.setItem(key, sanitized);
  } else sessionStorage.removeItem(key);
  return sends;
}

export function purgeStoredDraftContent(owner: string) {
  try {
    const prefix = ownerBufferPrefix(owner);
    const keys = Object.keys(sessionStorage).filter(key => key.startsWith(prefix) && !/\.(scroll|reconcile|retry)$/.test(key));
    for (const key of keys) removeStoredContent(key);
  } catch { /* Storage availability does not affect reading server drafts. */ }
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : '请求失败，请再试一次';
}

function sameContent(a: DraftContent, b: DraftContent) {
  return a.text === b.text && (a.replyToMessageId ?? null) === (b.replyToMessageId ?? null);
}

export class DraftSession {
  private buffer: Buffer;
  private listeners = new Set<() => void>();
  private pending: Promise<void> | null = null;
  private published = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private sentVersions = new Set<number>();
  active = false;
  error = '';
  conflict: Draft | null = null;
  storageError = false;

  constructor(private key: string, private path: string, draft: Draft, public readonly privateDraft = false) {
    this.buffer = { text: draft.text, replyToMessageId: draft.replyToMessageId, version: draft.version, dirty: false, saving: null, sends: [] };
    if (privateDraft) {
      try { this.buffer.sends = removeStoredContent(key); } catch { this.storageError = true; }
    } else this.buffer = loadBuffer(key) ?? this.buffer;
    for (const s of this.buffer.sends) this.sentVersions.add(s.draftVersion);
  }

  get state() { return this.buffer; }
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = () => this.published;

  private changed() {
    const buffer = this.buffer;
    try {
      if (this.privateDraft && buffer.sends.length) sessionStorage.setItem(this.key, JSON.stringify({ sends: buffer.sends.map(identityFor) }));
      else if (!this.privateDraft && (buffer.dirty || buffer.sends.length || buffer.saving)) sessionStorage.setItem(this.key, JSON.stringify(buffer));
      else sessionStorage.removeItem(this.key);
      this.storageError = false;
    } catch { this.storageError = true; }
    this.published++;
    this.listeners.forEach(fn => fn());
  }

  stop() {
    this.active = false;
    if (this.timer) clearTimeout(this.timer);
  }

  private schedule() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.flush().catch(() => {}); }, 300);
  }

  edit(text: string) {
    this.changeContent({ text });
  }

  setReplyTarget(replyToMessageId: string | null) {
    if ((this.buffer.replyToMessageId ?? null) !== replyToMessageId) this.changeContent({ replyToMessageId });
  }

  private changeContent(content: Partial<DraftContent>) {
    this.buffer = { ...this.buffer, ...content, dirty: true };
    this.error = '';
    this.changed();
    this.schedule();
  }

  receive(draft: Draft, messages: Message[]) {
    for (const m of messages) {
      if (m.mine && m.draftVersion != null) this.sentVersions.add(m.draftVersion);
    }
    const b = this.buffer;
    const sends = b.sends.filter(s => !messages.some(m => m.clientMessageId === s.clientMessageId));
    let changed = sends.length !== b.sends.length;
    b.sends = sends;
    if (draft.version >= b.version) {
      if (!b.dirty) {
        changed ||= !sameContent(b, draft) || b.version !== draft.version || !!this.conflict;
        b.text = draft.text;
        b.replyToMessageId = draft.replyToMessageId;
        b.version = draft.version;
        this.conflict = null;
      } else if (!this.pending && draft.version > b.version) {
        changed = true;
        const savedOwnChange = b.saving && sameContent(b.saving, draft) && b.saving.baseVersion + 1 === draft.version;
        const clearedByReceipt = !draft.text && !draft.replyToMessageId && draft.version === b.version + 1 && (this.sentVersions.has(b.version) || messages.some(m => m.status === 'sent' && m.draftVersion === b.version));
        if (savedOwnChange || clearedByReceipt || sameContent(b, draft)) {
          b.version = draft.version;
          b.saving = null;
          b.dirty = !sameContent(b, draft);
          this.conflict = null;
          this.error = '';
          if (b.dirty) this.schedule();
        } else this.conflict = draft;
      }
    }
    if (changed) this.changed();
  }

  resolve(useLocal: boolean) {
    if (!this.conflict) return;
    const remote = this.conflict;
    this.buffer.version = remote.version;
    this.buffer.saving = null;
    if (!useLocal) {
      this.buffer.text = remote.text;
      this.buffer.replyToMessageId = remote.replyToMessageId;
    }
    this.buffer.dirty = !sameContent(remote, this.buffer);
    this.conflict = null;
    this.error = '';
    this.changed();
    if (this.buffer.dirty) this.schedule();
  }

  flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    if (this.pending) return this.pending;
    this.pending = this.saveChanges().finally(() => { this.pending = null; });
    return this.pending;
  }

  private async saveChanges() {
    while (this.active && this.buffer.dirty) {
      if (this.conflict) throw new Error('请先选择要保留的草稿');
      const b = this.buffer;
      const save = b.saving ?? { text: b.text, replyToMessageId: b.replyToMessageId, baseVersion: b.version, key: actionKey() };
      b.saving = save;
      this.changed();
      try {
        const { key, ...body } = save;
        const saved = await write<Draft>('PUT', `${this.path}/draft`, body, { key, version: save.baseVersion });
        if (!this.active && !this.privateDraft) return;
        // Editing can continue while the write is in flight.
        const current = this.buffer;
        current.version = saved.version;
        current.saving = null;
        current.dirty = !sameContent(current, saved);
        this.error = '';
      } catch (e) {
        if (!this.active && !this.privateDraft) return;
        const current = e instanceof ApiError && e.status === 412 ? (e.details as { current?: Draft } | undefined)?.current : undefined;
        if (current && !current.text && !current.replyToMessageId && current.version === save.baseVersion + 1 && this.sentVersions.has(save.baseVersion)) {
          this.buffer.version = current.version;
          this.buffer.saving = null;
          this.buffer.dirty = !sameContent(this.buffer, current);
          this.conflict = null;
          this.error = '';
          this.changed();
          continue;
        }
        if (current) {
          this.conflict = current;
          this.buffer.saving = null;
        }
        this.error = errorMessage(e);
        this.changed();
        throw e;
      }
      this.changed();
    }
  }

  rememberSend(text: string, version: number): SendRequest {
    this.sentVersions.add(version);
    const replyToMessageId = this.buffer.replyToMessageId ?? undefined;
    const known = this.buffer.sends.find(s => (this.privateDraft || s.text === text) && s.replyToMessageId === replyToMessageId && s.draftVersion === version);
    if (known) return { ...identityFor(known), text };
    const request = { clientMessageId: actionKey(), text, draftVersion: version, replyToMessageId };
    this.buffer.sends.push(this.privateDraft ? identityFor(request) : request);
    this.changed();
    if (this.storageError) {
      this.forgetSend(request);
      throw new Error('浏览器无法保存发送编号，请恢复本地存储后再发送。草稿仍可编辑。');
    }
    return request;
  }

  recoverRequest(send: PendingSend, serverDraft?: Draft): SendRequest | null {
    if (!this.privateDraft && send.text) return { ...identityFor(send), text: send.text };
    if (serverDraft?.version !== send.draftVersion || (serverDraft.replyToMessageId ?? null) !== (send.replyToMessageId ?? null)) return null;
    const text = serverDraft.text.trim();
    return text ? { ...identityFor(send), text } : null;
  }

  forgetSend(request: SendIdentity) {
    this.buffer.sends = this.buffer.sends.filter(s => s.clientMessageId !== request.clientMessageId);
    this.changed();
  }
}
