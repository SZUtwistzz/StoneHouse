import { lazy } from 'react';

const loadInbox = () => import('./live/WorkbenchInbox');
const loadTasks = () => import('./live/WorkbenchTasks');
const loadHouseBot = () => import('./live/HouseBot');
const loadMessaging = () => import('./live/Messaging');
const loadMail = () => import('./live/WorkbenchMail');
const loadCampus = () => import('./live/Campus');
const loadCalendar = () => import('./live/calendar/Calendar');
const loadCollections = () => import('./live/Collections');
const loadLife = () => import('./live/Life');
const loadHomelab = () => import('./live/Homelab');
const loadSettings = () => import('./live/Settings');
const loadSettingsPages = () => import('./pages/SettingsPages');

export const LazyLiveInbox = lazy(() => loadInbox().then(m => ({ default: m.LiveInbox })));
export const LazyLiveTasks = lazy(() => loadTasks().then(m => ({ default: m.LiveTasks })));
export const LazyLiveTaskEditor = lazy(() => loadTasks().then(m => ({ default: m.LiveTaskEditor })));
export const LazyHouseBot = lazy(() => loadHouseBot().then(m => ({ default: m.HouseBot })));

export const LazyLiveMessages = lazy(() => loadMessaging().then(m => ({ default: m.LiveMessages })));
export const LazyLiveConnections = lazy(() => loadMessaging().then(m => ({ default: m.LiveConnections })));

export const LazyLiveMailList = lazy(() => loadMail().then(m => ({ default: m.LiveMailList })));
export const LazyLiveMailThread = lazy(() => loadMail().then(m => ({ default: m.LiveMailThread })));

export const LazyLiveSearchPage = lazy(() => loadCampus().then(m => ({ default: m.LiveSearchPage })));
export const LazyLiveCalendarPage = lazy(() => loadCalendar().then(m => ({ default: m.LiveCalendarPage })));
export const LazyLiveCourseDetailPage = lazy(() => loadCampus().then(m => ({ default: m.LiveCourseDetailPage })));
export const LazyLiveAssignmentsPage = lazy(() => loadCampus().then(m => ({ default: m.LiveAssignmentsPage })));
export const LazyLiveAssignmentDetailPage = lazy(() => loadCampus().then(m => ({ default: m.LiveAssignmentDetailPage })));
export const LazyLiveCampusAccountPage = lazy(() => loadCampus().then(m => ({ default: m.LiveCampusAccountPage })));
export const LazyLiveCampusImportPage = lazy(() => loadCampus().then(m => ({ default: m.LiveCampusImportPage })));

export const LazyLiveCollectionPage = lazy(() => loadCollections().then(m => ({ default: m.LiveCollectionPage })));
export const LazyLiveCapturePage = lazy(() => loadCollections().then(m => ({ default: m.LiveCapturePage })));
export const LazyLiveCategoriesPage = lazy(() => loadCollections().then(m => ({ default: m.LiveCategoriesPage })));
export const LazyLiveCollectionDetailPage = lazy(() => loadCollections().then(m => ({ default: m.LiveCollectionDetailPage })));
export const LazyLivePortfolioPage = lazy(() => loadCollections().then(m => ({ default: m.LivePortfolioPage })));
export const LazyLiveProjectNewPage = lazy(() => loadCollections().then(m => ({ default: m.LiveProjectNewPage })));
export const LazyLiveProjectDetailPage = lazy(() => loadCollections().then(m => ({ default: m.LiveProjectDetailPage })));

export const LazyLiveJournalPage = lazy(() => loadLife().then(m => ({ default: m.JournalPage })));
export const LazyLiveJournalEditPage = lazy(() => loadLife().then(m => ({ default: m.JournalEditPage })));
export const LazyLiveFootprintsPage = lazy(() => loadLife().then(m => ({ default: m.FootprintsPage })));
export const LazyLiveHealthPage = lazy(() => loadLife().then(m => ({ default: m.HealthPage })));
export const LazyLiveLedgerPage = lazy(() => loadLife().then(m => ({ default: m.LedgerPage })));
export const LazyLiveTransactionDetailPage = lazy(() => loadLife().then(m => ({ default: m.TransactionDetailPage })));
export const LazyLiveFinancePage = lazy(() => loadLife().then(m => ({ default: m.FinancePage })));
export const LazyLiveSubscriptionsPage = lazy(() => loadLife().then(m => ({ default: m.SubscriptionsPage })));
export const LazyLiveRenewalPage = lazy(() => loadLife().then(m => ({ default: m.RenewalPage })));

export const LazyHomelabAlertsPage = lazy(() => loadHomelab().then(m => ({ default: m.AlertsPage })));
export const LazyHomelabDevicesPage = lazy(() => loadHomelab().then(m => ({ default: m.DevicesPage })));
export const LazyHomelabDeviceDetailPage = lazy(() => loadHomelab().then(m => ({ default: m.DeviceDetailPage })));
export const LazyHomelabAppsPage = lazy(() => loadHomelab().then(m => ({ default: m.AppsPage })));
export const LazyHomelabRoutesPage = lazy(() => loadHomelab().then(m => ({ default: m.RoutesPage })));
export const LazyHomelabTailscalePage = lazy(() => loadHomelab().then(m => ({ default: m.TailscalePage })));
export const LazyHomelabEventsPage = lazy(() => loadHomelab().then(m => ({ default: m.EventsPage })));
export const LazyHomelabEventDetailPage = lazy(() => loadHomelab().then(m => ({ default: m.EventDetailPage })));

export const LazyLiveSettingsPage = lazy(() => loadSettings().then(m => ({ default: m.LiveSettingsPage })));
export const LazyMorePage = lazy(() => loadSettingsPages().then(m => ({ default: m.MorePage })));
export const LazyShortcutsPage = lazy(() => loadSettingsPages().then(m => ({ default: m.ShortcutsPage })));
export const LazyOnboardingPage = lazy(() => loadSettingsPages().then(m => ({ default: m.OnboardingPage })));

// Keyed by a route's first path segment, which is also the sidebar and tab bar item key.
const ROUTE_CHUNKS = new Map<string, () => Promise<unknown>>([
  ['inbox', loadInbox],
  ['housebot', loadHouseBot],
  ['search', loadCampus],
  ['tasks', loadTasks],
  ['messages', loadMessaging],
  ['connections', loadMessaging],
  ['email', loadMail],
  ['calendar', loadCalendar],
  ['timetable', loadCalendar],
  ['courses', loadCampus],
  ['assignments', loadCampus],
  ['campus', loadCampus],
  ['collection', loadCollections],
  ['portfolio', loadCollections],
  ['journal', loadLife],
  ['footprints', loadLife],
  ['health', loadLife],
  ['ledger', loadLife],
  ['finance', loadLife],
  ['subscriptions', loadLife],
  ['devices', loadHomelab],
  ['apps', loadHomelab],
  ['routes', loadHomelab],
  ['tailscale', loadHomelab],
  ['events', loadHomelab],
  ['settings', loadSettings],
  ['more', loadSettingsPages],
  ['shortcuts', loadSettingsPages],
  ['onboarding', loadSettingsPages],
]);

// A failed prefetch stays quiet; the page's own lazy load surfaces the failure if it recurs.
export function prefetchNavChunk(key: string) {
  ROUTE_CHUNKS.get(key)?.().catch(() => {});
}

/** Fetch the address bar's page code alongside the session check instead of after it. */
export function prefetchRouteChunk(pathname: string) {
  prefetchNavChunk(pathname.split('/')[1] ?? '');
}
