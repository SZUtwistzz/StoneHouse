import { toBeijingParts } from '../utils/dateTime';

export type HistoryGroup<T> = { label: '今天' | '昨天' | '更早'; items: T[] };

/** Display-only bucketing of conversations by Beijing calendar date; `now` is the workbench clock. */
export function groupByBeijingDay<T extends { updatedAt: string }>(items: T[], now: string | number): HistoryGroup<T>[] {
  const today = toBeijingParts(now)?.dateKey;
  const yesterday = toBeijingParts(new Date(new Date(now).getTime() - 86_400_000).toISOString())?.dateKey;
  const groups: HistoryGroup<T>[] = [{ label: '今天', items: [] }, { label: '昨天', items: [] }, { label: '更早', items: [] }];
  for (const item of items) {
    const day = toBeijingParts(item.updatedAt)?.dateKey;
    groups[day === today ? 0 : day === yesterday ? 1 : 2]!.items.push(item);
  }
  return groups.filter(group => group.items.length);
}
