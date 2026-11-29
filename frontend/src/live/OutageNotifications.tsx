import { useEffect, useRef, useState } from 'react';
import { ApiError, read, write } from './api';
import { appleNotificationMode } from './assistantNotification';
import { beijingDateTimeLabel } from '../utils/dateTime';

export const pushOrigin = 'https://stonehousedesk.cn';
const configPath = '/v1/ops/push/config';
type Topic = 'outage' | 'assistant';
const pathFor = (topic: Topic) => topic === 'outage' ? '/v1/ops/push/subscription' : '/v1/ops/push/assistant-subscription';
type TopicStatus = { outage: boolean; assistant: boolean; outageRevision: string | null; assistantRevision: string | null; lastAcceptedAt: number | null; lastOpenedAt: number | null };
type PushConfig = { enabled: boolean; publicKey: string | null };
type LocalStatus = 'confirmed' | 'removing' | 'expired' | null;
type Device = {
  kind: 'device';
  manager: PushManager;
  key: Uint8Array<ArrayBuffer> | null;
  subscription: PushSubscription | null;
  permission: NotificationPermission;
  verified: boolean;
  topics?: TopicStatus;
};
type State = Device | { kind: 'loading' | 'hidden' | 'disabled' | 'install' | 'unsupported' | 'retry' };

function vapidKey(key: string | null): Uint8Array<ArrayBuffer> {
  if (!key || !/^[A-Za-z0-9_-]{87}$/.test(key)) throw new Error('Invalid VAPID key');
  const bytes = Uint8Array.from(atob(key.replaceAll('-', '+').replaceAll('_', '/') + '='), char => char.charCodeAt(0));
  if (bytes[0] !== 4) throw new Error('Invalid VAPID key');
  return bytes;
}

function sameKey(subscription: PushSubscription, key: Uint8Array<ArrayBuffer>): boolean {
  const previous = subscription.options.applicationServerKey;
  if (!previous) return false;
  const bytes = new Uint8Array(previous);
  return bytes.length === key.length && bytes.every((value, index) => value === key[index]);
}

async function activeWorker(workers: ServiceWorkerContainer): Promise<ServiceWorkerRegistration> {
  // Prepare before enabling the button so subscribe can start in the tap handler on iOS.
  let timer = 0;
  try {
    return await Promise.race([
      workers.register('/sw.js', { scope: '/', updateViaCache: 'none' }).then(registration => (
        registration.active ? registration : workers.ready
      )),
      new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => reject(new Error('Service Worker activation timed out')), 12000);
      }),
    ]);
  } finally {
    window.clearTimeout(timer);
  }
}

async function prepare(topic: Topic): Promise<State> {
  const config = await read<PushConfig>(configPath);
  const key = config.enabled ? vapidKey(config.publicKey) : null;
  const mode = appleNotificationMode();
  if (mode === 'unsupported') return { kind: key ? 'unsupported' : 'disabled' };
  if (mode === 'browser') return { kind: key ? 'install' : 'disabled' };
  const workers = navigator.serviceWorker;
  if (!workers || typeof PushManager === 'undefined' || typeof window.Notification?.requestPermission !== 'function') {
    return { kind: key ? 'unsupported' : 'disabled' };
  }
  const registration = key ? await activeWorker(workers) : await workers.getRegistration('/');
  if (!registration?.pushManager) return { kind: key ? 'unsupported' : 'disabled' };
  const subscription = await registration.pushManager.getSubscription();
  let topics: TopicStatus | undefined;
  if (subscription) {
    try { topics = await write<TopicStatus>('POST', pathFor('assistant'), { endpoint: subscription.endpoint }, { refresh: false }); }
    catch (err) {
      // A workbench restored to an outage-only release still supports its original controls.
      if (topic !== 'outage' || !(err instanceof ApiError && err.status === 404)) throw err;
    }
  }
  return {
    kind: 'device', key, manager: registration.pushManager,
    subscription, permission: Notification.permission, verified: false, topics,
  };
}

function storedStatus(key: string): LocalStatus {
  try {
    const status = localStorage.getItem(key);
    if (status === 'confirmed' || status === 'removing' || status === 'expired') return status;
  } catch { /* The browser may block local storage. */ }
  return null;
}

