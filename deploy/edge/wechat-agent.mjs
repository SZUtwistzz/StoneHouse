// Stone House 广州节点 · 微信渠道（iPad 协议驱动）⇄ 工作台
//
// 独立进程、独立节点令牌：微信驱动出任何问题（掉线、停服、风控）都不影响同机的 QQ 接收器。
// 只主动向外连接：本机协议驱动（compose 内网）与工作台 HTTPS / SSH 隧道入口。
// 收到的消息先写入持久发件箱（fsync），工作台确认后才删除；重启后从发件箱续传。
// 日志只记录数量、耗时和错误码，不记录正文、二维码、令牌或 wxid。
// 运行：Node.js 22+，无第三方依赖。

import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { DriverError } from './wechat-drivers/driver-error.mjs';

export const VERSION = 'wechat-edge-0.1.0';
const isMain = import.meta.url === `file://${process.argv[1]}`;

// ------------------------------------------------------------------ helpers

export function log(level, msg, fields = {}) {
  process.stdout.write(JSON.stringify({ t: new Date().toISOString(), level, msg, ...fields }) + '\n');
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 微信的 newMsgId 是 64 位整数，超过 JavaScript 能精确表示的范围（2^53）。
 * 驱动返回的 JSON 一律用这个函数解析：不安全的整数保留为原始数字串，绝不四舍五入。
 */
export function parseJsonBig(text) {
  return JSON.parse(text, (_key, value, context) => {
    if (typeof value === 'number' && !Number.isSafeInteger(value) && context?.source && /^-?\d+$/.test(context.source)) {
      return context.source;
    }
    return value;
  });
}

/** 平台消息 ID 统一成十进制字符串；数字型且已经失真的值直接拒收。 */
export function msgIdString(v) {
  if (typeof v === 'string' && /^\d{1,24}$/.test(v)) return v.replace(/^0+(?=\d)/, '');
  if (typeof v === 'bigint' && v >= 0n) return v.toString();
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return String(v);
  return null;
}

export { DriverError };

// ------------------------------------------------------------------ 归一化

export const MSG = {
  TEXT: 1, IMAGE: 3, VOICE: 34, VERIFY: 37, POSSIBLE_FRIEND: 40, CARD: 42, VIDEO: 43, EMOJI: 47,
  LOCATION: 48, APP: 49, VOIP: 50, STATUS: 51, VOIP_NOTIFY: 52, VOIP_INVITE: 53, MICRO_VIDEO: 62,
  SYSTEM: 10000, SYSMSG: 10002,
};

/** 系统账号与订阅号：不是人与人之间的会话，v1 不同步。 */
const SKIP_PEERS = new Set(['filehelper', 'weixin', 'fmessage', 'medianote', 'floatbottle', 'qmessage', 'qqmail', 'tmessage',
  'newsapp', 'notifymessage', 'qqsync', 'voicevoipapp', 'voiceinputapp', 'blogapp', 'feedsapp', 'lbsapp', 'shakeapp', 'masssendapp',
  'meishiapp', 'readerapp', 'weibo', 'qqfriend', 'brandsessionholder', 'brandservicesessionholder', 'opencustomerservicemsg',
  'notification_messages', 'exmail_tool', 'officialaccounts', 'mphelper', 'gh_43f2581f6fd6']);

export const isGroupId = (id) => typeof id === 'string' && /^[0-9A-Za-z_-]{1,80}@chatroom$/.test(id);
export const isPeerId = (id) => typeof id === 'string' && /^[0-9A-Za-z_@.\-]{1,100}$/.test(id);

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export function decodeXml(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => {
    if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? m;
    const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
  });
}

/** 取 XML 中第一个 <tag>，支持 CDATA；找不到返回 null。足够处理微信 appmsg / sysmsg，不做通用 XML 解析。 */
export function xmlTag(xml, tag) {
  if (typeof xml !== 'string') return null;
  const m = xml.match(new RegExp(`<${tag}(?:\\s[^>]*)?>(?:\\s*<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>\\s*|([\\s\\S]*?))</${tag}>`));
  if (!m) return null;
  return m[1] !== undefined ? m[1].trim() : decodeXml(m[2] ?? '').trim();
}

const clip = (s, n) => {
  const chars = [...String(s ?? '')];
  return chars.length > n ? chars.slice(0, n).join('') + '…' : chars.join('');
};

const PLACEHOLDER = {
  [MSG.IMAGE]: '[图片]', [MSG.VOICE]: '[语音]', [MSG.VIDEO]: '[视频]', [MSG.MICRO_VIDEO]: '[视频]', [MSG.EMOJI]: '[表情]',
  [MSG.LOCATION]: '[位置]', [MSG.CARD]: '[名片]', [MSG.VOIP]: '[语音/视频通话]', [MSG.VOIP_INVITE]: '[语音/视频通话]',
};

