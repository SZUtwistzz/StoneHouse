import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppProvider } from './store/AppStore';
import { SessionGate } from './live/Session';
import { useLive } from './live/api';
import { Appearance, LiveSettingsPage } from './live/Settings';
import { AiAssistant } from './live/AiAssistant';
import { LiveConnections } from './live/Messaging';
import { LiveSearchPage } from './live/Campus';
import * as Collections from './live/Collections';
import * as Life from './live/Life';
import * as Homelab from './live/Homelab';
import { AppShell } from './components/AppShell';
import { TodayPage } from './pages/TodayPage';
import { MessagesPage } from './pages/MessagesPage';
import { InboxPage, SearchPage, TaskEditPage, TasksPage } from './pages/WorkbenchPages';
import { EmailListPage, MailThreadPage } from './pages/EmailPages';
import {
  AssignmentDetailPage,
  AssignmentsPage,
  CampusAccountPage,
  CampusImportPage,
  CourseDetailPage,
  TimetableDayPage,
  TimetableWeekPage,
} from './pages/CampusPages';
import {
  CapturePage,
  DemoProjectDetailPage,
  CategoriesPage,
  CollectionPage,
  LinkOnlyPage,
  PortfolioPage,
  ProjectEditPage,
  ReaderPage,
  VideoDetailPage,
} from './pages/CollectionPortfolioPages';
import { PublicPortfolioPage } from './pages/PublicPortfolioPage';
import { loadDemoStyles } from './pages/demoStyles';
import {
  FinancePage,
  FootprintsPage,
  HealthPage,
  JournalEditPage,
  JournalPage,
  LedgerPage,
  RenewalPage,
  SubscriptionsPage,
  TransactionDetailPage,
  TransactionEditPage,
} from './pages/LifeAssetsPages';
import {
  AppsPage,
  DeviceDetailPage,
  DevicesPage,
  EventDetailPage,
  EventsPage,
  RoutesPage,
  TailscalePage,
} from './pages/HomelabPages';
import {
  ConnectionsPage,
  MorePage,
  OnboardingPage,
  SettingsPage,
  ShortcutsPage,
} from './pages/SettingsPages';

