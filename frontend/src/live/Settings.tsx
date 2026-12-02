import { useState } from 'react';
import { Link } from 'react-router-dom';
import { type Get, useOwnerId, useResource, write } from './api';
import { AiAssistantSettings } from './AiAssistant';
import { OutageNotifications, pushOrigin } from './OutageNotifications';
import { Page, PageHeader, Section, Select, Skeleton } from '../components/ui';

export { Appearance } from './WorkbenchChrome';

const SECTIONS = [
  { id: 'general', label: '通用' },
  { id: 'appearance', label: '外观' },
  { id: 'connections', label: '连接' },
  { id: 'ai', label: 'AI 助手' },
  { id: 'shortcuts', label: '快捷键' },
  { id: 'account', label: '账户' },
] as const;

/** 45 设置 (PR-10): Claude-style settings — a sub-navigation on the left, plain sections on the right. */
export function LiveSettingsPage() {
  const ownerId = useOwnerId();
  const settings = useResource<Get<'/v1/settings'>>('/v1/settings');
  const session = useResource<Get<'/v1/auth/session'>>('/v1/auth/session');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const notificationLab = window.location.protocol === 'https:' &&
    document.head.querySelector('meta[name="stonehouse-assistant-lab"]')?.getAttribute('content') === '1';
  const notifications = ownerId && (window.location.origin === pushOrigin || notificationLab);
  async function save(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true); setError('');
    try { await action(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  return <Page width="wide" className="settings-page">
    <PageHeader title="设置" />
    <div className="settings-layout">
      <nav className="settings-nav" aria-label="设置分区">
        {SECTIONS.map(section => <a key={section.id} href={'#' + section.id}>{section.label}</a>)}
        {notifications && <a href="#notifications">通知</a>}
      </nav>
      <div className="settings-body">
        <Section id="general" title="通用">
          <div className="settings-rows">
            <div className="settings-row"><span>时间与地区</span><span className="settings-value">整个工作台按北京时间（UTC+8）显示</span></div>
            <div className="settings-row"><span>首次选择来源</span><Link className="btn btn-sm" to="/onboarding">打开向导</Link></div>
          </div>
        </Section>

        <Section id="appearance" title="外观">
          {settings.loading && <Skeleton label="正在读取偏好…" lines={2} variant="text" />}
          {settings.error && <p role="alert">{settings.error} <button className="btn" onClick={settings.reload}>重新读取</button></p>}
          {settings.data && <div className="settings-fields settings-rows">
            <label className="settings-row">外观<Select ariaLabel="外观" disabled={busy} value={settings.data.appearance}
              options={[{ value: 'light', label: '浅色' }, { value: 'dark', label: '深色' }, { value: 'system', label: '跟随系统' }]}
              onChange={appearance => void save(() => write('PATCH', '/v1/settings', { appearance }))} /></label>
            <label className="settings-row">阅读字号<Select ariaLabel="阅读字号" disabled={busy} value={String(settings.data.readerFontSize)}
              options={Array.from({ length: 13 }, (_, i) => ({ value: String(i + 14), label: `${i + 14} px` }))}
              onChange={size => void save(() => write('PATCH', '/v1/settings', { readerFontSize: Number(size) }))} /></label>
          </div>}
        </Section>

        <Section id="connections" title="连接">
          <div className="settings-rows">
            <div className="settings-row"><span>账号与连接<small>消息、邮箱、校园、订阅日历等来源的权限与同步</small></span><Link className="btn btn-sm" to="/connections">管理连接</Link></div>
          </div>
        </Section>

        <AiAssistantSettings />

        <Section id="shortcuts" title="快捷键">
          <div className="settings-rows">
            <div className="settings-row"><span>搜索 · 助手 · 侧栏</span><Link className="btn btn-sm" to="/shortcuts">查看全部快捷键</Link></div>
          </div>
        </Section>

        {notifications && <section id="notifications" className="ui-section settings-notifications">
          {!notificationLab && <OutageNotifications key={ownerId} ownerId={ownerId} />}
          <OutageNotifications key={ownerId + '-assistant'} ownerId={ownerId} topic="assistant" lab={notificationLab} />
        </section>}

        <Section id="account" title="账户">
          <div className="settings-rows">
            {session.data && <div className="settings-row"><span>当前账户</span><span className="settings-value">{session.data.owner.displayName}</span></div>}
            {session.data?.session && <div className="settings-row"><span>退出这台设备</span><button className="btn btn-sm" disabled={busy} onClick={() => void save(async () => {
              await write('POST', '/v1/auth/logout'); window.dispatchEvent(new Event('stonehouse-session-expired'));
            })}>退出登录</button></div>}
          </div>
          {error && <p role="alert">{error}</p>}
        </Section>
      </div>
    </div>
  </Page>;
}
