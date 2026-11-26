import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearResourceCache, invalidate, LiveContext, useResource } from './api';
import { SessionGate } from './Session';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function ResourceProbe({ path, freshOnly }: { path: string; freshOnly?: boolean }) {
  const res = useResource<{ value: string }>(path, { freshOnly });
  if (res.loading) return <div>loading</div>;
  return <div>{res.data?.value ?? 'empty'}</div>;
}

describe('useResource in-memory SWR cache & domain-scoped invalidation', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    clearResourceCache();
  });

  it('renders cached data immediately on remount without touching web storage and revalidates in background (SWR)', async () => {
    let calls = 0;
    let resolveSecond: ((res: Response) => void) | undefined;
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      calls++;
      if (calls === 1) return jsonResponse({ value: 'snap-1' });
      return new Promise<Response>(resolve => { resolveSecond = resolve; });
    });

    const { unmount } = render(
      <LiveContext value={{ ownerId: 'owner-1', localSimulation: false }}>
        <ResourceProbe path="/v1/today" />
      </LiveContext>,
    );
    expect(await screen.findByText('snap-1')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    unmount();

    render(
      <LiveContext value={{ ownerId: 'owner-1', localSimulation: false }}>
        <ResourceProbe path="/v1/today" />
      </LiveContext>,
    );
    // Synchronously hydrated from memory cache without loading flash while revalidating
    expect(screen.getByText('snap-1')).toBeInTheDocument();
    expect(screen.queryByText('loading')).toBeNull();
    await act(async () => { resolveSecond?.(jsonResponse({ value: 'snap-2' })); });
    expect(await screen.findByText('snap-2')).toBeInTheDocument();
  });

  it('refetches only affected domains on scoped invalidate() and ignores unrelated homelab heartbeats', async () => {
    let todayCalls = 0;
    let homelabCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/v1/today') return jsonResponse({ value: `today-${++todayCalls}` });
      if (url === '/v1/homelab/devices') return jsonResponse({ value: `hl-${++homelabCalls}` });
      return jsonResponse({});
    });

    render(
      <LiveContext value={{ ownerId: 'owner-1', localSimulation: false }}>
        <ResourceProbe path="/v1/today" />
        <ResourceProbe path="/v1/homelab/devices" />
      </LiveContext>,
    );
    expect(await screen.findByText('today-1')).toBeInTheDocument();
    expect(await screen.findByText('hl-1')).toBeInTheDocument();

    act(() => { invalidate(['homelab']); });
    expect(await screen.findByText('hl-2')).toBeInTheDocument();
    expect(todayCalls).toBe(1);

    act(() => { invalidate(['campus']); });
    expect(await screen.findByText('today-2')).toBeInTheDocument();
    expect(homelabCalls).toBe(2);
  });

  it('bypasses cache when freshOnly is true and clears cache on clearResourceCache()', async () => {
    let calls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ value: `fresh-${++calls}` }));

    const first = render(
      <LiveContext value={{ ownerId: 'owner-1', localSimulation: false }}>
        <ResourceProbe path="/v1/mail/m1" freshOnly />
      </LiveContext>,
    );
    expect(await screen.findByText('fresh-1')).toBeInTheDocument();
    first.unmount();

    const second = render(
      <LiveContext value={{ ownerId: 'owner-1', localSimulation: false }}>
        <ResourceProbe path="/v1/mail/m1" freshOnly />
      </LiveContext>,
    );
    expect(screen.getByText('loading')).toBeInTheDocument();
    expect(await screen.findByText('fresh-2')).toBeInTheDocument();
    second.unmount();

    // Verify clearResourceCache forces fresh load for normal resources too
    const third = render(
      <LiveContext value={{ ownerId: 'owner-1', localSimulation: false }}>
        <ResourceProbe path="/v1/today" />
      </LiveContext>,
    );
    expect(await screen.findByText('fresh-3')).toBeInTheDocument();
    third.unmount();

    clearResourceCache();
    render(
      <LiveContext value={{ ownerId: 'owner-1', localSimulation: false }}>
        <ResourceProbe path="/v1/today" />
      </LiveContext>,
    );
    expect(screen.getByText('loading')).toBeInTheDocument();
    expect(await screen.findByText('fresh-4')).toBeInTheDocument();
  });

  it('does not double-fetch on initial EventSource open, only on reconnect after error, and scopes homelab.device events', async () => {
    const listeners = new Map<string, Array<(event: MessageEvent<string>) => void>>();
    class FakeEventSource {
      readyState = 1;
      addEventListener(type: string, fn: (event: MessageEvent<string>) => void) {
        const list = listeners.get(type) ?? [];
        list.push(fn);
        listeners.set(type, list);
      }
      close() {}
    }
    vi.stubGlobal('EventSource', FakeEventSource);

    let todayCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/v1/auth/session') {
        return jsonResponse({ owner: { id: 'owner-1', displayName: 'Test' }, session: null, devAutoLogin: true });
      }
      if (url === '/v1/today') return jsonResponse({ value: `today-${++todayCalls}` });
      return jsonResponse({});
    });

    try {
      render(
        <SessionGate>
          <ResourceProbe path="/v1/today" />
        </SessionGate>,
      );
      expect(await screen.findByText('today-1')).toBeInTheDocument();

      // First SSE open should NOT trigger a redundant refetch
      await act(async () => {
        for (const fn of listeners.get('open') ?? []) fn(new MessageEvent('open'));
        await new Promise(r => setTimeout(r, 80));
      });
      expect(todayCalls).toBe(1);

      // Homelab heartbeat should NOT trigger a /v1/today refetch
      await act(async () => {
        for (const fn of listeners.get('homelab.device') ?? []) fn(new MessageEvent('homelab.device', { data: '{}' }));
        await new Promise(r => setTimeout(r, 80));
      });
      expect(todayCalls).toBe(1);

      // Reconnect after stream error SHOULD trigger a catch-up refetch
      await act(async () => {
        for (const fn of listeners.get('error') ?? []) fn(new MessageEvent('error'));
        for (const fn of listeners.get('open') ?? []) fn(new MessageEvent('open'));
      });
      await waitFor(() => expect(screen.getByText('today-2')).toBeInTheDocument());
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
