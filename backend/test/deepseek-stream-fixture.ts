const model = 'deepseek-flash';
export type ToolCall = { name: string; args: Record<string, unknown> };
export type DeepSeekWire = {
  stream?: boolean;
  messages: { role: string; content: string | { type: string; text?: string }[] }[];
  tools?: { function: { name: string } }[];
};

export const donePacket = 'data: [DONE]\n\n';

export function deepSeekPacket(delta: object, finish: string | null = null) {
  return 'data: ' + JSON.stringify({ id: 'chatcmpl-fixture', object: 'chat.completion.chunk', created: 1, model,
    choices: [{ index: 0, delta, finish_reason: finish }],
    ...(finish && { usage: { prompt_tokens: 60, completion_tokens: 20, total_tokens: 80, prompt_cache_hit_tokens: 12 } }),
  }) + '\n\n';
}

export function deepSeekReply(calls: ToolCall[], reply: string) {
  const tool_calls = calls.map(({ name, args }, index) => ({ index, id: 'call_' + index, type: 'function',
    function: { name, arguments: JSON.stringify(args) } }));
  const delta = calls.length ? { role: 'assistant', tool_calls } : { role: 'assistant', content: reply };
  return new Response(deepSeekPacket(delta) + deepSeekPacket({}, calls.length ? 'tool_calls' : 'stop') + donePacket,
    { headers: { 'content-type': 'text/event-stream' } });
}

export function deepSeekMessage(wire: DeepSeekWire, role = 'user') {
  return wire.messages.filter(m => m.role === role).map(m => typeof m.content === 'string' ? m.content : m.content?.map(p => p.text ?? '').join('')).join('\n');
}
