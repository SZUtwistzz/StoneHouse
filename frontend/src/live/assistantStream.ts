import type { paths } from '../../../contracts/api-types';
import { apiResponseError, ApiError, invalidate, write } from './api';
import type { OutgoingTurn, TurnResponse } from './assistantChatState';

const streamPath = '/v1/ai/assistant/turn/stream';
type TurnEvent = paths[typeof streamPath]['post']['responses'][200]['content']['text/event-stream'];
/**
 * Everything before the receipt: progress lines, thinking, process steps, the plan and answer text. `segment_break`
 * starts the next bubble of the same reply, `timeline_event` places a pill between bubbles and `plan` replaces the list.
 */
export type TurnUpdate = Extract<TurnEvent, { type: 'progress' | 'delta' | 'thinking' | 'tool_start' | 'tool_end' | 'segment_break' | 'timeline_event' | 'plan' }>;
const updates = new Set<string>(['progress', 'delta', 'thinking', 'tool_start', 'tool_end', 'segment_break', 'timeline_event', 'plan']);

export async function streamAssistantTurn(request: OutgoingTurn, signal: AbortSignal, update: (event: TurnUpdate) => void): Promise<TurnResponse> {
  let response: Response;
  try {
    response = await fetch(streamPath, { method: 'POST', credentials: 'same-origin', cache: 'no-store', signal,
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', 'Idempotency-Key': request.key },
      body: JSON.stringify(request.body) });
  } catch {
    signal.throwIfAborted();
    throw new ApiError(0, '连接中断，回复还没收到。');
  }
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    if (response.status === 404 && body?.error?.code === 'ROUTE_NOT_FOUND')
      return write<TurnResponse>('POST', '/v1/ai/assistant/turn', request.body, { key: request.key, signal });
    throw apiResponseError(streamPath, response.status, body?.error);
  }
  if (!response.body || !response.headers.get('content-type')?.startsWith('text/event-stream'))
    throw new ApiError(502, '这次没有收到完整回复。');

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      pending += decoder.decode(value, { stream: true });
      for (let boundary = /\r?\n\r?\n/.exec(pending); boundary; boundary = /\r?\n\r?\n/.exec(pending)) {
        const frame = pending.slice(0, boundary.index);
        pending = pending.slice(boundary.index + boundary[0].length);
        const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
        if (!data) continue;
        const event: TurnEvent = JSON.parse(data);
        if (event.type === 'final') {
          invalidate();
          return event.response;
        }
        if (event.type === 'error') throw apiResponseError(streamPath, event.status, event);
        if (updates.has(event.type)) update(event as TurnUpdate);
      }
      if (pending.length > 512_000) break;
    }
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof ApiError) throw error;
  } finally {
    void reader.cancel().catch(() => {});
  }
  throw new ApiError(0, '连接中断，回复还没收到。');
}
