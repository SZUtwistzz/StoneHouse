import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { useOwnerId, write } from './api';

const sections: Record<string, string> = {
  '': 'today', today: 'today', tasks: 'tasks', calendar: 'calendar', inbox: 'inbox', search: 'search',
  messages: 'messages', email: 'email', courses: 'campus', assignments: 'campus', campus: 'campus',
  collection: 'collections', portfolio: 'portfolio', journal: 'journal', footprints: 'footprints', health: 'health',
  ledger: 'ledger', finance: 'ledger', subscriptions: 'subscriptions', devices: 'homelab', apps: 'homelab',
  events: 'homelab', routes: 'homelab', tailscale: 'homelab', settings: 'settings', connections: 'settings',
};

/** Only the authenticated section is observed. Entity IDs, searches, titles and URLs stay out of this request. */
export function AssistantObservation() {
  const owner = useOwnerId();
  const { pathname } = useLocation();
  const section = pathname.split('/')[1] ?? '';
  const area = /^\/messages\/alerts\/?$/.test(pathname) ? 'homelab' : Object.hasOwn(sections, section) ? sections[section] : undefined;
  useEffect(() => {
    if (!owner || !area) return;
    void write('POST', '/v1/assistant/observations', { area }, { refresh: false, referrerPolicy: 'no-referrer' }).catch(() => {});
  }, [owner, area]);
  return null;
}
