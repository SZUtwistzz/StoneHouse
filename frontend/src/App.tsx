import React, { Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AppProvider } from './store/AppStore';
import { SessionGate } from './live/Session';
import { AssistantObservation } from './live/AssistantObservation';
import { useLive } from './live/api';
import { Appearance, LazyAiAssistant } from './live/WorkbenchChrome';
import { AppShell } from './components/AppShell';
import { Page, Skeleton } from './components/ui';
import { LiveTodayPage } from './pages/TodayPage';
import { PublicPortfolioPage } from './pages/PublicPortfolioPage';
import { DemoAppRoutes } from './DemoRoutes';
import {
  LazyHomelabAlertsPage,
  LazyHomelabAppsPage,
  LazyHomelabDeviceDetailPage,
  LazyHomelabDevicesPage,
  LazyHomelabEventDetailPage,
  LazyHomelabEventsPage,
  LazyHomelabRoutesPage,
  LazyHomelabTailscalePage,
  LazyLiveAssignmentDetailPage,
  LazyLiveCalendarPage,
  LazyLiveAssignmentsPage,
  LazyLiveCampusAccountPage,
  LazyLiveCampusImportPage,
  LazyLiveCapturePage,
  LazyLiveCategoriesPage,
  LazyLiveCollectionDetailPage,
  LazyLiveCollectionPage,
  LazyLiveConnections,
  LazyLiveCourseDetailPage,
  LazyLiveFinancePage,
  LazyLiveFootprintsPage,
  LazyLiveHealthPage,
  LazyHouseBot,
  LazyLiveInbox,
  LazyLiveJournalEditPage,
  LazyLiveJournalPage,
  LazyLiveLedgerPage,
  LazyLiveMailList,
  LazyLiveMailThread,
  LazyLiveMessages,
  LazyLivePortfolioPage,
  LazyLiveProjectDetailPage,
  LazyLiveProjectNewPage,
  LazyLiveRenewalPage,
  LazyLiveSearchPage,
  LazyLiveSettingsPage,
  LazyLiveSubscriptionsPage,
  LazyLiveTaskEditor,
  LazyLiveTasks,
  LazyLiveTransactionDetailPage,
  LazyMorePage,
  LazyOnboardingPage,
  LazyShortcutsPage,
} from './routeChunks';

/** While a page's code loads, show the shape of that page: a reader beside a list, Today, or header + rows. */
const RouteFallback: React.FC = () => {
  const { pathname } = useLocation();
  if (pathname === '/' || pathname === '/today') return <Page width="wide"><Skeleton variant="today" /></Page>;
  if (/^\/(messages|email|inbox)(\/|$)/.test(pathname)) return <Page width="full"><Skeleton variant="split" lines={6} /></Page>;
  return <Page><Skeleton variant="page" lines={5} /></Page>;
};

