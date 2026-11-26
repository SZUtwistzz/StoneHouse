#!/bin/bash
# Stone House 广州节点安装脚本（腾讯云轻量 · Ubuntu）。
# 由 deploy/edge/make-installer.sh 生成，请勿手改 install-edge.sh。
# 用法：sudo bash install-edge.sh        可重复运行；已有的密钥、令牌和 QQ 登录数据不会被覆盖。
# 会做的事：检查系统 → 2 GB swap → 用腾讯云镜像安装 Docker → 写入节点程序
#           → 建立到新加坡工作台的 SSH 隧道 → 询问节点令牌 → 启动 NapCat 与节点程序。
# 不会做的事：开放任何端口、登录 QQ（扫码由你在 NapCat 页面完成）。
set -euo pipefail
[ "$(id -u)" = 0 ] || exec sudo bash "$0" "$@"

DIR=/opt/stonehouse-edge
SG_HOST=43.156.91.27          # 新加坡工作台
TUNNEL_USER=stonehouse-edge   # 新加坡上只能转发 127.0.0.1:5175 的专用账号（由 Mac 上的 deploy/edge-authorize.sh 创建）
say() { printf '\n\033[1;33m▶ %s\033[0m\n' "$*"; }

. /etc/os-release
[ "${ID:-}" = ubuntu ] || { echo "仅支持 Ubuntu，当前是 ${PRETTY_NAME:-未知系统}"; exit 1; }
say "系统：$PRETTY_NAME，内存 $(free -m | awk '/Mem:/{print $2}') MB"

if ! swapon --show | grep -q .; then
  say "创建 2 GB swap（NapCat 内存占用较高）"
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

if ! command -v docker >/dev/null || ! docker compose version >/dev/null 2>&1; then
  say "安装 Docker（腾讯云镜像源）"
  apt-get update -q
  apt-get install -y -q ca-certificates curl gnupg openssl
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://mirrors.cloud.tencent.com/docker-ce/linux/ubuntu/gpg | gpg --dearmor --yes -o /etc/apt/keyrings/docker.gpg
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://mirrors.cloud.tencent.com/docker-ce/linux/ubuntu ${VERSION_CODENAME} stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update -q
  apt-get install -y -q docker-ce docker-ce-cli containerd.io docker-compose-plugin
fi

if [ ! -f /etc/docker/daemon.json ]; then
  say "配置 Docker Hub 镜像加速（腾讯云内网）"
  mkdir -p /etc/docker
  echo '{ "registry-mirrors": ["https://mirror.ccs.tencentyun.com"] }' > /etc/docker/daemon.json
  systemctl restart docker
fi

say "写入节点程序到 $DIR"
install -d -m 0750 "$DIR"
install -d -o 1000 -g 1000 -m 0700 "$DIR/napcat" "$DIR/napcat/config" "$DIR/napcat/qq"
# ---- embedded files ----
cat > "$DIR/agent.mjs" <<'STONEHOUSE_AGENT_EOF'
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
STONEHOUSE_AGENT_EOF
cat > "$DIR/compose.yaml" <<'STONEHOUSE_COMPOSE_EOF'
# Stone House 广州节点。只主动向外连接，不对公网开放任何端口。
# - 节点程序经 SSH 隧道（systemd 服务 stonehouse-tunnel）访问新加坡工作台 http://localhost:5175
# - NapCat 的 WebUI（6099）和 OneBot WebSocket（3001）只监听本机回环地址
#   打开 WebUI：在 Mac 上 ssh -L 6099:127.0.0.1:6099 stone-house-gz，再访问 http://127.0.0.1:6099/webui
name: stonehouse-edge
services:
  napcat:
    image: mlikiowa/napcat-docker@sha256:6c1b1a2736588060f484ea273a190309bdeca32c15d6a9c61325d3499ee091fa
    pull_policy: never
    restart: unless-stopped
    init: true
    user: "1000:1000"
    privileged: false
    read_only: true
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    entrypoint: ["/usr/bin/python3", "-I", "-u", "/app/napcat/config/.stonehouse-napcat-start.py"]
    environment:
      TZ: Asia/Shanghai
    ports:
      - "127.0.0.1:6099:6099"
      - "127.0.0.1:3001:3001"
    volumes:
      - ./napcat/config:/app/napcat/config
      - ./napcat/qq:/app/.config/QQ
    tmpfs:
      - /tmp:rw,nosuid,nodev,size=192m,mode=1777
      - /app/napcat:rw,nosuid,nodev,size=256m,uid=1000,gid=1000,mode=0700
    ulimits:
      core: 0
    mem_limit: 1200m
    logging:
      driver: json-file
      options: { max-size: 2m, max-file: "2" }

  edge:
    image: node:22-alpine
    restart: unless-stopped
    # 与宿主机共用网络，才能用 localhost 访问 SSH 隧道入口和 NapCat
    network_mode: host
    command: ["node", "/app/agent.mjs"]
    env_file: .env
    environment:
      NAPCAT_WS_URL: ws://127.0.0.1:3001
    volumes:
      - ./agent.mjs:/app/agent.mjs:ro
    user: node
    read_only: true
    cap_drop: [ALL]
    security_opt: [no-new-privileges:true]
    mem_limit: 128m
    depends_on: [napcat]
    logging:
      driver: json-file
      options: { max-size: 5m, max-file: "3" }
