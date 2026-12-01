import type { AppConfig } from '../src/config.js';

export const chatConfig: Partial<AppConfig> = {
  ai: { provider: 'deepseek', model: 'deepseek-flash', deepseekApiKey: 'synthetic-pi-fixture', effort: 'low', timeoutMs: 5000 },
};

export type ChatCall = { name: string; args: Record<string, unknown> };
type ChatReply = string | ChatCall;
type WireRequest = {
  stream: boolean;
  messages: Array<{ role: string; content: unknown; tool_call_id?: string }>;
  tools: Array<{ function: { name: string } }>;
};

/** Exercise the real Pi provider and event stream, with no network or model credentials. */
export function chatFixture(answer: (request: WireRequest) => ChatReply | Promise<ChatReply>) {
  const calls: WireRequest[] = [];
  const deepseekFetch: typeof fetch = async (_url, init) => {
    const request: WireRequest = JSON.parse(String(init?.body));
    calls.push(request);
    if (!request.stream || !request.tools?.length) throw Error('Expected native streaming tool protocol');
    const reply = await answer(request);
    const tool = typeof reply !== 'string';
    const metadata = { id: 'synthetic-chat-' + calls.length, object: 'chat.completion.chunk', created: 1, model: 'deepseek-flash' };
    const frame = (value: object) => 'data: ' + JSON.stringify({ ...metadata, ...value }) + '\n\n';
    const delta = tool
      ? { tool_calls: [{ index: 0, id: 'call_' + calls.length, type: 'function', function: { name: reply.name, arguments: JSON.stringify(reply.args) } }] }
      : { content: reply };
    const body = frame({ choices: [{ index: 0, delta: { role: 'assistant', ...delta }, finish_reason: null }] })
      + frame({ choices: [{ index: 0, delta: {}, finish_reason: tool ? 'tool_calls' : 'stop' }],
        usage: { prompt_tokens: 90, completion_tokens: 12, total_tokens: 102 } }) + 'data: [DONE]\n\n';
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
  };
  return { calls, deepseekFetch };
}

export const changes = (name: string, args: Record<string, unknown>): ChatCall =>
  ({ name: 'propose_changes', args: { changes: [{ name, args }] } });
