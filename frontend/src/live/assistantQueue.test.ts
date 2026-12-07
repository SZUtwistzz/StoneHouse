import { describe, expect, it } from 'vitest';
import { EMPTY_QUEUE, nextQueued, QUEUE_MAX, queueReducer, restoreQueue, type PromptQueue, type QueuedTurn } from './assistantQueue';

const item = (key: string, message = key): QueuedTurn => ({ key, body: { message, route: '/housebot', conversationId: 'primary' }, quote: null });
const run = (...actions: Parameters<typeof queueReducer>[1][]) => actions.reduce(queueReducer, EMPTY_QUEUE);
const idle = { replying: false, awaitingConfirm: false };

describe('prompt queue', () => {
  it('sends in the order written, one at a time, never while a reply runs', () => {
    const queue = run({ type: 'add', item: item('a') }, { type: 'add', item: item('b') });
    expect(nextQueued(queue, { replying: true, awaitingConfirm: false })).toBeNull();
    expect(nextQueued(queue, idle)?.key).toBe('a');
    expect(nextQueued(queueReducer(queue, { type: 'remove', key: 'a' }), idle)?.key).toBe('b');
  });

  it('keeps one entry per key and stops at the limit', () => {
    let queue: PromptQueue = run({ type: 'add', item: item('a') }, { type: 'add', item: item('a') });
    expect(queue.items).toHaveLength(1);
    for (let i = 0; i < QUEUE_MAX + 2; i++) queue = queueReducer(queue, { type: 'add', item: item('k' + i) });
    expect(queue.items).toHaveLength(QUEUE_MAX);
  });

  it('holds after a stop until resumed, and a recovered retry does not lift a stop', () => {
    const held = run({ type: 'add', item: item('a') }, { type: 'hold', reason: 'stopped' }, { type: 'recovered' });
    expect(held.held).toBe('stopped');
    expect(nextQueued(held, idle)).toBeNull();
    expect(nextQueued(queueReducer(held, { type: 'resume' }), idle)?.key).toBe('a');
  });

  it('lifts a failure hold once the retried reply goes through', () => {
    const failed = run({ type: 'add', item: item('a') }, { type: 'hold', reason: 'failed' });
    expect(nextQueued(failed, idle)).toBeNull();
    expect(queueReducer(failed, { type: 'recovered' }).held).toBeNull();
  });

  it('waits while a preview waits for the owner', () => {
    expect(nextQueued(run({ type: 'add', item: item('a') }), { replying: false, awaitingConfirm: true })).toBeNull();
  });

  it('does not hold an empty queue, and drops the hold with the last message', () => {
    expect(run({ type: 'hold', reason: 'stopped' }).held).toBeNull();
    const emptied = run({ type: 'add', item: item('a') }, { type: 'hold', reason: 'stopped' }, { type: 'remove', key: 'a' });
    expect(emptied).toEqual(EMPTY_QUEUE);
    // So a message queued during the next reply goes out after it, rather than waiting on an old stop.
    expect(nextQueued(queueReducer(emptied, { type: 'add', item: item('b') }), idle)?.key).toBe('b');
  });

  it('restores a reloaded tab held, and ignores anything malformed', () => {
    const restored = restoreQueue([item('a'), { key: 'x' }, null, { key: 'y', body: { message: '   ' } }, item('b')]);
    expect(restored.items.map(entry => entry.key)).toEqual(['a', 'b']);
    expect(restored.held).toBe('stopped');
    expect(restoreQueue(undefined)).toEqual(EMPTY_QUEUE);
    expect(restoreQueue([])).toEqual(EMPTY_QUEUE);
  });
});
