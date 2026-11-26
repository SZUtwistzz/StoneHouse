// Stone House 广州节点（edge）· QQ(NapCat, OneBot 11) ⇄ 工作台
//
// 只主动向外连接：本机 NapCat 的 OneBot WebSocket，以及工作台的 HTTPS 接口。
// 不落盘任何聊天内容；日志只记录数量、耗时和错误码，不记录正文、令牌或 QQ 号。
// 运行：Node.js 22+，无第三方依赖。

import { pathToFileURL } from 'node:url';

const VERSION = 'edge-0.2.0';
const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

// ------------------------------------------------------------------ helpers

export function log(level, msg, fields = {}) {
  process.stdout.write(JSON.stringify({ t: new Date().toISOString(), level, msg, ...fields }) + '\n');
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PLACEHOLDER = { face: '[表情]', mface: '[表情]', image: '[图片]', record: '[语音]', video: '[视频]', file: '[文件]', json: '[卡片]', xml: '[卡片]', forward: '[聊天记录]', location: '[位置]', music: '[音乐]', poke: '[戳一戳]', dice: '[骰子]', rps: '[猜拳]', markdown: '[消息]' };

function visitSegments(segments, selfId, visit) {
  if (typeof segments === 'string') {
    // Old OneBot string-mode media can contain signed CDN URLs or local paths.
    visit(segments.replace(/\[CQ:image(?:,[^\]]*)?\]/gi, '[图片]'));
    return false;
  }
  let mentionsMe = false;
  let afterAt = false;
  for (const seg of segments ?? []) {
    const d = seg.data ?? {};
    const wasAt = afterAt;
    afterAt = seg.type === 'at';
    if (seg.type === 'text') visit(wasAt ? (d.text ?? '').replace(/^\s+/, '') : d.text ?? '');
    else if (seg.type === 'at') {
      const me = String(d.qq) === String(selfId) || d.qq === 'all';
      if (me) mentionsMe = true;
      visit(d.qq === 'all' ? '@全体成员 ' : me ? '@我 ' : `@${d.name ?? d.qq} `);
    } else if (seg.type !== 'reply') visit(PLACEHOLDER[seg.type] ?? `[${seg.type}]`, seg);
  }
  return mentionsMe;
}

/** OneBot 11 message segments → the legacy searchable message text. */
export function segmentsToText(segments, selfId) {
  const parts = [];
  const mentionsMe = visitSegments(segments, selfId, text => parts.push(text));
  return { text: parts.join('').trim() || '[消息]', mentionsMe };
}

const QQ_ID = /^[1-9][0-9]{4,11}$/;
function directlyMentions(segments, accountId) {
  if (!QQ_ID.test(accountId) || !Array.isArray(segments)) return false;
  return segments.some(segment => {
    const target = segment?.data?.qq;
    return segment?.type === 'at' && (target === accountId || (Number.isSafeInteger(target) && String(target) === accountId));
  });
}

const MEDIA_BYTES = 8 * 1024 * 1024;
const MEDIA_QUEUE = 64;
const BLOCKED_MEDIA_MIMES = new Set(['text/html', 'text/plain', 'application/json', 'application/xml', 'text/xml', 'image/svg+xml']);
const mediaKey = ref => JSON.stringify([ref.chatType, ref.conversationExternalId, ref.messageExternalId]);
const mediaRef = item => ({ chatType: item.conversation.chatType, conversationExternalId: item.conversation.externalId, messageExternalId: item.externalId });

function allowHost(raw, matcher) {
  if (typeof raw !== 'string' || raw.length > 4096 || !URL.canParse(raw)) return null;
  const u = new URL(raw);
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password) return null;
  const host = u.hostname.toLowerCase();
  return matcher(host) ? u.href : null;
}

function qqImageUrl(raw) {
  return allowHost(raw, host =>
    host === 'multimedia.nt.qq.com.cn' || host.endsWith('.nt.qq.com.cn') || host === 'qpic.cn' || host.endsWith('.qpic.cn'));
}

function qqAvatarUrl(raw) {
  return allowHost(raw, host => host === 'qlogo.cn' || host.endsWith('.qlogo.cn'));
}

function safeImageFileToken(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return null;
  if (/^(?:file|https?|data|base64):/i.test(trimmed) || trimmed.startsWith('/') || trimmed.includes('\\') || trimmed.includes('..')) return null;
  return trimmed;
}

function ephemeralOrRecalled(event) {
  return event.is_recalled || event.recalled || event.is_deleted || event.is_expired || event.sub_type === 'flash'
    || (Array.isArray(event.message) && event.message.some(s => s?.type === 'flash' || (s?.type === 'image' &&
      (s.data?.type === 'flash' || s.data?.is_flash || s.data?.is_expired))));
}

function mediaParts(event, item) {
  if (item.text.length > 8000) return null;
  const parts = [], images = [], imageFiles = [];
  let length = 0;
  visitSegments(event.message, event.self_id, (text, segment) => {
    if (parts.length > 128 || images.length > 32 || length > 8000) return;
    if (segment?.type === 'image') {
      parts.push({ type: 'image', index: images.length });
      const tooLarge = Number(segment.data?.file_size) > MEDIA_BYTES;
      images.push(tooLarge ? null : (qqImageUrl(segment.data?.url) ?? qqImageUrl(segment.data?.file)));
      imageFiles.push(tooLarge ? null : safeImageFileToken(segment.data?.file));
    } else if (text) {
      length += text.length;
      if (parts.at(-1)?.type === 'text') parts.at(-1).text += text;
      else parts.push({ type: 'text', text });
    }
  });
  if (parts.length > 128 || images.length > 32 || length > 8000) return null;
  if (parts[0]?.type === 'text') parts[0].text = parts[0].text.trimStart();
  if (parts.at(-1)?.type === 'text') parts.at(-1).text = parts.at(-1).text.trimEnd();
  const clean = parts.filter(p => p.type === 'image' || p.text);
  return { parts: clean.length ? clean : [{ type: 'text', text: item.text }], images, imageFiles };
}

