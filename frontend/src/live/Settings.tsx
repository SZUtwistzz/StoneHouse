import { useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Bell, Brain, ChevronRight, CircleUserRound, Keyboard, Palette, Plug, Settings2, Sparkles, type LucideIcon } from 'lucide-react';
import { type Get, useOwnerId, useResource, write } from './api';
import { AiAssistantSettings } from './AiAssistant';
import { PersonalAssistantSettings } from './PersonalAssistantSettings';
import { OutageNotifications, pushOrigin } from './OutageNotifications';
import { SettingGroup, SettingLink, SettingRow } from './SettingsRow';
import { useAppStore } from '../store/AppStore';
import { Badge, Button, InlineAlert, Kbd, PHONE_QUERY, Segmented, Select, Skeleton, useMediaQuery } from '../components/ui';

export { Appearance } from './WorkbenchChrome';

type SectionId = 'general' | 'appearance' | 'connections' | 'ai' | 'memory' | 'notifications' | 'shortcuts' | 'account';
const SECTIONS: Array<{ id: SectionId; label: string; icon: LucideIcon }> = [
  { id: 'general', label: '通用', icon: Settings2 },
  { id: 'appearance', label: '外观', icon: Palette },
  { id: 'connections', label: '连接', icon: Plug },
  { id: 'ai', label: 'AI 助手', icon: Sparkles },
  { id: 'memory', label: '记忆与技能', icon: Brain },
  { id: 'notifications', label: '通知', icon: Bell },
  { id: 'shortcuts', label: '快捷键', icon: Keyboard },
  { id: 'account', label: '账户', icon: CircleUserRound },
];

/** 45 设置: a glass sidebar beside one solid pane at a time; on phones a grouped list that opens each pane. */
export function LiveSettingsPage() {
  const ownerId = useOwnerId();
  const phone = useMediaQuery(PHONE_QUERY);
  const { hash } = useLocation();
  const notificationLab = window.location.protocol === 'https:' &&
    document.head.querySelector('meta[name="stonehouse-assistant-lab"]')?.getAttribute('content') === '1';
  const notifications = !!ownerId && (window.location.origin === pushOrigin || notificationLab);
  const sections = SECTIONS.filter(section => section.id !== 'notifications' || notifications);
  const asked = hash.slice(1);
  const found = sections.find(section => section.id === asked);
  const active = found ?? (phone ? null : sections[0]);

  const nav = <nav className="set-nav" aria-label="设置分区">
    <h1 className="set-title">设置</h1>
    <ul>
      {sections.map(({ id, label, icon: Icon }) => <li key={id}>
        <Link to={{ hash: id }} replace={!phone} aria-current={active?.id === id ? 'page' : undefined}>
          <Icon size={16} strokeWidth={1.75} aria-hidden="true" /><span>{label}</span>
          {phone && <ChevronRight size={15} aria-hidden="true" className="set-nav-chevron" />}
        </Link>
      </li>)}
    </ul>
  </nav>;

  return <div className="settings-page">
    <div className="set-shell">
      {(!phone || !active) && nav}
      {active && <section className="set-pane" aria-labelledby="set-pane-title" key={active.id}>
        <header className="set-pane-head">
          <h2 id="set-pane-title">{active.label}</h2>
        </header>
        <div className="set-pane-body">
          {active.id === 'general' && <GeneralPane />}
          {active.id === 'appearance' && <AppearancePane />}
          {active.id === 'connections' && <ConnectionsPane />}
          {active.id === 'ai' && <AiAssistantSettings />}
          {active.id === 'memory' && <PersonalAssistantSettings />}
          {active.id === 'notifications' && <div className="set-notifications">
            {!notificationLab && <OutageNotifications key={ownerId} ownerId={ownerId} />}
            <OutageNotifications key={ownerId + '-assistant'} ownerId={ownerId} topic="assistant" lab={notificationLab} />
          </div>}
          {active.id === 'shortcuts' && <ShortcutsPane />}
          {active.id === 'account' && <AccountPane />}
        </div>
      </section>}
    </div>
  </div>;
}

