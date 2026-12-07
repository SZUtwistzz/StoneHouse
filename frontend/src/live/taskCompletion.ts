import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ApiError, write } from './api';
import { useOptionalAppStore } from '../store/AppStore';
import type { Task } from './WorkbenchShared';

type Completable = Pick<Task, 'id' | 'title' | 'completed' | 'version'>;
/** What this page last asked for; once the server answered, `version` is the version it saved. */
type Wish = { completed: boolean; version?: number };

/**
 * Ticking a to-do shows as done at once and saves in the background (optimistic UI). Completing one offers
 * 撤销 in the toast for its whole stay. If the save fails, the row goes back to how it was and a toast says so.
 * This covers only the owner's own done flag: deadlines, amounts and sends never go through here.
 */
export function useTaskCompletion(onConflict?: () => void) {
  const pushToast = useOptionalAppStore()?.pushToast;
  const [wishes, setWishes] = useState<Record<string, Wish>>({});
  const wishesRef = useRef(wishes);
  wishesRef.current = wishes;
  const inFlight = useRef(new Set<string>());

  const settle = useCallback((id: string, wish: Wish | null) => setWishes(prev => {
    const next = { ...prev };
    if (wish) next[id] = wish; else delete next[id];
    return next;
  }), []);

  /** The done flag to draw: the pending wish until the list read back carries the version the server saved. */
  const isCompleted = useCallback((task: Completable) => {
    const wish = wishes[task.id];
    if (!wish || (wish.version !== undefined && task.version >= wish.version)) return task.completed;
    return wish.completed;
  }, [wishes]);

  const toggle = useCallback(function toggle(task: Completable, undo = false) {
    if (inFlight.current.has(task.id)) return;
    const wish = wishesRef.current[task.id];
    const current = wish && !(wish.version !== undefined && task.version >= wish.version) ? wish.completed : task.completed;
    const version = Math.max(task.version, wish?.version ?? 0);
    const completed = !current;
    inFlight.current.add(task.id);
    settle(task.id, { completed });
    write<Task>('PATCH', '/v1/tasks/' + encodeURIComponent(task.id), { completed }, { version }).then(saved => {
      settle(task.id, { completed: saved.completed, version: saved.version });
      if (saved.completed && !undo) {
        pushToast?.(`已完成「${saved.title}」`, 'ok', {
          action: { label: '撤销', run: () => toggle({ ...saved }, true) },
        });
      }
    }, (cause: unknown) => {
      settle(task.id, null);
      if (cause instanceof ApiError && cause.status === 412) {
        pushToast?.('这条待办刚在别处改过，已换成最新状态', 'warn');
        onConflict?.();
      } else {
        pushToast?.(`「${task.title}」没有保存，已恢复原样`, 'danger');
      }
    }).finally(() => inFlight.current.delete(task.id));
  }, [onConflict, pushToast, settle]);

  return { isCompleted, toggle };
}

/**
 * Keeps a row that was just ticked in its old place for a moment, checked and struck through, before it
 * leaves the list, so the eye sees what happened instead of a row vanishing. `others` holds where it went.
 */
export function useSettlingRows<T extends { id: string }>(shown: T[], others: T[], holdMs = 650) {
  const [held, setHeld] = useState<string[]>([]);
  const slots = useRef(new Map<string, number>());
  const timers = useRef(new Map<string, number>());

  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach(timer => window.clearTimeout(timer));
  }, []);

  const hold = useCallback((id: string) => {
    window.clearTimeout(timers.current.get(id));
    setHeld(prev => prev.includes(id) ? prev : [...prev, id]);
    timers.current.set(id, window.setTimeout(() => {
      timers.current.delete(id);
      setHeld(prev => prev.filter(item => item !== id));
    }, holdMs));
  }, [holdMs]);

  const rows = [...shown];
  for (const id of held) {
    if (rows.some(row => row.id === id)) continue;
    const row = others.find(item => item.id === id);
    if (row) rows.splice(Math.min(slots.current.get(id) ?? rows.length, rows.length), 0, row);
  }
  useLayoutEffect(() => { slots.current = new Map(rows.map((row, index) => [row.id, index])); });

  return { rows, hold };
}