STONEHOUSE_COMPOSE_EOF
cat > "$DIR/napcat-start.py" <<'STONEHOUSE_NAPCAT_EOF'
#!/usr/bin/env python3
"""Prepare the fixed public release, or run NapCat with filtered container logs."""

import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import secrets
import signal
import stat
import subprocess
import sys
import tempfile
import zipfile


IMAGE = "mlikiowa/napcat-docker@sha256:6c1b1a2736588060f484ea273a190309bdeca32c15d6a9c61325d3499ee091fa"
RELEASE_SHA256 = "02e5ff0f79916c1e04c81c1b4590056406fb4293f1f1300c955e71fd08b2829d"
ARCHIVE = ".stonehouse-napcat-4.18.42.zip"
LAUNCHER = ".stonehouse-napcat-start.py"
APP = Path("/app/napcat")
CONFIG = APP / "config"


class LaunchError(Exception):
    """Fixed public diagnostic suitable for the container log."""


def digest(path):
    value = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            value.update(block)
    return value.hexdigest()


def prepare(root):
    # The host installer runs a trusted copy from its own root-owned directory.
    if os.geteuid() != 0:
        raise LaunchError("installer needs the deployment account")
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    root_fd = os.open(root, flags)
    try:
        data_fd = os.open("napcat", flags, dir_fd=root_fd)
        try:
            config_fd = os.open("config", flags, dir_fd=data_fd)
        finally:
            os.close(data_fd)
        try:
            with tempfile.TemporaryDirectory(dir=root, prefix=".napcat-install-") as tmp:
                archive = Path(tmp) / "release.zip"
                with archive.open("xb") as out:
                    subprocess.run([
                        "docker", "run", "--rm", "--pull=never", "--network", "none",
                        "--user", "0:0", "--read-only", "--cap-drop", "ALL",
                        "--security-opt", "no-new-privileges:true", "--log-driver", "none",
                        "--tmpfs", "/app/napcat/config:rw,nosuid,nodev,noexec,size=1m",
                        "--tmpfs", "/app/.config/QQ:rw,nosuid,nodev,noexec,size=1m",
                        "--entrypoint", "/bin/cat", IMAGE, "/app/NapCat.Shell.zip",
                    ], stdout=out, stderr=subprocess.PIPE, check=True, timeout=120)
                if digest(archive) != RELEASE_SHA256:
                    raise LaunchError("public release checksum mismatch")
                launcher = Path(tmp) / "launcher.py"
                launcher.write_bytes(Path(__file__).read_bytes())
                for src, name in ((archive, ARCHIVE), (launcher, LAUNCHER)):
                    src.chmod(0o444)
                    os.replace(src, name, dst_dir_fd=config_fd)
        finally:
            os.close(config_fd)
    finally:
        os.close(root_fd)
    print("public NapCat release and launcher staged; SHA-256 verified", flush=True)