/** A OneBot message / message_sent event → one Stone House inbound item, or null. */
export function eventToItem(ev, names) {
  if (ev.message_id == null || !Number.isFinite(ev.time) || !Number.isFinite(new Date(ev.time * 1000).getTime())) return null;
  if (ev.post_type !== 'message' && ev.post_type !== 'message_sent') return null;
  const self = String(ev.self_id);
  const mine = ev.post_type === 'message_sent' || String(ev.user_id) === self;
  const { text, mentionsMe } = segmentsToText(ev.message, self);
  const sentAt = new Date((ev.time ?? Date.now() / 1000) * 1000).toISOString();
  if (ev.message_type === 'group') {
    if (ev.group_id == null) return null;
    const gid = String(ev.group_id);
    return {
      channel: 'qq',
      conversation: { externalId: gid, title: names.groups.get(gid) ?? `QQ 群 ${gid}`, chatType: 'group' },
      externalId: String(ev.message_id),
      direction: mine ? 'out' : 'in',
      authorName: mine ? '我' : ev.sender?.card || ev.sender?.nickname || String(ev.user_id),
      text,
      sentAt,
      mentionsMe: !mine && mentionsMe,
      ...(!mine && directlyMentions(ev.message, self) ? { directMention: true } : {}),
    };
  }
  if (ev.message_type === 'private') {
    const peer = String(mine ? (ev.target_id ?? ev.peer_id ?? ev.user_id) : ev.user_id);
    if (peer === self) return null; // 「我的手机」等自聊
    const title = names.friends.get(peer) ?? ev.sender?.remark ?? ev.sender?.nickname ?? peer;
    return {
      channel: 'qq',
      conversation: { externalId: peer, title: mine ? names.friends.get(peer) ?? peer : title, chatType: 'direct' },
      externalId: String(ev.message_id),
      direction: mine ? 'out' : 'in',
      authorName: mine ? '我' : title,
      text,
      sentAt,
      ...(!mine && directlyMentions(ev.message, self) ? { directMention: true } : {}),
    };
  }
  return null;
}

const RISK_WORDS = /风控|冻结|封禁|限制|异常|验证/;
const LOOKUP_COUNT = 50;

/** Parses allowed send scopes ('direct' | 'group'). Defaults to empty (read-only / fail-closed). */
export function parseAllowedSendKinds(raw) {
  const items = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : [];
  const out = new Set();
  for (const item of items) {
    const v = String(item).trim().toLowerCase();
    if (v === 'direct' || v === 'group') out.add(v);
  }
  return out;
}

// ------------------------------------------------------------------ OneBot client

