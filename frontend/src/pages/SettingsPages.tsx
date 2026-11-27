import { useLive } from '../live/api';
import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  Bell,
  BookOpen,
  Calendar,
  Check,
  CheckSquare,
  ChevronRight,
  CreditCard,
  FolderKanban,
  Footprints,
  Github,
  GraduationCap,
  LayoutGrid,
  Mail,
  Network,
  Receipt,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  Settings,
  Share2,
  Sparkles,
  Star,
} from 'lucide-react';
import { useAppStore } from '../store/AppStore';
import { useAssistant } from '../components/assistant';
import { Kbd, ListGroup, ListRow, Page, PageHeader, Section, Segmented } from '../components/ui';

/* =========================================================
   44 更多 (iPhone Tab 4 常用入口目录 + 桌面功能索引)
========================================================= */
export const MorePage: React.FC = () => {
  const navigate = useNavigate();
  const { setMobileOriginTab, courses, assignments, collections, portfolio, footprints, health, events } =
    useAppStore();

  const goFromMore = (path: string) => {
    setMobileOriginTab('more');
    navigate(path);
  };

  const live = useLive();
  const assistant = useAssistant();
  const pendingAsg = assignments.filter((a) => a.platformStatus === 'pending').length;
  const pendingEvents = events.filter((e) => e.status === 'pending').length;
  const todayHealth = health.find((h) => h.id === 'h-thu') ?? health[0];

  const sections = [
    {
      title: '校园',
      items: [
        { label: '课程表', desc: `本周 ${courses.length} 门课 · 14:00 计算机网络`, path: '/timetable/day', icon: <Calendar size={18} /> },
        { label: '畅课作业', desc: `待提交 ${pendingAsg} 项 · 数据库实验三今晚截止`, path: '/assignments', icon: <BookOpen size={18} /> },
        { label: '校园账号与来源', desc: '深圳大学课表快照与畅课同步', path: '/campus', icon: <GraduationCap size={18} /> },
      ],
    },
    {
      title: '个人',
      items: [
        { label: '收藏库', desc: `共 ${collections.length} 条 · 文章与视频`, path: '/collection', icon: <Star size={18} /> },
        { label: '作品集', desc: portfolio.length === 0 ? '尚未添加，点击创建' : `已保存 ${portfolio.length} 项作品`, path: '/portfolio', icon: <FolderKanban size={18} /> },
        { label: '日记', desc: '今天有 1 篇草稿已保存', path: '/journal', icon: <BookOpen size={18} /> },
        { label: '足迹', desc: `最近记录 ${footprints.length} 条`, path: '/footprints', icon: <Footprints size={18} /> },
        { label: '健康', desc: `步数 ${todayHealth.steps.toLocaleString()} 步 · 活动 ${todayHealth.activeMinutes} 分钟`, path: '/health', icon: <Activity size={18} /> },
      ],
    },
    {
      title: '沟通与待办',
      items: [
        { label: '多账号邮箱', desc: 'Gmail · QQ 邮箱 · 网易邮箱', path: '/email', icon: <Mail size={18} /> },
        { label: '待办', desc: '个人任务与消息/邮件关联待办', path: '/tasks', icon: <CheckSquare size={18} /> },
      ],
    },
    {
      title: '资产',
      items: [
        { label: '账本', desc: '账单明细与本月 ¥142.00 概览', path: '/ledger', icon: <Receipt size={18} /> },
        { label: '订阅', desc: '即将续费与提醒管理', path: '/subscriptions', icon: <CreditCard size={18} /> },
      ],
    },
    {
      title: '设备与设置',
      items: [
        { label: '设备概览', desc: 'Windows 主机 · MacBook Air · iPhone · 存储服务器', path: '/devices', icon: <Server size={18} /> },
        { label: '应用', desc: '服务列表与轻量监控抽屉', path: '/apps', icon: <LayoutGrid size={18} /> },
        { label: '路由与代理', desc: '链路延迟、出口与流量', path: '/routes', icon: <Share2 size={18} /> },
        { label: 'Tailscale · DERP', desc: '直连与中继节点状态', path: '/tailscale', icon: <Network size={18} /> },
        { label: '事件与告警', desc: `待处理 ${pendingEvents} 条 · 历史可追溯`, path: '/events', icon: <Bell size={18} /> },
        { label: '设置', desc: '外观 · 连接管理 · 快捷键 · 初次使用', path: '/settings', icon: <Settings size={18} /> },
      ],
    },
  ];

  return (
    <Page width="default" className="more-page">
      <PageHeader title="更多" />
      {assistant?.available && (
        <button type="button" className="more-assistant" data-assistant-trigger aria-expanded={assistant.open}
          onClick={(e) => assistant.toggle(e.currentTarget)}>
          <Sparkles size={18} aria-hidden="true" />
          <span className="more-assistant-text">
            <span className="more-assistant-title">问助手</span>
            <span className="more-assistant-desc">查课程、作业、账本和待办，改动前先给你看预览</span>
          </span>
          <ChevronRight size={17} aria-hidden="true" />
        </button>
      )}
      {sections.map((sec) => (
        <Section key={sec.title} title={sec.title} className="more-section">
          <ListGroup>
            {sec.items.map((item) => (
              <ListRow key={item.path} onClick={() => goFromMore(item.path)}
                leading={item.icon} title={item.label} subtitle={!live ? item.desc : undefined}
                meta={<ChevronRight size={17} aria-hidden="true" />} />
            ))}
          </ListGroup>
        </Section>
      ))}
    </Page>
  );
};

