import { useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ApiError, write } from './api';

export function appleNotificationMode(): 'unsupported' | 'browser' | 'standalone' {
  const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (!ios) return 'unsupported';
  return (navigator as Navigator & { standalone?: boolean }).standalone || window.matchMedia?.('(display-mode: standalone)').matches
    ? 'standalone' : 'browser';
}

/** Mounted only after the authenticated original task and its matching assignment have rendered. */
export function AssistantNotificationOpened({ taskId }: { taskId: string }) {
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    const query = new URLSearchParams(location.search);
    const deliveryId = query.get('assistantDelivery');
    if (!deliveryId || !/^[a-f0-9]{32}$/.test(deliveryId) || appleNotificationMode() !== 'standalone' ||
        location.pathname !== '/tasks/' + encodeURIComponent(taskId) + '/edit') return;
    let active = true, busy = false, delay = 2000;
    let timer: number | undefined;
    const confirm = async () => {
      if (!active || busy || document.visibilityState === 'hidden') return;
      busy = true;
      try {
        const receipt = await write<{recorded: boolean}>('POST','/v1/assistant/tasks/' + encodeURIComponent(taskId) + '/notification-opened',
          { deliveryId }, { refresh: false });
        if (active && receipt.recorded) {
          active = false;
          query.delete('assistantDelivery');
          navigate({pathname:location.pathname,search:query.toString(),hash:location.hash},{replace:true,state:location.state});
        }
      } catch (error) {
        if (active && !(error instanceof ApiError && error.status >= 400 && error.status < 500)) {
          window.clearTimeout(timer);
          timer = window.setTimeout(confirm,delay);
          delay = Math.min(60_000,delay*2);
        }
      } finally { busy = false; }
    };
    void confirm();
    window.addEventListener('online',confirm);
    document.addEventListener('visibilitychange',confirm);
    return () => {
      active = false; window.clearTimeout(timer);
      window.removeEventListener('online',confirm);
      document.removeEventListener('visibilitychange',confirm);
    };
  }, [taskId,location.pathname,location.search,location.hash,location.state,navigate]);
  return null;
}
