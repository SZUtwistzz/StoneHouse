// Start the actual receiver CLI with an in-memory bridge and OneBot. No network IO.
import assert from 'node:assert/strict';

const online = Promise.withResolvers();
const sample = 'Synthetic receiver test';
const sends = [];
const results = {};

globalThis.WebSocket = class {
  readyState = 1;

  constructor() {
    queueMicrotask(() => this.onopen());
  }

  send(frame) {
    const { action, params, echo } = JSON.parse(frame);
    const replies = { get_status: { online: true }, get_login_info: { user_id: 99999 } };
    if (action.startsWith('send_')) {
      sends.push({ action, params });
      replies[action] = { message_id: 42 };
    }
    const response = { echo, status: action in replies ? 'ok' : 'failed', data: replies[action] };
    queueMicrotask(() => this.onmessage({ data: JSON.stringify(response) }));
  }
};

globalThis.fetch = async (url, options) => {
  const { pathname } = new URL(url);
  if (pathname === '/v1/bridge/status') {
    if (JSON.parse(options.body).channels[0].state === 'online') online.resolve();
    return Response.json({});
  }
  if (pathname === '/v1/bridge/commands' && !results.direct) {
    await online.promise;
    return Response.json({ commands: ['direct', 'group'].map(chatType => ({
      id: chatType, kind: 'send', channel: 'qq',
      payload: { chatType, conversationExternalId: chatType === 'direct' ? '10001' : '20002', text: sample },
    })) });
  }
  for (const kind of ['direct', 'group']) {
    if (pathname !== `/v1/bridge/commands/${kind}/result`) continue;
    results[kind] = JSON.parse(options.body);
    if (results.direct && results.group) setImmediate(() => {
      assert.equal(results.direct.outcome, 'accepted');
      assert.equal(results.direct.externalMessageId, '42');
      assert.equal(results.group.outcome, 'rejected');
      assert.equal(results.group.code, 'SEND_SCOPE_NOT_ALLOWED');
      assert.deepEqual(sends, [{ action: 'send_private_msg',
        params: { user_id: 10001, message: [{ type: 'text', data: { text: sample } }] } }]);
      console.log('Verified one private send and zero group sends');
      process.exit(0);
    });
    return Response.json({});
  }
  return new Promise(() => {}); // Other long polls are idle for this case.
};