/** appmsg（type 49）按子类型给出可读文本。转账、红包不展示金额，也不提供任何操作入口。 */
export function appMessageText(xml) {
  const type = Number(xmlTag(xml, 'type'));
  const title = xmlTag(xml, 'title') ?? '';
  switch (type) {
    case 57: {
      const refer = xml.match(/<refermsg>([\s\S]*?)<\/refermsg>/)?.[1] ?? '';
      const who = xmlTag(refer, 'displayname') ?? '';
      const referType = Number(xmlTag(refer, 'type'));
      let snippet = referType === MSG.TEXT ? (xmlTag(refer, 'content') ?? '') : PLACEHOLDER[referType] ?? '[消息]';
      snippet = snippet.replace(/^[0-9A-Za-z_\-@.]+:\n/, '');
      const quote = who || snippet ? `\n「${who ? `${clip(who, 20)}：` : ''}${clip(snippet, 40)}」` : '';
      return (title || '[回复]') + quote;
    }
    case 5: return `[链接] ${title}`.trim();
    case 6: return `[文件] ${title}`.trim();
    case 4: return `[音乐] ${title}`.trim();
    case 19: case 40: return `[聊天记录] ${title}`.trim();
    case 33: case 36: return `[小程序] ${title}`.trim();
    case 51: return '[视频号]';
    case 2000: return '[转账] 请在手机上处理';
    case 2001: return '[红包] 请在手机上处理';
    case 8: return '[表情]';
    default: return title ? `[卡片] ${title}` : '[卡片]';
  }
}

/** 撤回通知：返回被撤回的 newMsgId 和平台给的提示文字。 */
export function parseRevoke(content) {
  if (typeof content !== 'string' || !/<sysmsg[^>]*type="revokemsg"/.test(content)) return null;
  const id = msgIdString(xmlTag(content, 'newmsgid'));
  if (!id) return null;
  return { recallOf: id, text: xmlTag(content, 'replacemsg') ?? '撤回了一条消息' };
}

function atList(msgSource) {
  const raw = xmlTag(msgSource, 'atuserlist');
  return raw ? raw.split(',').map((s) => s.trim()).filter(Boolean) : [];
}

