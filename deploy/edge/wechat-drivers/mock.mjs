// 模拟微信驱动：用于自动化测试和本机全链路演练，不连接任何微信服务器。
// 与真实驱动遵守同一份契约（见 README.md）。newMsgId 故意使用超过 2^53 的整数串，
// 用来证明全链路没有把 64 位 ID 当成 JavaScript Number 处理。

import { DriverError } from './driver-error.mjs';

export function createDriver(env = {}) {
  return new MockDriver({ self: env.STONEHOUSE_WECHAT_WXID ?? 'wxid_mock_self', nickname: '模拟小号' });
}

export class MockDriver {
  constructor({ self = 'wxid_mock_self', nickname = '模拟小号', baseId = 7_300_000_000_000_000_000n } = {}) {
    this.selfId = self;
    this.nickname = nickname;
    this.next = baseId;
    this.handlers = null;
    this.status = 'starting';
    /** 平台上真正出现的消息（含本人发出的），供测试同时断言本地记录与实际投递。 */
    this.platform = [];
    this.contacts = new Map();
    this.failNext = null;
    this.echoOwnSends = false;
  }

  self() {
    return this.status === 'online' ? this.selfId : null;
  }

  async start(handlers) {
    this.handlers = handlers;
    this.setStatus('online');
  }

  setStatus(status) {
    this.status = status;
    this.handlers?.onStatus(status, { nickname: this.nickname });
  }

  newId() {
    this.next += 1n;
    return this.next.toString();
  }

  /** 模拟平台推来一条原始事件（RawEvent）。 */
  emit(raw) {
    const ev = { newMsgId: this.newId(), createTime: Math.floor(Date.now() / 1000), ...raw };
    this.platform.push(ev);
    this.handlers?.onEvent(ev);
    return ev;
  }

  /** 下一次 sendText 的行为：'offline' | 'rejected' | 'risk' | 'timeout' | 'lost'（发出但不返回）。 */
  failNextSend(kind) {
    this.failNext = kind;
  }

  async sendText(to, text) {
    const mode = this.failNext;
    this.failNext = null;
    if (this.status !== 'online' || mode === 'offline') throw new DriverError('offline', 'driver offline');
    if (mode === 'rejected') throw new DriverError('rejected', '消息发送失败');
    if (mode === 'risk') throw new DriverError('risk', '账号存在异常，暂时无法发送');
    if (mode === 'timeout') throw new DriverError('timeout', 'driver timeout');
    const ev = { newMsgId: this.newId(), msgType: 1, from: this.selfId, to, content: text, createTime: Math.floor(Date.now() / 1000) };
    this.platform.push(ev);
    if (this.echoOwnSends) queueMicrotask(() => this.handlers?.onEvent(ev));
    if (mode === 'lost') throw new Error('socket hang up'); // 平台已收到，回执丢失
    return { newMsgId: ev.newMsgId, serverTime: ev.createTime * 1000 };
  }

  async findSent({ to, text, after }) {
    if (this.status !== 'online') throw new DriverError('offline', 'driver offline');
    const hit = this.platform.find((m) => m.from === this.selfId && m.to === to && m.content === text && m.createTime * 1000 >= after - 1000);
    return { found: hit ? { newMsgId: hit.newMsgId, at: hit.createTime * 1000 } : null, covered: true };
  }

  async getContact(id) {
    const name = this.contacts.get(id);
    return name ? { displayName: name } : null;
  }

  async logout() {
    this.setStatus('need_scan');
  }
}
