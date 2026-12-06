// @vitest-environment-options {"url":"https://stonehousedesk.cn/"}
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { App } from '../App';

const configPath = '/v1/ops/push/config';
const subscriptionPath = '/v1/ops/push/subscription';
const endpoint = 'https://push.apple.com/device/test-subscription';
const vapidKey = Uint8Array.from({ length: 65 }, (_, index) => index + 4);
const encode = (key: Uint8Array) => btoa(String.fromCharCode(...key)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');

function browser({ standalone = true, initialPermission = 'default', serverStatus = 200, failures = 0, initialKey,
  supported = true, enabled = true, expired = false, removeFailures = 0, topics = false }: {
  topics?: boolean; standalone?: boolean; initialPermission?: NotificationPermission; serverStatus?: number; failures?: number;
  initialKey?: Uint8Array<ArrayBuffer>; supported?: boolean; enabled?: boolean; expired?: boolean; removeFailures?: number;
} = {}) {
  let subscription: ReturnType<typeof newSubscription> | null = null;
  let permission = initialPermission;
  const enrolled = { outage:false, assistant:false };
  const requestPermission = vi.fn(async () => permission = 'granted');
  const unsubscribe = vi.fn(async () => { subscription = null; return true; });
  function newSubscription(applicationServerKey: Uint8Array<ArrayBuffer>, address = endpoint) {
    return { endpoint: address, options: { applicationServerKey: applicationServerKey.buffer }, toJSON: () => ({
      endpoint: address, expirationTime: null, keys: { p256dh: 'test-p256dh', auth: 'test-auth' },
    }), unsubscribe };
  }
  if (initialKey) subscription = newSubscription(initialKey);
  const subscribe = vi.fn(({ applicationServerKey }: { applicationServerKey: Uint8Array<ArrayBuffer> }) => Promise.resolve(subscription = newSubscription(applicationServerKey)));
  const getSubscription = vi.fn(async () => subscription);
  const registration = { active: {}, pushManager: { subscribe, getSubscription } };
  const register = vi.fn(async () => registration);
  vi.stubGlobal('Notification', supported ? { get permission() { return permission; }, requestPermission } : undefined);
  vi.stubGlobal('PushManager', function PushManager() {});
  vi.stubGlobal('navigator', { ...navigator, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_4 like Mac OS X)', standalone,
    serviceWorker: { register, ready: Promise.resolve(registration), getRegistration: vi.fn(async () => registration) },
  });
  const api = vi.fn(async (path: string, options: RequestInit) => {
    if (path === configPath) return serverStatus === 200 ? Response.json({ enabled, publicKey: enabled ? encode(vapidKey) : null }) : Response.json({ error: { message: 'auth failed' } }, { status: serverStatus });
    if (topics && (path === subscriptionPath || path === '/v1/ops/push/assistant-subscription')) {
      const topic = path === subscriptionPath ? 'outage' : 'assistant';
      if (options.method === 'POST') return Response.json({ ...enrolled, assistantRevision:null, outageRevision:null, lastAcceptedAt:null, lastOpenedAt:null });
      enrolled[topic] = options.method === 'PUT';
      return Response.json({ registered:enrolled[topic],keepSubscription:enrolled[topic === 'outage' ? 'assistant' : 'outage'] || undefined });
    }
    if (path === subscriptionPath && options.method === 'PUT') {
      if (failures-- > 0) throw Error('network down');
      if (expired) {
        expired = false;
        return Response.json({ error: { code: 'PUSH_SUBSCRIPTION_EXPIRED' } }, { status: 410 });
      }
      return Response.json({ registered: true });
    }
    if (path === subscriptionPath && options.method === 'DELETE') {
      if (removeFailures-- > 0) throw Error('lost response');
      return Response.json({ registered: false });
    }
    if (path === '/v1/auth/session') return Response.json({ owner: { id: 'owner', displayName: '测试用户' } });
    if (path === '/v1/settings') return Response.json({ appearance: 'light', readerFontSize: 16 });
    if (path === '/v1/today') return Response.json({ timeline: [], replies: [], tasks: { open: [], completed: [] }, overdue: [], renewals: [] });
    return Response.json({ items: [], counts: { pending: 0, unread: 0 } });
  });
  vi.stubGlobal('fetch', api);
  const mutations = () => api.mock.calls.filter(([path]) => path === subscriptionPath).map(([, options]) => options);
  return { requestPermission, subscribe, unsubscribe, mutations, api, register,
    failNextPut: () => { failures = 1; }, retireEndpoint: () => { expired = true; },
    replaceEndpoint: (address: string) => { subscription = newSubscription(vapidKey, address); },
  };
}

function setup(path = '/settings#notifications', strict = false) {
  window.history.replaceState(null, '', path);
  render(strict ? <StrictMode><App /></StrictMode> : <App />);
}
const panel = async () => within(await screen.findByRole('region', { name: '工作台状态通知' }));
const action = async (name: string) => (await panel()).findByRole('button', { name });

afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