// Only /msgsource/atuserlist belongs to the current message. A forwarded payload,
// quoted CDATA or XML comment may itself contain a complete atuserlist.
function directlyMentions(msgSource, self) {
  if (typeof msgSource !== 'string' || !self) return false;
  const xml = msgSource.trim().replace(/^<\?xml\s[^?]*\?>\s*/, '');
  const token = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\/([\w.:-]+)\s*>|<([\w.:-]+)(?:\s+[\w.:-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*\s*(\/?)>|([^<]+)/gy;
  const stack = [];
  let list = null;
  while (token.lastIndex < xml.length) {
    const match = token.exec(xml);
    if (!match) return false;
    const [raw, cdata, closing, opening, empty, text] = match;
    const inList = stack.length === 2 && stack[1] === 'atuserlist';
    if (opening) {
      if (inList || (!stack.length && opening !== 'msgsource')) return false;
      if (stack.length === 1 && opening === 'atuserlist') {
        if (list !== null) return false;
        list = '';
      }
      if (!empty) stack.push(opening);
    } else if (closing) {
      if (stack.pop() !== closing) return false;
      if (!stack.length && token.lastIndex !== xml.length) return false;
    } else if (!stack.length) {
      return false;
    } else if (inList && !raw.startsWith('<!--')) {
      list += cdata ?? decodeXml(text);
    }
  }
  return stack.length === 0 && list !== null && list.split(',').some(id => id.trim() === self);
}

/**
 * 驱动无关的原始事件（RawEvent，驱动适配器负责从服务商载荷映射）：
 *   { newMsgId, msgType, from, to, content, createTime(秒), msgSource?, senderName? }
 * 返回 { kind: 'message' | 'recall', item } 或 { kind: 'skip', reason }。
 */
export function normalize(raw, { self, names }) {
  const id = msgIdString(raw?.newMsgId);
  if (!id) return { kind: 'skip', reason: 'bad_id' };
  const type = Number(raw.msgType);
  const at = Number(raw.createTime) * 1000;
  if (!Number.isFinite(at) || at <= 0 || !Number.isFinite(new Date(at).getTime())) return { kind: 'skip', reason: 'bad_time' };
  if (type === MSG.STATUS || type === MSG.VOIP_NOTIFY || type === MSG.VERIFY || type === MSG.POSSIBLE_FRIEND) {
    return { kind: 'skip', reason: 'internal' };
  }
  const from = String(raw.from ?? '');
  const to = String(raw.to ?? '');
  const mine = from === self;
  const peer = mine ? to : from;
  if (!isPeerId(peer)) return { kind: 'skip', reason: 'bad_peer' };
  if (peer === self || SKIP_PEERS.has(peer) || peer.startsWith('gh_') || peer.endsWith('@openim')) {
    return { kind: 'skip', reason: 'not_personal' };
  }
  const group = peer.endsWith('@chatroom');
  if (group && !isGroupId(peer)) return { kind: 'skip', reason: 'bad_peer' };

  let content = typeof raw.content === 'string' ? raw.content : '';
  let sender = mine ? self : peer;
  if (group && !mine) {
    const m = content.match(/^([0-9A-Za-z_\-@.]{1,100}):\n([\s\S]*)$/);
    if (m) {
      sender = m[1];
      content = m[2];
    } else sender = null;
  }

  const title = names.get(peer) ?? (group ? '微信群' : peer.startsWith('wxid_') ? '微信好友' : peer);
  const conversation = { externalId: peer, title: clip(title, 60) || '微信会话', chatType: group ? 'group' : 'direct' };
  const sentAt = new Date(at).toISOString();
  const authorName = mine ? '我' : group ? clip(raw.senderName || (sender && names.get(sender)) || '群成员', 60) : conversation.title;

  if (type === MSG.SYSMSG) {
    const revoke = parseRevoke(content);
    if (!revoke) return { kind: 'skip', reason: 'system' };
    return {
      kind: 'recall',
      item: { channel: 'wechat', conversation, externalId: id, recallOf: revoke.recallOf, direction: mine ? 'out' : 'in', authorName, text: clip(revoke.text, 200), sentAt },
    };
  }
  if (type === MSG.SYSTEM) return { kind: 'skip', reason: 'system' };

  let text;
  let unsupported = false;
  if (type === MSG.TEXT) text = content;
  else if (type === MSG.APP) text = appMessageText(content);
  else if (PLACEHOLDER[type]) text = PLACEHOLDER[type];
  else {
    text = '[暂不支持的消息]';
    unsupported = true;
  }
  text = String(text).trim() || '[消息]';
  if ([...text].length > 8000) text = [...text].slice(0, 7990).join('') + '…[内容过长]';

  const ats = group && !mine ? atList(raw.msgSource) : [];
  const mentionsMe = ats.includes(self) || ats.includes('notify@all');
  const directMention = !mine && sender !== self && to === self && directlyMentions(raw.msgSource, self);
  return {
    kind: 'message',
    unsupported,
    item: { channel: 'wechat', conversation, externalId: id, direction: mine ? 'out' : 'in', authorName, text, sentAt,
      ...(mentionsMe ? { mentionsMe: true } : {}), ...(directMention ? { directMention: true } : {}) },
  };
}

// ------------------------------------------------------------------ 持久发件箱

/**
 * 只追加的 JSONL 日志：put 记录一条消息，ack 记录工作台已确认。每次写入都 fsync。
 * 启动时重放日志、丢弃已确认和超过 ttl 的条目，再原子地压缩成新文件。
 * 进程或机器在写一半时断电：最后一行解析失败，直接跳过，之前的记录不受影响。
 */
export class Outbox {
  constructor(file, { maxItems = 20_000, ttlMs = 24 * 3_600_000, now = Date.now } = {}) {
    this.file = file;
    this.maxItems = maxItems;
    this.ttlMs = ttlMs;
    this.now = now;
    this.items = new Map();
    this.expiredOnLoad = 0;
    this.acksSinceCompact = 0;
    this.fd = null;
  }

  static key(item) {
    return `${item.conversation.externalId}\u0000${item.externalId}`;
  }

  load() {
    if (existsSync(this.file)) {
      for (const line of readFileSync(this.file, 'utf8').split('\n')) {
        if (!line) continue;
        let rec;
        try {
          rec = JSON.parse(line);
        } catch {
          continue;
        }
        if (rec.op === 'put' && rec.key && rec.item) this.items.set(rec.key, { item: rec.item, at: rec.at });
        else if (rec.op === 'ack' && Array.isArray(rec.keys)) for (const k of rec.keys) this.items.delete(k);
      }
    }
    const cutoff = this.now() - this.ttlMs;
    for (const [k, v] of this.items) {
      if (!(v.at >= cutoff)) {
        this.items.delete(k);
        this.expiredOnLoad++;
      }
    }
    this.compact();
    return this;
  }

  compact() {
    if (this.fd !== null) closeSync(this.fd);
    const tmp = `${this.file}.tmp`;
    const fd = openSync(tmp, 'w', 0o600);
    const body = [...this.items].map(([key, v]) => JSON.stringify({ op: 'put', key, at: v.at, item: v.item }) + '\n').join('');
    if (body) writeSync(fd, body);
    fsyncSync(fd);
    closeSync(fd);
    renameSync(tmp, this.file);
    this.fd = openSync(this.file, 'a', 0o600);
    this.acksSinceCompact = 0;
  }

  #append(records) {
    if (!records.length) return;
    writeSync(this.fd, records.map((r) => JSON.stringify(r) + '\n').join(''));
    fsyncSync(this.fd);
  }

  /** 返回 { added, duplicates, overflow }。满了就拒收最新的，由调用方登记缺口。 */
  putMany(items) {
    const recs = [];
    let duplicates = 0;
    let overflow = 0;
    const at = this.now();
    for (const item of items) {
      const key = Outbox.key(item);
      if (this.items.has(key)) {
        duplicates++;
        continue;
      }
      if (this.items.size >= this.maxItems) {
        overflow++;
        continue;
      }
      this.items.set(key, { item, at });
      recs.push({ op: 'put', key, at, item });
    }
    this.#append(recs);
    return { added: recs.length, duplicates, overflow };
  }

  ack(items) {
    const keys = items.map(Outbox.key).filter((k) => this.items.has(k));
    if (!keys.length) return 0;
    for (const k of keys) this.items.delete(k);
    this.#append([{ op: 'ack', keys }]);
    this.acksSinceCompact += keys.length;
    if (this.acksSinceCompact >= 2000) this.compact();
    return keys.length;
  }

  /** 最早的 limit 条，按消息时间排序。 */
  pending(limit = 200) {
    return [...this.items.values()]
      .sort((a, b) => Date.parse(a.item.sentAt) - Date.parse(b.item.sentAt) || a.at - b.at)
      .slice(0, limit)
      .map((v) => ({ item: v.item, at: v.at }));
  }

  get size() {
    return this.items.size;
  }

  close() {
    if (this.fd !== null) closeSync(this.fd);
    this.fd = null;
  }
}

/** 小文件的原子读写（状态目录里的已知会话、熔断记录）。 */
export function readJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}
export function writeJsonAtomic(file, value) {
  const tmp = `${file}.tmp`;
  const fd = openSync(tmp, 'w', 0o600);
  writeSync(fd, JSON.stringify(value));
  fsyncSync(fd);
  closeSync(fd);
  renameSync(tmp, file);
}

