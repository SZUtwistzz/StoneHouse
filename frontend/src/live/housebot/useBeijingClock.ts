import { useEffect, useMemo, useState } from 'react';
import { toBeijingParts } from '../../utils/dateTime';
import { type Get, useResource } from '../api';

/** The workbench clock in Beijing time (the demo workbench pins it), ticking once a minute. Display only. */
export function useBeijingClock() {
  const today = useResource<Get<'/v1/today'>>('/v1/today');
  const serverNow = (today.data as { now?: string } | undefined)?.now;
  const offset = useMemo(() => {
    const at = Date.parse(serverNow ?? '');
    return Number.isFinite(at) ? at - Date.now() : 0;
  }, [serverNow]);
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setTick(n => n + 1), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const now = Date.now() + offset;
  const parts = toBeijingParts(now);
  return { now, hour: parts?.hour ?? 12, dateKey: parts?.dateKey ?? '' };
}
