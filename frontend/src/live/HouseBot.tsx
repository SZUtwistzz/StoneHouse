import { BackgroundPreviews } from './BusinessPreview';
import { AssistantNotificationOpened } from './assistantNotification';
import { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowUpRight, ChevronRight, ClipboardList, Files, FolderOpen, History, PanelLeftClose, PanelLeftOpen, Shirt, X } from 'lucide-react';
import { HouseBotChatSlot, HouseBotHistorySlot, useAssistant } from '../components/assistant';
import { HouseBotMark } from '../components/HouseBotMark';
import { Button, Disclosure, Segmented, EmptyState, IconButton, ListGroup, ListRow, PHONE_QUERY, Presence, Sheet, useMediaQuery } from '../components/ui';
import { greeting } from '../utils/greeting';
import { type Get, useResource } from './api';
import { AssistantTask, assignmentStateLabel } from './AssistantTasks';
import { defaultLook, HouseBotAppearance, type Look } from './HouseBotAppearance';
import { Pebble } from './housebot/Pebble';
import { PebbleBubble } from './housebot/PebbleBubble';
import { useBeijingClock } from './housebot/useBeijingClock';
import { useOwnerProfile } from './ownerProfile';
import { LoadNotice, type Task } from './WorkbenchShared';
import './HouseBot.css';

type Overlay = { type: 'deliveries' | 'assignments' | 'questions' | 'wardrobe' | 'history' } | { type: 'decision'; taskId: string };
const taskPath = (id: string) => '/tasks/' + encodeURIComponent(id) + '/edit';
const RAIL_KEY = 'stonehouse.ui.housebot.rail';

function readRail(): boolean {
  try {
    const stored = localStorage.getItem(RAIL_KEY);
    if (stored) return stored === 'open';
  } catch { /* preference only */ }
  return typeof window === 'undefined' || window.innerWidth >= 1280;
}

function OriginalAssignment({ id, decisionOnly, onDecision }: { id: string; decisionOnly?: boolean; onDecision?: () => void }) {
  const original = useResource<Task>('/v1/tasks/' + encodeURIComponent(id));
  if (!original.data) return <LoadNotice {...original} />;
  return <AssistantTask task={original.data} decisionOnly={decisionOnly} onDecision={onDecision} />;
}