// ------------------------------------------------------------------ 发送闸门

export function parseAllowedSendKinds(raw) {
  const items = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : [];
  const out = new Set();
  for (const item of items) {
    const v = String(item).trim().toLowerCase();
    if (v === 'direct' || v === 'group') out.add(v);
  }
  return out;
}

const reject = (code, message, retryable = false, riskSignal = false) => ({ outcome: 'rejected', code, message, retryable, ...(riskSignal ? { riskSignal } : {}) });

/**
 * 广州侧的最后一道闸门。工作台已经校验过权限和限速，这里再按节点自己的事实核对一遍：
 * 渠道在线且未熔断、会话类型获准、目标 ID 与会话类型一致且是已有会话、纯文本、节点级限速。
 * 任何一项不通过都是「确定未发」。
 */
export class SendGate {
  constructor({ allowedSendKinds = [], burstMs = 3_000, perHour = 60, maxTextChars = 4_000, now = Date.now } = {}) {
    this.kinds = parseAllowedSendKinds(allowedSendKinds);
    this.burstMs = burstMs;
    this.perHour = perHour;
    this.maxTextChars = maxTextChars;
    this.now = now;
    this.sentAt = [];
  }

  check(payload, { online, fused, known }) {
    if (fused) return reject('WECHAT_FUSED', '微信渠道已因风控信号熔断，请在手机上确认账号状态后由本人恢复');
    if (!online) return reject('WECHAT_OFFLINE', '微信驱动未在线，消息未发出', true);
    const kind = payload?.chatType;
    if (!this.kinds.has(kind)) {
      const label = kind === 'group' ? '群聊' : kind === 'direct' ? '私聊' : '该会话类型';
      return reject('SEND_SCOPE_NOT_ALLOWED', this.kinds.size === 0 ? '广州微信节点当前为只读模式，已拒绝本人发送' : `广州微信节点当前未获准在${label}发送`);
    }
    const to = payload.conversationExternalId;
    if (!isPeerId(to) || (kind === 'group') !== to.endsWith('@chatroom') || (kind === 'group' && !isGroupId(to))) {
      return reject('TARGET_MISMATCH', '目标会话与会话类型不一致，已拒绝发送');
    }
    if (!known(to)) return reject('UNKNOWN_CONVERSATION', '只回复节点已同步过的会话，不新建聊天');
    const text = typeof payload.text === 'string' ? payload.text : '';
    if (!text.trim()) return reject('EMPTY_TEXT', '消息为空，未发送');
    if ([...text].length > this.maxTextChars) return reject('TEXT_TOO_LONG', `单条消息超过 ${this.maxTextChars} 字，未发送`);
    const t = this.now();
    this.sentAt = this.sentAt.filter((x) => t - x < 3_600_000);
    if (this.sentAt.length && t - this.sentAt.at(-1) < this.burstMs) return reject('RATE_LIMITED', '发送过于频繁，为保护账号已暂停', true);
    if (this.sentAt.length >= this.perHour) return reject('RATE_LIMITED', '本小时发送已达上限，为保护账号已暂停', true);
    return null;
  }

