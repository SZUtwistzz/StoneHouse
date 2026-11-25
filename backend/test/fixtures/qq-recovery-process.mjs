// Synthetic worker used by the regression with real OS process loss. No platform connection.
import { createAgent } from '../../../deploy/edge/agent.mjs';
let tunnel = true;
let agent;
let base;
const event = id => ({ post_type: 'message', message_type: 'private', self_id: 99999,
  user_id: 10001, message_id: id, time: base + id, message: '测试消息', sender: { nickname: '测试' } });
process.on('message', async cmd => {
  try {
    if (cmd.action === 'init') {
      base = cmd.time;
      const onebot = { connected: true, async call(action, params) {
        if (action === 'get_status') return { status: 'ok', data: { online: true } };
        if (action === 'get_login_info') return { status: 'ok', data: { user_id: 99999 } };
        if (action !== 'get_friend_msg_history' || params.user_id !== 10001) throw Error('unexpected platform request');
        return { status: 'ok', data: { messages: [event(2), event(1)] } };
      }};
      agent = createAgent({ server: cmd.server, token: cmd.token, accountId: '99999', onebot, fetchImpl(url, options) {
        if (!tunnel) throw Error('synthetic tunnel outage');
        return fetch(url, options);
      }});
      await agent.checkLogin();
    }
    if (cmd.action === 'disconnect') tunnel = false;
    if (cmd.action === 'event') agent.onEvent(event(cmd.id));
    if (cmd.action === 'flush') await agent.flushOnce();
    process.send({ ok: true, queued: agent.queue.length });
  } catch {
    process.send({ ok: false, queued: agent?.queue.length });
  }
});