/** A live workbench route. The shell supplies the same conversation used by 问助手; 小石 is HouseBot's character. */
export function HouseBot() {
  const board = useResource<Get<'/v1/assistant/housebot'>>('/v1/assistant/housebot');
  const [reportWindow,setReportWindow] = useState<'night'|'24h'>('night');
  const daily = useResource<Get<'/v1/assistant/morning-report'>>(reportWindow==='24h' ? '/v1/assistant/morning-report?window=24h' : null);
  const morning = useResource<Get<'/v1/assistant/morning-report'>>('/v1/assistant/morning-report');
  const prefs = useResource<Get<'/v1/settings'>>('/v1/settings');
  const today = useResource<Get<'/v1/today'>>('/v1/today');
  const clock = useBeijingClock();
  const report = reportWindow==='night' ? morning : daily;
  const reloadMorning = morning.reload, reloadDaily = daily.reload;
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      reloadMorning();
      if (reportWindow === '24h') reloadDaily();
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [reportWindow, reloadMorning, reloadDaily]);
  const { displayName } = useOwnerProfile();
  const savedLook = prefs.data?.housebot ?? defaultLook;
  const [draftLook, setDraftLook] = useState<Look | null>(null);
  const look = draftLook ?? savedLook;
  const { deliveries = [], decisions = [], tasks = [], spotlight } = board.data ?? {};
  const [params, setParams] = useSearchParams();
  const selectedId = params.get('task');
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const [railOpen, setRailOpen] = useState(readRail);
  const [stageNode, setStageNode] = useState<HTMLDivElement | null>(null);
  const [composing, setComposing] = useState(false);
  const phone = useMediaQuery(PHONE_QUERY);
  const navigate = useNavigate();
  const assistant = useAssistant();
  const sending = !!assistant?.sending;
  const homeChat = assistant?.homeChat ?? null;
  const close = () => setOverlay(null);
  const openTask = (id: string) => {
    close();
    if (phone) navigate(taskPath(id), { state: { returnTo: '/housebot' } });
    else setParams({ task: id });
  };
  const openDeliveries = () => {
    if (deliveries.length === 1) openTask(deliveries[0]!.taskId);
    else if (deliveries.length > 1) setOverlay({ type: 'deliveries' });
  };
  const toggleRail = () => setRailOpen(open => {
    try { localStorage.setItem(RAIL_KEY, open ? 'closed' : 'open'); } catch { /* preference only */ }
    return !open;
  });
  useEffect(() => { if (!phone && overlay?.type === 'history') close(); }, [phone]);

  const waiting = deliveries.length;
  const countLabel = waiting + ' 份成品';
  const selectedTitle = tasks.find(task => task.taskId === selectedId)?.title;
  const running = tasks.some(task => task.state === 'running');
  const showInspector = !!selectedId && !phone;
  // While an original record is open beside the chat, the list steps aside unless the owner reopens it.
  const [peek, setPeek] = useState(false);
  useEffect(() => setPeek(false), [selectedId]);
  const railShown = showInspector ? peek : railOpen;
  // 小石 stands on the stage for an empty thread and sits on the composer once there is a conversation.
  const perched = !!homeChat && (!homeChat.empty || (phone && composing)) && !!homeChat.perchNode;
  const host = perched ? homeChat!.perchNode : stageNode;
  const otherDecisions = decisions.some(item => spotlight?.kind !== 'decision' || item.taskId !== spotlight.taskId) ? decisions.length : 0;
  const openSpotlight = () => spotlight && (spotlight.kind === 'discovery' ? openTask(spotlight.taskId) : setOverlay({ type: 'decision', taskId: spotlight.taskId }));
  const next = (today.data as { next?: Parameters<typeof PebbleBubble>[0]['next'] } | undefined)?.next;
  const bubble = (compact: boolean) => <PebbleBubble compact={compact} spotlight={spotlight} otherDecisions={otherDecisions}
    greeting={greeting(displayName, clock.hour)} next={next} onSpotlight={openSpotlight} onAllDecisions={() => setOverlay({ type: 'questions' })} />;

  if (phone && selectedId) return <Navigate replace to={taskPath(selectedId)} state={{ returnTo: '/housebot' }} />;
  return <div className={'housebot-workspace' + (showInspector ? ' has-inspector' : '')}>
    {board.data && board.currentSnapshot && <AssistantNotificationOpened />}
    {!phone && <aside className={'housebot-rail' + (railShown ? '' : ' is-collapsed')} aria-label="HouseBot 对话列表">
      <div className="housebot-rail-head">
        <span className="housebot-rail-brand"><HouseBotMark size={20} /><span>HouseBot</span></span>
        <IconButton size="sm" icon={railShown ? PanelLeftClose : PanelLeftOpen} label={railShown ? '收起对话列表' : '展开对话列表'}
          onClick={() => showInspector ? setPeek(open => !open) : toggleRail()} />
      </div>
      <HouseBotHistorySlot />
    </aside>}
    <div className={'housebot-home' + (perched ? ' is-perched' : ' is-stage')}>
      <header className="housebot-bar">
        <h1 className="sr-only">HouseBot</h1>
        {phone && <IconButton icon={History} label="对话历史" onClick={() => setOverlay({ type: 'history' })} />}
        <p className="housebot-bar-title">{homeChat?.title ?? ''}</p>
        <div className="housebot-bar-actions">
          <Button size="sm" variant="ghost" icon={ClipboardList} onClick={() => setOverlay({ type: 'assignments' })}>我的委托</Button>
          <Button size="sm" variant="ghost" icon={Shirt} onClick={() => setOverlay({ type: 'wardrobe' })}>装扮</Button>
        </div>
      </header>
      {morning.data?.summary && <Disclosure className="housebot-morning"
        summary={<><span className="housebot-morning-label">晨间简报</span><span className="housebot-morning-summary">{morning.data.summary}</span></>}
        onOpenChange={open=>{if (!open) setReportWindow('night');}}>
        <Segmented label="统计时段" size="sm" options={[{value:'night',label:'最近夜间'},{value:'24h',label:'过去 24 小时'}]} value={reportWindow} onChange={setReportWindow} />
        <LoadNotice {...report} />
        {report.data && <>
          <dl className="housebot-morning-stats">
            {typeof report.data.deliveredCount === 'number' && <div><dt>交付</dt><dd>{report.data.deliveredCount}<small>份</small></dd></div>}
            {typeof report.data.dreamingCount === 'number' && <div><dt>整理</dt><dd>{report.data.dreamingCount}<small>次</small></dd></div>}
            <div><dt>模型休眠</dt><dd>{report.data.sleepLabel}</dd></div>
            <div><dt>后台费用</dt><dd>{report.data.costLabel}</dd></div>
          </dl>
          {(report.data.quietCount > 0 || report.data.partialDreams > 0 || report.data.unknownMs > 0) && <ul className="housebot-morning-notes">
            {report.data.quietCount > 0 && <li>静音 {report.data.quietCount} 条</li>}
            {report.data.partialDreams > 0 && <li>{report.data.partialDreams} 次整理只核对了部分资料。</li>}
            {report.data.unknownMs > 0 && <li>统计已扣除用量待核实的时段。</li>}
          </ul>}
        </>}
      </Disclosure>}
      <BackgroundPreviews />
      <div className="housebot-room"
        onFocusCapture={event => { if ((event.target as HTMLElement).matches('[data-assistant-composer]')) setComposing(true); }}
        onBlurCapture={event => { if ((event.target as HTMLElement).matches('[data-assistant-composer]')) setComposing(false); }}>
        {!perched && <div className="housebot-stage">
          <div className="housebot-stage-figure">
            <div className="pebble-anchor" ref={setStageNode} />
            <button type="button" className="pebble-nameplate" aria-label="给小石换装扮" onClick={() => setOverlay({ type: 'wardrobe' })}>小石</button>
          </div>
          <div className="housebot-stage-side">
            {bubble(false)}
            {waiting > 0 && <button type="button" className="housebot-deliveries" onClick={openDeliveries} aria-label={'查看 ' + countLabel}>
              <Files size={18} aria-hidden="true" />
              <span className="housebot-deliveries-text"><strong>{countLabel}</strong><span>{deliveries.slice(0, 2).map(file => file.title).join('、')}</span></span>
              <ChevronRight size={16} aria-hidden="true" />
            </button>}
          </div>
        </div>}
        {perched && (spotlight || waiting > 0) && <div className="housebot-perch-news">
          {bubble(true)}
          {waiting > 0 && <button type="button" className="housebot-deliveries is-compact" onClick={openDeliveries} aria-label={'查看 ' + countLabel}>
            <Files size={16} aria-hidden="true" /><span>{countLabel}</span>
          </button>}
        </div>}
        {board.error && <LoadNotice {...board} />}
        <HouseBotChatSlot historyElsewhere focusTaskId={showInspector ? selectedId : null} focusTitle={showInspector ? selectedTitle : null} onOpenTask={openTask} />
      </div>
      <Pebble host={host} mode={perched ? 'perch' : 'stage'} look={look} activity={morning.data?.activity} deliveries={waiting} working={sending || running}
        sending={sending} running={running} hour={clock.hour} dateKey={clock.dateKey} ready={!!board.data} signals={assistant?.homeSignals}
        onReceive={openDeliveries} />
    </div>
    {showInspector && <aside className="housebot-inspector" aria-label="原待办">
      <header><span>原待办</span><span className="housebot-inspector-actions">
        <Link className="btn btn-ghost btn-sm" to={taskPath(selectedId)} state={{ returnTo: '/housebot?task=' + encodeURIComponent(selectedId) }}>打开待办<ArrowUpRight size={14} aria-hidden="true" /></Link>
        <IconButton size="sm" icon={X} label="关闭待办详情" onClick={() => setParams({})} /></span></header>
      <OriginalAssignment key={selectedId} id={selectedId} />
    </aside>}
    <Presence>
      {overlay?.type === 'history' && <Sheet key="history" title="对话历史" placement="start" onClose={close}>
        <HouseBotHistorySlot onPicked={close} />
      </Sheet>}
      {overlay?.type === 'deliveries' && <Sheet key="deliveries" title={countLabel} onClose={close}>
        {waiting ? <ListGroup label="待接的成品">{deliveries.map(file => <ListRow key={file.taskId} leading={<FolderOpen size={18} />}
          title={file.title} subtitle={'第 ' + file.number + ' 版'} meta={<ChevronRight size={16} />} onClick={() => openTask(file.taskId)} />)}</ListGroup> :
          <EmptyState title="成品都已接过" />}
      </Sheet>}
      {overlay?.type === 'assignments' && <Sheet key="assignments" title="我的委托" onClose={close}>
        {!board.data ? <LoadNotice {...board} /> : tasks.length ? <ListGroup label="我的委托">{tasks.map(task =>
          <ListRow key={task.taskId} title={task.title} meta={assignmentStateLabel[task.state]} onClick={() => openTask(task.taskId)} />)}</ListGroup> :
          <EmptyState title="还没有委托" description="在对话里告诉小石你想交给它什么事。" />}
      </Sheet>}
      {overlay?.type === 'questions' && <Sheet key="questions" title="等你拍板" onClose={close}>
        {decisions.length ? <ListGroup label="待拍板的问题">{decisions.map(item => <ListRow key={item.taskId} title={item.label} subtitle={item.title}
          onClick={() => setOverlay({ type: 'decision', taskId: item.taskId })} />)}</ListGroup> : <EmptyState title="暂时都处理好了" />}
      </Sheet>}
      {overlay?.type === 'decision' && <Sheet key="decision" title="等你拍板" onClose={close}>
        <OriginalAssignment key={overlay.taskId} id={overlay.taskId} decisionOnly onDecision={close} />
      </Sheet>}
      {overlay?.type === 'wardrobe' && <HouseBotAppearance key="wardrobe" look={savedLook} side={!phone} onDraft={setDraftLook} onClose={close} />}
    </Presence>
  </div>;
}
