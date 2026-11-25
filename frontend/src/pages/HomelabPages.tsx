import React, { useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  Bell,
  CheckCircle2,
  ChevronRight,
  Cpu,
  HardDrive,
  Laptop,
  LayoutGrid,
  Monitor,
  Network,
  Server,
  Share2,
  Smartphone,
  X,
} from 'lucide-react';
import { useAppStore } from '../store/AppStore';
import type { HomelabApp } from '../types/models';

function DeviceIcon({ kind }: { kind: string }) {
  if (kind === 'desktop') return <Monitor size={18} />;
  if (kind === 'laptop') return <Laptop size={18} />;
  if (kind === 'phone') return <Smartphone size={18} />;
  return <HardDrive size={18} />;
}

/* =========================================================
   36 设备概览
========================================================= */
export const DevicesPage: React.FC = () => {
  const navigate = useNavigate();
  const { devices } = useAppStore();

  return (
    <div className="demo-lab-1">
      <div className="page-header">
        <div className="page-header-left">
          <div className="page-title-row">
            <div className="page-icon-box">
              <Server size={22} strokeWidth={1.7} />
            </div>
            <h1 className="page-title">设备概览</h1>
          </div>
          <p className="page-subtitle tabular">个人设备运行状态（演示数据 · 最近更新 14:30）</p>
        </div>

        <div className="page-header-actions">
          <button type="button" className="btn btn-sm" onClick={() => navigate('/apps')}>
            查看应用
          </button>
          <button type="button" className="btn btn-sm btn-soft" onClick={() => navigate('/messages/alerts')}>
            线上告警
          </button>
        </div>
      </div>

      <div className="demo-lab-2">
        {devices.map((dev) => (
          <div
            key={dev.id}
            role="button"
            tabIndex={0}
            onClick={() => navigate(`/devices/${dev.id}`)}
            className="card demo-lab-3"
          >
            <div className="demo-lab-4">
              <div className="demo-lab-5">
                <span className="page-icon-box demo-lab-6">
                  <DeviceIcon kind={dev.kind} />
                </span>
                <div>
                  <div className="demo-lab-7">{dev.name}</div>
                  <div className="tabular demo-lab-8">
                    最近更新 {dev.lastUpdated}
                  </div>
                </div>
              </div>
              <span className="pill pill-ok">{dev.status}</span>
            </div>

            <div className="tabular demo-lab-9">
              <span>处理器 {dev.cpuPercent}%</span>
              <span>
                内存 {dev.memoryUsedGb} / {dev.memoryTotalGb} GB
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

/* =========================================================
   37 设备详情
========================================================= */
export const DeviceDetailPage: React.FC = () => {
  const { deviceId } = useParams<{ deviceId: string }>();
  const navigate = useNavigate();
  const { devices, apps, events } = useAppStore();

  const dev = devices.find((d) => d.id === deviceId) ?? devices[0];
  const devApps = apps.filter((a) => a.hostDeviceId === dev.id);
  const devEvents = events.filter((e) => e.deviceId === dev.id);

  const polyline = dev.cpuSeries
    .map((val, idx) => `${20 + idx * 42},${85 - Math.min(75, val * 2.2)}`)
    .join(' ');

  return (
    <div className="demo-lab-10">
      <div className="page-header">
        <div className="page-header-left">
          <button
            type="button"
            className="link-muted demo-lab-11"
            onClick={() => navigate('/devices')}
          >
            <ArrowLeft size={15} />
            <span>返回设备概览</span>
          </button>
          <div className="demo-lab-12">
            <h1 className="page-title">{dev.name}</h1>
            <span className="pill pill-ok">{dev.status}</span>
          </div>
          <p className="page-subtitle">{dev.dataSourceNote}</p>
        </div>
      </div>

      <div className="demo-lab-13">
        <div className="card-accent">
          <div className="demo-lab-14">
            <Cpu size={14} style={{ verticalAlign: -2, marginRight: 5 }} />
            处理器
          </div>
          <div className="tabular demo-lab-15">
            {dev.cpuPercent}%
          </div>
        </div>
        <div className="card">
          <div className="demo-lab-14">内存</div>
          <div className="tabular demo-lab-15">
            {dev.memoryUsedGb} / {dev.memoryTotalGb} GB
          </div>
        </div>
      </div>

      <div className="card demo-lab-16">
        <div className="demo-lab-17">近期处理器利用率</div>
        <svg className="demo-lab-18" viewBox="0 0 380 95">
          <polyline
            fill="none"
            stroke="#D97757"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
            points={polyline}
          />
        </svg>
      </div>

      <div className="two-col">
        <div className="card">
          <div className="section-heading">
            <h2>设备应用</h2>
            <button type="button" className="link-muted" onClick={() => navigate('/apps')}>
              全部应用
            </button>
          </div>
          {devApps.length === 0 ? (
            <div className="demo-lab-19">无托管服务</div>
          ) : (
            devApps.map((app) => (
              <div className="demo-lab-20"
                key={app.id}
              >
                <strong>{app.name}</strong>
                <span className="pill pill-ok">{app.status}</span>
              </div>
            ))
          )}
        </div>

        <div className="card">
          <div className="section-heading">
            <h2>最近事件</h2>
            <button type="button" className="link-muted" onClick={() => navigate('/events')}>
              全部事件
            </button>
          </div>
          {devEvents.length === 0 ? (
            <div className="demo-lab-19">近期无告警事件</div>
          ) : (
            devEvents.map((ev) => (
              <div className="demo-lab-21"
                key={ev.id}
                role="button"
                tabIndex={0}
                onClick={() => navigate(`/events/${ev.id}`)}
              >
                <span>{ev.title}</span>
                <span className={`pill ${ev.status === 'recovered' ? 'pill-ok' : 'pill-accent'}`}>
                  {ev.status === 'recovered' ? '已恢复' : '待处理'}
                </span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};

/* =========================================================
   38 应用 (带轻量详情抽屉)
========================================================= */
export const AppsPage: React.FC = () => {
  const navigate = useNavigate();
  const { apps } = useAppStore();
  const [hostFilter, setHostFilter] = useState('所有设备');
  const [drawerApp, setDrawerApp] = useState<HomelabApp | null>(null);

  const hosts = ['所有设备', ...Array.from(new Set(apps.map((a) => a.hostDeviceName)))];
  const visible = hostFilter === '所有设备' ? apps : apps.filter((a) => a.hostDeviceName === hostFilter);

  return (
    <div className="demo-lab-1">
      <div className="page-header">
        <div className="page-header-left">
          <div className="page-title-row">
            <div className="page-icon-box">
              <LayoutGrid size={22} strokeWidth={1.7} />
            </div>
            <h1 className="page-title">应用</h1>
          </div>
          <p className="page-subtitle">点击任一服务可展开轻量详情抽屉，并查看关联事件</p>
        </div>
      </div>

      <div className="filter-bar demo-lab-22">
        {hosts.map((h) => (
          <button
            key={h}
            type="button"
            className={`filter-chip ${hostFilter === h ? 'active-soft' : ''}`}
            onClick={() => setHostFilter(h)}
          >
            {h}
          </button>
        ))}
      </div>

      <div className="card demo-lab-23">
        {visible.map((app, idx) => (
          <div
            key={app.id}
            role="button"
            tabIndex={0}
            onClick={() => setDrawerApp(app)}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              padding: '14px 18px',
              borderBottom: idx === visible.length - 1 ? 'none' : '1px solid var(--border)',
              cursor: 'pointer',
            }}
          >
            <div>
              <div className="demo-lab-24">{app.name}</div>
              <div className="tabular demo-lab-25">
                宿主：{app.hostDeviceName} · 最近检查 {app.lastCheck}
              </div>
            </div>
            <div className="demo-lab-5">
              <span className={`pill ${app.status === '运行中' ? 'pill-ok' : 'pill-warn'}`}>
                {app.status}
              </span>
              <ChevronRight size={15} color="var(--text-muted)" />
            </div>
          </div>
        ))}
      </div>

      {drawerApp && (
        <div className="drawer-backdrop" role="dialog" aria-modal="true" onClick={() => setDrawerApp(null)}>
          <div className="drawer-panel" onClick={(e) => e.stopPropagation()}>
            <div className="demo-lab-26">
              <h2 className="demo-lab-27">{drawerApp.name}</h2>
              <button type="button" className="btn btn-sm" onClick={() => setDrawerApp(null)}>
                <X size={15} />
              </button>
            </div>
            <span className={[`pill ${drawerApp.status === '运行中' ? 'pill-ok' : 'pill-warn'}`, 'demo-lab-28'].filter(Boolean).join(' ')}>
              {drawerApp.status}
            </span>
            <p className="demo-lab-29">
              {drawerApp.description}
            </p>
            <div className="card-subtle demo-lab-30">
              <span className="demo-lab-31">宿主设备</span>
              <strong>{drawerApp.hostDeviceName}</strong>
              <span className="demo-lab-31">接入方式</span>
              <span>{drawerApp.portLabel}</span>
              <span className="demo-lab-31">持续运行</span>
              <span className="tabular">{drawerApp.uptime}</span>
              <span className="demo-lab-31">最近检查</span>
              <span className="tabular">{drawerApp.lastCheck}</span>
            </div>
            <div className="demo-lab-32">
              <button
                type="button"
                className="btn"
                onClick={() => {
                  const id = drawerApp.hostDeviceId;
                  setDrawerApp(null);
                  navigate(`/devices/${id}`);
                }}
              >
                查看宿主设备
              </button>
              {drawerApp.linkedEventId && (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    const eid = drawerApp.linkedEventId!;
                    setDrawerApp(null);
                    navigate(`/events/${eid}`);
                  }}
                >
                  查看关联事件
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

/* =========================================================
   39 路由与代理 (只读网络状态页，不展示真实 IP、凭证或开关)
========================================================= */
export const RoutesPage: React.FC = () => {
  const navigate = useNavigate();

  const paths = [
    { name: '主路由', role: '家庭出口网关', status: '正常', latency: '12 ms' },
    { name: '代理服务', role: '分流策略通道（只读）', status: '正常', latency: '38 ms' },
    { name: '校园网回程', role: '学术资源通道', status: '正常', latency: '21 ms' },
  ];

  return (
    <div className="demo-lab-33">
      <div className="page-header">
        <div className="page-header-left">
          <div className="page-title-row">
            <div className="page-icon-box">
              <Share2 size={22} strokeWidth={1.7} />
            </div>
            <h1 className="page-title">路由与代理</h1>
          </div>
          <p className="page-subtitle">只读网络状态摘要（不展示真实 IP、凭证或配置开关）</p>
        </div>

        <button type="button" className="btn btn-sm" onClick={() => navigate('/events')}>
          查看事件
        </button>
      </div>

      <div className="card-accent demo-lab-34">
        <div>
          <div className="demo-lab-14">出口状态</div>
          <div className="demo-lab-35">主路由与代理服务正常</div>
        </div>
        <div className="demo-lab-36">
          <div className="demo-lab-14">最近延迟</div>
          <div className="tabular demo-lab-37">
            38 ms
          </div>
        </div>
      </div>

      <div className="card demo-lab-22">
        <div className="demo-lab-17">近 1 小时延迟趋势</div>
        <svg className="demo-lab-38" viewBox="0 0 420 80">
          <polyline
            fill="none"
            stroke="#D97757"
            strokeWidth="2.2"
            points="10,48 70,42 130,50 190,34 250,39 310,36 370,40 410,38"
          />
        </svg>
      </div>

      <div className="card demo-lab-23">
        {paths.map((p, idx) => (
          <div
            key={p.name}
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              padding: '14px 18px',
              borderBottom: idx === paths.length - 1 ? 'none' : '1px solid var(--border)',
            }}
          >
            <div>
              <strong>{p.name}</strong>
              <div className="demo-lab-14">{p.role}</div>
            </div>
            <div className="demo-lab-39">
              <span className="tabular demo-lab-40">{p.latency}</span>
              <span className="pill pill-ok">{p.status}</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

/* =========================================================
   40 Tailscale 与 DERP
========================================================= */
export const TailscalePage: React.FC = () => {
  const navigate = useNavigate();

  const nodes = [
    { id: 'dev-mac', name: 'MacBook Air', mode: '直连', region: '直连点对点', handshake: '18 秒前', latency: '9 ms' },
    { id: 'dev-win', name: 'Windows 主机', mode: '直连', region: '直连点对点', handshake: '24 秒前', latency: '11 ms' },
    { id: 'dev-iphone', name: 'iPhone', mode: '中继', region: 'DERP 华南节点', handshake: '1 分钟前', latency: '42 ms' },
    { id: 'dev-nas', name: '存储服务器', mode: '直连', region: '局域网直连', handshake: '12 秒前', latency: '4 ms' },
  ];

  return (
    <div className="demo-lab-33">
      <div className="page-header">
        <div className="page-header-left">
          <div className="page-title-row">
            <div className="page-icon-box">
              <Network size={22} strokeWidth={1.7} />
            </div>
            <h1 className="page-title">Tailscale · DERP</h1>
          </div>
          <p className="page-subtitle tabular">虚构组网节点状态 · 刷新于 14:30</p>
        </div>

        <button type="button" className="btn btn-sm" onClick={() => navigate('/routes')}>
          路由与代理
        </button>
      </div>

      <div className="card demo-lab-23">
        {nodes.map((node, idx) => (
          <div
            key={node.id}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              padding: '14px 18px',
              borderBottom: idx === nodes.length - 1 ? 'none' : '1px solid var(--border)',
              flexWrap: 'wrap',
            }}
          >
            <div>
              <div className="demo-lab-41">
                <strong>{node.name}</strong>
                <span className={`pill ${node.mode === '直连' ? 'pill-ok' : 'pill-warn'}`}>
                  {node.mode}
                </span>
              </div>
              <div className="tabular demo-lab-25">
                {node.region} · 最近握手 {node.handshake} · {node.latency}
              </div>
            </div>
            <button type="button" className="btn btn-sm" onClick={() => navigate(`/devices/${node.id}`)}>
              查看设备
            </button>
          </div>
        ))}
      </div>
    </div>
  );
};

/* =========================================================
   41 事件与告警
========================================================= */
export const EventsPage: React.FC = () => {
  const navigate = useNavigate();
  const { events, resolveEvent } = useAppStore();

  const [tab, setTab] = useState<'all' | 'pending' | 'recovered'>('all');
  const pendingEvents = events.filter((e) => e.status === 'pending');
  const recoveredEvents = events.filter((e) => e.status === 'recovered');

  const visible = useMemo(() => {
    if (tab === 'pending') return pendingEvents;
    if (tab === 'recovered') return recoveredEvents;
    return events;
  }, [tab, events, pendingEvents, recoveredEvents]);

  const [selectedId, setSelectedId] = useState<string>(pendingEvents[0]?.id ?? events[0]?.id ?? '');
  const selected = visible.find((e) => e.id === selectedId) ?? visible[0];

  return (
    <div>
      <div className="page-header">
        <div className="page-header-left">
          <div className="page-title-row">
            <div className="page-icon-box">
              <Bell size={22} strokeWidth={1.7} />
            </div>
            <h1 className="page-title">事件与告警</h1>
          </div>
          <div className="filter-bar demo-lab-42">
            <button
              type="button"
              className={`filter-chip ${tab === 'pending' ? 'active-soft' : ''}`}
              onClick={() => setTab('pending')}
            >
              <span>待处理</span>
              <span className="filter-chip-count">{pendingEvents.length}</span>
            </button>
            <button
              type="button"
              className={`filter-chip ${tab === 'recovered' ? 'active-soft' : ''}`}
              onClick={() => setTab('recovered')}
            >
              已恢复
            </button>
            <button
              type="button"
              className={`filter-chip ${tab === 'all' ? 'active-soft' : ''}`}
              onClick={() => setTab('all')}
            >
              全部事件
            </button>
          </div>
        </div>

        <button type="button" className="btn btn-sm" onClick={() => navigate('/messages/alerts')}>
          消息中的线上告警
        </button>
      </div>

      {/* 24h Trend Summary */}
      <div className="card demo-lab-43">
        <div className="demo-lab-44">
          <div className="demo-lab-45">近 24 小时告警趋势</div>
          <div className="demo-lab-46">
            {[1, 1, 1, 2, 2, 4, 3, 1, 2, 1, 1, 1, 2, 3, 2].map((h, i) => (
              <div
                key={i}
                style={{
                  flex: 1,
                  height: `${h * 22}%`,
                  borderRadius: 4,
                  background: h >= 3 ? 'var(--accent)' : 'var(--accent-soft)',
                }}
              />
            ))}
          </div>
        </div>
        <div className="demo-lab-47">
          <div>
            <div className="demo-lab-48">待处理</div>
            <div className="tabular demo-lab-37">
              {pendingEvents.length}
            </div>
          </div>
          <div>
            <div className="demo-lab-48">已恢复（24 小时）</div>
            <div className="tabular demo-lab-49">
              {recoveredEvents.length}
            </div>
          </div>
        </div>
      </div>

      <div className="two-col">
        {/* Events List */}
        <div className="demo-lab-50">
          {visible.map((ev) => {
            const isRec = ev.status === 'recovered';
            const isSelected = selected?.id === ev.id;
            return (
              <div
                key={ev.id}
                role="button"
                tabIndex={0}
                onClick={() => setSelectedId(ev.id)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  padding: '14px 16px',
                  borderRadius: 12,
                  background: isSelected ? 'var(--bg-selected-warm)' : 'var(--bg-main)',
                  border: isSelected ? '1px solid #EEDBD0' : '1px solid var(--border)',
                  cursor: 'pointer',
                }}
              >
                <div className="demo-lab-51">
                  {isRec ? (
                    <CheckCircle2 size={18} color="var(--status-ok)" />
                  ) : (
                    <AlertCircle size={18} color="var(--accent)" />
                  )}
                  <div className="demo-lab-52">
                    <div className="demo-lab-53">
                      {isRec && !ev.title.includes('已恢复') ? `${ev.title}已恢复` : ev.title}
                    </div>
                    <div className="demo-lab-14">{ev.summary}</div>
                  </div>
                </div>
                <span className={`pill ${isRec ? 'pill-ok' : 'pill-accent'}`}>
                  {isRec ? '已恢复' : '待处理'}
                </span>
              </div>
            );
          })}
        </div>

        {/* Selected Event Panel */}
        {selected && (
          <div className="card">
            <div className="demo-lab-54">
              <div>
                <h2 className="demo-lab-55">{selected.title}</h2>
                <div className="demo-lab-56">
                  {selected.summary}
                </div>
              </div>
              <span className={`pill ${selected.status === 'recovered' ? 'pill-ok' : 'pill-accent'}`}>
                {selected.status === 'recovered' ? '已恢复' : '待处理'}
              </span>
            </div>

            <div className="demo-lab-57">状态变化</div>
            <div className="demo-lab-58">
              {selected.timeline.map((step, i) => (
                <div className="demo-lab-59" key={i}>
                  <span className="tabular demo-lab-60">
                    {step.time}
                  </span>
                  <div>
                    <div className="demo-lab-40">{step.label}</div>
                    <div className="demo-lab-31">{step.detail}</div>
                  </div>
                </div>
              ))}
            </div>

            <div className="demo-lab-61">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => navigate(`/events/${selected.id}`)}
              >
                打开事件详情
              </button>
              {selected.status === 'pending' && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => resolveEvent(selected.id)}
                >
                  标记为已恢复
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

/* =========================================================
   42 事件详情
========================================================= */
export const EventDetailPage: React.FC = () => {
  const { eventId } = useParams<{ eventId: string }>();
  const navigate = useNavigate();
  const { events } = useAppStore();

  const ev = events.find((e) => e.id === eventId) ?? events.find((e) => e.id === 'evt-api-gateway') ?? events[0];

  return (
    <div className="demo-lab-62">
      <div className="page-header">
        <div className="page-header-left">
          <div className="demo-lab-63">
            <button
              type="button"
              className="link-muted demo-lab-64"
              onClick={() => navigate('/events')}
            >
              <ArrowLeft size={15} />
              <span>返回事件与告警</span>
            </button>
            <button
              type="button"
              className="link-muted"
              onClick={() => navigate('/messages/alerts')}
            >
              <span>返回消息线上告警</span>
            </button>
          </div>
          <div className="demo-lab-65">
            <h1 className="page-title">{ev.title}</h1>
            <span className={`pill ${ev.status === 'recovered' ? 'pill-ok' : 'pill-accent'}`}>
              {ev.status === 'recovered' ? '已恢复' : '待处理'}
            </span>
          </div>
          <p className="page-subtitle">{ev.summary}</p>
        </div>

        <button
          type="button"
          className="btn btn-primary"
          onClick={() => navigate(`/devices/${ev.deviceId}`)}
        >
          查看设备
        </button>
      </div>

      <div className="card demo-lab-16">
        <h2 className="demo-lab-66">事件时间线</h2>
        <div className="demo-lab-67">
          {ev.timeline.map((step, idx) => (
            <div className="demo-lab-68" key={idx}>
              <span className="tabular demo-lab-69">
                {step.time}
              </span>
              <div className="demo-lab-70">
                <span
                  style={{
                    width: 9,
                    height: 9,
                    borderRadius: '50%',
                    background: idx === ev.timeline.length - 1 && ev.status === 'recovered' ? 'var(--status-ok)' : 'var(--accent)',
                  }}
                />
                {idx < ev.timeline.length - 1 && (
                  <span className="demo-lab-71" />
                )}
              </div>
              <div>
                <div className="demo-lab-53">{step.label}</div>
                <div className="demo-lab-72">{step.detail}</div>
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="card-subtle demo-lab-73">
        <div>
          <div className="demo-lab-48">关联设备</div>
          <div className="demo-lab-7">{ev.deviceName}</div>
        </div>
        <button type="button" className="btn" onClick={() => navigate(`/devices/${ev.deviceId}`)}>
          查看设备
        </button>
      </div>
    </div>
  );
};
