import { expect } from 'vitest';
import type { TestApp } from './helpers.js';

/** Verify the completed original task and the stored revision without submitting an owner action. */
export async function expectDelivered(app: TestApp, taskId: string) {
  const detail = (await app.get('/v1/assistant/tasks/' + taskId)).body.assignment;
  expect(detail.state).toBe('done');
  expect(detail.candidate).toBeNull();
  expect(detail.revisions.length).toBeGreaterThan(0);
}