function storeStatus(key: string, status: LocalStatus) {
  // Keep only the status on this device. Push keys and the endpoint stay in the browser subscription.
  try {
    if (status) localStorage.setItem(key, status);
    else localStorage.removeItem(key);
  } catch { /* The current view still reflects the operation result. */ }
}

function expiredSubscription(failure: unknown): boolean {
  return failure instanceof ApiError && failure.status === 410 && failure.code === 'PUSH_SUBSCRIPTION_EXPIRED';
}

async function confirmSubscription(subscription: PushSubscription, topic: Topic, reactivate?: string | null) {
  const { keys } = subscription.toJSON();
  if (!keys?.p256dh || !keys.auth) throw new Error('Push subscription keys missing');
  const result = await write<{ registered: boolean }>('PUT', pathFor(topic), {
    endpoint: subscription.endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth }, ...(reactivate ? { reactivate } : {}),
  }, { refresh: false });
  if (result.registered !== true) throw new Error('Registration was not confirmed');
}

async function withSubscriptionLock<T>(key: string, action: () => Promise<T>): Promise<T> {
  return navigator.locks ? await navigator.locks.request(key, action) : action();
}

export function OutageNotifications({ ownerId, topic = 'outage', lab = false }: { ownerId: string; topic?: Topic; lab?: boolean }) {
  const assistant = topic === 'assistant';
  const peer = assistant ? 'outage' : 'assistant';
  const storageKey = assistant ? `stonehouse.ui.assistant.notifications.${ownerId}` : `stonehouse-outage-notifications:${ownerId}`;
  const lockKey = `stonehouse-device-notifications:${ownerId}`;
  const [localStatus, setLocalStatus] = useState(() => storedStatus(storageKey));
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(false);
  const inProgress = useRef(false);

  function remember(status: LocalStatus) {
    setLocalStatus(status);
    storeStatus(storageKey, status);
  }

  useEffect(() => {
    let ignore = false;
    mounted.current = true;
    void prepare(topic).then(async next => {
      if (ignore) return;
      let consent = storedStatus(storageKey);
      // The authenticated registration also survives clearing this device's UI preferences.
      if (consent === null && next.kind === 'device' && next.topics?.[topic]) {
        consent = 'confirmed';
        storeStatus(storageKey, consent);
      }
      setLocalStatus(consent);
      if (consent === 'confirmed' && next.kind === 'device' && next.permission === 'granted' &&
          next.key && next.subscription && sameKey(next.subscription, next.key)) {
        // Reuse this previously approved device after a restore or browser endpoint change.
        try {
          const subscription = next.subscription;
          const verified = await withSubscriptionLock(lockKey, async () => {
            if (ignore || storedStatus(storageKey) !== 'confirmed' || Notification.permission !== 'granted') return false;
            await confirmSubscription(subscription, topic);
            return true;
          });
          if (ignore) return;
          const currentConsent = storedStatus(storageKey);
          setLocalStatus(currentConsent);
          next = { ...next, verified: verified && currentConsent === 'confirmed' };
        } catch (failure) {
          if (ignore) return;
          if (expiredSubscription(failure)) {
            const currentConsent = storedStatus(storageKey);
            if (currentConsent === 'confirmed') storeStatus(storageKey, 'expired');
            setLocalStatus(currentConsent === 'confirmed' ? 'expired' : currentConsent);
          } else if (failure instanceof ApiError && [401, 403, 404].includes(failure.status)) {
            next = { kind: 'hidden' };
          } else setError('工作台暂时无法确认订阅，请重试开启。');
        }
      }
      if (!ignore) setState(next);
    }, failure => {
      if (ignore) return;
      const unavailable = failure instanceof ApiError && [401, 403, 404].includes(failure.status);
      setState({ kind: unavailable ? 'hidden' : 'retry' });
    });
    const peerChanged = (event: Event) => {
      if ((event as CustomEvent).detail === peer) setAttempt(value => value + 1);
    };
    window.addEventListener('stonehouse-device-notifications', peerChanged);
    return () => { ignore = true; mounted.current = false; window.removeEventListener('stonehouse-device-notifications', peerChanged); };
  }, [attempt, storageKey, topic, peer, lockKey]);

  useEffect(() => {
    function returned() {
      if (document.visibilityState !== 'visible' || inProgress.current) return;
      setState(current => {
        if (current.kind !== 'device' || current.permission === Notification.permission) return current;
        return { ...current, permission: Notification.permission };
      });
    }
    document.addEventListener('visibilitychange', returned);
    return () => document.removeEventListener('visibilitychange', returned);
  }, []);

  // Apple's transport receipt and the phone's authenticated open may arrive while Settings is still visible.
  const endpoint = state.kind === 'device' ? state.subscription?.endpoint : null;
  useEffect(() => {
    if (!assistant || !endpoint) return;
    let active = true;
    const refreshReceipt = () => {
      if (document.visibilityState !== 'visible') return;
      void write<TopicStatus>('POST',pathFor('assistant'),{ endpoint },{ refresh:false }).then(topics => {
        if (active) setState(current => current.kind === 'device' && current.subscription?.endpoint === endpoint
          ? { ...current, topics } : current);
      }).catch(() => {});
    };
    const timer = window.setInterval(refreshReceipt,30_000);
    document.addEventListener('visibilitychange',refreshReceipt);
    return () => { active = false; window.clearInterval(timer); document.removeEventListener('visibilitychange',refreshReceipt); };
  }, [assistant, endpoint]);

  function retry() {
    if (inProgress.current) return;
    setError('');
    setState({ kind: 'loading' });
    setAttempt(previous => previous + 1);
  }

  async function perform(action: (active: () => boolean) => Promise<void>, message: string) {
    if (inProgress.current) return;
    const active = () => mounted.current;
    inProgress.current = true;
    setBusy(true);
    setError('');
    try {
      await action(active);
    } catch (failure) {
      if (active()) {
        if (expiredSubscription(failure)) {
          remember('expired');
        } else setError(message);
      }
    } finally {
      if (active()) setBusy(false);
      inProgress.current = false;
    }
  }

  function allow(device: Device) {
    void perform(async active => {
      const permission = await Notification.requestPermission();
      if (active()) setState({ ...device, permission });
    }, '暂时无法请求通知权限，请重试。');
  }

  function enable(device: Device) {
    if (!device.key) return;
    const key = device.key;
    void perform(async active => {
      const permission = Notification.permission;
      if (permission !== 'granted') {
        setState({ ...device, permission });
        return;
      }
      const subscription = device.subscription ?? await device.manager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      if (!active()) return;
      setState({ ...device, permission, subscription });
      await withSubscriptionLock(lockKey, async () => {
        if (!active()) return;
        if (storedStatus(storageKey) === 'removing') {
          setLocalStatus('removing');
          return;
        }
        const current = await device.manager.getSubscription();
        if (current?.endpoint !== subscription.endpoint) {
          setState({ ...device, subscription: current, verified: false });
          setError('这台设备的订阅已变更，请再次开启通知。');
          return;
        }
        const revision = device.topics?.[peer] ? device.topics[assistant ? 'assistantRevision' : 'outageRevision'] : null;
        await confirmSubscription(subscription, topic, revision);
        if (active() && storedStatus(storageKey) !== 'removing') {
          remember('confirmed');
          window.dispatchEvent(new CustomEvent('stonehouse-device-notifications', { detail: topic }));
          setState({ ...device, permission, subscription, verified: true });
        }
      });
    }, '工作台暂时无法确认订阅，请重试开启。');
  }

  function remove(device: Device) {
    const subscription = device.subscription;
    if (!subscription) return;
    void perform(async active => {
      remember('removing');
      await withSubscriptionLock(lockKey, async () => {
        const result = await write<{ registered: boolean; keepSubscription?: boolean }>('DELETE', pathFor(topic), { endpoint: subscription.endpoint }, { refresh: false });
        if (result.registered !== false) throw new Error('Removal was not confirmed');
        if (!result.keepSubscription) {
          const removed = await subscription.unsubscribe();
          if (!removed && (await device.manager.getSubscription())?.endpoint === subscription.endpoint) {
            throw new Error('Device subscription still exists');
          }
        }
        storeStatus(storageKey, null);
        if (active()) {
          setLocalStatus(null);
          setState({ ...device, subscription: result.keepSubscription ? subscription : null, permission: Notification.permission, verified: false });
          if (result.keepSubscription) setAttempt(value => value + 1);
          window.dispatchEvent(new CustomEvent('stonehouse-device-notifications', { detail: topic }));
        }
      });
    }, '暂时无法完成关闭，请重试。');
  }

  if (state.kind === 'hidden') return null;

  let status: string;
  let action: { label: string; run: () => void; primary?: boolean } | undefined;
  let showRemove = false;
  if (state.kind === 'device') {
    const { key, subscription, permission } = state;
    const shared = !!state.topics?.[peer];
    showRemove = !!subscription && (!shared || !!state.topics?.[topic]);
    if (subscription && localStatus === 'removing') {
      status = '正在关闭的订阅仍需确认。';
      action = { label: '重试关闭通知', run: () => remove(state) };
      showRemove = false;
    } else if (!key) {
      status = '工作台当前暂停提供状态通知。';
    } else if (permission === 'denied') {
      status = '通知权限已关闭。可在 iPhone「设置 → 通知 → Stone House」中调整。';
      action = { label: '重新检查', run: retry };
    } else if (subscription && (localStatus === 'expired' || !sameKey(subscription, key))) {
      status = '原订阅已失效。移除旧订阅后，再开启通知。';
      action = { label: '移除旧订阅', run: () => remove(state) };
      showRemove = false;
    } else if (permission === 'default') {
      status = assistant ? '先允许系统通知，再开启助手交付通知。' : '先允许系统通知，再开启工作台状态通知。';
      action = { label: '允许通知', run: () => allow(state), primary: true };
    } else if (subscription && localStatus === 'confirmed' && state.verified) {
      status = '已在此设备开启。';
      action = { label: '关闭通知', run: () => remove(state) };
      showRemove = false;
    } else {
      status = subscription && !shared ? '工作台尚未确认此设备的订阅。' : '此设备尚未开启。';
      action = { label: subscription && !shared ? '重试开启通知' : '开启通知', run: () => enable(state), primary: true };
    }
  } else {
    const statuses = {
      loading: '正在检查通知设置…',
      disabled: '工作台当前暂停提供状态通知。',
      install: '需要 iOS 16.4 或以上版本。打开 Safari，选择「分享 → 添加到主屏幕」，再从主屏幕打开 Stone House 并登录。',
      unsupported: '请在支持通知的 iPhone 主屏幕应用中开启。需要 iOS 16.4 或以上版本。',
      retry: '暂时无法读取通知设置，请重试。',
    };
    status = statuses[state.kind];
    if (state.kind === 'retry') action = { label: '重新检查', run: retry };
  }

  return <section className="card settings-fields outage-notifications" aria-labelledby={topic + '-notifications-heading'}>
    <h2 id={topic + '-notifications-heading'}>{assistant ? '助手交付通知' : '工作台状态通知'}</h2>
    <p>{lab ? '这是独立的 iPhone 验收环境。订阅与回执保存在验收库，Apple 向这台设备发送锁屏通知。点通知可打开对应的验收待办。' : assistant
      ? '助手交付成果、提出长期委托或需要你确认时，通知这台 iPhone。点通知可打开原待办。设备订阅保存在新加坡，经广州转交 Apple，锁屏只显示更新类型。'
      : '工作台暂时无法访问或恢复时，向 iPhone 发送通知。此设备的推送订阅保存在新加坡工作台，并同步至广州监控节点。Apple 推送仅包含服务状态。'}</p>
    {assistant && state.kind === 'device' && !!state.topics?.lastOpenedAt && <p>本机上次从通知打开原待办 · {beijingDateTimeLabel(state.topics.lastOpenedAt)}</p>}
    {assistant && state.kind === 'device' && !!state.topics?.lastAcceptedAt && <p>
      Apple 最近接受推送于 {beijingDateTimeLabel(state.topics.lastAcceptedAt)}。到机时间请在本机通知中心核对。
    </p>}
    <p role="status">{busy ? '正在更新通知设置…' : status}</p>
    {error && <p role="alert">{error}</p>}
    {(action || showRemove) && <div className="outage-notifications-actions">
      {action && <button className={action.primary ? 'btn btn-soft' : 'btn'} type="button" aria-disabled={busy} onClick={action.run}>{action.label}</button>}
      {showRemove && state.kind === 'device' && <button className="btn" type="button" aria-disabled={busy} onClick={() => remove(state)}>关闭通知</button>}
    </div>}
  </section>;
}