def create_settings(path, settings):
    # Preserve previously provisioned settings, including the owner's WebUI credential.
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    except FileExistsError:
        if not stat.S_ISREG(path.lstat().st_mode):
            raise LaunchError("expected a regular configuration file")
        return
    try:
        with os.fdopen(fd, "w") as f:
            json.dump(settings, f, ensure_ascii=False)
            f.write("\n")
    except BaseException:
        path.unlink(missing_ok=True)
        raise


def unpack():
    archive = CONFIG / ARCHIVE
    if not stat.S_ISREG(archive.lstat().st_mode) or digest(archive) != RELEASE_SHA256:
        raise LaunchError("public release checksum mismatch")
    with zipfile.ZipFile(archive) as z:
        for item in z.infolist():
            name = PurePosixPath(item.filename)
            if name.is_absolute() or not name.parts or ".." in name.parts:
                raise LaunchError("invalid release path")
            if name.parts[0] == "config":
                continue
            dest = APP.joinpath(*name.parts)
            if stat.S_ISLNK(item.external_attr >> 16):
                raise LaunchError("unexpected release symlink")
            if item.is_dir():
                dest.mkdir(parents=True, exist_ok=True)
                continue
            dest.parent.mkdir(parents=True, exist_ok=True)
            with z.open(item) as src, dest.open("wb") as out:
                for block in iter(lambda: src.read(256 * 1024), b""):
                    out.write(block)
            dest.chmod(0o700 if item.external_attr >> 16 & 0o111 else 0o600)
        core = json.loads(z.read("config/napcat.json"))
    core.update(fileLog=False, consoleLog=True, packetBackend="disable")
    create_settings(CONFIG / "napcat.json", core)
    current = json.loads((CONFIG / "napcat.json").read_text())
    if current.get("fileLog") is not False or current.get("consoleLog") is not True:
        raise LaunchError("core logging settings do not permit filtered-only logs")
    if current.get("packetBackend") != "disable":
        raise LaunchError("receive-only deployment expects optional packet backend disabled")
    web = CONFIG / "webui.json"
    if not web.exists():
        create_settings(web, {"host": "0.0.0.0", "port": 6099, "token": secrets.token_hex(32)})
    web_stat = web.lstat()
    if not stat.S_ISREG(web_stat.st_mode) or web_stat.st_size == 0 or web_stat.st_mode & 0o077:
        raise LaunchError("private WebUI settings are unavailable")


# Only these fixed labels may reach Docker. Upstream URLs, QR artwork, user IDs,
# credentials, and unrecognized messages are discarded before the logging driver.
EVENTS = (
    ("login risk or forced logout", ("异地登录", "强制下线", "风控验证")),
    ("login QR scanned", ("二维码已被扫描",)),
    ("login QR expired", ("二维码已过期",)),
    ("login QR ready", ("请扫描下面的二维码", "二维码已保存到")),
    ("login QR mode selected", ("将使用二维码登录方式",)),
    ("Chromium namespace error", ("failed to move to new namespace",)),
    ("application SIGTRAP", ("sigtrap", "trace/breakpoint trap")),
    ("permission denied", ("permission denied", "eacces")),
    ("operation not permitted", ("operation not permitted",)),
    ("read-only filesystem", ("read-only file system", "erofs")),
    ("missing application module", ("cannot find module", "err_module_not_found")),
    ("missing shared library", ("error while loading shared libraries",)),
    ("display unavailable", ("cannot open display", "xvfb failed to start")),
    ("application segmentation fault", ("segmentation fault",)),
)


def log_event(line):
    line = line.casefold()
    for label, phrases in EVENTS:
        if any(phrase in line for phrase in phrases):
            return label
    return None