/* =========================================================
   45 设置
========================================================= */
export const SettingsPage: React.FC = () => {
  const navigate = useNavigate();
  const { resetDemoData, setPageIndexOpen } = useAppStore();

  const rows = [
    { label: '外观', value: '浅色（暖纸基线 #FAF9F5）', action: null },
    { label: '导航与快捷入口', value: '查看功能索引', action: () => navigate('/more') },
    { label: '通知与提醒', value: '课前提醒与个人作业提醒独立保存', action: () => navigate('/assignments') },
    { label: '账号与连接', value: '微信 · QQ · 飞书 · 邮箱 · 畅课 · GitHub', action: () => navigate('/connections') },
    { label: '快捷键', value: '搜索 ⌘K / Ctrl+K · 助手 ⌘J / Ctrl+J', action: () => navigate('/shortcuts') },
    { label: '初次使用向导', value: '添加第一个来源', action: () => navigate('/onboarding') },
  ];

  return (
    <div className="demo-set-1">
      <div className="page-header">
        <div className="page-header-left">
          <div className="page-title-row">
            <div className="page-icon-box">
              <Settings size={22} strokeWidth={1.7} />
            </div>
            <h1 className="page-title">设置</h1>
          </div>
          <p className="page-subtitle">系统偏好、连接管理与演示环境控制</p>
        </div>
      </div>

      <div className="card demo-set-2">
        {rows.map((r, idx) => (
          <div
            key={r.label}
            role={r.action ? 'button' : undefined}
            tabIndex={r.action ? 0 : undefined}
            onClick={() => r.action?.()}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              padding: '15px 18px',
              borderBottom: idx === rows.length - 1 ? 'none' : '1px solid var(--border)',
              cursor: r.action ? 'pointer' : 'default',
            }}
          >
            <div>
              <div className="demo-set-3">{r.label}</div>
              <div className="demo-set-4">{r.value}</div>
            </div>
            {r.action && <ChevronRight size={16} color="var(--text-muted)" />}
          </div>
        ))}
      </div>

      <div className="card-subtle demo-set-5">
        <div>
          <div className="demo-set-6">演示模式状态</div>
          <div className="demo-set-7">
            当前尚未接入外部真实账号服务，所有示例数据集中管理并支持本地持久化。
          </div>
        </div>
        <div className="demo-set-8">
          <button type="button" className="btn btn-sm" onClick={() => setPageIndexOpen(true)}>
            49 页目录
          </button>
          <button type="button" className="btn btn-sm" onClick={resetDemoData}>
            <RotateCcw size={14} />
            <span>重置演示数据</span>
          </button>
        </div>
      </div>
    </div>
  );
};

