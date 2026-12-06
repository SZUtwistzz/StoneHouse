import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DayMap, type DayMapProps } from '../components/footprints/FootprintMap';
import { DayMap as DayMapHost } from '../components/footprints/FootprintMapHost';
import type { LngLat } from '../components/footprints/draw';
import type { Get } from '../live/api';
import daySample from '../../../contracts/samples/28-footprints-day.json';

vi.mock('../components/viz/webgl', () => ({ canWebGL: () => true }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('starts with a Shenzhen overview and fits the first route received for the same day', async () => {
  const setBounds = vi.fn<(bounds: Bounds, immediately?: boolean, avoid?: number[]) => void>();
  const setFitView = vi.fn();
  class Bounds {
    constructor(readonly southwest: LngLat, readonly northeast: LngLat) {}
  }
  class Polyline { setOptions() {} }
  class Marker {
    on() {}
    getContent() { return null; }
  }
  vi.stubGlobal('AMap', {
    Map: class {
      on(_event: string, listener: () => void) { listener(); }
      add() {}
      remove() {}
      destroy() {}
      setBounds = setBounds;
      setFitView = setFitView;
    },
    Bounds, Polyline, Marker,
  });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const props: DayMapProps = {
    day: { date: '2026-11-19', isToday: true, track: { segments: [], bbox: null }, stays: [], halos: [] },
    focus: null,
    label: '深圳地图',
    onPickStay: () => {},
  };
  const config = { provider: 'amap', key: 'test', style: '', serviceHost: '' } as const;
  const view = render(<DayMap {...props} config={config} />);
  await waitFor(() => expect(setBounds).toHaveBeenCalledTimes(1));
  const [[bounds]] = setBounds.mock.calls;
  expect(bounds.southwest[0]).toBeCloseTo(113.72, 1);
  expect(bounds.southwest[1]).toBeCloseTo(22.40, 1);
  expect(bounds.northeast[0]).toBeCloseTo(114.64, 1);
  expect(bounds.northeast[1]).toBeCloseTo(22.87, 1);
  expect(setFitView).not.toHaveBeenCalled();

  const stayDay: DayMapProps['day'] = {
    ...props.day,
    stays: [{ id: 'library', name: '图书馆', center: [114.05, 22.54], blurred: false, category: 'school' }],
  };
  view.rerender(<DayMap {...props} day={stayDay} config={config} />);
  expect(setFitView).toHaveBeenCalledTimes(1);

  const day: DayMapProps['day'] = {
    ...stayDay,
    track: { segments: [{ mode: 'walk', points: [[700, 114.05, 22.54], [705, 114.057, 22.54]] }], bbox: [114.05, 22.54, 114.057, 22.54] },
  };
  view.rerender(<DayMap {...props} day={day} config={config} />);
  expect(setFitView).toHaveBeenLastCalledWith([expect.any(Polyline), expect.any(Marker), expect.any(Marker)], true, expect.any(Array));
  view.rerender(<DayMap {...props} day={stayDay} config={config} />);
  view.rerender(<DayMap {...props} day={day} config={config} />);
  expect(setFitView).toHaveBeenCalledTimes(2);
});

it('shows the map fallback when Safari blocks the SDK from cleaning up its nested frame', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('AMap', {
    Map: class {
      on() {}
      destroy() { throw new DOMException('Blocked sandbox access', 'SecurityError'); }
    },
  });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  try {
    await act(async () => {
      render(<DayMap day={{ date: '2026-11-19', isToday: true, track: { segments: [], bbox: null }, stays: [], halos: [] }}
        focus={null} label="深圳地图" onPickStay={() => {}}
        config={{ provider: 'amap', key: 'test', style: '', serviceHost: '' }} />);
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(screen.getByText('底图暂未加载')).toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});

it.each([false, true])('uses a newer stay for the current position (blurred=%s)', (blurred) => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}')));
  const day = {
    ...daySample.response.body, isToday: true,
    track: { segments: [{ mode: 'walk', points: [[700, 114.05, 22.54], [703, 114.057, 22.54]] }], bbox: [114.05, 22.54, 114.057, 22.54] },
    stays: [{ ...daySample.response.body.stays[0], endMinute: 733, center: [114.05, 22.54], blurred }],
  } as Get<'/v1/life/footprints/day'>;
  render(<DayMapHost day={day} focus={null} label="足迹地图" onPickStay={() => {}} />);
  const frame = screen.getByTitle('足迹地图') as HTMLIFrameElement;
  const postMessage = vi.fn();
  const message = new MessageEvent('message', { data: 'footprint-map-ready', origin: 'null', source: frame.contentWindow });
  Object.defineProperty(message, 'ports', { value: [{ postMessage, close() {} }] });
  fireEvent(window, message);
  expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({
    type: 'scene',
    scene: expect.objectContaining({ day: expect.objectContaining({
      currentPosition: blurred ? null : [114.05, 22.54],
      track: expect.objectContaining({ segments: [{ mode: 'walk', points: [[0, 114.05, 22.54], [0, 114.057, 22.54]] }] }),
    }) }),
  }));
});