def run():
    status = dict(row.split(":", 1) for row in Path("/proc/self/status").read_text().splitlines() if ":" in row)
    if (os.geteuid(), os.getegid()) != (1000, 1000) or int(status["CapEff"], 16) != 0:
        raise LaunchError("unexpected runtime identity")
    if status["NoNewPrivs"].strip() != "1" or status["Seccomp"].strip() != "2":
        raise LaunchError("expected process confinement is unavailable")
    os.umask(0o077)
    unpack()
    runtime = Path("/tmp/napcat-runtime")
    runtime.mkdir(mode=0o700, exist_ok=True)
    env = dict(os.environ, HOME="/app", XDG_RUNTIME_DIR=str(runtime),
               XDG_CACHE_HOME="/tmp/napcat-cache", XDG_STATE_HOME="/tmp/napcat-state")
    print("public release ready; starting QQ as uid 1000", flush=True)
    child = subprocess.Popen([
        "/usr/bin/dbus-run-session", "--", "/usr/bin/xvfb-run", "-a", "-s",
        "-screen 0 1080x760x16 +extension GLX +render -nolisten tcp",
        "/opt/QQ/qq", "--no-sandbox",
    ], cwd=APP, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
       stderr=subprocess.STDOUT, start_new_session=True)

    def stop(signum, _frame):
        try:
            os.killpg(child.pid, signum)
        except ProcessLookupError:
            pass

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    with child.stdout:
        for raw in child.stdout:
            event = log_event(raw.decode("utf-8", errors="replace"))
            if event:
                print(event, flush=True)
    code = child.wait()
    print("QQ launcher exit status " + str(code), flush=True)
    return 128 - code if code < 0 else code


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--prepare", type=Path)
    options = parser.parse_args()
    try:
        if options.prepare:
            prepare(options.prepare)
        else:
            sys.exit(run())
    except (LaunchError, OSError, ValueError, RuntimeError, subprocess.SubprocessError, zipfile.BadZipFile) as err:
        message = str(err) if isinstance(err, LaunchError) else type(err).__name__
        print("NapCat initialization failed: " + message, flush=True)
        sys.exit(1)
STONEHOUSE_NAPCAT_EOF
cat > "$DIR/bind-qq-account.py" <<'STONEHOUSE_BIND_EOF'
#!/usr/bin/env python3
"""Pin the existing private receiver to its verified secondary QQ. Run in the Guangzhou deployment."""
import hmac
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

DEFAULT_DIR = Path('/opt/stonehouse-edge')
FIELD = 'STONEHOUSE_QQ_ACCOUNT_ID'
# All credentials stay in the existing edge container. Capture the numeric response privately.
PROBE = """
const socket = new WebSocket('ws://127.0.0.1:3001?access_token=' + encodeURIComponent(process.env.NAPCAT_WS_TOKEN));
const stop = code => { socket.close(); process.exit(code); };
const timer = setTimeout(() => stop(1), 8000);
socket.onopen = () => socket.send(JSON.stringify({action:'get_status',params:{},echo:'state'}));
socket.onmessage = e => {
  const r = JSON.parse(e.data);
  if (r.echo === 'state') {
    if (r.status !== 'ok' || r.data?.online !== true) return stop(1);
    socket.send(JSON.stringify({action:'get_login_info',params:{},echo:'identity'}));
  }
  if (r.echo === 'identity') {
    if (r.status !== 'ok') return stop(1);
    clearTimeout(timer);
    process.stdout.write(String(r.data?.user_id), () => stop(0));
  }
};
socket.onerror = () => stop(1);
"""


def env_field(lines, name):
    values = [line.partition('=')[2] for line in lines if line.startswith(name + '=')]
    if len(values) > 1:
        raise ValueError()
    return values[0] if values else None


def verify_and_pin(directory, probe, require_existing=False):
    env = directory / '.env'
    original = env.read_bytes()
    lines = original.decode().splitlines()
    token = env_field(lines, 'NAPCAT_WS_TOKEN')
    if not token or env.is_symlink() or env.stat().st_mode & 0o077:
        raise ValueError()
    matches = []
    for path in (directory / 'napcat/config').glob('onebot11*.json'):
        conf = json.loads(path.read_text())
        for endpoint in conf.get('network', {}).get('websocketServers', []):
            if endpoint.get('enable') is True and str(endpoint.get('port')) == '3001':
                match = re.fullmatch(r'onebot11_([1-9][0-9]{4,11})\.json', path.name)
                if not match or endpoint.get('name') != 'Stone House QQ' or not hmac.compare_digest(endpoint.get('token', ''), token):
                    raise ValueError()
                matches.append(match[1])
    if len(matches) != 1 or probe(directory) != matches[0]:
        raise ValueError()
    account = matches[0]
    existing = env_field(lines, FIELD)
    if existing is not None:
        if existing != account:
            raise ValueError()
        return
    if require_existing:
        raise ValueError()
    # Preserve other settings byte-for-byte and the original ownership. Atomic, private update.
    with tempfile.NamedTemporaryFile(dir=directory, delete=False) as out:
        tmp = Path(out.name)
        try:
            meta = env.stat()
            os.fchown(out.fileno(), meta.st_uid, meta.st_gid)
            out.write(original + (b'' if original.endswith(b'\n') else b'\n') + f'{FIELD}={account}\n'.encode())
            out.flush()
            os.fsync(out.fileno())
            if env.read_bytes() != original:
                raise ValueError()
            os.replace(tmp, env)
        finally:
            tmp.unlink(missing_ok=True)


