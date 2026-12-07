import { useEffect, useId, useRef, useState } from 'react';
import { Check, ChevronRight, Minus } from 'lucide-react';
import { Spinner, ThinkingMark } from '../components/ui';
import type { TurnResponse } from './assistantChatState';
import type { TurnUpdate } from './assistantStream';
import type { StreamSegment } from './housebot/stream';
import './AssistantActivityTrace.css';

export type ActivityRecord = NonNullable<TurnResponse['activity']>;
type StepStatus = 'running' | 'done' | 'error';
export type PlanItem = NonNullable<ActivityRecord['plan']>[number];
export interface TraceStep { id: string; title: string; status: StepStatus; durationMs?: number; summary?: string | null; startedAt?: number }

/** What the open turn has shown so far. Times are this device's clock; the receipt replaces them. */
export interface LiveTurn {
  startedAt: number;
  answerAt: number | null;
  phase: 'plan' | 'compose';
  thinking: string;
  steps: TraceStep[];
  /** 小石's plan for a complex request, replaced whole on each update. Empty when it answers directly. */
  plan: PlanItem[];
  progress: string;
  text: string;
  /** The reply as bubbles and pills, in the order they arrived. */
  segments: StreamSegment[];
}

export const liveTurn = (now: number): LiveTurn => ({ startedAt: now, answerAt: null, phase: 'plan', thinking: '', steps: [], plan: [], progress: '', text: '', segments: [] });

/** Text joins the open bubble; a break opens the next one; an event sits between them. */
function withDelta(segments: StreamSegment[], text: string): StreamSegment[] {
  const last = segments.at(-1);
  if (last?.type === 'text') return [...segments.slice(0, -1), { ...last, text: last.text + text }];
  return [...segments, { id: 'live-' + segments.length, type: 'text', text }];
}

const settle = (steps: TraceStep[], now: number) => steps.some(step => step.status === 'running')
  ? steps.map(step => step.status === 'running' ? { ...step, status: 'done' as const, durationMs: now - (step.startedAt ?? now) } : step)
  : steps;

export function applyTurnUpdate(turn: LiveTurn, event: TurnUpdate, now: number): LiveTurn {
  switch (event.type) {
    case 'progress':
      return { ...turn, progress: event.label };
    case 'delta':
      return { ...turn, text: turn.text + event.text, answerAt: turn.answerAt ?? now, steps: settle(turn.steps, now), segments: withDelta(turn.segments, event.text) };
    case 'segment_break':
      if (!turn.segments.length || turn.segments.some(segment => segment.id === event.segmentId)) return turn;
      return { ...turn, segments: [...turn.segments, { id: event.segmentId, type: 'text', text: '' }] };
    case 'timeline_event':
      if (turn.segments.some(segment => segment.type === 'event' && segment.event.id === event.event.id)) return turn;
      return { ...turn, steps: settle(turn.steps, now), segments: [...turn.segments, { id: 'event-' + event.event.id, type: 'event', event: event.event }] };
    case 'thinking': {
      if (!event.text) return { ...turn, phase: event.phase };
      const gap = turn.thinking && event.phase !== turn.phase ? '\n\n' : '';
      return { ...turn, phase: event.phase, thinking: turn.thinking + gap + event.text };
    }
    case 'tool_start':
      if (turn.steps.some(step => step.id === event.stepId)) return turn;
      return { ...turn, steps: [...settle(turn.steps, now), { id: event.stepId, title: event.title, status: 'running', startedAt: now }] };
    case 'plan':
      return { ...turn, plan: event.items };
    case 'tool_end':
      return { ...turn, steps: turn.steps.some(step => step.id === event.stepId)
        ? turn.steps.map(step => step.id === event.stepId ? { ...step, status: event.status, durationMs: event.durationMs, summary: event.summary } : step)
        : [...turn.steps, { id: event.stepId, title: event.title, status: event.status, durationMs: event.durationMs, summary: event.summary }] };
  }
}

const seconds = (ms: number) => {
  const s = Math.max(0, ms) / 1000;
  return (s < 10 ? s.toFixed(1) : String(Math.round(s))) + ' 秒';
};

/** A step that finished in under 0.1 s shows no time: "0.0 秒" is noise, not information. */
const timed = (step: TraceStep) => typeof step.durationMs === 'number' && step.durationMs >= 100;

function useTicker(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 100);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

const planStatus: Record<PlanItem['status'], string> = { done: '，已完成', in_progress: '，进行中', pending: '，待开始' };