  /** 只有真正交给驱动的发送才计入限速。 */
  record() {
    this.sentAt.push(this.now());
  }
}

// ------------------------------------------------------------------ 驱动状态 → 渠道状态

/**
 * 驱动状态：online | need_scan | need_verify | kicked | risk_limited | offline | starting
 * 渠道状态（工作台）：online | logged_out | risk | connecting
 */
export function channelStateFor(status) {
  switch (status) {
    case 'online': return { state: 'online' };
    case 'need_scan': return { state: 'logged_out', detail: '微信未登录，请在广州节点驱动页面用小号扫码' };
    case 'need_verify': return { state: 'risk', detail: '微信要求安全验证，请在手机上完成，节点不会自动处理' };
    case 'kicked': return { state: 'risk', detail: '微信 iPad 登录已被踢下线，请在手机上确认账号状态' };
    case 'risk_limited': return { state: 'risk', detail: '微信提示功能受限，已转为只读' };
    default: return { state: 'connecting', detail: '微信驱动未连接' };
  }
}
const RISK_STATUSES = new Set(['need_verify', 'kicked', 'risk_limited']);

// ------------------------------------------------------------------ agent

/**
 * driver 接口（见 wechat-drivers/README.md）：
 *   start({ onEvent(raw), onStatus(status, info) }) · self() · sendText(to, text) → { newMsgId, serverTime? }
 *   findSent({ to, text, after, newMsgId? }) → { found: { newMsgId, at } | null, covered: boolean }
 *   getContact?(id) → { displayName } | null · logout?()
 */