def probe(directory):
    process = subprocess.run(['docker', 'compose', 'exec', '-T', 'edge', 'node', '--input-type=module', '-e', PROBE],
                             cwd=directory, capture_output=True, timeout=12, check=True)
    return process.stdout.decode().strip()


if __name__ == '__main__':
    try:
        verify_and_pin(DEFAULT_DIR, probe)
    except Exception:
        sys.exit('QQ 账号绑定未通过。请私下核对已授权的小号、唯一启用的 3001 配置、运行中的节点和 .env 权限。')
    print('已核对授权小号绑定。')
STONEHOUSE_BIND_EOF
chmod 0644 "$DIR/agent.mjs" "$DIR/compose.yaml" "$DIR/napcat-start.py" "$DIR/bind-qq-account.py"
if [ -f "$DIR/.env" ] && ! grep -q '^STONEHOUSE_QQ_ACCOUNT_ID=' "$DIR/.env"; then
  # Before any service restart, privately match the existing receiver to its sole configured QQ.
  python3 "$DIR/bind-qq-account.py"
fi

say "SSH 隧道：广州 → 新加坡工作台 127.0.0.1:5175"
install -d -m 0700 "$DIR/ssh"
[ -f "$DIR/ssh/id_ed25519" ] || ssh-keygen -q -t ed25519 -N '' -C stonehouse-edge-gz -f "$DIR/ssh/id_ed25519"
if [ ! -s "$DIR/ssh/known_hosts" ]; then
  ssh-keyscan -t ed25519 "$SG_HOST" 2>/dev/null > "$DIR/ssh/known_hosts" || true
  if [ ! -s "$DIR/ssh/known_hosts" ]; then
    rm -f "$DIR/ssh/known_hosts"
    echo "连不上新加坡 $SG_HOST:22。请在新加坡实例的防火墙放行来自广州服务器公网 IP 的 22 端口，再重新运行本脚本。"
    exit 1
  fi
fi
printf '%s\n' \
  '[Unit]' \
  'Description=Stone House edge tunnel to the Singapore workbench' \
  'After=network-online.target' \
  'Wants=network-online.target' \
  '' \
  '[Service]' \
  "ExecStart=/usr/bin/ssh -NT -o BatchMode=yes -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$DIR/ssh/known_hosts -i $DIR/ssh/id_ed25519 -L 127.0.0.1:5175:127.0.0.1:5175 $TUNNEL_USER@$SG_HOST" \
  'Restart=always' \
  'RestartSec=10' \
  'NoNewPrivileges=yes' \
  'ProtectSystem=strict' \
  'ProtectHome=yes' \
  'PrivateTmp=yes' \
  '' \
  '[Install]' \
  'WantedBy=multi-user.target' > /etc/systemd/system/stonehouse-tunnel.service
systemctl daemon-reload
systemctl enable stonehouse-tunnel >/dev/null 2>&1
systemctl restart stonehouse-tunnel

