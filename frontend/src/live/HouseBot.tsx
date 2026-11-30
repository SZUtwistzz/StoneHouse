import { useState } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowUpRight, ChevronRight, ClipboardList, Files, FolderOpen, Shirt, X } from 'lucide-react';
import { HouseBotChatSlot, useAssistant } from '../components/assistant';
import { Button, EmptyState, IconButton, ListGroup, ListRow, PageHeader, PHONE_QUERY, Sheet, useMediaQuery } from '../components/ui';
import { type Get, useResource } from './api';
import { AssistantTask, assignmentStateLabel } from './AssistantTasks';
import { defaultLook, HouseBotAppearance, HouseBotFigure } from './HouseBotAppearance';
import { LoadNotice, type Task } from './WorkbenchShared';
import './HouseBot.css';

type Overlay = { type: 'deliveries' | 'assignments' | 'questions' | 'wardrobe' } | { type: 'decision'; taskId: string };
const taskPath = (id: string) => '/tasks/' + encodeURIComponent(id) + '/edit';

function OriginalAssignment({ id, decisionOnly, onDecision }: { id: string; decisionOnly?: boolean; onDecision?: () => void }) {
  const original = useResource<Task>('/v1/tasks/' + encodeURIComponent(id));
  if (!original.data) return <LoadNotice {...original} />;
  return <AssistantTask task={original.data} decisionOnly={decisionOnly} onDecision={onDecision} />;
}

/** A live workbench route. The shell supplies the same conversation used by 问助手. */
export function HouseBot() {
  const board = useResource<Get<'/v1/assistant/housebot'>>('/v1/assistant/housebot');
  const prefs = useResource<Get<'/v1/settings'>>('/v1/settings');
  const look = prefs.data?.housebot ?? defaultLook;
  const { deliveries = [], decisions = [], tasks = [], spotlight } = board.data ?? {};
  const [params, setParams] = useSearchParams();
  const selectedId = params.get('task');
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const phone = useMediaQuery(PHONE_QUERY);
  const navigate = useNavigate();
  const sending = useAssistant()?.sending;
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
  const waiting = deliveries.length;
  const countLabel = waiting + ' 份成品';
  const selectedTitle = tasks.find(task => task.taskId === selectedId)?.title;
  const figure = <HouseBotFigure look={look} count={waiting} working={sending || tasks.some(task => task.state === 'running')} />;
  const showInspector = !!selectedId && !phone;
  const longQuestion = spotlight?.kind === 'decision' && spotlight.label.length > 54;
  if (phone && selectedId) return <Navigate replace to={taskPath(selectedId)} state={{ returnTo: '/housebot' }} />;
  return <div className={'housebot-workspace' + (showInspector ? ' has-inspector' : '')}>
    <div className="housebot-home">
      <PageHeader title="HouseBot" actions={<>
        <Button icon={ClipboardList} variant="ghost" onClick={() => setOverlay({ type: 'assignments' })}>我的委托</Button>
        <IconButton icon={Shirt} label="小屋装扮" onClick={() => setOverlay({ type: 'wardrobe' })} />
      </>} />
      <div className="housebot-room">
        <div className={'housebot-scene' + (spotlight ? ' has-news' : '')}>
          {waiting ? <button type="button" className="housebot-character" onClick={openDeliveries} aria-label={'接过小屋手里的成品，' + countLabel}>{figure}</button> :
            <div className="housebot-character">{figure}</div>}
          {spotlight && <div className="housebot-news">
            <span className="housebot-news-kind">{spotlight.kind === 'discovery' ? '主动发现' : '等你拍板'}</span>
            <button className="housebot-news-title" type="button" onClick={() => spotlight.kind === 'discovery' ?
              openTask(spotlight.taskId) : setOverlay({ type: 'decision', taskId: spotlight.taskId })}><span>{longQuestion ? spotlight.title : spotlight.label}</span><ChevronRight size={16} aria-hidden="true" /></button>
            {spotlight.kind === 'decision' && spotlight.title !== spotlight.label && <span className="housebot-news-source">{longQuestion ? spotlight.label : spotlight.title}</span>}
            {decisions.some(item => spotlight.kind !== 'decision' || item.taskId !== spotlight.taskId) &&
              <button type="button" className="housebot-all-questions" onClick={() => setOverlay({ type: 'questions' })}>{decisions.length} 件等你拍板</button>}
          </div>}
        </div>
        {waiting > 0 && <div className="housebot-deliveries"><ListRow leading={<Files size={19} aria-hidden="true" />}
          label={'查看 ' + countLabel} title={countLabel} subtitle={deliveries.slice(0, 2).map(file => file.title).join(' · ')}
          onClick={openDeliveries} meta={<ChevronRight size={17} aria-hidden="true" />} /></div>}
        {board.error && <LoadNotice {...board} />}
        <HouseBotChatSlot focusTaskId={showInspector ? selectedId : null} focusTitle={showInspector ? selectedTitle : null} onOpenTask={openTask} />
      </div>
    </div>
    {showInspector && <aside className="housebot-inspector" aria-label="原待办">
      <header><span>原待办</span><span className="housebot-inspector-actions">
        <Link className="btn btn-ghost btn-sm" to={taskPath(selectedId)} state={{ returnTo: '/housebot?task=' + encodeURIComponent(selectedId) }}>打开待办<ArrowUpRight size={14} aria-hidden="true" /></Link>
        <IconButton size="sm" icon={X} label="关闭待办详情" onClick={() => setParams({})} /></span></header>
      <OriginalAssignment key={selectedId} id={selectedId} />
    </aside>}
    {overlay?.type === 'deliveries' && <Sheet title={countLabel} onClose={close}>
      {waiting ? <ListGroup label="待接的成品">{deliveries.map(file => <ListRow key={file.taskId} leading={<FolderOpen size={18} />}
        title={file.title} subtitle={'第 ' + file.number + ' 版'} meta={<ChevronRight size={16} />} onClick={() => openTask(file.taskId)} />)}</ListGroup> :
        <EmptyState title="成品都已接过" />}
    </Sheet>}
    {overlay?.type === 'assignments' && <Sheet title="我的委托" onClose={close}>
      {!board.data ? <LoadNotice {...board} /> : tasks.length ? <ListGroup label="我的委托">{tasks.map(task =>
        <ListRow key={task.taskId} title={task.title} meta={assignmentStateLabel[task.state]} onClick={() => openTask(task.taskId)} />)}</ListGroup> :
        <EmptyState title="还没有委托" description="在对话里告诉 HouseBot 你想交给它什么事。" />}
    </Sheet>}
    {overlay?.type === 'questions' && <Sheet title="等你拍板" onClose={close}>
      {decisions.length ? <ListGroup label="待拍板的问题">{decisions.map(item => <ListRow key={item.taskId} title={item.label} subtitle={item.title}
        onClick={() => setOverlay({ type: 'decision', taskId: item.taskId })} />)}</ListGroup> : <EmptyState title="暂时都处理好了" />}
    </Sheet>}
    {overlay?.type === 'decision' && <Sheet title="等你拍板" onClose={close}>
      <OriginalAssignment key={overlay.taskId} id={overlay.taskId} decisionOnly onDecision={close} />
    </Sheet>}
    {overlay?.type === 'wardrobe' && <HouseBotAppearance look={look} onClose={close} />}
  </div>;
}