export const LiveAppRoutes: React.FC = () => (
  <AppShell assistant={<LazyAiAssistant />}>
    <AssistantObservation />
    <Suspense fallback={<RouteFallback />}>
      <Routes>
        {/* 工作台: 01, 02, 03, 04, 05, 49 */}
        <Route path="/" element={<LiveTodayPage />} />
        <Route path="/today" element={<LiveTodayPage />} />
        <Route path="/inbox" element={<LazyLiveInbox />} />
        <Route path="/housebot" element={<LazyHouseBot />} />
        <Route path="/search" element={<LazyLiveSearchPage />} />
        <Route path="/tasks" element={<LazyLiveTasks />} />
        <Route path="/tasks/new" element={<LazyLiveTaskEditor />} />
        <Route path="/tasks/:taskId/edit" element={<LazyLiveTaskEditor />} />

        {/* 沟通: 06, 07, 08, 09, 10, 43 */}
        <Route path="/messages" element={<LazyLiveMessages />} />
        <Route path="/messages/alerts" element={<LazyHomelabAlertsPage />} />
        <Route path="/messages/:threadId" element={<LazyLiveMessages />} />
        <Route path="/email" element={<LazyLiveMailList />} />
        <Route path="/email/:mailId" element={<LazyLiveMailThread />} />

        {/* 日程（原课程表 11, 12）：日 / 3 日 / 周 / 月 */}
        <Route path="/calendar" element={<LazyLiveCalendarPage />} />
        <Route path="/calendar/:view" element={<LazyLiveCalendarPage />} />
        <Route path="/timetable" element={<Navigate to="/calendar" replace />} />
        <Route path="/timetable/week" element={<Navigate to="/calendar/week" replace />} />
        <Route path="/timetable/day" element={<Navigate to="/calendar/day" replace />} />

        {/* 校园: 13, 14, 15, 16, 17 */}
        <Route path="/courses/:courseId" element={<LazyLiveCourseDetailPage />} />
        <Route path="/assignments" element={<LazyLiveAssignmentsPage />} />
        <Route path="/assignments/:assignmentId" element={<LazyLiveAssignmentDetailPage />} />
        <Route path="/campus" element={<LazyLiveCampusAccountPage />} />
        <Route path="/campus/import" element={<LazyLiveCampusImportPage />} />

        {/* 收藏与作品: 18, 19, 20, 21, 22, 23, 24, 25 */}
        <Route path="/collection" element={<LazyLiveCollectionPage />} />
        <Route path="/collection/new" element={<LazyLiveCapturePage />} />
        <Route path="/collection/:itemId/edit" element={<LazyLiveCapturePage />} />
        <Route path="/collection/categories" element={<LazyLiveCategoriesPage />} />
        <Route path="/collection/article/:itemId" element={<LazyLiveCollectionDetailPage />} />
        <Route path="/collection/video/:itemId" element={<LazyLiveCollectionDetailPage />} />
        <Route path="/collection/link/:itemId" element={<LazyLiveCollectionDetailPage />} />
        <Route path="/portfolio" element={<LazyLivePortfolioPage />} />
        <Route path="/portfolio/new" element={<LazyLiveProjectNewPage />} />
        <Route path="/portfolio/:id" element={<LazyLiveProjectDetailPage />} />

        {/* 生活与资产: 26, 27, 28, 29, 30, 31, 32, 33, 34, 35 */}
        <Route path="/journal" element={<LazyLiveJournalPage />} />
        <Route path="/journal/new" element={<LazyLiveJournalEditPage />} />
        <Route path="/journal/:entryId/edit" element={<LazyLiveJournalEditPage />} />
        <Route path="/footprints" element={<LazyLiveFootprintsPage />} />
        <Route path="/health" element={<LazyLiveHealthPage />} />
        <Route path="/ledger" element={<LazyLiveLedgerPage />} />
        <Route path="/ledger/new" element={<LazyLiveLedgerPage />} />
        <Route path="/ledger/:txId" element={<LazyLiveTransactionDetailPage />} />
        <Route path="/ledger/:txId/edit" element={<LazyLiveLedgerPage />} />
        <Route path="/finance" element={<LazyLiveFinancePage />} />
        <Route path="/subscriptions" element={<LazyLiveSubscriptionsPage />} />
        <Route path="/subscriptions/:subId" element={<LazyLiveRenewalPage />} />

        {/* Homelab: 36, 37, 38, 39, 40, 41, 42 */}
        <Route path="/devices" element={<LazyHomelabDevicesPage />} />
        <Route path="/devices/:deviceId" element={<LazyHomelabDeviceDetailPage />} />
        <Route path="/apps" element={<LazyHomelabAppsPage />} />
        <Route path="/routes" element={<LazyHomelabRoutesPage />} />
        <Route path="/tailscale" element={<LazyHomelabTailscalePage />} />
        <Route path="/events" element={<LazyHomelabEventsPage />} />
        <Route path="/events/:eventId" element={<LazyHomelabEventDetailPage />} />

        {/* 偏好与接入: 44, 45, 46, 47, 48 */}
        <Route path="/more" element={<LazyMorePage />} />
        <Route path="/settings" element={<LazyLiveSettingsPage />} />
        <Route path="/connections" element={<LazyLiveConnections />} />
        <Route path="/shortcuts" element={<LazyShortcutsPage />} />
        <Route path="/onboarding" element={<LazyOnboardingPage />} />

        {/* Fallback */}
        <Route path="*" element={<Navigate to="/today" replace />} />
      </Routes>
    </Suspense>
  </AppShell>
);

export const AppRoutes: React.FC = () => (useLive() ? <LiveAppRoutes /> : <DemoAppRoutes />);

export const App: React.FC = () => (
  <BrowserRouter>
    <Routes>
      <Route path="/projects" element={<PublicPortfolioPage />} />
      <Route path="/projects/" element={<PublicPortfolioPage />} />
      <Route
        path="*"
        element={
          <SessionGate>
            <AppProvider>
              <Appearance />
              <LiveAppRoutes />
            </AppProvider>
          </SessionGate>
        }
      />
    </Routes>
  </BrowserRouter>
);

export default App;