/** The plan as a checklist: done ticks, the step under way turns while the reply is live, the rest wait in dashed rings. */
function PlanList({ items, live }: { items: PlanItem[]; live: boolean }) {
  return <ol className="ai-plan" aria-label="执行计划">
    {items.map(item => <li key={item.id} className={'ai-plan-item is-' + item.status.replace('_', '-')}>
      <span className="ai-plan-mark" aria-hidden="true">
        {item.status === 'done' ? <Check size={9} strokeWidth={3} /> : item.status === 'in_progress' && live ? <Spinner size="sm" /> : null}
      </span>
      <span className="ai-plan-title">{item.title}<span className="sr-only">{planStatus[item.status]}</span></span>
    </li>)}
  </ol>;
}

type Props =
  | { live: LiveTurn; record?: undefined; settleAt?: undefined }
  | { live?: undefined; record: ActivityRecord; settleAt?: number };

/**
 * What 小石 thought and looked up for one reply. While the reply is under way it stays open with a live timer;
 * a finished reply folds to one quiet line that opens again on request. Reasoning appears only when the model
 * produced it; steps carry Chinese titles and counts, never queries or source text.
 */
export function AssistantActivityTrace(props: Props) {
  const { live, record } = props;
  const panelId = useId();
  const thinkingRef = useRef<HTMLDivElement | null>(null);
  const touched = useRef(false);
  const settleAt = props.settleAt ?? 0;
  const [open, setOpen] = useState(() => !!live || settleAt > Date.now());
  const thinking = live ? live.thinking : record.thinking ?? '';
  const steps: TraceStep[] = live ? live.steps : record.steps;
  const plan: PlanItem[] = (live ? live.plan : record.plan) ?? [];
  const waiting = !!live && live.answerAt === null;
  const now = useTicker(waiting);

  // A reply that has just arrived mounts open, then folds once so the eye follows it into the summary line.
  useEffect(() => {
    const wait = settleAt - Date.now();
    if (wait <= 0) return;
    const timer = window.setTimeout(() => { if (!touched.current) setOpen(false); }, wait);
    return () => window.clearTimeout(timer);
  }, [settleAt]);

  useEffect(() => {
    const el = thinkingRef.current;
    if (live && el) el.scrollTop = el.scrollHeight;
  }, [live?.thinking]);

  if (!live && !steps.length && !thinking && !plan.length) return null;

  const running = steps.find(step => step.status === 'running');
  const consulted = steps.filter(step => step.status === 'done').length;
  const elapsed = live ? (live.answerAt ?? now) - live.startedAt : record.thinkingMs;
  const planned = plan.filter(item => item.status === 'done').length;
  const settled = `已思考 ${seconds(elapsed)}` + (consulted ? ` · 查阅了 ${consulted} 项来源` : '')
    + (plan.length ? ` · 计划完成 ${planned}/${plan.length}` : '');
  // An older server sends only progress lines; they read the same way.
  const doing = !live ? '' : running ? '正在' + running.title : live.phase === 'compose' ? '正在整理'
    : (!steps.length && live.progress) || '正在思考';
  const label = waiting ? doing : settled;

  return <div className={'ai-trace' + (open ? ' is-open' : '') + (waiting ? ' is-waiting' : '')}>
    <button type="button" className="ai-trace-head" aria-expanded={open} aria-controls={panelId}
      onClick={() => { touched.current = true; setOpen(value => !value); }}>
      {waiting && <ThinkingMark className="ai-trace-mark" size={16} />}
      <span className="ai-trace-label">{label}</span>
      {waiting && <span className="ai-trace-time">{seconds(elapsed)}</span>}
      <ChevronRight className="ai-trace-chevron" size={14} aria-hidden="true" />
      <span className="sr-only">{open ? '，收起过程' : '，展开过程'}</span>
    </button>
    {live && <span className="sr-only" role="status">{waiting ? '小石' + doing : ''}</span>}
    <div className="ai-trace-body" id={panelId} inert={!open}>
      <div className="ai-trace-inner">
        {plan.length > 0 && <PlanList items={plan} live={!!live} />}
        {thinking && <div className="ai-trace-thinking" ref={thinkingRef}>{thinking}</div>}
        {steps.length > 0 && <ol className="ai-trace-steps" aria-label="查阅过程">
          {steps.map(step => <li key={step.id} className={'ai-trace-step is-' + step.status}>
            <span className="ai-trace-dot" aria-hidden="true">
              {step.status === 'done' ? <Check size={9} strokeWidth={3} /> : step.status === 'error' ? <Minus size={9} strokeWidth={3} /> : null}
            </span>
            <span className="ai-trace-step-title">{step.title}{step.status === 'error' && <span className="sr-only">，没有完成</span>}</span>
            {step.status !== 'running' && (step.summary || timed(step)) && <span className="ai-trace-step-meta">
              {step.summary && <span>{step.summary}</span>}
              {timed(step) && <span className="ai-trace-step-time">{seconds(step.durationMs!)}</span>}
            </span>}
          </li>)}
        </ol>}
      </div>
    </div>
  </div>;
}
