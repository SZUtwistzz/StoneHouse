import { fauxAssistantMessage, fauxToolCall, type TranscriptContext } from '@earendil-works/pi-ai';
import { z } from 'zod';
import { getConnectionRow } from '../../src/modules/connections/repo.js';
import { saveHeader } from '../../src/modules/mail/store.js';
import { createPiDriver } from '../../src/modules/personal-agent/pi.js';
import { assertDeliveryRuns } from '../../src/modules/personal-agent/materials-runs.js';
import { PersonalAgentRuntime } from '../../src/modules/personal-agent/runtime.js';
import type { Bench } from './harness.js';

export const hour = 3_600_000;
export const bj = (day: string, time: string) => Date.parse(day + 'T' + time + '+08:00');
export const turn = '/v1/ai/assistant/turn';
export const tool = (name: string, args: object) =>
  fauxAssistantMessage(fauxToolCall(name, z.record(z.string(), z.json()).parse(args)));
export const finish = (decision: object) => tool('finish_work', { decision });
export const job = (b: Bench, title: string, instruction: string, extra = {}) =>
  b.api('POST', '/v1/assistant/tasks', { title, instruction, ...extra }).then((r) => r.taskId as string);
export const detail = (b: Bench, id: string) => b.api('GET', '/v1/assistant/tasks/' + id).then((r) => r.assignment);
export function userInput(context: TranscriptContext) {
  const raw = context.messages.find((m) => m.role === 'user')?.content;
  const text = typeof raw === 'string' ? raw : raw?.flatMap((x) => (x.type === 'text' ? [x.text] : [])).join('');
  return JSON.parse(text ?? '{}');
}
export function frames(body: string): Array<{ type: string; [field: string]: any }> {
  return body
    .split('\n')
    .filter((x) => x.startsWith('data: '))
    .map((x) => JSON.parse(x.slice(6)));
}
export function mail(b: Bench, key: string, sender: string, body: string) {
  const connection = getConnectionRow(b.ctx, b.owner, 'conn_gmail');
  saveHeader(b.ctx, connection, {
    externalId: key,
    threadExternalId: key,
    fromName: '合成来件',
    fromEmail: sender,
    subject: '评测材料',
    preview: '请查看材料。',
    receivedAt: b.ctx.clock.now(),
    unread: true,
    attachments: [],
  });
  const row = b.ctx.db.get<{ id: string }>(
    'SELECT id FROM mail_messages WHERE owner_id=? AND connection_id=? AND external_id=?',
    [b.owner, connection.id, key],
  )!;
  b.ctx.db.run("UPDATE mail_messages SET body=?,body_state='cached' WHERE id=?", [body, row.id]);
  return '/email/' + row.id;
}
// Keep general daily reviews outside a task-specific scenario. The real task Pi, model,
// scheduling, leases, validation, connector reads and writes use their production paths.
export const tickTask = (b: Bench) =>
  new PersonalAgentRuntime(
    b.ctx,
    {
      review: async (_owner, input) => ({ nextReviewAt: input.now + 24 * hour, actions: [] }),
      execute: createPiDriver(b.ctx).execute,
    },
    { concurrency: 1, validateRuns: assertDeliveryRuns },
  ).tick();