/* =========================================================
   46 连接管理
========================================================= */
export const ConnectionsPage: React.FC = () => {
  const navigate = useNavigate();
  const { connections, reauthorizeConnection, updateConnectionState, pushToast } = useAppStore();
  const [selectedName, setSelectedName] = useState<string>('全部');

  const tabs = ['全部', '微信', 'QQ', '飞书', 'Gmail', 'QQ 邮箱', '网易邮箱', '深圳大学畅课', 'GitHub'];
  const visible = selectedName === '全部' ? connections : connections.filter((c) => c.name === selectedName);

  const toggleChatReplyPermission = (conn: (typeof connections)[number]) => {
    const next = !conn.canReplyAsSelf;
    updateConnectionState(conn.id, {
      canReplyAsSelf: next,
      replyScope: next ? '以本人身份回复' : '仅读（未授予本人回复）',
    });
    pushToast(`${conn.name}已切换为「${next ? '允许本人回复' : '仅读权限'}」`);
  };

  const simulateAuthExpired = (conn: (typeof connections)[number]) => {
    updateConnectionState(conn.id, {
      status: '授权待更新',
      lastSyncAt: '授权已过期',
    });
    pushToast(`已模拟 ${conn.name} 授权失效（其他渠道不受影响）`);
  };

  return (
    <div className="demo-set-9">
      <div className="page-header">
        <div className="page-header-left">
          <div className="page-title-row">
            <div className="page-icon-box">
              <Settings size={22} strokeWidth={1.7} />
            </div>
            <h1 className="page-title">连接管理</h1>
          </div>
          <p className="page-subtitle">分别记录各来源的读取权限、以本人身份回复权限与最后同步时间；单一渠道异常不影响其他渠道。</p>
        </div>

        <button type="button" className="btn btn-sm" onClick={() => navigate('/onboarding')}>
          <Sparkles size={14} />
          <span>添加来源向导</span>
        </button>
      </div>

      <div className="filter-bar demo-set-10">
        {tabs.map((t) => (
          <button
            key={t}
            type="button"
            className={`filter-chip ${selectedName === t ? 'active-soft' : ''}`}
            onClick={() => setSelectedName(t)}
          >
            {t}
          </button>
        ))}
      </div>

      <div className="card demo-set-11">
        <table className="demo-set-12">
          <thead>
            <tr className="demo-set-13">
              <th className="demo-set-14">来源</th>
              <th className="demo-set-14">读权限</th>
              <th className="demo-set-14">本人回复权限</th>
              <th className="demo-set-14">同步时间</th>
              <th className="demo-set-15">操作</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((conn, idx) => (
              <tr
                key={conn.id}
                style={{
                  borderBottom: idx === visible.length - 1 ? 'none' : '1px solid var(--border)',
                  fontSize: 14,
                }}
              >
                <td className="demo-set-16">
                  <div className="demo-set-17">
                    <strong>{conn.name}</strong>
                    <span
                      className={`pill ${
                        conn.status === '正常'
                          ? 'pill-ok'
                          : conn.status === '授权待更新'
                          ? 'pill-accent'
                          : ''
                      }`}
                    >
                      {conn.status}
                    </span>
                  </div>
                  <div className="demo-set-18">
                    {conn.note}
                  </div>
                </td>
                <td className="demo-set-16">
                  <span className="demo-set-19">
                    {conn.canRead && <Check size={14} color="var(--accent)" />}
                    <span>{conn.readScope}</span>
                  </span>
                </td>
                <td className="demo-set-16">
                  <div className="demo-set-20">
                    {conn.canReplyAsSelf && <Check size={14} color="var(--accent)" />}
                    <span>{conn.replyScope}</span>
                    {conn.category === 'chat' && (
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost demo-set-21"
                        onClick={() => toggleChatReplyPermission(conn)}
                      >
                        {conn.canReplyAsSelf ? '设为仅读' : '开放回复'}
                      </button>
                    )}
                  </div>
                </td>
                <td className="tabular demo-set-22">
                  {conn.lastSyncAt}
                </td>
                <td className="demo-set-23">
                  <div className="demo-set-24">
                    {conn.category === 'chat' && conn.status === '正常' && (
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        onClick={() => simulateAuthExpired(conn)}
                      >
                        模拟过期
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => reauthorizeConnection(conn.id)}
                    >
                      <RefreshCw size={13} />
                      <span>{conn.status === '未连接' ? '主动授权' : '重新授权'}</span>
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

/* =========================================================
   47 快捷键 (macOS ⌘K / Windows Ctrl+K 切换说明 + iPhone 外接键盘)
========================================================= */
export const ShortcutsPage: React.FC = () => {
  const { shortcutPlatform, setShortcutPlatform, isMacDisplay, setSearchModalOpen } = useAppStore();

  const searchKey = isMacDisplay ? '⌘ K' : 'Ctrl + K';
  const assistantKey = isMacDisplay ? '⌘ J' : 'Ctrl + J';

  const sidebarKey = isMacDisplay ? '⌘ \\' : 'Ctrl + \\';
  const rows = [
    { group: '全局搜索', action: '打开搜索', key: searchKey },
    { group: '全局搜索', action: '关闭面板并恢复焦点', key: 'Esc' },
    { group: 'AI 助手', action: '打开或收起助手', key: assistantKey },
    { group: '侧栏', action: '收起或展开侧栏', key: sidebarKey },
    { group: '会话回复', action: '发送当前草稿', key: 'Enter' },
    { group: '会话回复', action: '输入换行', key: 'Shift + Enter' },
  ];
  return (
    <Page width="read" className="shortcuts-page">
      <PageHeader title="快捷键" subtitle="按你的系统显示键位，也可以手动切换。"
        actions={<button type="button" className="btn btn-sm" onClick={() => setSearchModalOpen(true)}>
          <Search size={14} /><span>试一下搜索（{searchKey}）</span></button>} />
      <Segmented label="键位提示" value={shortcutPlatform} onChange={setShortcutPlatform}
        options={[{ value: 'auto', label: '自动识别' }, { value: 'mac', label: 'macOS' }, { value: 'win', label: 'Windows' }]} />
      <Section className="shortcuts-section">
        <ListGroup>
          {rows.map((item) => (
            <ListRow key={item.action} title={item.action} subtitle={item.group} meta={<Kbd>{item.key}</Kbd>} />
          ))}
        </ListGroup>
      </Section>
      <p className="shortcuts-note">iPhone 连接外接键盘时同样支持 <Kbd>⌘K</Kbd> 打开搜索、<Kbd>⌘J</Kbd> 打开助手、<Kbd>Esc</Kbd> 返回；平时点顶部的搜索和 ✦ 图标即可。</p>
    </Page>
  );
};

/* =========================================================
   48 首次选择来源
========================================================= */
export const OnboardingPage: React.FC = () => {
  const navigate = useNavigate();
  const [selected, setSelected] = useState<string>('campus');

  const options = [
    { id: 'email', label: '邮箱', desc: 'Gmail · QQ 邮箱 · 网易邮箱', icon: <Mail size={20} />, target: '/connections' },
    { id: 'timetable', label: '校园课表', desc: '导入 ICS 文件快照', icon: <Calendar size={20} />, target: '/campus/import' },
    { id: 'campus', label: '畅课作业', desc: '深圳大学畅课同步', icon: <BookOpen size={20} />, target: '/campus' },
    { id: 'github', label: 'GitHub', desc: '可选连接，用于作品集整理', icon: <Github size={20} />, target: '/portfolio' },
  ];

  const chosen = options.find((o) => o.id === selected) ?? options[0];

  return (
    <div className="demo-set-25">
      <div
        className="page-icon-box demo-set-26"
      >
        <Sparkles size={30} strokeWidth={1.6} />
      </div>

      <h1 className="page-title demo-set-27">
        添加第一个来源
      </h1>
      <p className="demo-set-28">
        连接常用服务，把课程、作业、邮件、消息与代码作品汇聚到 Stone House。你也可以暂缓接入，稍后再设置。
      </p>

      <div className="demo-set-29"
      >
        {options.map((opt) => {
          const active = opt.id === selected;
          return (
            <button
              key={opt.id}
              type="button"
              onClick={() => setSelected(opt.id)}
              style={{
                padding: '16px 16px',
                borderRadius: 14,
                border: active ? '1.5px solid var(--accent)' : '1px solid var(--border)',
                background: active ? 'var(--bg-card-accent)' : 'var(--bg-main)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                textAlign: 'left',
              }}
            >
              <span className="page-icon-box demo-set-30">
                {opt.icon}
              </span>
              <strong className="demo-set-31">{opt.label}</strong>
              <span className="demo-set-32">{opt.desc}</span>
            </button>
          );
        })}
      </div>

      <div className="demo-set-33">
        <button type="button" className="btn demo-set-34" onClick={() => navigate('/today')}>
          稍后设置
        </button>
        <button
          type="button"
          className="btn btn-primary demo-set-34"
          onClick={() => navigate(chosen.target)}
        >
          继续
        </button>
      </div>
    </div>
  );
};