it('enters settings from the home navigation and requests permission and VAPID subscription only on taps', async () => {
  const mock = browser();
  setup('/');
  // Settings now lives in the sidebar account menu (PR-3): open it, then choose 设置.
  fireEvent.click(await screen.findByRole('button', { name: /^账户菜单/ }));
  fireEvent.click(await screen.findByRole('menuitem', { name: '设置' }));
  expect(location.pathname).toBe('/settings');
  fireEvent.click(await screen.findByRole('link', { name: '通知' }));
  const permission = await action('允许通知');
  expect(mock.register).toHaveBeenCalledWith('/sw.js', { scope: '/', updateViaCache: 'none' });
  expect(mock.requestPermission).not.toHaveBeenCalled();
  expect(mock.subscribe).not.toHaveBeenCalled();
  expect(mock.mutations()).toEqual([]);
  permission.focus();
  expect(permission).toHaveFocus();
  fireEvent.click(permission);
  expect(mock.requestPermission).toHaveBeenCalledTimes(1);
  expect(mock.subscribe).not.toHaveBeenCalled();

  const enable = await action('开启通知');
  expect(enable).toHaveFocus();
  fireEvent.click(enable);
  expect(mock.subscribe).toHaveBeenCalledExactlyOnceWith({ userVisibleOnly: true, applicationServerKey: vapidKey });
  expect(await action('关闭通知')).toHaveFocus();
  expect(mock.mutations()).toHaveLength(1);
  const request = mock.mutations()[0]!;
  expect(request).toMatchObject({ method: 'PUT', credentials: 'same-origin', cache: 'no-store' });
  expect(new Headers(request.headers).get('Idempotency-Key')).toBeTruthy();
  expect(JSON.parse(String(request.body))).toEqual({ endpoint, keys: { p256dh: 'test-p256dh', auth: 'test-auth' } });

  cleanup();
  setup();
  fireEvent.click(await action('关闭通知'));
  await action('开启通知');
  expect(mock.subscribe).toHaveBeenCalledTimes(1);
  expect(mock.unsubscribe).toHaveBeenCalledTimes(1);
  expect(mock.mutations().map(({ method, body }) => [method, JSON.parse(String(body))])).toEqual([
    ['PUT', { endpoint, keys: { p256dh: 'test-p256dh', auth: 'test-auth' } }],
    ['PUT', { endpoint, keys: { p256dh: 'test-p256dh', auth: 'test-auth' } }],
    ['DELETE', { endpoint }],
  ]);
});

it.each([
  [{ standalone: false }, '打开 Safari'],
  [{ initialPermission: 'denied' as const }, '设置 → 通知'],
  [{ supported: false }, '支持通知'],
])('explains unavailable permission without calling either browser permission API: %o', async (options, message) => {
  const mock = browser(options);
  setup();
  expect(await (await panel()).findByText(new RegExp(message))).toBeVisible();
  expect(mock.requestPermission).not.toHaveBeenCalled();
  expect(mock.subscribe).not.toHaveBeenCalled();
  expect(mock.mutations()).toEqual([]);
});

it('keeps push controls and service worker registration off an unauthorized settings session', async () => {
  const mock = browser({ serverStatus: 403 });
  setup();
  await waitFor(() => expect(mock.api).toHaveBeenCalledWith(configPath, expect.anything()));
  await waitFor(() => expect(screen.queryByRole('region', { name: '工作台状态通知' })).not.toBeInTheDocument());
  expect(mock.register).not.toHaveBeenCalled();
  expect(mock.mutations()).toEqual([]);
});

it('retries registration after a lost network response without creating another browser subscription', async () => {
  const mock = browser({ initialPermission: 'granted', failures: 1 });
  setup();
  fireEvent.click(await action('开启通知'));
  expect(await (await panel()).findByRole('alert')).toHaveTextContent('重试');
  cleanup();
  setup();
  fireEvent.click(await action('重试开启通知'));
  await action('关闭通知');
  expect(mock.subscribe).toHaveBeenCalledTimes(1);
  expect(mock.mutations().map(({ body }) => body)).toEqual([mock.mutations()[0]!.body, mock.mutations()[0]!.body]);
});

it('removes the old VAPID subscription before enabling with the new key on another explicit tap', async () => {
  const mock = browser({ initialPermission: 'granted', initialKey: new Uint8Array(65).fill(4) });
  setup();
  fireEvent.click(await action('移除旧订阅'));
  const enable = await action('开启通知');
  expect(mock.mutations().map(({ method }) => method)).toEqual(['DELETE']);
  expect(mock.subscribe).not.toHaveBeenCalled();
  fireEvent.click(enable);
  await action('关闭通知');
  expect(mock.subscribe).toHaveBeenCalledExactlyOnceWith({ userVisibleOnly: true, applicationServerKey: vapidKey });
  expect(mock.mutations().map(({ method }) => method)).toEqual(['DELETE', 'PUT']);
});

