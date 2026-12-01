import { expect } from 'vitest';
import type { TestApp } from './helpers.js';

/** Exercise the same versioned preview/confirm flow used by the owner in the task detail. */
export async function confirmCandidate(app: TestApp, taskId: string) {
  const base = '/v1/assistant/tasks/' + taskId;
  const draft = (await app.get(base)).body.assignment.candidate;
  expect(draft?.status).toBe('ready');
  const result = await app.send('POST', base + '/candidates/' + draft.id, {
    action: 'confirm',
    version: draft.version,
  });
  expect(result.status).toBe(200);
}
