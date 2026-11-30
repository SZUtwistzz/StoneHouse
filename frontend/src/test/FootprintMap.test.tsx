import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DayMap, type DayMapProps } from '../components/footprints/FootprintMap';
import type { LngLat } from '../components/footprints/draw';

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