if [ ! -f "$DIR/.env" ]; then
  # 令牌优先从 $DIR/edge-token 读取：在 Mac 上用管道直接写入，不经过屏幕和剪贴板：
  #   deploy/edge-token.sh token <节点 ID> | ssh stone-house-gz "sudo sh -c 'umask 077; mkdir -p $DIR; cat > $DIR/edge-token'"
  # 文件里可以是 edge-token.sh 的完整输出，这里只取出 she_ 开头的令牌。没有文件时才在终端询问。
  if [ -s "$DIR/edge-token" ]; then
    say "读取节点令牌（$DIR/edge-token）"
    EDGE_TOKEN=$(grep -o 'she_[A-Za-z0-9_-]\{20,\}' "$DIR/edge-token" | tail -n 1 || true)
  else
    say "填写节点令牌"
    echo "在 Mac 项目根目录运行 deploy/edge-token.sh create qq，把输出的 she_ 开头的令牌粘贴到这里（输入不会显示）："
    read -rs RAW_TOKEN; echo
    EDGE_TOKEN=$(printf '%s' "$RAW_TOKEN" | grep -o 'she_[A-Za-z0-9_-]\{20,\}' | tail -n 1 || true)
    unset RAW_TOKEN
  fi
  if [ -z "$EDGE_TOKEN" ]; then
    echo "没有找到 she_ 开头的节点令牌。请用上面注释里的管道命令写入 $DIR/edge-token 后重新运行本脚本。"
    exit 1
  fi
  say "填写已获准接收消息的小号 QQ 号（输入不会显示）"
  read -rs QQ_ACCOUNT; echo
  [[ "$QQ_ACCOUNT" =~ ^[1-9][0-9]{4,11}$ ]] || { echo "QQ 小号格式无效"; exit 1; }
  WS_TOKEN=$(openssl rand -hex 24)
  umask 077
  printf 'STONEHOUSE_URL=http://localhost:5175\nSTONEHOUSE_EDGE_TOKEN=%s\nNAPCAT_WS_TOKEN=%s\nSTONEHOUSE_QQ_ACCOUNT_ID=%s\n' "$EDGE_TOKEN" "$WS_TOKEN" "$QQ_ACCOUNT" > "$DIR/.env"
  chmod 0600 "$DIR/.env"
  unset EDGE_TOKEN
  rm -f "$DIR/edge-token"
fi

say "准备镜像并启动"
cd "$DIR"
# 本机已有的镜像直接使用（例如从新加坡经 Mac 转运过来的）；缺的才用 docker pull（走腾讯云镜像加速）。
for img in $(docker compose config --images); do
  docker image inspect "$img" >/dev/null 2>&1 && continue
  if ! docker pull "$img"; then
    echo "镜像 $img 拉取失败。可在新加坡拉取后经 Mac 转运（见 docs/edge-bridge.md「镜像拉不下来」），再重新运行本脚本。"
    exit 1
  fi
done
python3 "$DIR/napcat-start.py" --prepare "$DIR"
docker compose up -d --pull never

say "请核对新加坡主机指纹（应与 Mac 上 ssh-keygen -lF $SG_HOST 显示的 ED25519 指纹一致）"
ssh-keygen -lf "$DIR/ssh/known_hosts"
say "接下来"
cat <<NEXT_STEPS
0) 授权隧道（只需一次，在 Mac 的项目根目录）：
     ssh stone-house-gz 'sudo cat $DIR/ssh/id_ed25519.pub' | deploy/edge-authorize.sh
   然后在广州查看：sudo systemctl status stonehouse-tunnel   （应为 active (running)）
1) 打开 NapCat 页面：在 Mac 上 ssh -L 6099:127.0.0.1:6099 stone-house-gz
   浏览器访问 http://127.0.0.1:6099/webui
   WebUI 密码由本人在广州终端查看：sudo python3 -c 'import json; print(json.load(open("$DIR/napcat/config/webui.json"))["token"])'
2) 用手机 QQ 扫码登录。
3) 在 NapCat「网络配置」新建「WebSocket 服务器」：
     主机 0.0.0.0　端口 3001　消息格式 array　开启「上报自身消息」
     OneBot Token 由本人在广州终端查看：sudo sed -n 's/^NAPCAT_WS_TOKEN=//p' $DIR/.env
4) 查看节点日志：sudo docker compose -f $DIR/compose.yaml logs -f edge
   出现 "napcat connected" 和 "state":"online" 即接通。
NEXT_STEPS