function useSave() {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function save(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true); setError('');
    try { await action(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  return { busy, error, save };
}

function GeneralPane() {
  return <SettingGroup>
    <SettingRow label="时区"><span className="set-value">北京时间 UTC+8</span></SettingRow>
    <SettingLink to="/onboarding" label="来源向导" />
  </SettingGroup>;
}

function AccountPane() {
  const session = useResource<Get<'/v1/auth/session'>>('/v1/auth/session');
  const { busy, error, save } = useSave();
  return <>
    <SettingGroup>
      {session.loading && <Skeleton label="正在读取账户…" lines={1} variant="text" />}
      {session.data && <SettingRow label="当前账户"><span className="set-value">{session.data.owner.displayName}</span></SettingRow>}
      {session.data?.session && <SettingRow label="这台设备">
        <Button size="sm" disabled={busy} onClick={() => void save(async () => {
          await write('POST', '/v1/auth/logout'); window.dispatchEvent(new Event('stonehouse-session-expired'));
        })}>退出登录</Button>
      </SettingRow>}
    </SettingGroup>
    {error && <InlineAlert>{error}</InlineAlert>}
  </>;
}

const APPEARANCE = [{ value: 'light', label: '浅色' }, { value: 'dark', label: '深色' }, { value: 'system', label: '跟随系统' }] as const;
const FONT_SIZES = Array.from({ length: 13 }, (_, i) => ({ value: String(i + 14), label: `${i + 14} px` }));

function AppearancePane() {
  const settings = useResource<Get<'/v1/settings'>>('/v1/settings');
  const { busy, error, save } = useSave();
  if (settings.loading) return <Skeleton label="正在读取偏好…" lines={2} variant="text" />;
  if (settings.error) return <InlineAlert action={<Button size="sm" onClick={settings.reload}>重试</Button>}>{settings.error}</InlineAlert>;
  if (!settings.data) return null;
  return <>
    <SettingGroup>
      <SettingRow label="主题">
        <Segmented label="主题" size="sm" value={settings.data.appearance} options={[...APPEARANCE]}
          onChange={appearance => void save(() => write('PATCH', '/v1/settings', { appearance }))} />
      </SettingRow>
      <SettingRow label="阅读字号">
        <Select ariaLabel="阅读字号" disabled={busy} value={String(settings.data.readerFontSize)} options={FONT_SIZES}
          onChange={size => void save(() => write('PATCH', '/v1/settings', { readerFontSize: Number(size) }))} />
      </SettingRow>
    </SettingGroup>
    {error && <InlineAlert>{error}</InlineAlert>}
  </>;
}

const CATEGORY: Record<string, string> = { chat: '消息', email: '邮箱', campus: '校园', code: '代码', life: '生活', homelab: '设备' };

function ConnectionsPane() {
  const query = useResource<Get<'/v1/connections'>>('/v1/connections');
  const items = query.data?.items ?? [];
  const groups = Object.keys(CATEGORY).map(category => ({ category, items: items.filter(c => c.category === category) }))
    .filter(group => group.items.length > 0);
  return <>
    {query.loading && <Skeleton label="正在读取连接…" lines={4} variant="text" />}
    {query.error && <InlineAlert action={<Button size="sm" onClick={query.reload}>重试</Button>}>{query.error}</InlineAlert>}
    {groups.map(({ category, items }, index) => <SettingGroup key={category} title={CATEGORY[category]}
      action={index === 0 && <Link className="btn btn-sm" to="/connections">添加或管理</Link>}>
      {items.map(c => <SettingLink key={c.id} to={'/connections?focus=' + encodeURIComponent(c.id)}
        label={c.displayName} hint={c.accountLabel ?? undefined}
        meta={c.status === 'ok'
          ? c.lastSuccessLabel && <span className="set-value">{c.lastSuccessLabel}</span>
          : <Badge tone={c.status === 'unverified' ? 'neutral' : 'warn'}>{c.statusLabel}</Badge>} />)}
    </SettingGroup>)}
    {query.data && !items.length && <SettingGroup><SettingLink to="/connections" label="添加第一个来源" /></SettingGroup>}
  </>;
}

function ShortcutsPane() {
  const { shortcutPlatform, setShortcutPlatform, isMacDisplay } = useAppStore();
  const mod = isMacDisplay ? '⌘' : 'Ctrl';
  const rows: Array<[string, ReactNode]> = [
    ['搜索', `${mod} K`],
    ['打开或收起助手', `${mod} J`],
    ['收起或展开侧栏', `${mod} \\`],
    ['关闭面板', 'Esc'],
    ['发送草稿', 'Enter'],
    ['换行', 'Shift Enter'],
  ];
  return <>
    <SettingGroup>
      <SettingRow label="键位">
        <Segmented label="键位" size="sm" value={shortcutPlatform} onChange={setShortcutPlatform}
          options={[{ value: 'auto', label: '自动' }, { value: 'mac', label: 'macOS' }, { value: 'win', label: 'Windows' }]} />
      </SettingRow>
    </SettingGroup>
    <SettingGroup>
      {rows.map(([action, key]) => <SettingRow key={action} label={action}><Kbd>{key}</Kbd></SettingRow>)}
    </SettingGroup>
  </>;
}