export class OneBot {
  constructor(url, token) {
    this.url = token ? `${url}${url.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(token)}` : url;
    this.pending = new Map();
    this.seq = 0;
    this.ws = null;
    this.onEvent = () => {};
    this.onState = () => {};
  }
  get connected() {
    return this.ws?.readyState === 1;
  }
  async run() {
    let backoff = 1000;
    for (;;) {
      await new Promise((resolve) => {
        const ws = new WebSocket(this.url);
        this.ws = ws;
        ws.onopen = () => {
          backoff = 1000;
          log('info', 'napcat connected');
          this.onState('open');
        };
        ws.onmessage = (m) => {
          let data;
          try {
            data = JSON.parse(typeof m.data === 'string' ? m.data : Buffer.from(m.data).toString());
          } catch {
            return;
          }
          if (data.echo !== undefined && this.pending.has(data.echo)) {
            const { resolve: done } = this.pending.get(data.echo);
            this.pending.delete(data.echo);
            done(data);
          } else if (data.post_type) this.onEvent(data);
        };
        ws.onclose = () => {
          for (const { reject } of this.pending.values()) reject(new Error('napcat disconnected'));
          this.pending.clear();
          this.onState('closed');
          resolve();
        };
        ws.onerror = () => {};
      });
      log('warn', 'napcat disconnected, retrying', { inMs: backoff });
      await sleep(backoff);
      backoff = Math.min(backoff * 2, 30_000);
    }
  }
  /** Resolves with the OneBot response; rejects on timeout or disconnect (outcome unknown). */
  call(action, params = {}, timeoutMs = 10_000) {
    if (!this.connected) return Promise.reject(new Error('napcat not connected'));
    const echo = `sh-${++this.seq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(echo);
        reject(new Error('napcat call timeout'));
      }, timeoutMs);
      this.pending.set(echo, {
        resolve: (v) => (clearTimeout(timer), resolve(v)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      });
      this.ws.send(JSON.stringify({ action, params, echo }));
    });
  }
}

// ------------------------------------------------------------------ agent

export function createAgent({ server, token, onebot, accountId, mainReadOnly = false, fullGroupIds = '', secondaryFullGroupIds, allowedSendKinds = [], fetchImpl = fetch }) {
  const names = { friends: new Map(), groups: new Map() };
  const queue = [];
  const sendScopes = mainReadOnly ? new Set() : parseAllowedSendKinds(allowedSendKinds);
  let selfId = null;
  let lastState = null;
  let gap = 'restart';
  let generation = 0;
  let lostEvents = 0;
  let verifiedLogin = false;
  let mainBindingVerified = false;
  const role = mainReadOnly ? { qqAccountRole: 'main_read_only' } : {};
  const pinned = /^[1-9][0-9]{4,11}$/.test(accountId) ? String(accountId) : null;

  if (mainReadOnly && !pinned) throw Error('Main QQ account binding required');
  const fullGroups = new Set();
  if (mainReadOnly && secondaryFullGroupIds !== undefined || !mainReadOnly && fullGroupIds !== '') {
    throw Error('Keep main and secondary QQ group configurations separate');
  }
  const filterGroups = mainReadOnly || secondaryFullGroupIds !== undefined;
  const groupIds = mainReadOnly ? fullGroupIds : secondaryFullGroupIds;
  if (groupIds) {
    const groups = groupIds.split(',').map(id => id.trim());
    if (groups.some(id => !/^[1-9][0-9]{0,11}$/.test(id))) {
      throw Error(mainReadOnly ? 'Invalid main QQ group configuration' : 'Invalid secondary QQ group configuration');
    }
    for (const id of groups) fullGroups.add(id);
  }

  // Only OneBot's top-level at segment explicitly addressed to this QQ is a direct mention.
  function inReadScope(event) {
    if (!filterGroups || event.message_type === 'private') return true;
    if (event.message_type !== 'group' || event.group_id == null) return false;
    if (fullGroups.has(String(event.group_id))) return true;
    return directlyMentions(event.message, pinned);
  }

  // Signed descriptors are bounded, in-memory sidecars. Neither inbound DTOs nor logs carry them.
  const descriptors = new Map();
  const waitingMedia = [], scheduledMedia = new Map(), activeMedia = new Map();
  const recalls = new Map(), avatarSuccess = new Map(), avatarPending = new Map();
  const groupAvatarSuccess = new Map(), groupAvatarPending = new Map();
  let budgetStart = Date.now(), bytesRead = 0;
  let foregroundTurns = 0, supportsVisibleMedia = false;

  function remember(map, key, value, limit) {
    map.delete(key);
    map.set(key, value);
    if (map.size > limit) map.delete(map.keys().next().value);
  }

  function avatarFresh(sender) {
    const lastUpload = avatarSuccess.get(sender);
    return lastUpload != null && Date.now() - lastUpload < 24 * 60 * 60_000;
  }

  function groupAvatarFresh(groupId) {
    const lastUpload = groupAvatarSuccess.get(groupId);
    return lastUpload != null && Date.now() - lastUpload < 24 * 60 * 60_000;
  }

  function prepareItem(event, historical = false) {
    const item = eventToItem(event, names);
    if (!item || mainReadOnly || String(event.self_id) !== pinned || ephemeralOrRecalled(event) || !inReadScope(event)) return item;
    const sender = String(event.user_id ?? '');
    if (!QQ_ID.test(sender) || (event.sender?.user_id != null && String(event.sender.user_id) !== sender)
      || (item.direction === 'out' && sender !== pinned)) return item;
    if (item.conversation.chatType === 'direct' &&
      ((event.peer_id != null && String(event.peer_id) !== item.conversation.externalId) ||
       (sender !== pinned && event.target_id != null && String(event.target_id) !== pinned))) return item;
    item.senderId = sender;
    const layout = mediaParts(event, item);
    // Old plain text containing a literal [图片] needs an explicit text part to resolve a historical job.
    if (layout && (historical || layout.images.length)) item.parts = layout.parts;
    // Recheck the same exact mention/group rule at transfer time without retaining the original event.
    const mention = event.message_type === 'group' && directlyMentions(event.message, pinned);
    const scope = { message_type: event.message_type, group_id: event.group_id,
      message: mention ? [{ type: 'at', data: { qq: pinned } }] : [] };
    remember(descriptors, item, { images: layout?.images ?? [], imageFiles: layout?.imageFiles ?? [], sender, scope }, MEDIA_QUEUE);
    return item;
  }

  function interrupted(reason = 'restart') {
    generation++;
    for (const ctl of activeMedia.values()) ctl.abort();
    if (reason !== 'restart' || !gap) gap = reason;
  }


  async function api(method, path, body, timeoutMs = 35_000, signal) {
    const res = await fetchImpl(server + path, {
      method,
      redirect: 'error',
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {}
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status} ${json?.error?.code ?? ''}`.trim());
      err.status = res.status;
      err.code = json?.error?.code;
      throw err;
    }
    return json;
  }

  async function reportState(state, extra = {}) {
    if (mainReadOnly && !mainBindingVerified) return;
    const key = JSON.stringify([state, extra.accountLabel ?? null, extra.detail ?? null]);
    if (key === lastState) return;
    try {
      await api('POST', '/v1/bridge/status', { channels: [{ channel: 'qq', state, ...extra }] });
      lastState = key;
      log('info', 'state reported', { state });
    } catch (e) {
      log('warn', 'state report failed', { error: e.message });
    }
  }

  async function enrichGroupNames(items) {
    // Only resolve groups observed in this authorized stream. Private messages carry their sender.
    const seen = new Set();
    for (const item of items) {
      const ref = item.conversation;
      if (ref.chatType !== 'group') continue;
      if (!names.groups.has(ref.externalId) && !seen.has(ref.externalId)) {
        seen.add(ref.externalId);
        try {
          const r = await onebot.call('get_group_info', { group_id: Number(ref.externalId) }, 2000);
          if (r.status === 'ok' && String(r.data?.group_id) === ref.externalId && r.data.group_name) {
            if (names.groups.size >= 500) names.groups.delete(names.groups.keys().next().value);
            names.groups.set(ref.externalId, r.data.group_name);
          }
        } catch { /* Existing conversation title or the QQ group number is still readable. */ }
      }
      ref.title = names.groups.get(ref.externalId) ?? ref.title;
    }
  }

  async function checkLogin() {
    if (!onebot.connected) {
      if (verifiedLogin) interrupted();
      verifiedLogin = false;
      return reportState('connecting', { detail: 'NapCat 未连接' });
    }
    try {
      const status = await onebot.call('get_status');
      const info = await onebot.call('get_login_info');
      selfId = String(info.data?.user_id ?? '');
      if (status.status !== 'ok' || status.data?.online !== true || info.status !== 'ok') {
        interrupted();
        verifiedLogin = false;
        return reportState('logged_out', { detail: 'QQ 未登录，请在 NapCat 页面扫码' });
      }
      if (!pinned || selfId !== pinned) {
        interrupted();
        verifiedLogin = false;
        return reportState('connecting', { detail: '请核对已授权的 QQ 账号绑定' });
      }
      verifiedLogin = true;
      await reportState('online', { accountLabel: info.data?.nickname ? `${info.data.nickname} 的 QQ` : undefined });
    } catch {
      interrupted();
      verifiedLogin = false;
      await reportState('connecting', { detail: 'NapCat 无响应' });
    }
  }

  function onEvent(ev) {
    if (!mainReadOnly && ev.post_type === 'notice' && String(ev.self_id) === pinned &&
        ['group_recall','friend_recall'].includes(ev.notice_type) && ev.message_id != null) {
      const group = ev.notice_type === 'group_recall';
      const id = group ? ev.group_id : (String(ev.user_id) === pinned ? ev.target_id : ev.user_id);
      const ref = { chatType: group ? 'group' : 'direct', conversationExternalId: String(id), messageExternalId: String(ev.message_id) };
      // A self recall without a peer identifies only the private message ID.
      const key = !group && id == null ? JSON.stringify(['direct', ref.messageExternalId]) : mediaKey(ref);
      remember(recalls, key, true, 4096);
      if (!group && id == null) {
        for (const [k, ctl] of activeMedia) {
          const [type,, msg] = JSON.parse(k);
          if (type === 'direct' && msg === ref.messageExternalId) ctl.abort();
        }
      } else activeMedia.get(key)?.abort();
      return;
    }
    if (ev.post_type === 'notice' && (ev.notice_type === 'bot_offline' || ev.sub_type === 'kick_me')) {
      interrupted();
      verifiedLogin = false;
      log('warn', 'qq offline notice', { notice: ev.notice_type });
      void reportState('risk', { detail: 'QQ 被踢下线或要求验证，请在手机上确认账号状态' });
      return;
    }
    if (ev.post_type !== 'message' && ev.post_type !== 'message_sent') return;
    if (!pinned || String(ev.self_id) !== pinned) {
      interrupted();
      verifiedLogin = false;
      void reportState('connecting', { detail: '请核对已授权的 QQ 账号绑定' });
      return;
    }
    if (!inReadScope(ev)) return;
    let item;
    try { item = prepareItem(ev); } catch { /* malformed OneBot payload */ }
    if (!item) {
      if (ev.message_type === 'private' && String(ev.target_id) === pinned && String(ev.user_id) === pinned) return;
      gap = 'rejected';
      lostEvents++;
      return;
    }
    if (item.text.length > 8000) {
      // Match the workbench limit, retain the readable prefix and explicitly flag the loss.
      item.text = item.text.slice(0, 8000);
      gap = 'rejected';
      lostEvents++;
    }
    // Never shift an in-flight batch. Lose the newest item with an explicit durable warning.
    if (queue.length >= 5000) { gap = 'overflow'; lostEvents++; }
    else queue.push(item);
  }

  async function reportGap(reason) {
    const result = await api('POST', '/v1/bridge/qq/recovery', { accountId: pinned, gap: reason, ...role });
    if (mainReadOnly && result?.qqAccountRole !== role.qqAccountRole) {
      mainBindingVerified = false;
      throw Error('Main QQ connection role unverified');
    }
    return result;
  }

  function senderMatchesHistoryPeer(message, user, peer) {
    if (String(user) === pinned) return String(message.target_id ?? message.peer_id) === peer;
    return String(user) === peer && (message.target_id == null || String(message.target_id) === pinned);
  }

  async function recentHistory(scopes, epoch) {
    const recovered = [];
    let partial = false;
    for (const scope of scopes) {
      if (generation !== epoch || !verifiedLogin) throw Error('QQ connection changed');
      const group = scope.chatType === 'group';
      try {
        const params = group ? { group_id: Number(scope.externalId) } : { user_id: Number(scope.externalId) };
        const result = await onebot.call(group ? 'get_group_msg_history' : 'get_friend_msg_history', { ...params, count: LOOKUP_COUNT });
        if (result.status !== 'ok' || !Array.isArray(result.data?.messages)) throw Error('history unavailable');
        const messages = result.data.messages.length > LOOKUP_COUNT
          ? [...result.data.messages].sort((a,b) => b.time - a.time).slice(0, LOOKUP_COUNT) : result.data.messages;
        const anchor = messages.find(m => String(m.message_id) === scope.messageId && m.time * 1000 === scope.sentAt);
        if (!anchor || result.data.messages.length > LOOKUP_COUNT) partial = true;
        for (const m of messages) {
          if (m.self_id != null && String(m.self_id) !== pinned) { partial = true; continue; }
          if (m.message_type && m.message_type !== (group ? 'group' : 'private')) { partial = true; continue; }
          if (group && m.group_id != null && String(m.group_id) !== scope.externalId) { partial = true; continue; }
          const user = m.user_id ?? m.sender?.user_id;
          if (user == null || (!group && String(user) !== pinned && String(user) !== scope.externalId)) { partial = true; continue; }
          if (!group && m.peer_id != null && String(m.peer_id) !== scope.externalId) { partial = true; continue; }
          if (!group && String(user) === pinned && m.target_id != null && String(m.target_id) !== scope.externalId) { partial = true; continue; }
          if (!Number.isFinite(m.time) || m.message_id == null || (!Array.isArray(m.message) && typeof m.message !== 'string')) { partial = true; continue; }
          if (m.time * 1000 < scope.sentAt || String(m.message_id) === scope.messageId) continue;
          const event = { ...m, post_type: 'message', self_id: pinned, user_id: user,
            message_type: group ? 'group' : 'private', group_id: scope.externalId,
            target_id: String(user) === pinned ? scope.externalId : pinned };
          if (!inReadScope(event)) continue;
          if (m.time * 1000 === scope.sentAt) {
            if (!anchor || !Number.isSafeInteger(m.message_seq) || !Number.isSafeInteger(anchor.message_seq)) { partial = true; continue; }
            if (m.message_seq <= anchor.message_seq) continue;
          }
          const item = m.self_id != null && m.message_type === (group ? 'group' : 'private')
            && (group ? m.group_id != null : senderMatchesHistoryPeer(m, user, scope.externalId))
            ? prepareItem(event) : eventToItem(event, names);
          if (item) {
            item.historyBackfill = true;
            recovered.push({item, seq: Number(m.message_seq) || 0});
          }
          else partial = true;
        }
      } catch {
        partial = true;
      }
    }
    if (scopes.length) {
      const login = await onebot.call('get_login_info');
      if (login.status !== 'ok' || String(login.data?.user_id) !== pinned) {
        verifiedLogin = false;
        interrupted();
        await reportState('connecting', { detail: '请核对已授权的 QQ 账号绑定' });
        throw Error('QQ account changed');
      }
    }
    if (generation !== epoch || !verifiedLogin) throw Error('QQ connection changed');
    if (partial) await reportGap('window');
    return recovered.sort((a,b) => Date.parse(a.item.sentAt) - Date.parse(b.item.sentAt) || a.seq - b.seq).map(e => e.item);
  }

  async function pushItems(items, epoch) {
    if (epoch !== generation || !verifiedLogin) throw Error('QQ connection changed');
    try {
      return await api('POST', '/v1/bridge/inbound', { items, qqAccountId: pinned, ...role });
    } catch (error) {
      // A single oversized/invalid event must not permanently block legal siblings in the batch.
      if (error.status !== 400 && error.status !== 413 && error.status !== 422) throw error;
      if (items.length === 1) {
        await reportGap('rejected');
        return { accepted: 0, duplicates: 0, matchedSends: 0, rejected: [{ index: 0, code: 'INVALID_EVENT' }] };
      }
      const mid = Math.ceil(items.length / 2);
      const left = await pushItems(items.slice(0, mid), epoch);
      const right = await pushItems(items.slice(mid), epoch);
      return { accepted: left.accepted + right.accepted, duplicates: left.duplicates + right.duplicates,
        matchedSends: left.matchedSends + right.matchedSends,
        rejected: [...left.rejected, ...right.rejected.map(r => ({ ...r, index: mid + r.index }))] };
    }
  }

  async function flushOnce() {
    if (!verifiedLogin || !onebot.connected || (!queue.length && !gap)) return;
    const epoch = generation;
    const beforeLoss = lostEvents;
    try {
      let recovered = [];
      if (gap) {
        const state = await reportGap(gap);
        if (epoch !== generation || !verifiedLogin) throw Error('QQ connection changed');
        if (!Array.isArray(state?.scopes) || typeof state.truncated !== 'boolean') throw Error('invalid recovery receipt');
        if (mainReadOnly && !mainBindingVerified) {
          mainBindingVerified = true;
          await reportState('online');
        }
        log('info', 'qq recovery verified');
        recovered = await recentHistory(state.scopes, epoch);
      }
      const keyOf = item => JSON.stringify([item.conversation.chatType, item.conversation.externalId, item.externalId]);
      const unique = new Map();
      for (const item of [...recovered, ...queue]) unique.set(keyOf(item), item);
      const pending = [...unique.values()].sort((a,b) => Date.parse(a.sentAt) - Date.parse(b.sentAt));
      for (let i = 0; i < pending.length; i += 200) {
        if (epoch !== generation || !verifiedLogin) throw Error('QQ connection changed');
        const items = pending.slice(i, i + 200);
        await enrichGroupNames(items);
        if (epoch !== generation || !verifiedLogin) throw Error('QQ connection changed');
        const r = await pushItems(items, epoch);
        if (!Array.isArray(r.rejected) || r.accepted + r.duplicates + r.matchedSends + r.rejected.length !== items.length
          || r.rejected.some(entry => !Number.isInteger(entry.index) || entry.index < 0 || entry.index >= items.length)
          || new Set(r.rejected.map(entry => entry.index)).size !== r.rejected.length) {
          throw Error('invalid inbound receipt');
        }
        const finalCodes = ['INVALID_EVENT', 'BEFORE_CONNECTION', 'AMBIGUOUS_CHAT_ID', 'CHANNEL_NOT_CONFIGURED', 'CHANNEL_DISABLED'];
        const retry = r.rejected.filter(entry => !finalCodes.includes(entry.code)).map(entry => items[entry.index]);
        if (r.rejected.length) await reportGap('rejected');
        const declined = new Set(r.rejected.map(entry => entry.index));
        items.forEach((item, index) => {
          const descriptor = descriptors.get(item);
          if (!descriptor || declined.has(index)) return;
          descriptors.delete(item);
          if (!descriptor.images.length && avatarFresh(descriptor.sender)) return;
          const ref = mediaRef(item);
          const foreground = !item.historyBackfill && descriptor.images.length > 0;
          void scheduleMedia(ref, foreground, (epoch, signal) => transferMedia(ref, descriptor, epoch, signal));
        });
        const completed = new Set(items.filter(item => !retry.includes(item)).map(keyOf));
        for (let j = queue.length - 1; j >= 0; j--) if (completed.has(keyOf(queue[j]))) queue.splice(j, 1);
        for (const item of retry) {
          if (!queue.includes(item) && queue.length < 5000) queue.push(item);
        }
        if (retry.length) throw Error('partial inbound receipt');
        log('info', 'inbound pushed', { items: items.length, accepted: r.accepted, duplicates: r.duplicates, rejected: r.rejected.length });
      }
      if (epoch === generation && beforeLoss === lostEvents) gap = null;
    } catch (error) {
      interrupted();
      if (error.code === 'QQ_ACCOUNT_MISMATCH') {
        verifiedLogin = false;
        await reportState('connecting', { detail: '请核对已授权的 QQ 账号绑定' });
      }
      throw error;
    }
  }

  function assertMediaAccount(epoch, signal) {
    if (mainReadOnly || !pinned || generation !== epoch || !verifiedLogin || !onebot.connected || signal.aborted)
      throw Error('QQ media session changed');
  }

  async function verifyMediaAccount(epoch, signal) {
    assertMediaAccount(epoch, signal);
    const login = await onebot.call('get_login_info', {}, 5000);
    assertMediaAccount(epoch, signal);
    if (login.status !== 'ok' || String(login.data?.user_id) !== pinned) {
      verifiedLogin = false;
      interrupted();
      throw Error('QQ media account unverified');
    }
  }

  function recalled(ref) {
    return recalls.has(mediaKey(ref)) || (ref.chatType === 'direct' && recalls.has(JSON.stringify(['direct', ref.messageExternalId])));
  }

  function scheduleMedia(ref, foreground, work) {
    const key = mediaKey(ref);
    const prior = scheduledMedia.get(key);
    if (prior) {
      if (foreground && !prior.avatarOnly) prior.foreground = true;
      return prior.completed;
    }
    // Reserve places for both classes even during a continuous burst of arrivals.
    if (scheduledMedia.size >= MEDIA_QUEUE || mainReadOnly || !verifiedLogin || !onebot.connected) return;
    if (scheduledMedia.size >= MEDIA_QUEUE - 8 &&
        [...scheduledMedia.values()].filter(t => t.foreground === foreground).length >= MEDIA_QUEUE - 8) return;
    const epoch = generation;
    const ctl = new AbortController();
    let finish;
    const completed = new Promise(resolve => { finish = resolve; });
    const task = { key, epoch, ctl, foreground, completed, finish, iterator: work(epoch, ctl.signal), avatarOnly: false };
    scheduledMedia.set(key, task);
    waitingMedia.push(task);
    startMediaWorkers();
    return completed;
  }

  async function advanceMedia(task) {
    activeMedia.set(task.key, task.ctl);
    let finished = true;
    try {
      assertMediaAccount(task.epoch, task.ctl.signal);
      const result = await task.iterator.next();
      finished = result.done;
      if (!finished) {
        if (result.value === 'avatar') {
          task.foreground = false;
          task.avatarOnly = true;
        }
        waitingMedia.push(task);
      }
    } catch { /* The durable workbench job retries. SDK errors can contain signed URLs. */ }
    finally {
      activeMedia.delete(task.key);
      if (finished) {
        scheduledMedia.delete(task.key);
        task.finish();
      }
      startMediaWorkers();
    }
  }

  function startMediaWorkers() {
    while (waitingMedia.length && activeMedia.size < 2) {
      let next = waitingMedia.findIndex(task => task.foreground);
      const background = waitingMedia.findIndex(task => !task.foreground);
      // Count individual image slots, including those from a single multi-image message.
      if (next < 0 || (foregroundTurns >= 4 && background >= 0)) next = background;
      const [task] = waitingMedia.splice(next, 1);
      foregroundTurns = task.foreground && background >= 0 ? foregroundTurns + 1 : 0;
      void advanceMedia(task);
    }
  }

  // A null result is permanently unusable for this source. Exceptions leave the durable job retryable.
  async function downloadRaster(url, signal, allowUrl = qqImageUrl) {
    let current = allowUrl(url);
    if (!current) return null;
    if (Date.now() - budgetStart >= 60_000) { budgetStart = Date.now(); bytesRead = 0; }
    if (bytesRead >= 64 * 1024 * 1024) throw Error('QQ media budget exhausted');
    for (let hops = 0; hops < 3; hops++) {
      const timeout = AbortSignal.timeout(12_000);
      const response = await fetchImpl(current, { redirect: 'manual', credentials: 'omit', referrerPolicy: 'no-referrer',
        signal: AbortSignal.any([signal, timeout]) });
      try {
        if ([301, 302, 303, 307, 308].includes(response.status)) {
          const loc = response.headers.get('location');
          if (!loc || !URL.canParse(loc, current)) return null;
          const next = allowUrl(new URL(loc, current).href);
          if (!next) return null;
          current = next;
          continue;
        }
        if ([403, 404, 410].includes(response.status)) return null;
        if (!response.ok) throw Error('QQ media fetch failed');
        const mime = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? '';
        if (BLOCKED_MEDIA_MIMES.has(mime) || Number(response.headers.get('content-length')) > MEDIA_BYTES || !response.body) return null;
        const chunks = [];
        let size = 0;
        for await (const chunk of response.body) {
          size += chunk.length;
          bytesRead += chunk.length;
          if (size > MEDIA_BYTES) return null;
          if (bytesRead > 64 * 1024 * 1024) throw Error('QQ media budget exhausted');
          chunks.push(chunk);
        }
        if (!size) return null;
        const bytes = Buffer.concat(chunks, size);
        // Trust raster magic bytes over QQ CDN content-type headers (which frequently send application/octet-stream or mismatched image/*).
        const actual = bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ? 'image/png'
          : bytes.subarray(0, 3).equals(Buffer.from([255,216,255])) ? 'image/jpeg'
          : ['GIF87a','GIF89a'].includes(bytes.toString('ascii', 0, 6)) ? 'image/gif'
          : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP' ? 'image/webp' : null;
        return actual ? bytes.toString('base64') : null;
      } finally {
        if (response.body && !response.bodyUsed) await response.body.cancel();
      }
    }
    return null;
  }

  async function resolveFreshImageUrl(fileToken, signal) {
    if (!fileToken || signal.aborted) return null;
    try {
      const res = await onebot.call('get_image', { file: fileToken }, 5000);
      if (res?.status !== 'ok') return null;
      return qqImageUrl(res.data?.url) ?? qqImageUrl(res.data?.file);
    } catch {
      return null;
    }
  }

  async function downloadAvatarCandidates(urls, signal) {
    for (const candidate of urls) {
      const data = await downloadRaster(candidate, signal, qqAvatarUrl);
      if (data) return data;
    }
    return null;
  }

  async function* transferMedia(ref, descriptor, epoch, signal, imageIndexes) {
    const body = { accountId: pinned, ...ref };
    function guard() {
      assertMediaAccount(epoch, signal);
      if (recalled(ref) || !inReadScope(descriptor.scope)) throw Error('QQ media scope unavailable');
    }
    async function uploadImage(url, fileToken, index) {
      guard();
      await verifyMediaAccount(epoch, signal);
      guard();
      let data = url ? await downloadRaster(url, signal, qqImageUrl) : null;
      if (!data && fileToken) {
        const refreshed = await resolveFreshImageUrl(fileToken, signal);
        if (refreshed && refreshed !== url) data = await downloadRaster(refreshed, signal, qqImageUrl);
      }
      if (!data) return false;
      await verifyMediaAccount(epoch, signal);
      guard();
      await api('POST', '/v1/bridge/qq/media', { ...body, kind: 'image', index, data }, 20_000, signal);
      return true;
    }
    async function uploadSenderAvatar(sender) {
      guard();
      await verifyMediaAccount(epoch, signal);
      guard();
      const data = await downloadAvatarCandidates([
        `https://q1.qlogo.cn/g?b=qq&nk=${sender}&s=100`,
        `https://q.qlogo.cn/headimg_dl?dst_uin=${sender}&spec=100`,
      ], signal);
      if (!data) return false;
      await verifyMediaAccount(epoch, signal);
      guard();
      await api('POST', '/v1/bridge/qq/media', { ...body, kind: 'avatar', index: 0, data }, 20_000, signal);
      return true;
    }
    let missing = false, transient = false;
    let firstImage = true;
    for (const [index, url] of descriptor.images.entries()) {
      if (imageIndexes && !imageIndexes.has(index)) continue;
      if (!firstImage) yield 'image';
      firstImage = false;
      try { if (!await uploadImage(url, descriptor.imageFiles?.[index] ?? null, index)) missing = true; }
      catch (error) {
        guard();
        log('warn', 'qq media upload failed', { kind: 'image', status: error.status ?? 0 });
        if (error.status === 413 || error.status === 415 || error.status === 422) missing = true;
        else transient = true;
      }
    }
    const sender = descriptor.sender;
    if (!avatarFresh(sender)) yield 'avatar';
    if (!avatarFresh(sender)) {
      let pending = avatarPending.get(sender);
      if (!pending) {
        pending = uploadSenderAvatar(sender)
          .then(stored => {
            if (stored) remember(avatarSuccess, sender, Date.now(), 2048);
            return stored;
          }).finally(() => avatarPending.delete(sender));
        avatarPending.set(sender, pending);
      }
      try { if (!await pending) missing = true; }
      catch (error) {
        log('warn', 'qq media upload failed', { kind: 'avatar', status: error.status ?? 0 });
        if (error.status === 413 || error.status === 415 || error.status === 422) missing = true;
        else transient = true;
      }
    }
    guard();
    return missing && !transient;
  }

  async function* directAvatarTask(target, epoch, signal) {
    const isGroup = target.kind === 'group';
    const freshMap = isGroup ? groupAvatarSuccess : avatarSuccess;
    const pendingMap = isGroup ? groupAvatarPending : avatarPending;
    const isFresh = isGroup ? groupAvatarFresh(target.targetId) : avatarFresh(target.targetId);
    if (isFresh) return;
    let pending = pendingMap.get(target.targetId);
    if (!pending) {
      pending = (async () => {
        await verifyMediaAccount(epoch, signal);
        const urls = isGroup
          ? [`https://p.qlogo.cn/gh/${target.targetId}/${target.targetId}/100`]
          : [
              `https://q1.qlogo.cn/g?b=qq&nk=${target.targetId}&s=100`,
              `https://q.qlogo.cn/headimg_dl?dst_uin=${target.targetId}&spec=100`,
            ];
        const data = await downloadAvatarCandidates(urls, signal);
        if (!data) return false;
        await verifyMediaAccount(epoch, signal);
        await api('POST', '/v1/bridge/qq/avatars', {
          accountId: pinned,
          kind: target.kind,
          targetId: target.targetId,
          data,
        }, 20_000, signal);
        remember(freshMap, target.targetId, Date.now(), 2048);
        return true;
      })().finally(() => pendingMap.delete(target.targetId));
      pendingMap.set(target.targetId, pending);
    }
    try { await pending; }
    catch (error) {
      log('warn', 'qq direct avatar failed', { kind: target.kind, status: error.status ?? 0 });
    }
  }

  async function* historicalMedia(ref, epoch, signal, imageIndexes) {
    const group = ref.chatType === 'group';
    const id = ref.messageExternalId;
    const cid = ref.conversationExternalId;
    const unavailable = async () => {
      await verifyMediaAccount(epoch, signal);
      await api('POST', '/v1/bridge/qq/media/unavailable', { accountId: pinned, ...ref }, 10_000, signal);
    };
    await verifyMediaAccount(epoch, signal);
    if (recalled(ref)) return unavailable();
    let m;
    let definitiveMiss = !/^-?\d+$/.test(id) || !Number.isSafeInteger(Number(id));
    if (!definitiveMiss) {
      const found = await onebot.call('get_msg', { message_id: Number(id) }, 5000);
      if (found.status === 'ok') m = found.data;
      else definitiveMiss = found.retcode === 1404;
    }
    if (!m) {
      let cursorSeq;
      let exhausted = false;
      for (let page = 0; page < 3 && !m; page++) {
        assertMediaAccount(epoch, signal);
        const params = { [group ? 'group_id' : 'user_id']: Number(cid), count: LOOKUP_COUNT, ...(cursorSeq != null ? { message_seq: cursorSeq } : {}) };
        const history = await onebot.call(group ? 'get_group_msg_history' : 'get_friend_msg_history', params, 7000);
        if (history.status !== 'ok' || !Array.isArray(history.data?.messages)) return;
        const rows = history.data.messages.slice(0, LOOKUP_COUNT);
        m = rows.find(row => String(row.message_id) === id);
        if (m) break;
        if (rows.length < LOOKUP_COUNT) { exhausted = true; break; }
        const seqs = rows.map(row => Number(row.message_seq)).filter(Number.isSafeInteger);
        const oldest = seqs.length ? Math.min(...seqs) : null;
        if (!group || oldest == null || (cursorSeq != null && oldest >= cursorSeq)) break;
        cursorSeq = oldest;
      }
      if (!m) {
        if (definitiveMiss && exhausted) await unavailable();
        return;
      }
    }
    if (String(m.self_id) !== pinned || String(m.message_id) !== id || m.message_type !== (group ? 'group' : 'private')) return;
    const sender = String(m.user_id ?? '');
    if (!QQ_ID.test(sender) || (m.sender?.user_id != null && String(m.sender.user_id) !== sender)) return;
    if (group && String(m.group_id) !== cid) return;
    if (!group) {
      if (m.peer_id != null && String(m.peer_id) !== cid) return;
      if (sender === pinned) {
        if (String(m.target_id ?? m.peer_id) !== cid) return;
      } else if (sender !== cid || (m.target_id != null && String(m.target_id) !== pinned)) return;
    }
    const ev = { ...m, post_type: sender === pinned ? 'message_sent' : 'message' };
    if (!inReadScope(ev) || ephemeralOrRecalled(ev) || recalled(ref)) return unavailable();
    await verifyMediaAccount(epoch, signal);
    if (recalled(ref)) return unavailable();
    const item = prepareItem(ev, true), descriptor = descriptors.get(item);
    if (!descriptor || item.externalId !== id || item.conversation.externalId !== cid) return;
    descriptors.delete(item);
    // Historical jobs always refer to an existing row. Only an acknowledged duplicate permits attachment.
    const r = await api('POST', '/v1/bridge/inbound', { items: [item], qqAccountId: pinned, mediaReplayOnly: true }, 10_000, signal);
    if (r?.duplicates !== 1 || r.accepted !== 0 || r.matchedSends !== 0 || r.rejected?.length !== 0) return;
    if (yield* transferMedia(ref, descriptor, epoch, signal, imageIndexes)) await unavailable();
  }

  async function pollMediaOnce(visibleOnly = false, waitForCompletion = true, waitMs = 0) {
    if (mainReadOnly || !pinned || !verifiedLogin || !onebot.connected || (!visibleOnly && scheduledMedia.size > MEDIA_QUEUE - 8) || scheduledMedia.size >= MEDIA_QUEUE) return;
    const epoch = generation;
    const path = '/v1/bridge/qq/media/jobs' + (visibleOnly ? '?visibleOnly=1' + (waitMs ? '&waitMs=' + waitMs : '') : '');
    const result = await api('POST', path, { accountId: pinned }, 10_000 + waitMs);
    if (epoch !== generation || !Array.isArray(result?.jobs)) return;
    if (!visibleOnly) supportsVisibleMedia = Array.isArray(result.visible);
    const visible = new Set((Array.isArray(result.visible) ? result.visible : []).slice(0, 120).map(mediaKey));
    for (const key of visible) {
      const task = scheduledMedia.get(key);
      if (task && !task.avatarOnly) task.foreground = true;
    }
    const jobs = [];
    for (const job of result.jobs.slice(0, 8)) {
      if (!['direct','group'].includes(job?.chatType) || !QQ_ID.test(job.conversationExternalId)
        || typeof job.messageExternalId !== 'string' || !job.messageExternalId.length || job.messageExternalId.length > 200) continue;
      const ref = { chatType: job.chatType, conversationExternalId: String(job.conversationExternalId), messageExternalId: job.messageExternalId };
      if (job.imageIndexes !== undefined && (!Array.isArray(job.imageIndexes) || job.imageIndexes.length > 32
        || job.imageIndexes.some(i => !Number.isInteger(i) || i < 0 || i >= 32))) continue;
      const imageIndexes = job.imageIndexes === undefined ? undefined : new Set(job.imageIndexes);
      jobs.push(scheduleMedia(ref, visible.has(mediaKey(ref)), (e, signal) => historicalMedia(ref, e, signal, imageIndexes)));
    }
    if (!visibleOnly && Array.isArray(result.avatars)) {
      for (const target of result.avatars.slice(0, 16)) {
        if (!['group', 'user', 'self'].includes(target?.kind) || !QQ_ID.test(String(target.targetId ?? ''))) continue;
        const avatarRef = { chatType: target.kind === 'group' ? 'group' : 'direct', conversationExternalId: String(target.targetId), messageExternalId: `avatar:${target.kind}:${target.targetId}` };
        jobs.push(scheduleMedia(avatarRef, false, (e, signal) => directAvatarTask({ kind: target.kind, targetId: String(target.targetId) }, e, signal)));
      }
    }
    if (waitForCompletion) await Promise.all(jobs);
  }

  async function mediaLoop(visibleOnly) {
    for (;;) {
      try {
        if (visibleOnly) {
          if (supportsVisibleMedia) await pollMediaOnce(true, false, 25_000);
        } else if (waitingMedia.filter(t => !t.foreground).length < 8) {
          await pollMediaOnce(false, false);
        }
      } catch { /* Preserve text delivery during media disk, tunnel or account outages. */ }
      await sleep(visibleOnly ? 1000 : 15_000);
    }
  }

  async function flushLoop() {
    let backoff = 500;
    for (;;) {
      try {
        await flushOnce();
        backoff = 500;
        await sleep(200);
      } catch (error) {
        log('warn', 'inbound push failed', { error: error.message, queued: queue.length, inMs: backoff });
        await sleep(backoff);
        backoff = Math.min(backoff * 2, 30_000);
      }
    }
  }

  function target(payload) {
    const id = Number(payload.conversationExternalId);
    return payload.chatType === 'group' ? ['send_group_msg', { group_id: id }] : ['send_private_msg', { user_id: id }];
  }

  async function execute(cmd) {
    if (cmd.channel !== 'qq') {
      return cmd.kind === 'send'
        ? { outcome: 'rejected', code: 'CHANNEL_NOT_ON_EDGE', message: '这个渠道尚未在广州节点接入', retryable: false }
        : { outcome: 'unknown' };
    }
    if (!verifiedLogin || !onebot.connected) return cmd.kind === 'send'
      ? { outcome: 'rejected', code: 'QQ_ACCOUNT_UNVERIFIED', message: '请核对已授权的 QQ 账号绑定', retryable: false }
      : { outcome: 'unknown' };
    const p = cmd.payload;
    if (cmd.kind === 'send') {
      if (!sendScopes.has(p?.chatType)) {
        const kindLabel = p?.chatType === 'group' ? '群聊' : p?.chatType === 'direct' ? '私聊' : '该会话类型';
        log('warn', 'send blocked by edge scope', { command: cmd.id, chatType: p?.chatType ?? 'unknown' });
        return {
          outcome: 'rejected',
          code: 'SEND_SCOPE_NOT_ALLOWED',
          message: sendScopes.size === 0 ? '广州节点当前为只读模式，已拒绝本人发送' : `广州节点当前未获准在${kindLabel}发送`,
          retryable: false,
        };
      }
      const [action, params] = target(p);
      let res;
      try {
        res = await onebot.call(action, { ...params, message: [{ type: 'text', data: { text: p.text } }] }, 15_000);
      } catch (e) {
        if (e.message === 'napcat not connected') return { outcome: 'rejected', code: 'NAPCAT_OFFLINE', message: 'NapCat 未连接，消息未发出', retryable: true };
        log('warn', 'send outcome unknown', { command: cmd.id, error: e.message });
        return null; // 不回报：工作台会转入「待确认」并发起核对
      }
      if (res.status === 'ok' && res.data?.message_id !== undefined) {
        return { outcome: 'accepted', externalMessageId: String(res.data.message_id), at: new Date().toISOString() };
      }
      const wording = String(res.wording ?? res.message ?? '平台拒绝了这条消息').slice(0, 180);
      const risk = RISK_WORDS.test(wording);
      return { outcome: 'rejected', code: `NAPCAT_${res.retcode ?? 'ERR'}`, message: wording, retryable: !risk, riskSignal: risk };
    }
    // The main account has no outgoing commands to reconcile. Avoid fetching out-of-scope history.
    if (mainReadOnly) return { outcome: 'unknown' };
    // lookup: was a message with this text sent by me after sentAfter?
    const after = Date.parse(p.sentAfter) / 1000;
    try {
      const res =
        p.chatType === 'group'
          ? await onebot.call('get_group_msg_history', { group_id: Number(p.conversationExternalId), count: LOOKUP_COUNT })
          : await onebot.call('get_friend_msg_history', { user_id: Number(p.conversationExternalId), count: LOOKUP_COUNT });
      if (res.status !== 'ok') return { outcome: 'unknown' };
      const me = String(selfId);
      const messages = res.data?.messages ?? [];
      const hit = messages.find(
        (m) => String(m.user_id ?? m.sender?.user_id) === me && m.time >= after && segmentsToText(m.message, me).text === p.text,
      );
      if (hit) return { outcome: 'delivered', externalMessageId: String(hit.message_id), at: new Date(hit.time * 1000).toISOString() };
      // 「未送达」只在查到的历史确实覆盖了发送之后的全部时间时才成立；否则如实报告「不确定」，绝不让工作台允许重发。
      const covered = messages.length < LOOKUP_COUNT || messages.some((m) => m.time < after);
      return covered ? { outcome: 'not_delivered' } : { outcome: 'unknown' };
    } catch {
      return { outcome: 'unknown' };
    }
  }

  async function commandLoop() {
    let backoff = 1000;
    for (;;) {
      if (mainReadOnly && !mainBindingVerified) { await sleep(1000); continue; }
      let commands;
      try {
        ({ commands } = await api('GET', `/v1/bridge/commands?waitMs=25000&agentVersion=${VERSION}`));
        backoff = 1000;
      } catch (e) {
        log('warn', 'command poll failed', { error: e.message, inMs: backoff });
        if (e.status === 401) log('error', 'edge token rejected: re-issue it in 连接管理 and update STONEHOUSE_EDGE_TOKEN');
        await sleep(backoff);
        backoff = Math.min(backoff * 2, 60_000);
        continue;
      }
      for (const cmd of commands) {
        const started = Date.now();
        const result = await execute(cmd);
        log('info', 'command executed', { command: cmd.id, kind: cmd.kind, outcome: result?.outcome ?? 'unreported', ms: Date.now() - started });
        if (!result) continue;
        for (let i = 0; i < 5; i++) {
          try {
            await api('POST', `/v1/bridge/commands/${cmd.id}/result`, result);
            break;
          } catch (e) {
            if (e.status && e.status < 500) {
              log('warn', 'result refused', { command: cmd.id, error: e.message });
              break;
            }
            await sleep(1000 * (i + 1));
          }
        }
      }
    }
  }

  onebot.onEvent = onEvent;
  onebot.onState = (s) => {
    interrupted();
    verifiedLogin = false;
    if (s === 'open') void checkLogin();
    else void reportState('connecting', { detail: 'NapCat 未连接' });
  };

  return {
    queue,
    names,
    execute,
    onEvent,
    checkLogin,
    flushOnce,
    pollMediaOnce,
    async start() {
      void onebot.run();
      void flushLoop();
      void commandLoop();
      if (!mainReadOnly) {
        void mediaLoop(false);
        void mediaLoop(true);
      }
      setInterval(() => void checkLogin(), 30_000);
    },
  };
}