export function createWeChatAgent({ server, token, driver, accountWxid, allowedSendKinds = [], stateDir, fetchImpl = fetch, now = Date.now, gateOptions = {}, pollWaitMs = 25_000, heartbeatMs = 30_000 }) {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const outbox = new Outbox(join(stateDir, 'outbox.jsonl'), { now }).load();
  const knownFile = join(stateDir, 'known.json');
  const fuseFile = join(stateDir, 'fuse.json');
  const known = new Set(readJson(knownFile, []));
  let knownDirty = false;
  let fuse = readJson(fuseFile, null);
  const gate = new SendGate({ allowedSendKinds, now, ...gateOptions });
  const names = new Map();
  const pinned = typeof accountWxid === 'string' && isPeerId(accountWxid) && !accountWxid.endsWith('@chatroom') ? accountWxid : null;
  const stats = { skipped: {}, unsupported: 0, overflow: 0, wrongAccount: 0, expiredOnLoad: outbox.expiredOnLoad };
  let driverStatus = 'starting';
  let verified = false;
  let lastStateKey = null;
  let gap = outbox.expiredOnLoad ? 'expired' : null;
  const bjTime = (ms) => new Date(ms + 8 * 3_600_000).toISOString().slice(5, 16).replace('T', ' ');
  let gapAt = gap ? bjTime(now()) : null;

  const isOnline = () => driverStatus === 'online' && verified;

  async function api(method, path, body, timeoutMs = 35_000) {
    const res = await fetchImpl(server + path, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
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
    const key = JSON.stringify([state, extra.accountLabel ?? null, extra.detail ?? null]);
    if (key === lastStateKey) return;
    try {
      await api('POST', '/v1/bridge/status', { channels: [{ channel: 'wechat', state, ...extra }] });
      lastStateKey = key;
      log('info', 'state reported', { state });
    } catch (e) {
      log('warn', 'state report failed', { error: e.message });
    }
  }

  function tripFuse(reason) {
    if (fuse) return;
    fuse = { at: new Date(now()).toISOString(), reason };
    writeJsonAtomic(fuseFile, fuse);
    log('warn', 'wechat send fuse tripped', { reason });
  }

  const GAP_TEXT = { expired: '有消息超过 24 小时未能送达工作台，已丢弃', overflow: '广州发件箱已满，部分消息未保存' };
  function currentState() {
    if (!pinned) return { state: 'connecting', detail: '未配置已授权的微信小号（STONEHOUSE_WECHAT_WXID）' };
    const mapped = channelStateFor(driverStatus);
    if (mapped.state === 'online' && !verified) return { state: 'connecting', detail: '请核对已授权的微信小号绑定' };
    if (mapped.state === 'online' && fuse) return { state: 'risk', detail: '微信本人发送已熔断，收信照常；请确认账号状态后由本人恢复' };
    if (mapped.state === 'online' && gap) {
      // 缺口如实显示在连接页，直到节点重启后重新核对。
      return { state: 'online', detail: `${GAP_TEXT[gap]}（${gapAt}），请在手机微信核对原文` };
    }
    return mapped;
  }

  function onStatus(status, info = {}) {
    driverStatus = status;
    const self = driver.self();
    verified = status === 'online' && !!pinned && self === pinned;
    if (RISK_STATUSES.has(status)) tripFuse(status);
    if (verified && info.nickname) accountLabel = `${clip(info.nickname, 40)} 的微信`;
    report();
  }

  let accountLabel;
  let stopped = false;
  let heartbeat = null;
  const running = [];
  function report() {
    const s = currentState();
    return reportState(s.state, { ...(s.detail ? { detail: s.detail } : {}), ...(verified && accountLabel ? { accountLabel } : {}) });
  }

  function remember(id) {
    if (!known.has(id)) {
      known.add(id);
      knownDirty = true;
    }
  }

  function onEvent(raw) {
    if (!pinned || driver.self() !== pinned) {
      stats.wrongAccount++;
      return; // 未核对的账号：不入发件箱、不转发
    }
    let r;
    try {
      r = normalize(raw, { self: pinned, names });
    } catch {
      r = { kind: 'skip', reason: 'malformed' };
    }
    if (r.kind === 'skip') {
      stats.skipped[r.reason] = (stats.skipped[r.reason] ?? 0) + 1;
      return;
    }
    if (r.unsupported) stats.unsupported++;
    remember(r.item.conversation.externalId);
    const { overflow } = outbox.putMany([r.item]);
    if (overflow) {
      stats.overflow += overflow;
      if (gap !== 'overflow') {
        gap = 'overflow';
        gapAt = bjTime(now());
        void report();
      }
    }
  }

  async function enrichNames(items) {
    if (typeof driver.getContact !== 'function') return;
    const wanted = new Set();
    for (const { conversation: c } of items) if (!names.has(c.externalId)) wanted.add(c.externalId);
    for (const id of wanted) {
      try {
        const contact = await driver.getContact(id);
        if (contact?.displayName) {
          if (names.size >= 5000) names.delete(names.keys().next().value);
          names.set(id, clip(contact.displayName, 60));
        }
      } catch { /* 标题保留占位，下次再查 */ }
    }
    for (const item of items) {
      const title = names.get(item.conversation.externalId);
      if (title) {
        item.conversation.title = title;
        if (item.conversation.chatType === 'direct' && item.direction === 'in') item.authorName = title;
      }
    }
  }

  async function pushItems(items) {
    try {
      return await api('POST', '/v1/bridge/inbound', { items });
    } catch (error) {
      if (error.status !== 400 && error.status !== 413 && error.status !== 422) throw error;
      if (items.length === 1) return { accepted: 0, duplicates: 0, matchedSends: 0, rejected: [{ index: 0, code: 'INVALID_EVENT' }] };
      const mid = Math.ceil(items.length / 2);
      const left = await pushItems(items.slice(0, mid));
      const right = await pushItems(items.slice(mid));
      return {
        accepted: left.accepted + right.accepted,
        duplicates: left.duplicates + right.duplicates,
        matchedSends: left.matchedSends + right.matchedSends,
        rejected: [...left.rejected, ...right.rejected.map((r) => ({ ...r, index: mid + r.index }))],
      };
    }
  }

  const FINAL_CODES = new Set(['INVALID_EVENT', 'BEFORE_CONNECTION', 'AMBIGUOUS_CHAT_ID', 'CHANNEL_NOT_CONFIGURED', 'CHANNEL_DISABLED']);

  /** 推送一批；返回推送条数。工作台确认（含重复、终态拒收）的条目从发件箱删除，其余留待重试。 */
  async function flushOnce() {
    if (knownDirty) {
      writeJsonAtomic(knownFile, [...known].slice(-5000));
      knownDirty = false;
    }
    const batch = outbox.pending(200);
    if (!batch.length) return 0;
    const items = batch.map((b) => structuredClone(b.item));
    await enrichNames(items);
    const r = await pushItems(items);
    if (!Array.isArray(r?.rejected) || r.accepted + r.duplicates + r.matchedSends + r.rejected.length !== items.length) {
      throw Error('invalid inbound receipt');
    }
    const retry = new Set(r.rejected.filter((e) => !FINAL_CODES.has(e.code)).map((e) => e.index));
    const done = batch.filter((_, i) => !retry.has(i)).map((b) => b.item);
    outbox.ack(done);
    const t = now();
    const lags = batch.filter((_, i) => !retry.has(i)).map((b) => t - b.at).sort((a, b) => a - b);
    log('info', 'inbound pushed', {
      items: items.length, accepted: r.accepted, duplicates: r.duplicates, matchedSends: r.matchedSends, rejected: r.rejected.length,
      edgeLagP50Ms: lags[Math.floor(lags.length * 0.5)] ?? null, edgeLagMaxMs: lags.at(-1) ?? null, queued: outbox.size,
    });
    if (retry.size) throw Error('partial inbound receipt');
    return items.length;
  }

  async function execute(cmd) {
    if (cmd.channel !== 'wechat') {
      return cmd.kind === 'send' ? reject('CHANNEL_NOT_ON_EDGE', '这个渠道不在广州微信节点上') : { outcome: 'unknown' };
    }
    const p = cmd.payload ?? {};
    if (cmd.kind === 'lookup') {
      if (!isOnline()) return { outcome: 'unknown' };
      const after = Date.parse(p.sentAfter);
      if (!Number.isFinite(after) || !isPeerId(p.conversationExternalId)) return { outcome: 'unknown' };
      try {
        const r = await driver.findSent({ to: p.conversationExternalId, text: p.text, after });
        const id = msgIdString(r?.found?.newMsgId);
        if (id && Number.isFinite(r.found.at)) return { outcome: 'delivered', externalMessageId: id, at: new Date(r.found.at).toISOString() };
        // 「未送达」只在驱动声明查询覆盖了发送之后的全部时间时成立；否则如实报告「不确定」。
        return r?.covered === true && !r?.found ? { outcome: 'not_delivered' } : { outcome: 'unknown' };
      } catch {
        return { outcome: 'unknown' };
      }
    }
    if (cmd.kind !== 'send') return null;
    const blocked = gate.check(p, { online: isOnline(), fused: !!fuse, known: (id) => known.has(id) });
    if (blocked) {
      log('warn', 'send blocked by edge gate', { command: cmd.id, code: blocked.code });
      return blocked;
    }
    gate.record();
    let res;
    try {
      res = await driver.sendText(p.conversationExternalId, p.text);
    } catch (e) {
      if (e instanceof DriverError) {
        if (e.kind === 'offline') return reject('WECHAT_OFFLINE', '微信驱动未连接，消息未发出', true);
        if (e.kind === 'rejected') return reject('WECHAT_REJECTED', clip(e.message || '平台拒绝了这条消息', 180), false);
        if (e.kind === 'risk') {
          tripFuse('send_rejected');
          void report();
          return reject('WECHAT_RISK', clip(e.message || '平台以风控为由拒绝发送', 180), false, true);
        }
      }
      log('warn', 'send outcome unknown', { command: cmd.id, error: e?.kind ?? 'error' });
      return null; // 不回报：工作台转入「待确认」并发起核对，绝不重发
    }
    const id = msgIdString(res?.newMsgId);
    if (!id) {
      log('warn', 'send returned no usable newMsgId', { command: cmd.id });
      return null; // 驱动说发了但给不出 ID：结果不明，交给核对
    }
    const at = Number.isFinite(res.serverTime) ? res.serverTime : now();
    return { outcome: 'accepted', externalMessageId: id, at: new Date(at).toISOString() };
  }

  async function commandLoop() {
    let backoff = 1000;
    while (!stopped) {
      let commands;
      try {
        ({ commands } = await api('GET', `/v1/bridge/commands?waitMs=${pollWaitMs}&agentVersion=${VERSION}`));
        backoff = 1000;
      } catch (e) {
        if (stopped) break;
        log('warn', 'command poll failed', { error: e.message, inMs: backoff });
        if (e.status === 401) log('error', 'edge token rejected: re-issue it in 连接管理 and update STONEHOUSE_EDGE_TOKEN');
        await sleep(backoff);
        backoff = Math.min(backoff * 2, 60_000);
        continue;
      }
      for (const cmd of commands) {
        const started = now();
        const result = await execute(cmd);
        log('info', 'command executed', { command: cmd.id, kind: cmd.kind, outcome: result?.outcome ?? 'unreported', code: result?.code, ms: now() - started });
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

  async function flushLoop() {
    let backoff = 300;
    while (!stopped) {
      try {
        const n = await flushOnce();
        backoff = 300;
        if (!n) await sleep(100);
      } catch (error) {
        if (stopped) break;
        log('warn', 'inbound push failed', { error: error.message, queued: outbox.size, inMs: backoff });
        await sleep(backoff);
        backoff = Math.min(backoff * 2, 30_000);
      }
    }
  }

  return {
    outbox,
    names,
    stats,
    known,
    onEvent,
    onStatus,
    execute,
    flushOnce,
    reportState,
    get fused() {
      return fuse;
    },
    get gap() {
      return gap;
    },
    async start() {
      if (!pinned) log('error', 'STONEHOUSE_WECHAT_WXID is not set: messages will not be forwarded');
      if (fuse) log('warn', 'wechat send fuse is active from a previous run', { at: fuse.at, reason: fuse.reason });
      if (outbox.expiredOnLoad) log('warn', 'outbox entries older than 24h were dropped', { count: outbox.expiredOnLoad });
      await driver.start({ onEvent, onStatus });
      running.push(flushLoop(), commandLoop());
      heartbeat = setInterval(() => {
        void report();
        log('info', 'heartbeat', { driver: driverStatus, verified, fused: !!fuse, queued: outbox.size, ...stats, skipped: undefined, skippedTotal: Object.values(stats.skipped).reduce((a, b) => a + b, 0) });
      }, heartbeatMs);
    },
    /** 停止轮询并等待正在进行的请求结束；发件箱已落盘，下次启动续传。 */
    async stop() {
      stopped = true;
      if (heartbeat) clearInterval(heartbeat);
      await Promise.allSettled(running);
      if (knownDirty) writeJsonAtomic(knownFile, [...known].slice(-5000));
      outbox.close();
    },
  };
}

// ------------------------------------------------------------------ main

if (isMain) {
  const need = (k) => {
    const v = process.env[k];
    if (!v) {
      log('error', `missing environment variable ${k}`);
      process.exit(1);
    }
    return v;
  };
  const stateDir = process.env.STONEHOUSE_WECHAT_STATE_DIR ?? '/state';
  if (process.argv[2] === 'clear-fuse') {
    // 本人确认账号状态正常后手动解除。工作台侧的本人发送仍需在连接页重新开启。
    const file = join(stateDir, 'fuse.json');
    if (existsSync(file)) {
      renameSync(file, join(stateDir, `fuse.cleared-${Date.now()}.json`));
      log('info', 'wechat send fuse cleared');
    } else log('info', 'no active fuse');
    process.exit(0);
  }
  const server = need('STONEHOUSE_URL').replace(/\/$/, '');
  const url = new URL(server);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    log('error', 'STONEHOUSE_URL must be https:// or the local SSH tunnel http://localhost:5175');
    process.exit(1);
  }
  const driverName = need('STONEHOUSE_WECHAT_DRIVER');
  if (!/^[a-z0-9-]{1,40}$/.test(driverName)) {
    log('error', 'invalid STONEHOUSE_WECHAT_DRIVER');
    process.exit(1);
  }
  if (driverName === 'mock' && !loopback) {
    log('error', 'the mock driver only talks to a local workbench');
    process.exit(1);
  }
  let mod;
  try {
    mod = await import(new URL(`./wechat-drivers/${driverName}.mjs`, import.meta.url).href);
  } catch {
    log('error', 'wechat driver adapter not found', { driver: driverName });
    process.exit(1);
  }
  const allowedSendKinds = parseAllowedSendKinds(process.env.STONEHOUSE_WECHAT_SEND_SCOPES ?? '');
  const agent = createWeChatAgent({
    server,
    token: need('STONEHOUSE_EDGE_TOKEN'),
    driver: mod.createDriver(process.env),
    accountWxid: process.env.STONEHOUSE_WECHAT_WXID,
    allowedSendKinds,
    stateDir,
  });
  log('info', 'stone house wechat edge starting', { version: VERSION, driver: driverName, allowedSendKinds: [...allowedSendKinds] });
  await agent.start();
}