it('retries a lost removal response after reopening, even if invitations are disabled', async () => {
  const mock = browser({ initialPermission: 'granted', initialKey: vapidKey, enabled: false, removeFailures: 1 });
  setup();
  fireEvent.click(await action('关闭通知'));
  expect(await (await panel()).findByRole('alert')).toHaveTextContent('暂时无法完成关闭');
  cleanup();
  setup();
  fireEvent.click(await action('重试关闭通知'));
  await waitFor(() => expect(mock.unsubscribe).toHaveBeenCalledTimes(1));
  expect(mock.mutations().map(({ method, body }) => [method, JSON.parse(String(body))])).toEqual([
    ['DELETE', { endpoint }], ['DELETE', { endpoint }],
  ]);
  expect(mock.subscribe).not.toHaveBeenCalled();
});

it('recovers an expired endpoint without automatically starting a replacement', async () => {
  const mock = browser({ initialPermission: 'granted', initialKey: vapidKey, expired: true });
  setup();
  fireEvent.click(await action('重试开启通知'));
  fireEvent.click(await action('移除旧订阅'));
  const start = await action('开启通知');
  expect(mock.subscribe).not.toHaveBeenCalled();
  fireEvent.click(start);
  await action('关闭通知');
  expect(mock.mutations().map(({ method }) => method)).toEqual(['PUT', 'DELETE', 'PUT']);
  expect(mock.subscribe).toHaveBeenCalledTimes(1);
});

it('reconciles prior consent once per StrictMode mount and makes a transient failure actionable', async () => {
  const mock = browser({ initialPermission: 'granted' });
  setup();
  fireEvent.click(await action('开启通知'));
  await action('关闭通知');
  mock.failNextPut();
  cleanup();
  setup('/settings#notifications', true);
  const retry = await action('重试开启通知');
  expect(await (await panel()).findByRole('alert')).toHaveTextContent('重试');
  expect(mock.mutations().map(({ method }) => method)).toEqual(['PUT', 'PUT']);
  fireEvent.click(retry);
  await (await panel()).findByText('已在此设备开启。');
  expect(mock.mutations().map(({ method }) => method)).toEqual(['PUT', 'PUT', 'PUT']);
  expect(mock.subscribe).toHaveBeenCalledTimes(1);
});

it('reports an expired prior subscription from the server on reopening before asking for a replacement tap', async () => {
  const mock = browser({ initialPermission: 'granted' });
  setup();
  fireEvent.click(await action('开启通知'));
  await action('关闭通知');
  mock.retireEndpoint();
  cleanup();
  setup();
  await action('移除旧订阅');
  expect(mock.mutations().map(({ method }) => method)).toEqual(['PUT', 'PUT']);
  expect(mock.subscribe).toHaveBeenCalledTimes(1);
});

it('reconciles the current browser endpoint when the existing consent and VAPID key still match', async () => {
  const mock = browser({ initialPermission: 'granted' });
  setup();
  fireEvent.click(await action('开启通知'));
  await action('关闭通知');
  const replacement = 'https://push.apple.com/device/replacement';
  mock.replaceEndpoint(replacement);
  cleanup();
  setup();
  await action('关闭通知');
  expect(mock.mutations().map(({ method, body }) => [method, JSON.parse(String(body)).endpoint])).toEqual([
    ['PUT', endpoint], ['PUT', replacement],
  ]);
  expect(mock.subscribe).toHaveBeenCalledTimes(1);
  expect(mock.requestPermission).not.toHaveBeenCalled();
});

it('never reconciles an already approved subscription when its removal is pending', async () => {
  const mock = browser({ initialPermission: 'granted', removeFailures: 1 });
  setup();
  fireEvent.click(await action('开启通知'));
  fireEvent.click(await action('关闭通知'));
  expect(await (await panel()).findByRole('alert')).toHaveTextContent('暂时无法完成关闭');
  cleanup();
  setup();
  fireEvent.click(await action('重试关闭通知'));
  await action('开启通知');
  expect(mock.mutations().map(({ method }) => method)).toEqual(['PUT', 'DELETE', 'DELETE']);
});

it('enrolls assistant delivery on a gesture and preserves the other notification consent when either is disabled', async () => {
  const mock = browser({initialPermission:'granted',topics:true});
  setup();
  const assistant = within(await screen.findByRole('region',{name:'助手交付通知'}));
  fireEvent.click(await assistant.findByRole('button',{name:'开启通知'}));
  await assistant.findByRole('button',{name:'关闭通知'});
  expect(mock.mutations()).toHaveLength(0);
  fireEvent.click(await action('开启通知'));
  await action('关闭通知');
  expect(mock.subscribe).toHaveBeenCalledTimes(1);
  fireEvent.click(await assistant.findByRole('button',{name:'关闭通知'}));
  await assistant.findByRole('button',{name:'开启通知'});
  expect(mock.unsubscribe).not.toHaveBeenCalled();
  fireEvent.click(await action('关闭通知'));
  await action('开启通知');
  expect(mock.unsubscribe).toHaveBeenCalledOnce();
});