async function startReceiver(mainReadOnly) {
  const need = key => {
    if (!process.env[key]) throw Error(`missing environment variable ${key}`);
    return process.env[key];
  };
  const server = need('STONEHOUSE_URL').replace(/\/$/, '');
  // 明文 HTTP 仅用于本机 SSH 隧道。
  if (!URL.canParse(server)) throw Error('Invalid STONEHOUSE_URL');
  const url = new URL(server);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw Error('STONEHOUSE_URL must be https:// or the local SSH tunnel http://localhost:5175');
  }
  const accountId = mainReadOnly ? need('STONEHOUSE_QQ_MAIN_ACCOUNT_ID') : process.env.STONEHOUSE_QQ_ACCOUNT_ID;
  const wsUrl = mainReadOnly ? need('NAPCAT_WS_URL') : (process.env.NAPCAT_WS_URL ?? 'ws://127.0.0.1:3001');
  if (mainReadOnly) {
    if (url.protocol !== 'http:' || !loopback || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
      throw Error('Main QQ requires the private local SSH tunnel');
    }
    if (!URL.canParse(wsUrl)) throw Error('Invalid main QQ OneBot endpoint');
    const endpoint = new URL(wsUrl);
    if (endpoint.protocol !== 'ws:' || !['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname)
        || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
      throw Error('Main QQ requires its own loopback OneBot endpoint');
    }
    if (process.env.STONEHOUSE_QQ_ACCOUNT_ID) throw Error('Keep main and secondary QQ configurations separate');
  }
  const allowedSendKinds = parseAllowedSendKinds(mainReadOnly ? '' : process.env.STONEHOUSE_QQ_SEND_SCOPES);
  const agent = createAgent({
    server, accountId, mainReadOnly, allowedSendKinds,
    fullGroupIds: process.env.STONEHOUSE_QQ_MAIN_FULL_GROUP_IDS ?? '',
    secondaryFullGroupIds: process.env.STONEHOUSE_QQ_FULL_GROUP_IDS,
    token: need('STONEHOUSE_EDGE_TOKEN'),
    onebot: new OneBot(wsUrl, mainReadOnly ? need('NAPCAT_WS_TOKEN') : process.env.NAPCAT_WS_TOKEN),
  });
  log('info', 'stone house edge starting', { version: VERSION, mainReadOnly, allowedSendKinds: [...allowedSendKinds] });
  await agent.start();
}

// The main Compose entry imports this function explicitly. Old builds cannot silently start it.
export const startQqMainReceiver = () => startReceiver(true);

if (isMain) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && args[0] !== '--qq-main-read-only')) throw Error('Unknown receiver mode');
  const mainConfigured = Object.hasOwn(process.env, 'STONEHOUSE_QQ_MAIN_ACCOUNT_ID')
    || Object.hasOwn(process.env, 'STONEHOUSE_QQ_MAIN_FULL_GROUP_IDS');
  await startReceiver(args.length === 1 || mainConfigured);
}