export const AppRoutes: React.FC = () => {
  const live = useLive();
  // Demo pages only: their extracted styles load on demand (see pages/demoStyles.ts).
  React.useEffect(() => { if (!live) void loadDemoStyles(); }, [live]);
  return (
    <AppShell assistant={live ? <AiAssistant /> : null}>
      <Routes>
        {/* 工作台: 01, 02, 03, 04, 05, 49 */}
        <Route path="/" element={<TodayPage />} />
        <Route path="/today" element={<TodayPage />} />
        <Route path="/inbox" element={<InboxPage />} />
        <Route path="/search" element={live ? <LiveSearchPage /> : <SearchPage />} />
        <Route path="/tasks" element={<TasksPage />} />
        <Route path="/tasks/new" element={<TaskEditPage />} />
        <Route path="/tasks/:taskId/edit" element={<TaskEditPage />} />

        {/* 沟通: 06, 07, 08, 09, 10, 43 */}
        <Route path="/messages" element={<MessagesPage />} />
        <Route path="/messages/alerts" element={live ? <Homelab.AlertsPage /> : <MessagesPage alertsMode />} />
        <Route path="/messages/:threadId" element={<MessagesPage />} />
        <Route path="/email" element={<EmailListPage />} />
        <Route path="/email/:mailId" element={<MailThreadPage />} />

        {/* 校园: 11, 12, 13, 14, 15, 16, 17 */}
        <Route path="/timetable" element={<Navigate to="/timetable/week" replace />} />
        <Route path="/timetable/week" element={<TimetableWeekPage />} />
        <Route path="/timetable/day" element={<TimetableDayPage />} />
        <Route path="/courses/:courseId" element={<CourseDetailPage />} />
        <Route path="/assignments" element={<AssignmentsPage />} />
        <Route path="/assignments/:assignmentId" element={<AssignmentDetailPage />} />
        <Route path="/campus" element={<CampusAccountPage />} />
        <Route path="/campus/import" element={<CampusImportPage />} />

        {/* 收藏与作品: 18, 19, 20, 21, 22, 23, 24, 25 */}
        <Route path="/collection" element={live ? <Collections.LiveCollectionPage /> : <CollectionPage />} />
        <Route path="/collection/new" element={live ? <Collections.LiveCapturePage /> : <CapturePage />} />
        <Route path="/collection/:itemId/edit" element={live ? <Collections.LiveCapturePage /> : <CapturePage />} />
        <Route path="/collection/categories" element={live ? <Collections.LiveCategoriesPage /> : <CategoriesPage />} />
        <Route path="/collection/article/:itemId" element={live ? <Collections.LiveCollectionDetailPage /> : <ReaderPage />} />
        <Route path="/collection/video/:itemId" element={live ? <Collections.LiveCollectionDetailPage /> : <VideoDetailPage />} />
        <Route path="/collection/link/:itemId" element={live ? <Collections.LiveCollectionDetailPage /> : <LinkOnlyPage />} />
        <Route path="/portfolio" element={live ? <Collections.LivePortfolioPage /> : <PortfolioPage />} />
        <Route path="/portfolio/new" element={live ? <Collections.LiveProjectNewPage /> : <ProjectEditPage />} />
        <Route path="/portfolio/:id" element={live ? <Collections.LiveProjectDetailPage /> : <DemoProjectDetailPage />} />

        {/* 生活与资产: 26, 27, 28, 29, 30, 31, 32, 33, 34, 35 */}
        <Route path="/journal" element={live ? <Life.JournalPage /> : <JournalPage />} />
        <Route path="/journal/new" element={live ? <Life.JournalEditPage /> : <JournalEditPage />} />
        <Route path="/journal/:entryId/edit" element={live ? <Life.JournalEditPage /> : <JournalEditPage />} />
        <Route path="/footprints" element={live ? <Life.FootprintsPage /> : <FootprintsPage />} />
        <Route path="/health" element={live ? <Life.HealthPage /> : <HealthPage />} />
        <Route path="/ledger" element={live ? <Life.LedgerPage /> : <LedgerPage />} />
        <Route path="/ledger/new" element={live ? <Life.TransactionEditPage /> : <TransactionEditPage />} />
        <Route path="/ledger/:txId" element={live ? <Life.TransactionDetailPage /> : <TransactionDetailPage />} />
        <Route path="/ledger/:txId/edit" element={live ? <Life.TransactionEditPage /> : <TransactionEditPage />} />
        <Route path="/finance" element={live ? <Life.FinancePage /> : <FinancePage />} />
        <Route path="/subscriptions" element={live ? <Life.SubscriptionsPage /> : <SubscriptionsPage />} />
        <Route path="/subscriptions/:subId" element={live ? <Life.RenewalPage /> : <RenewalPage />} />

        {/* Homelab: 36, 37, 38, 39, 40, 41, 42 */}
        <Route path="/devices" element={live ? <Homelab.DevicesPage /> : <DevicesPage />} />
        <Route path="/devices/:deviceId" element={live ? <Homelab.DeviceDetailPage /> : <DeviceDetailPage />} />
        <Route path="/apps" element={live ? <Homelab.AppsPage /> : <AppsPage />} />
        <Route path="/routes" element={live ? <Homelab.RoutesPage /> : <RoutesPage />} />
        <Route path="/tailscale" element={live ? <Homelab.TailscalePage /> : <TailscalePage />} />
        <Route path="/events" element={live ? <Homelab.EventsPage /> : <EventsPage />} />
        <Route path="/events/:eventId" element={live ? <Homelab.EventDetailPage /> : <EventDetailPage />} />

        {/* 偏好与接入: 44, 45, 46, 47, 48 */}
        <Route path="/more" element={<MorePage />} />
        <Route path="/settings" element={live ? <LiveSettingsPage /> : <SettingsPage />} />
        <Route path="/connections" element={live ? <LiveConnections /> : <ConnectionsPage />} />
        <Route path="/shortcuts" element={<ShortcutsPage />} />
        <Route path="/onboarding" element={<OnboardingPage />} />

        {/* Fallback */}
        <Route path="*" element={<Navigate to="/today" replace />} />
      </Routes>
    </AppShell>
  );
};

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
              <AppRoutes />
            </AppProvider>
          </SessionGate>
        }
      />
    </Routes>
  </BrowserRouter>
);

export default App;
