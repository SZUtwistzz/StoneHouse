import { useResource, type Get } from './api';

/** Server's Beijing `YYYY-MM-DDTHH:mm` (fixed at 13:40 in the local mock), for picker presets. Undefined while loading. */
export function useServerNow(): string | undefined {
  const clock = useResource<Get<'/v1/health'>>('/v1/health');
  const now = (clock.data as { now?: unknown } | null | undefined)?.now;
  return typeof now === 'string' && now.length >= 16 ? now.slice(0, 16) : undefined;
}
