import { clearResourceCache, useLive, useLocalSimulation, useResource, write, type Get } from '../live/api';
import { prefetchNavChunk } from '../routeChunks';
import React, { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  CircleAlert,
  Info,
  TriangleAlert,
  Bell,
  BookOpen,
  CalendarDays,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Compass,
  CreditCard,
  FolderKanban,
  Inbox,
  Keyboard,
  LayoutGrid,
  Mail,
  Footprints,
  MessageCircle,
  MoreHorizontal,
  Network,
  Receipt,
  RotateCcw,
  Search,
  Server,
  Settings,
  Share2,
  Sparkles,
  Star,
  Sun,
  SunMedium,
  Moon,
  Monitor,
  Check,
  LogOut,
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-react';
import { useAppStore } from '../store/AppStore';
import type { MobileTab } from '../types/models';
import { SearchModal } from './SearchModal';
import { PageIndexDrawer } from './PageIndexDrawer';
import { StoneHouseMark } from './StoneHouseMark';
import { HouseBotMark } from './HouseBotMark';
import { SHORTCUT_PRIORITY, useShortcut } from './shortcuts';
import { AssistantHeaderButton, AssistantProvider, AssistantTopbarButton } from './assistant';
import { m } from 'motion/react';
import { IconButton, Kbd, Menu, MotionScope, PRESENCE, Presence, TooltipLayer, popBelow } from './ui';
import type { ToastTone } from '../store/AppStore';
import { APPEARANCE_KEY } from './theme';
import { useOwnerProfile } from '../live/ownerProfile';
import { useEntryTransition } from '../live/sessionTransition';

const SIDEBAR_KEY = 'stonehouse.ui.sidebar.collapsed';
/** Homelab is a quiet, foldable group: folded unless the owner opened it, an alert is waiting, or one of its pages is open. */
const HOMELAB_KEY = 'stonehouse.ui.sidebar.homelab.collapsed';
const HOMELAB_NAV = new Set(['devices', 'apps', 'routes', 'tailscale', 'events']);
const APPEARANCES = [
  { value: 'light', label: '浅色', icon: SunMedium },
  { value: 'dark', label: '深色', icon: Moon },
  { value: 'system', label: '跟随系统', icon: Monitor },
];

interface RouteMeta {
  crumb: string[];
  desktopNav: string;
  mobileTitle?: string;
  isTopLevelMobile?: boolean;
  defaultMobileTab: MobileTab;
  backTo?: string;
  noPad?: boolean;
}

function resolveRouteMeta(pathname: string): RouteMeta {
  if (pathname === '/' || pathname === '/today') {
    return { crumb: ['工作台', '今天'], desktopNav: 'today', isTopLevelMobile: true, defaultMobileTab: 'today' };
  }
  if (pathname === '/inbox') {
    return { crumb: ['工作台', '收件箱'], desktopNav: 'inbox', isTopLevelMobile: true, defaultMobileTab: 'inbox' };
  }
  if (pathname === '/housebot') {
    return { crumb: ['工作台', 'HouseBot'], desktopNav: 'housebot', isTopLevelMobile: true, defaultMobileTab: 'housebot', noPad: true };
  }
  if (pathname.startsWith('/search')) {
    return { crumb: ['工作台', '搜索'], desktopNav: 'search', mobileTitle: '搜索', defaultMobileTab: 'today', backTo: '/today' };
  }
  if (pathname.startsWith('/tasks')) {
    const isEdit = pathname.includes('/edit') || pathname.endsWith('/new');
    return {
      crumb: isEdit ? ['工作台', '待办', '编辑待办'] : ['工作台', '待办'],
      desktopNav: 'tasks',
      mobileTitle: isEdit ? '编辑待办' : '待办',
      defaultMobileTab: 'today',
      backTo: isEdit ? '/tasks' : '/today',
    };
  }
  if (pathname === '/messages') {
    return {
      crumb: ['工作台', '消息'],
      desktopNav: 'messages',
      isTopLevelMobile: true,
      defaultMobileTab: 'messages',
      noPad: true,
    };
  }
  if (pathname === '/messages/alerts') {
    return {
      crumb: ['工作台', '消息', '线上告警'],
      desktopNav: 'messages',
      mobileTitle: '线上告警',
      defaultMobileTab: 'messages',
      backTo: '/messages',
      noPad: true,
    };
  }
  if (pathname.startsWith('/messages/')) {
    return {
      crumb: ['工作台', '消息', '会话详情'],
      desktopNav: 'messages',
      mobileTitle: '会话',
      defaultMobileTab: 'messages',
      backTo: '/messages',
      noPad: true,
    };
  }
  if (pathname.startsWith('/email')) {
    const isDetail = pathname !== '/email';
    return {
      crumb: isDetail ? ['工作台', '邮箱', '邮件线程'] : ['工作台', '邮箱'],
      desktopNav: 'email',
      mobileTitle: isDetail ? '邮件详情' : '邮箱',
      defaultMobileTab: 'more',
      backTo: isDetail ? '/email' : '/more',
    };
  }
  if (pathname.startsWith('/calendar')) {
    return {
      crumb: ['日程'],
      desktopNav: 'calendar',
      mobileTitle: '日程',
      defaultMobileTab: 'today',
      backTo: '/today',
    };
  }
  if (pathname.startsWith('/timetable')) {
    return {
      crumb: ['校园', '课程表'],
      desktopNav: 'calendar',
      mobileTitle: '课程表',
      defaultMobileTab: 'today',
      backTo: '/today',
    };
  }
  if (pathname.startsWith('/courses/')) {
    return {
      crumb: ['日程', '课程详情'],
      desktopNav: 'calendar',
      mobileTitle: '课程详情',
      defaultMobileTab: 'today',
      backTo: '/calendar/day',
    };
  }
  if (pathname.startsWith('/assignments')) {
    const isDetail = pathname !== '/assignments';
    return {
      crumb: isDetail ? ['校园', '畅课作业', '作业详情'] : ['校园', '畅课作业'],
      desktopNav: 'assignments',
      mobileTitle: isDetail ? '作业详情' : '畅课作业',
      defaultMobileTab: 'today',
      backTo: isDetail ? '/assignments' : '/today',
    };
  }
  if (pathname.startsWith('/campus')) {
    const isImport = pathname.includes('import');
    return {
      crumb: isImport ? ['日程', '课表导入预览'] : ['校园', '校园账号与来源'],
      desktopNav: isImport ? 'calendar' : 'assignments',
      mobileTitle: isImport ? '导入课表' : '校园连接',
      defaultMobileTab: 'more',
      backTo: isImport ? '/campus' : '/calendar',
    };
  }
  if (pathname.startsWith('/collection')) {
    const isSub = pathname !== '/collection';
    return {
      crumb: isSub ? ['个人', '收藏库', '详情'] : ['个人', '收藏库'],
      desktopNav: 'collection',
      mobileTitle: isSub ? '收藏详情' : '收藏库',
      defaultMobileTab: 'more',
      backTo: isSub ? '/collection' : '/more',
    };
  }
  if (pathname.startsWith('/portfolio')) {
    const detail = pathname === '/portfolio' ? null : pathname === '/portfolio/new' ? '添加作品集' : '作品详情';
    return {
      crumb: detail ? ['个人', '作品集', detail] : ['个人', '作品集'],
      desktopNav: 'portfolio',
      mobileTitle: detail ?? '作品集',
      defaultMobileTab: 'more',
      backTo: detail ? '/portfolio' : '/more',
    };
  }
  if (pathname.startsWith('/journal')) {
    const isEdit = pathname !== '/journal';
    return {
      crumb: isEdit ? ['个人', '日记', '日记编辑'] : ['个人', '日记'],
      desktopNav: 'journal',
      mobileTitle: isEdit ? '日记编辑' : '日记',
      defaultMobileTab: 'more',
      backTo: isEdit ? '/journal' : '/more',
    };
  }
  if (pathname === '/footprints') {
    return { crumb: ['个人', '足迹'], desktopNav: 'footprints', mobileTitle: '足迹', defaultMobileTab: 'more', backTo: '/more' };
  }
  if (pathname === '/health') {
    return { crumb: ['个人', '健康'], desktopNav: 'more', mobileTitle: '健康', defaultMobileTab: 'more', backTo: '/more' };
  }
  if (pathname.startsWith('/ledger')) {
    const isSub = pathname !== '/ledger';
    return {
      crumb: isSub ? ['资产', '账本', '账单'] : ['资产', '账本', '账单明细'],
      desktopNav: 'ledger',
      mobileTitle: isSub ? '账单' : '账本',
      defaultMobileTab: 'more',
      backTo: isSub ? '/ledger' : '/more',
    };
  }
  if (pathname === '/finance') {
    return { crumb: ['资产', '账本', '财务概览'], desktopNav: 'ledger', mobileTitle: '财务概览', defaultMobileTab: 'more', backTo: '/ledger' };
  }
  if (pathname.startsWith('/subscriptions')) {
    const isSub = pathname !== '/subscriptions';
    return {
      crumb: isSub ? ['资产', '订阅', '续费提醒'] : ['资产', '订阅'],
      desktopNav: 'subscriptions',
      mobileTitle: isSub ? '续费提醒' : '订阅',
      defaultMobileTab: 'more',
      backTo: isSub ? '/subscriptions' : '/more',
    };
  }
  if (pathname.startsWith('/devices')) {
    const isSub = pathname !== '/devices';
    return {
      crumb: isSub ? ['Homelab', '设备概览', '设备详情'] : ['Homelab', '设备概览'],
      desktopNav: 'devices',
      mobileTitle: isSub ? '设备详情' : '设备概览',
      defaultMobileTab: 'more',
      backTo: isSub ? '/devices' : '/more',
    };
  }
  if (pathname === '/apps') {
    return { crumb: ['Homelab', '应用'], desktopNav: 'apps', mobileTitle: '应用', defaultMobileTab: 'more', backTo: '/more' };
  }
  if (pathname === '/routes') {
    return { crumb: ['Homelab', '路由与代理'], desktopNav: 'routes', mobileTitle: '路由与代理', defaultMobileTab: 'more', backTo: '/more' };
  }
  if (pathname === '/tailscale') {
    return { crumb: ['Homelab', 'Tailscale · DERP'], desktopNav: 'tailscale', mobileTitle: 'Tailscale · DERP', defaultMobileTab: 'more', backTo: '/more' };
  }
  if (pathname.startsWith('/events')) {
    const isSub = pathname !== '/events';
    return {
      crumb: isSub ? ['Homelab', '事件与告警', '事件详情'] : ['Homelab', '事件与告警'],
      desktopNav: 'events',
      mobileTitle: isSub ? '事件详情' : '事件与告警',
      defaultMobileTab: 'more',
      backTo: isSub ? '/events' : '/more',
    };
  }
  if (pathname === '/more') {
    return { crumb: ['工作台', '更多'], desktopNav: 'more', isTopLevelMobile: true, defaultMobileTab: 'more' };
  }
  if (pathname === '/settings') {
    return { crumb: ['偏好与接入', '设置'], desktopNav: 'settings', mobileTitle: '设置', defaultMobileTab: 'more', backTo: '/more' };
  }
  if (pathname === '/connections') {
    return { crumb: ['偏好与接入', '连接管理'], desktopNav: 'settings', mobileTitle: '连接管理', defaultMobileTab: 'more', backTo: '/settings' };
  }
  if (pathname === '/shortcuts') {
    return { crumb: ['偏好与接入', '快捷键'], desktopNav: 'shortcuts', mobileTitle: '快捷键', defaultMobileTab: 'more', backTo: '/settings' };
  }
  if (pathname === '/onboarding') {
    return { crumb: ['偏好与接入', '首次选择来源'], desktopNav: 'settings', mobileTitle: '添加第一个来源', defaultMobileTab: 'more', backTo: '/settings' };
  }
  return { crumb: ['工作台', '今天'], desktopNav: 'today', isTopLevelMobile: true, defaultMobileTab: 'today' };
}

const TOAST_ICONS: Record<ToastTone, typeof Check> = { ok: Check, info: Info, warn: TriangleAlert, danger: CircleAlert };

export const AppShell: React.FC<{ children: React.ReactNode; assistant?: React.ReactNode }> = ({ children, assistant }) => {
  const location = useLocation();
  const navigate = useNavigate();
  const {
    events,
    conversations,
    inbox,
    searchModalOpen,
    setSearchModalOpen,
    pageIndexOpen,
    setPageIndexOpen,
    mobileOriginTab,
    setMobileOriginTab,
    shortcutHint,
    isMacDisplay,
    scrollPositions,
    toasts,
    dismissToast,
    resetDemoData,
  } = useAppStore();

  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem(SIDEBAR_KEY) === '1'; } catch { return false; }
  });
  const [scrolled, setScrolled] = useState(false);
  const { displayName } = useOwnerProfile();
  const entry = useEntryTransition();
  const [enteringMode, setEnteringMode] = useState<'fresh' | 'restored' | null>(() =>
    entry.mode === 'fresh-login' ? 'fresh' : entry.mode === 'restored' ? 'restored' : null
  );
  useEffect(() => {
    if (entry.mode === 'none' || entry.id === 0) return;
    const mode = entry.mode === 'fresh-login' ? 'fresh' : 'restored';
    setEnteringMode(mode);
    const timer = window.setTimeout(() => setEnteringMode(null), mode === 'fresh' ? 1120 : 280);
    return () => window.clearTimeout(timer);
  }, [entry.id, entry.mode]);
  const lastTriggerRef = useRef<HTMLElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const meta = resolveRouteMeta(location.pathname);

  const live = useLive();
  const local = useLocalSimulation();
  const mode = live ? (local ? '模拟数据' : '工作台') : '演示模式';
  const modeTone: 'live' | 'simulation' | 'demo' = live ? (local ? 'simulation' : 'live') : 'demo';
  const accountName = live ? (displayName || '我的工作台') : '演示用户';
  const modeNote = modeTone === 'simulation' ? '模拟数据' : modeTone === 'demo' ? '演示模式' : null;
  const [currentAppearance, setCurrentAppearance] = useState<string | null>(() => {
    try { return localStorage.getItem(APPEARANCE_KEY); } catch { return null; }
  });
  // Same request as Settings › 外观; the server value stays the source of truth.
  async function changeAppearance(value: string) {
    try {
      await write('PATCH', '/v1/settings', { appearance: value });
      setCurrentAppearance(value);
    } catch { navigate('/settings'); }
  }
  // Same sign-out as Settings › 退出登录.
  async function signOut() {
    try {
      await write('POST', '/v1/auth/logout');
      clearResourceCache();
      window.dispatchEvent(new Event('stonehouse-session-expired'));
    } catch { navigate('/settings'); }
  }
  const remoteChrome = useResource<Get<'/v1/workbench/chrome'>>(live ? '/v1/workbench/chrome' : null);
  const pendingAlertCount = live ? remoteChrome.data?.badges?.pendingAlerts ?? 0 : events.filter((e) => e.status === 'pending').length;
  const unreadThreadsCount = live ? remoteChrome.data?.badges?.unreadConversations ?? 0 : conversations.filter((c) => c.unreadCount > 0).length;
  const pendingInboxCount = live ? remoteChrome.data?.badges?.pendingInbox : inbox.filter((i) => i.status === 'pending').length;
  const pendingDecisions = remoteChrome.data?.badges?.pendingAssistantDecisions ?? 0;

  // Homelab group: the stored preference (folded by default) gives way while an alert waits or a Homelab page is open.
  // A click while it is held open that way wins until that reason changes; every click also becomes the stored preference.
  const homelabActive = HOMELAB_NAV.has(meta.desktopNav);
  const homelabReason = `${homelabActive}:${pendingAlertCount > 0}`;
  const [homelabFolded, setHomelabFolded] = useState(() => {
    try { return localStorage.getItem(HOMELAB_KEY) !== '0'; } catch { return true; }
  });
  const [homelabPick, setHomelabPick] = useState<{ reason: string; open: boolean } | null>(null);
  const homelabOpen = homelabPick?.reason === homelabReason ? homelabPick.open
    : homelabActive || pendingAlertCount > 0 || !homelabFolded;
  const toggleHomelab = () => {
    const open = !homelabOpen;
    setHomelabPick({ reason: homelabReason, open });
    setHomelabFolded(!open);
    try { localStorage.setItem(HOMELAB_KEY, open ? '0' : '1'); } catch { /* preference only */ }
  };
  // The message list and live conversation each own their mobile header.
  const hideOuterMobileHeader = location.pathname === '/messages' ||
    (live && location.pathname.startsWith('/messages/') && location.pathname !== '/messages/alerts');

  // ⌘K / Ctrl+K toggles search; Esc closes the topmost shell overlay and restores focus.
  useShortcut({ key: 'k', mod: true, priority: SHORTCUT_PRIORITY.search }, () => {
    if (!searchModalOpen) {
      lastTriggerRef.current = document.activeElement as HTMLElement | null;
      setSearchModalOpen(true);
    } else {
      setSearchModalOpen(false);
      lastTriggerRef.current?.focus();
    }
  });
  useShortcut({ key: 'Escape', priority: SHORTCUT_PRIORITY.search }, () => {
    if (searchModalOpen) {
      setSearchModalOpen(false);
      lastTriggerRef.current?.focus();
    } else if (pageIndexOpen) {
      setPageIndexOpen(false);
    } else {
      return false;
    }
  });

  // ⌘\ / Ctrl+\ collapses the sidebar to an icon rail (D6).
  const toggleSidebar = () => setCollapsed(value => {
    const next = !value;
    try { localStorage.setItem(SIDEBAR_KEY, next ? '1' : '0'); } catch { /* preference only */ }
    return next;
  });
  useShortcut({ key: '\\', mod: true, priority: SHORTCUT_PRIORITY.base }, () => { toggleSidebar(); });

  // Restore scroll position per route
  useEffect(() => {
    const el = contentRef.current;
    if (!el) return;
    const saved = scrollPositions.current[location.pathname] ?? 0;
    el.scrollTop = saved;
    setScrolled(el.scrollTop > 4);
    const handleScroll = () => {
      scrollPositions.current[location.pathname] = el.scrollTop;
      setScrolled(el.scrollTop > 4);
    };
    el.addEventListener('scroll', handleScroll, { passive: true });
    return () => el.removeEventListener('scroll', handleScroll);
  }, [location.pathname, scrollPositions]);

  // Determine highlighted mobile tab based on origin path per HANDOFF.md
  const activeMobileTab: MobileTab = meta.isTopLevelMobile
    ? meta.defaultMobileTab
    : location.pathname.startsWith('/messages')
    ? 'messages'
    : location.pathname.startsWith('/inbox')
    ? 'inbox'
    : location.state?.returnTo === '/housebot' ? 'housebot' : mobileOriginTab || meta.defaultMobileTab;

  const navGroups: Array<{ title?: string; fold?: boolean; items: Array<{ key: string; label: string; icon: React.ComponentType<{ size?: number; strokeWidth?: number }>; onClick: (e: React.MouseEvent<HTMLButtonElement>) => void; badge?: React.ReactNode; badgeTitle?: string }> }> = [
    { items: [
      { key: 'today', label: '今天', icon: Sun, onClick: () => navigate('/today') },
      { key: 'calendar', label: '日程', icon: CalendarDays, onClick: () => navigate('/calendar') },
      { key: 'inbox', label: '收件箱', icon: Inbox, onClick: () => navigate('/inbox'), badge: pendingInboxCount || undefined, badgeTitle: `当前待分拣 ${pendingInboxCount} 条` },
      ...(live ? [{ key: 'housebot', label: 'HouseBot', icon: HouseBotMark, onClick: () => navigate('/housebot'),
        badge: pendingDecisions || undefined, badgeTitle: `${pendingDecisions} 件等你决定` }] : []),
      { key: 'messages', label: '消息', icon: MessageCircle, onClick: () => navigate('/messages'), badge: unreadThreadsCount > 0 ? unreadThreadsCount : undefined, badgeTitle: `未读会话 ${unreadThreadsCount} 个` },
      { key: 'email', label: '邮箱', icon: Mail, onClick: () => navigate('/email') },
      { key: 'tasks', label: '待办', icon: CheckSquare, onClick: () => navigate('/tasks') },
      { key: 'assignments', label: '畅课作业', icon: BookOpen, onClick: () => navigate('/assignments') },
    ] },
    { title: '个人', items: [
      { key: 'collection', label: '收藏库', icon: Star, onClick: () => navigate('/collection') },
      { key: 'portfolio', label: '作品集', icon: FolderKanban, onClick: () => navigate('/portfolio') },
      { key: 'journal', label: '日记', icon: BookOpen, onClick: () => navigate('/journal') },
      { key: 'footprints', label: '足迹', icon: Footprints, onClick: () => navigate('/footprints') },
    ] },
    { title: '资产', items: [
      { key: 'ledger', label: '账本', icon: Receipt, onClick: () => navigate('/ledger') },
      { key: 'subscriptions', label: '订阅', icon: CreditCard, onClick: () => navigate('/subscriptions') },
    ] },
    { title: 'Homelab', fold: true, items: [
      { key: 'devices', label: '设备概览', icon: Server, onClick: () => navigate('/devices') },
      { key: 'apps', label: '应用', icon: LayoutGrid, onClick: () => navigate('/apps') },
      { key: 'routes', label: '路由与代理', icon: Share2, onClick: () => navigate('/routes') },
      { key: 'tailscale', label: 'Tailscale · DERP', icon: Network, onClick: () => navigate('/tailscale') },
      { key: 'events', label: '事件与告警', icon: Bell, onClick: () => navigate('/events'), badge: pendingAlertCount > 0 ? pendingAlertCount : undefined },
    ] },
  ];

  const openSearchFromControl = (e: React.MouseEvent<HTMLElement>) => {
    lastTriggerRef.current = e.currentTarget;
    setSearchModalOpen(true);
  };

  const closeSearchAndRestoreFocus = () => {
    setSearchModalOpen(false);
    window.requestAnimationFrame(() => {
      lastTriggerRef.current?.focus();
    });
  };

  // Pointer enter fires on hover and on first touch, before the click, so the page code is already on its way.
  const prefetchOnIntent = (key: string) => live
    ? { onPointerEnter: () => prefetchNavChunk(key), onFocus: () => prefetchNavChunk(key) }
    : {};

  const goMobileTab = (tab: MobileTab, path: string) => {
    setMobileOriginTab(tab);
    navigate(path);
  };

  const handleMobileBack = () => {
    if (window.history.length > 1) {
      navigate(-1);
    } else if (meta.backTo) {
      navigate(meta.backTo);
    } else {
      navigate('/today');
    }
  };

  // Hide mobile tab bar only inside full-screen thread composer on very small screens? No — in 07-thread-iphone.png the tab bar stays clean at bottom, while composer stays visible above keyboard.
  return (
    <AssistantProvider pathname={location.pathname} pageLabel={meta.crumb[meta.crumb.length - 1]}>
    <div className={`app-shell${enteringMode === 'fresh' ? ' is-entering-fresh' : enteringMode === 'restored' ? ' is-entering-restored' : ''}`}>
      {/* DESKTOP LEFT SIDEBAR */}
      <aside className={`sidebar${collapsed ? ' is-collapsed' : ''}`} aria-label="主导航">
        <div className="sidebar-brand">
          {!collapsed && <Menu
            triggerLabel="Stone House"
            className="sidebar-brand-menu"
            header={live ? (local ? '模拟数据 · 保存在本机' : undefined) : '演示模式 · 数据只保存在这台设备'}
            items={live ? [
              { label: '连接管理', icon: LayoutGrid, onSelect: () => navigate('/connections') },
              { label: '首次选择来源', icon: Sparkles, onSelect: () => navigate('/onboarding') },
              { label: '功能索引（更多）', icon: Compass, onSelect: () => navigate('/more') },
              'separator',
              { label: '账户与偏好', icon: Settings, onSelect: () => navigate('/settings') },
            ] : [
              { label: '49 页验收目录', icon: LayoutGrid, onSelect: () => setPageIndexOpen(true) },
              { label: '首次选择来源', icon: Sparkles, onSelect: () => navigate('/onboarding') },
              { label: '功能索引（更多）', icon: Compass, onSelect: () => navigate('/more') },
              'separator',
              { label: '重置演示数据', icon: RotateCcw, onSelect: () => resetDemoData() },
            ]}
            trigger={({ open, toggle, id }) => (
              <button type="button" className="sidebar-brand-btn" aria-haspopup="menu" aria-expanded={open} aria-controls={id} onClick={toggle}>
                <StoneHouseMark size={26} />
                <span className="sidebar-wordmark">Stone House</span>
                <ChevronDown size={14} aria-hidden="true" />
              </button>
            )}
          />}
          <IconButton icon={collapsed ? PanelLeftOpen : PanelLeftClose} size="sm" className="sidebar-collapse"
            label={collapsed ? '展开侧栏' : '收起侧栏'} tooltip={`${collapsed ? '展开' : '收起'}侧栏 ${isMacDisplay ? '⌘\\' : 'Ctrl \\'}`}
            aria-expanded={!collapsed} onClick={toggleSidebar} />
        </div>

        <nav className="sidebar-scroll">
          {navGroups.map((group) => {
            const open = !group.fold || homelabOpen;
            const navButton = (item: typeof group.items[number]) => <button
              key={item.key}
              type="button"
              className={`nav-item ${meta.desktopNav === item.key ? 'active' : ''}`}
              aria-current={meta.desktopNav === item.key ? 'page' : undefined}
              data-tooltip={collapsed ? item.label : undefined} data-tooltip-side="right"
              {...prefetchOnIntent(item.key)}
              onClick={item.onClick}
            >
              <span className="nav-item-left">
                <span className="nav-item-icon">
                  <item.icon size={16} strokeWidth={1.6} />
                </span>
                <span className="nav-item-label">{item.label}</span>
              </span>
              {item.badge !== undefined && item.badge !== null && (
                <span className="nav-badge" title={item.badgeTitle}>{item.badge}</span>
              )}
            </button>;
            if (!group.fold) return <React.Fragment key={group.title ?? 'main'}>
              {group.title && <div className="sidebar-section-label">{group.title}</div>}
              {group.items.map(navButton)}
            </React.Fragment>;
            // Folded: every row folds away in place except the open page, which stays so the rail never loses it.
            return <React.Fragment key={group.title}>
              <button type="button" className="sidebar-section-toggle" aria-expanded={open} aria-controls="sidebar-fold-homelab"
                data-tooltip={collapsed ? `${open ? '收起' : '展开'} ${group.title}` : undefined} data-tooltip-side="right"
                onClick={toggleHomelab}>
                <span className="sidebar-section-name">{group.title}</span>
                <ChevronRight className="sidebar-section-chevron" size={13} strokeWidth={2} aria-hidden="true" />
                {!open && pendingAlertCount > 0 && <span className="nav-badge" title={`待处理告警 ${pendingAlertCount} 条`}>{pendingAlertCount}</span>}
              </button>
              <div id="sidebar-fold-homelab" className="sidebar-fold">
                {group.items.map(item => {
                  const shown = open || meta.desktopNav === item.key;
                  return <div key={item.key} className={'nav-fold' + (shown ? ' is-shown' : '')} inert={!shown}>
                    <div className="nav-fold-inner">{navButton(item)}</div>
                  </div>;
                })}
              </div>
            </React.Fragment>;
          })}
        </nav>

        <div className="sidebar-footer">
          <Menu
            triggerLabel="账户"
            placement="above"
            className="sidebar-account-menu"
            header={<><strong>{accountName}</strong>{modeNote && <span>{modeNote}</span>}</>}
            items={[
              { label: '设置', icon: Settings, onSelect: () => navigate('/settings') },
              ...(live ? [{ label: '连接管理', icon: LayoutGrid, onSelect: () => navigate('/connections') }] : []),
              { label: '快捷键', icon: Keyboard, onSelect: () => navigate('/shortcuts') },
              ...(live ? ['separator' as const,
                ...APPEARANCES.map(option => ({
                  label: option.label, icon: option.icon,
                  hint: currentAppearance === option.value ? <Check size={14} aria-label="当前" /> : undefined,
                  onSelect: () => void changeAppearance(option.value),
                })),
                'separator' as const,
                { label: '退出登录', icon: LogOut, onSelect: () => void signOut() }] : []),
            ]}
            trigger={({ open, toggle, id }) => (
              <button type="button" className="sidebar-account" aria-haspopup="menu" aria-expanded={open} aria-controls={id}
                aria-label={`账户菜单：${accountName}`} data-tooltip={collapsed ? accountName : undefined} data-tooltip-side="right" onClick={toggle}>
                <span className="sidebar-avatar" aria-hidden="true">{accountName.slice(0, 1)}</span>
                <span className="sidebar-account-name">{accountName}</span>
                <span className={`sidebar-mode-dot sidebar-mode-dot--${modeTone}`} aria-hidden="true" />
              </button>
            )}
          />
        </div>
      </aside>

      {/* MAIN WORKSPACE */}
      <div className="main-area">
        {/* Desktop Top Bar: no divider until the content scrolls */}
        <header className={`topbar${scrolled ? ' is-scrolled' : ''}`}>
          <div className="breadcrumbs" aria-label="面包屑导航">
            {meta.crumb.map((segment, index) => (
              <React.Fragment key={`${segment}-${index}`}>
                {index > 0 && <span className="crumb-sep" aria-hidden="true">/</span>}
                <span className={index === meta.crumb.length - 1 ? 'crumb-current' : ''}>
                  {segment}
                </span>
              </React.Fragment>
            ))}
          </div>

          <div className="topbar-right">
            {modeTone === 'live' ? (
              <button type="button" className="topbar-status" onClick={() => navigate('/connections')}
                aria-label="工作台已连接，查看连接管理" data-tooltip="工作台已连接">
                <span className="topbar-status-dot" aria-hidden="true" />
              </button>
            ) : (
              <button
                type="button"
                className="demo-pill"
                onClick={() => live ? navigate('/connections') : setPageIndexOpen(true)}
                title={live ? '这里显示的是本机模拟数据' : '查看 49 页验收目录或演示模式说明'}
              >
                <span className="demo-pill-dot" />
                <span>{mode}</span>
              </button>
            )}
            <button
              type="button"
              className="topbar-search-trigger"
              onClick={openSearchFromControl}
              aria-label={`全局搜索 ${shortcutHint}`}
            >
              <Search size={14} strokeWidth={1.7} />
              <span>搜索</span>
              <Kbd>{isMacDisplay ? '⌘K' : 'Ctrl K'}</Kbd>
            </button>
            <AssistantTopbarButton shortcut={isMacDisplay ? '⌘J' : 'Ctrl J'} />
          </div>
        </header>

        {/* Mobile Header: top-level pages show the brand, and a centered title once the large title scrolls away */}
        {!hideOuterMobileHeader && (
          <header className={`mobile-header ${meta.isTopLevelMobile ? 'is-top' : 'with-border'}${scrolled ? ' is-scrolled' : ''}`}>
            {meta.isTopLevelMobile ? (
              <button
                type="button"
                className="mobile-header-btn mobile-header-brand"
                onClick={() => live ? navigate('/connections') : setPageIndexOpen(true)}
                aria-label={live ? (local ? 'Stone House · 模拟数据' : 'Stone House') : 'Stone House · 演示模式'}
              >
                <StoneHouseMark size={26} />
                <span className="mobile-header-wordmark">Stone House</span>
                {modeTone !== 'live' && <span className="mobile-mode-pill">{live ? mode : '演示'}</span>}
              </button>
            ) : (
              <button
                type="button"
                className="mobile-header-btn mobile-header-back"
                onClick={handleMobileBack}
                aria-label="返回"
              >
                <ChevronLeft size={20} strokeWidth={1.8} />
                <span>{meta.mobileTitle ?? '返回'}</span>
              </button>
            )}
            {meta.isTopLevelMobile && <span className="mobile-header-title" aria-hidden="true">{meta.crumb[meta.crumb.length - 1]}</span>}

            <div className="mobile-header-actions">
              {!meta.isTopLevelMobile && modeTone !== 'live' && (
                <button
                  type="button"
                  className="mobile-header-btn"
                  onClick={() => live ? navigate('/connections') : setPageIndexOpen(true)}
                  aria-label={live ? '模拟数据说明' : '演示模式控制与目录'}
                >
                  <span className="mobile-mode-pill">{live ? mode : '演示'}</span>
                </button>
              )}
              <AssistantHeaderButton />
              <button
                type="button"
                className="mobile-header-btn"
                onClick={() => navigate('/search')}
                aria-label="搜索"
              >
                <Search size={20} strokeWidth={1.7} />
              </button>
            </div>
          </header>
        )}

        {/* Main Scrollable Content */}
        <main
          ref={contentRef}
          className={`main-content ${meta.noPad ? 'no-pad' : ''}`}
          tabIndex={-1}
        >
          {children}
        </main>

        <nav className={`mobile-tabbar${live ? ' has-housebot' : ''}`} aria-label="底部导航">
          <button
            type="button"
            className={`mobile-tab-btn ${activeMobileTab === 'today' ? 'active' : ''}`}
            onClick={() => goMobileTab('today', '/today')}
          >
            <Sun size={21} strokeWidth={1.7} />
            <span>今天</span>
          </button>
          <button
            type="button"
            className={`mobile-tab-btn ${activeMobileTab === 'inbox' ? 'active' : ''}`}
            onClick={() => goMobileTab('inbox', '/inbox')}
            {...prefetchOnIntent('inbox')}
          >
            <Inbox size={21} strokeWidth={1.7} />
            <span>收件箱</span>
          </button>
          {live && <button type="button" className={`mobile-tab-btn ${activeMobileTab === 'housebot' ? 'active' : ''}`}
            aria-current={activeMobileTab === 'housebot' ? 'page' : undefined}
            aria-label={pendingDecisions ? `HouseBot，${pendingDecisions} 件等你决定` : 'HouseBot'}
            onClick={() => goMobileTab('housebot','/housebot')} {...prefetchOnIntent('housebot')}>
            <span className="housebot-tab-mark"><HouseBotMark size={25} />
              {pendingDecisions > 0 && <span className="housebot-tab-count" aria-hidden="true">{pendingDecisions > 99 ? '99+' : pendingDecisions}</span>}
            </span><span>HouseBot</span>
          </button>}
          <button
            type="button"
            className={`mobile-tab-btn ${activeMobileTab === 'messages' ? 'active' : ''}`}
            onClick={() => goMobileTab('messages', '/messages')}
            {...prefetchOnIntent('messages')}
          >
            <MessageCircle size={21} strokeWidth={1.7} />
            <span>消息</span>
          </button>
          <button
            type="button"
            className={`mobile-tab-btn ${activeMobileTab === 'more' ? 'active' : ''}`}
            onClick={() => goMobileTab('more', '/more')}
            {...prefetchOnIntent('more')}
          >
            <MoreHorizontal size={21} strokeWidth={1.7} />
            <span>更多</span>
          </button>
        </nav>
      </div>

      {/* AI assistant panel slot: docked third column, overlay, or phone sheet */}
      {assistant}

      {/* Global Command Search Modal */}
      <Presence>{searchModalOpen && <SearchModal key="search" onClose={closeSearchAndRestoreFocus} />}</Presence>

      {/* 49-Page Verification Drawer */}
      {!live && pageIndexOpen && <PageIndexDrawer onClose={() => setPageIndexOpen(false)} />}

      {/* Toasts */}
      <TooltipLayer />
      <div className="toast-container" role="status" aria-live="polite">
        <MotionScope><Presence initial={false}>
          {toasts.map((t) => {
            const Icon = TOAST_ICONS[t.tone];
            return <m.div key={t.id} layout className={`toast toast--${t.tone}${t.action ? ' has-action' : ''}`} variants={popBelow} {...PRESENCE}>
              <Icon className="toast-icon" size={15} strokeWidth={2} aria-hidden="true" />
              <span className="toast-text">{t.text}</span>
              {t.action && <button type="button" className="toast-action" onClick={() => { dismissToast(t.id); t.action?.run(); }}>{t.action.label}</button>}
              {t.action && <span className="toast-timer" aria-hidden="true" />}
            </m.div>;
          })}
        </Presence></MotionScope>
      </div>
    </div>
    </AssistantProvider>
  );
};
