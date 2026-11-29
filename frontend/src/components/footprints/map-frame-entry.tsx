import { createRoot } from 'react-dom/client';
import { DayMap, TripMap } from './FootprintMap';
import type { MapConfig } from './amap';
import { sdkCallback, type Focus, type FromMap, type Scene, type ToMap } from './map-frame-protocol';
import '../../styles/tokens.css';
import './footprints.css';

const root = createRoot(document.getElementById('map-root')!);
let port: MessagePort | undefined;
let scene: Scene | undefined;
let config: MapConfig | undefined;
let focus: Focus = null;
const pending = new Set<string>();

function render() {
  if (!config || !scene) return;
  if (scene.kind === 'day') {
    root.render(<DayMap day={scene.day} config={config} focus={typeof focus === 'number' ? null : focus} label="当天路线"
      onPickStay={id => port?.postMessage({ type: 'pick', id } satisfies FromMap)} />);
  } else {
    root.render(<TripMap days={scene.days} bbox={scene.bbox} config={config} focus={typeof focus === 'number' ? focus : null} label="旅程路线" />);
  }
}

// An opaque document cannot rely on the owner's cookies. Its parent performs the authenticated
// init fetch. Only a callback actually registered by the SDK can receive the JSON result.
window.addEventListener('stonehouse-map-init', event => {
  if (!port || !(event instanceof CustomEvent) || typeof event.detail !== 'string') return;
  const url = new URL(event.detail);
  const callback = url.searchParams.get('callback') ?? '';
  if (url.origin !== new URL(location.href).origin || url.pathname !== '/_AMapService/v3/log/init' || !sdkCallback.test(callback)) return;
  pending.add(callback);
  port.postMessage({ type: 'init', query: url.search, callback } satisfies FromMap);
});

window.addEventListener('message', event => {
  if (port || parent === window || event.source !== parent || event.origin !== new URL(location.href).origin || event.data !== 'footprint-map-connect') return;
  const channel = new MessageChannel();
  port = channel.port1;
  port.onmessage = ({ data }: MessageEvent<ToMap>) => {
    if (data.type === 'init-result') {
      if (pending.delete(data.callback)) {
        const callback: unknown = Reflect.get(window, data.callback);
        if (typeof callback === 'function') callback(data.result);
      }
      return;
    }
    if (data.type === 'config') config = data.config;
    if (data.type === 'focus') focus = data.focus;
    if (data.type === 'scene') scene = data.scene;
    render();
  };
  parent.postMessage('footprint-map-ready', event.origin, [channel.port2]);
});
