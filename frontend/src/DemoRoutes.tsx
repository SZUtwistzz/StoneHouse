import React from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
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

/** Synchronous demo routes used by offline 49-page prototype acceptance tests; tree-shaken from production App. */
export const DemoAppRoutes: React.FC = () => {
  React.useEffect(() => { void loadDemoStyles(); }, []);
  return (
    <AppShell assistant={null}>
      <Routes>
        <Route path="/" element={<TodayPage />} />
        <Route path="/today" element={<TodayPage />} />
        <Route path="/inbox" element={<InboxPage />} />
        <Route path="/search" element={<SearchPage />} />
        <Route path="/tasks" element={<TasksPage />} />
        <Route path="/tasks/new" element={<TaskEditPage />} />
        <Route path="/tasks/:taskId/edit" element={<TaskEditPage />} />

        <Route path="/messages" element={<MessagesPage />} />
        <Route path="/messages/alerts" element={<MessagesPage alertsMode />} />
        <Route path="/messages/:threadId" element={<MessagesPage />} />
        <Route path="/email" element={<EmailListPage />} />
        <Route path="/email/:mailId" element={<MailThreadPage />} />

        <Route path="/timetable" element={<Navigate to="/timetable/week" replace />} />
        {/* 演示模式没有日程接口：沿用静态课表 */}
        <Route path="/calendar/*" element={<Navigate to="/timetable/week" replace />} />
        <Route path="/timetable/week" element={<TimetableWeekPage />} />
        <Route path="/timetable/day" element={<TimetableDayPage />} />
        <Route path="/courses/:courseId" element={<CourseDetailPage />} />
        <Route path="/assignments" element={<AssignmentsPage />} />
        <Route path="/assignments/:assignmentId" element={<AssignmentDetailPage />} />
        <Route path="/campus" element={<CampusAccountPage />} />
        <Route path="/campus/import" element={<CampusImportPage />} />

        <Route path="/collection" element={<CollectionPage />} />
        <Route path="/collection/new" element={<CapturePage />} />
        <Route path="/collection/:itemId/edit" element={<CapturePage />} />
        <Route path="/collection/categories" element={<CategoriesPage />} />
        <Route path="/collection/article/:itemId" element={<ReaderPage />} />
        <Route path="/collection/video/:itemId" element={<VideoDetailPage />} />
        <Route path="/collection/link/:itemId" element={<LinkOnlyPage />} />
        <Route path="/portfolio" element={<PortfolioPage />} />
        <Route path="/portfolio/new" element={<ProjectEditPage />} />
        <Route path="/portfolio/:id" element={<DemoProjectDetailPage />} />

        <Route path="/journal" element={<JournalPage />} />
        <Route path="/journal/new" element={<JournalEditPage />} />
        <Route path="/journal/:entryId/edit" element={<JournalEditPage />} />
        <Route path="/footprints" element={<FootprintsPage />} />
        <Route path="/health" element={<HealthPage />} />
        <Route path="/ledger" element={<LedgerPage />} />
        <Route path="/ledger/new" element={<TransactionEditPage />} />
        <Route path="/ledger/:txId" element={<TransactionDetailPage />} />
        <Route path="/ledger/:txId/edit" element={<TransactionEditPage />} />
        <Route path="/finance" element={<FinancePage />} />
        <Route path="/subscriptions" element={<SubscriptionsPage />} />
        <Route path="/subscriptions/:subId" element={<RenewalPage />} />

        <Route path="/devices" element={<DevicesPage />} />
        <Route path="/devices/:deviceId" element={<DeviceDetailPage />} />
        <Route path="/apps" element={<AppsPage />} />
        <Route path="/routes" element={<RoutesPage />} />
        <Route path="/tailscale" element={<TailscalePage />} />
        <Route path="/events" element={<EventsPage />} />
        <Route path="/events/:eventId" element={<EventDetailPage />} />

        <Route path="/more" element={<MorePage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/connections" element={<ConnectionsPage />} />
        <Route path="/shortcuts" element={<ShortcutsPage />} />
        <Route path="/onboarding" element={<OnboardingPage />} />

        <Route path="*" element={<Navigate to="/today" replace />} />
      </Routes>
    </AppShell>
  );
};
