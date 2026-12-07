// Pi loads lazily with the first model round, as in assistant.ts, so this module stays cheap to import.
import type { AssistantMessageEvent, AssistantMessageEventStream } from '@earendil-works/pi-ai';
import type { AppContext } from '../../context.js';
import type { PiProvider } from '../personal-agent/pi-provider.js';
import { RunAudit, type RunTrigger } from '../personal-agent/run-audit.js';
import type { ActivityStep, AssistantActivity, ChatUpdate, PlanItem } from './chat-events.js';
import { chatStepTitle, isPreviewTool } from './chat-tools.js';
import { protectedAssistantText } from './assistant-privacy.js';
import { redactSecrets, safeStreamingPrefix } from './redact-secrets.js';
import { ThinkingGuard } from './thinking-guard.js';

const MAX_STEPS = 24;
const KEEP_THINKING = 2000;
const STREAM_THINKING = 6000;
const PLAN_UPDATES = 16;

export type PlanDraft = { title: string; status: PlanItem['status'] };
// Identifiers, links, paths, markup, quotation marks and the [REDACTED] marker a masked credential leaves behind:
// a plan step names an action, it never carries a query, a quote or a value.
const PLAN_NOT_ACTION = /[A-Za-z0-9]+_[A-Za-z0-9_]+|[a-z]+:\/\/|www\.|[\/\\@#{}<>=`"'“”‘’「」『』\[\]]|\d{5,}/i;

/** Why a plan cannot be shown to the owner, or null. Titles are compared after the same redaction the trace applies. */
function planProblem(items: readonly PlanDraft[], toolNames: ReadonlySet<string>, masked: (text: string) => string): string | null {
  if (items.length < 3) return '简单的请求直接处理，不需要列计划；三步及以上的工作才列计划。';
  if (items.filter(item => item.status === 'in_progress').length > 1) return '同一时间只能有一个步骤在进行中。';
  const titles = new Set<string>();
  for (const { title } of items) {
    if (titles.has(title)) return '计划里有重复的步骤，请合并后重新提交。';
    titles.add(title);
    if (!/\p{Script=Han}/u.test(title)) return '计划步骤用简短的中文动作写，例如“核对本周课表”。';
    const lower = title.toLowerCase();
    if (PLAN_NOT_ACTION.test(title) || [...toolNames].some(name => lower.includes(name)))
      return '计划步骤只写中文动作，不写工具名、参数、链接或引用原文。';
    if (masked(title) !== title) return '计划步骤不要复述资料原文或凭据，改写成你要做的动作。';
  }
  return null;
}

type Open = {
  id: string; name: string; title: string; noun?: string; startedAt: number; endedAt?: number; settled: boolean;
  status?: ActivityStep['status']; summary?: string | null;
};
type TranscriptMessage = { role: string; toolName?: string; toolCallId?: string; isError?: boolean; durationMs?: number; content?: unknown };

/**
 * Records what one chat turn did, for the owner: Chinese step titles, timings, count-only result lines and the
 * model's own reasoning when it streams any. It never forwards a tool name, argument, query or source passage.
 * Every update is advisory: a failure to emit never changes the turn, and the turn's own checks still decide.
 */
export class TurnActivity {
  readonly #start: number;
  readonly #now: () => number;
  readonly #send?: (event: ChatUpdate) => void;
  readonly #readable: () => boolean;
  #steps: Open[] = [];
  #results = new Set<string>();
  readonly guard = new ThinkingGuard();
  #progress: string | null = null;
  #seq = 0;
  #rounds = 0;
  #answerAt: number | null = null;
  #thinking = '';
  #block = '';
  #blockSent = '';
  #streamed = 0;
  #stopped = false;
  #plan: PlanItem[] = [];
  #planUpdates = 0;
  #planSeq = 0;

  constructor(start: number, now: () => number, send?: (event: ChatUpdate) => void, readable: () => boolean = () => true) {
    this.#start = start;
    this.#now = now;
    this.#send = send;
    this.#readable = readable;
  }

  #emit(event: ChatUpdate) {
    if (!this.#send || this.#stopped) return;
    try {
      this.#send(event);
    } catch {
      // A closed stream or an aborted turn is reported by the turn itself.
      this.#stopped = true;
    }
  }

  get #phase(): 'plan' | 'compose' {
    return this.#steps.length ? 'compose' : 'plan';
  }

  /** Wrap the turn's emitter: progress lines tell workspace reads apart, the first answer text ends thinking. */
  wrapEmit(emit?: (event: ChatUpdate) => void) {
    if (!emit) return undefined;
    return (event: ChatUpdate) => {
      if (event.type === 'progress') this.#progress = event.label;
      if (event.type === 'delta' && event.text && this.#answerAt === null) {
        this.#answerAt = this.#now();
        this.#closeRunning();
      }
      emit(event);
    };
  }

  /** A tool began. Tools run one at a time, so a running step has ended once the next one starts. */
  toolStarted(name: string) {
    const step = chatStepTitle(name, this.#progress);
    if (!step) return;
    this.#closeRunning();
    if (this.#steps.length >= MAX_STEPS) return;
    const open: Open = { id: 's' + ++this.#seq, name, title: step.title, noun: step.noun, startedAt: this.#now(), settled: false };
    this.#steps.push(open);
    this.#emit({ type: 'tool_start', stepId: open.id, title: open.title, status: 'running' });
  }

  /** A step done outside the model, such as recalling memory. Shown only when it found something. */
  instant<T>(title: string, run: () => T, count: (value: T) => number, summary: (n: number) => string): T {
    const startedAt = this.#now();
    const value = run();
    const n = count(value);
    if (n > 0 && this.#steps.length < MAX_STEPS) {
      const endedAt = this.#now();
      const open: Open = { id: 's' + ++this.#seq, name: '', title, startedAt, endedAt, settled: true, status: 'done', summary: summary(n) };
      this.#steps.push(open);
      this.#emit({ type: 'tool_start', stepId: open.id, title, status: 'running' });
      this.#emit({ type: 'tool_end', stepId: open.id, title, status: 'done', durationMs: endedAt - startedAt, summary: open.summary! });
    }
    return value;
  }

  /**
   * 小石 lays out or updates its plan. The whole list is replaced; an item keeps its id while its title stays the same.
   * Returns why the plan was refused, for the model to correct, or null once it is shown.
   */
  plan(items: readonly PlanDraft[], toolNames: ReadonlySet<string>, isProtected: (text: string) => boolean): string | null {
    if (++this.#planUpdates > PLAN_UPDATES) return '计划已更新多次，请直接推进并答复主人。';
    const drafts = items.map(item => ({ title: item.title.trim().replace(/\s+/g, ' '), status: item.status }));
    const problem = planProblem(drafts, toolNames, text => isProtected(text) ? '' : this.guard.mask(redactSecrets(text)));
    if (problem) return problem;
    const ids = new Map(this.#plan.map(item => [item.title, item.id]));
    this.#plan = drafts.map(item => ({ id: ids.get(item.title) ?? 'p' + ++this.#planSeq, ...item }));
    this.#emit({ type: 'plan', items: this.#plan.map(item => ({ ...item })) });
    return null;
  }

  #closeRunning() {
    for (const step of this.#steps) {
      if (step.endedAt !== undefined) continue;
      step.endedAt = this.#now();
      this.#emit({ type: 'tool_end', stepId: step.id, title: step.title, status: 'done', durationMs: step.endedAt - step.startedAt, summary: null });
    }
  }

  /** A model round begins with the results of the tools that ran since the last one. */
  #round(messages: readonly TranscriptMessage[]) {
    this.#rounds++;
    for (const message of messages) {
      if (message.role !== 'toolResult' || !message.toolCallId || this.#results.has(message.toolCallId)) continue;
      this.#results.add(message.toolCallId);
      const step = this.#steps.find(s => !s.settled && s.name === message.toolName);
      if (!step) continue;
      step.settled = true;
      const outcome = summarize(message, step);
      if (typeof message.durationMs === 'number' && message.durationMs >= 0) step.endedAt = step.startedAt + Math.round(message.durationMs);
      step.endedAt ??= this.#now();
      Object.assign(step, outcome);
      this.#emit({ type: 'tool_end', stepId: step.id, title: step.title, durationMs: step.endedAt - step.startedAt, ...outcome });
    }
    this.#closeRunning();
    if (this.#rounds > 1 && this.#steps.length) this.#emit({ type: 'thinking', phase: 'compose' });
  }

  #model(event: AssistantMessageEvent) {
    if (event.type === 'thinking_delta') {
      this.#block += event.delta;
      this.#flushThinking(this.guard.settled(safeStreamingPrefix(this.#block)));
    } else if (event.type === 'thinking_end' || event.type === 'done' || event.type === 'error') {
      this.#endThinking();
    }
  }

  #endThinking() {
    if (!this.#block) return;
    const block = this.guard.mask(redactSecrets(this.#block));
    this.#flushThinking(block);
    this.#thinking += (this.#thinking ? '\n\n' : '') + block.trim();
    this.#block = '';
    this.#blockSent = '';
  }

  #flushThinking(next: string) {
    if (!next.startsWith(this.#blockSent) || next.length <= this.#blockSent.length) return;
    const text = next.slice(this.#blockSent.length);
    this.#blockSent = next;
    if (this.#streamed >= STREAM_THINKING || !this.#readable()) return;
    this.#streamed += text.length;
    this.#emit({ type: 'thinking', phase: this.#phase, text });
  }

  /** Observe each model round. Events pass through unchanged and in order. */
  wrapProvider(provider: PiProvider): PiProvider {
    return {
      ...provider,
      streamFn: async (model, context, options) => {
        try { this.#round(context.messages as readonly TranscriptMessage[]); } catch { /* advisory */ }
        const source = await provider.streamFn(model, context, options);
        const { createAssistantMessageEventStream } = await import('@earendil-works/pi-ai');
        return this.#observe(source, createAssistantMessageEventStream());
      },
    };
  }

  #observe(source: AssistantMessageEventStream, out: AssistantMessageEventStream): AssistantMessageEventStream {
    void (async () => {
      let complete = false;
      try {
        for await (const event of source) {
          complete ||= event.type === 'done' || event.type === 'error';
          try { this.#model(event); } catch { /* advisory */ }
          out.push(event);
        }
      } finally {
        if (!complete) void source.result().then(result => out.end(result));
        out.end();
      }
    })();
    return out;
  }

  /** Close the record for the receipt. Preview steps that ended the turn have their preview ready. */
  finish(ctx: AppContext, owner: string, previews: number): AssistantActivity | undefined {
    this.#closeRunning();
    this.#endThinking();
    const end = this.#now();
    const steps: ActivityStep[] = this.#steps.map(step => ({
      id: step.id, title: step.title, status: step.status ?? 'done',
      durationMs: Math.max(0, (step.endedAt ?? end) - step.startedAt),
      summary: step.summary ?? (!step.settled && isPreviewTool(step.name) && previews > 0 ? '已备好预览' : null),
    }));
    if (!this.#rounds && !steps.length) return undefined;
    let thinking: string | null = this.#thinking.trim() || null;
    if (thinking && protectedAssistantText(ctx, owner, thinking)) thinking = null;
    if (thinking && thinking.length > KEEP_THINKING) thinking = thinking.slice(0, KEEP_THINKING - 1) + '…';
    return { thinkingMs: Math.max(0, (this.#answerAt ?? end) - this.#start), thinking, steps,
      ...(this.#plan.length ? { plan: this.#plan.map(item => ({ ...item })) } : {}) };
  }
}

/** Only counts leave the tool result. Nothing from the result text is copied. */
function summarize(message: TranscriptMessage, step: Open): Pick<ActivityStep, 'status' | 'summary'> {
  if (message.isError) return { status: 'error', summary: '没有取得结果' };
  if (isPreviewTool(step.name)) return { status: 'done', summary: '已备好预览' };
  if (step.name === 'run_script' || step.name === 'rerun_script') return { status: 'done', summary: '已算出结果' };
  const text = Array.isArray(message.content)
    ? message.content.map(part => part && typeof part === 'object' && 'text' in part && typeof part.text === 'string' ? part.text : '').join('')
    : '';
  let value: unknown;
  try { value = JSON.parse(text); } catch { return { status: 'done', summary: null }; }
  const record = value && typeof value === 'object' ? value as { citations?: unknown; data?: unknown } : {};
  const data = record.data as { items?: unknown } | unknown[] | null | undefined;
  const n = Array.isArray(record.citations) && record.citations.length ? record.citations.length
    : Array.isArray(data) ? data.length
    : data && typeof data === 'object' && Array.isArray((data as { items?: unknown }).items) ? (data as { items: unknown[] }).items.length
    : Array.isArray(record.citations) ? 0 : null;
  if (n === null) return { status: 'done', summary: null };
  return { status: 'done', summary: n ? `找到 ${n} ${step.noun ?? '项'}` : '没有找到相关记录' };
}

/** The chat run audit, with each started tool reported to the turn's activity. */
export class ActivityAudit extends RunAudit {
  #onTool?: (name: string) => void;
  constructor(ctx: AppContext, id: string, wall: () => number, owner: string, task: string | null, trigger: RunTrigger) {
    super(ctx, id, wall, owner, task, trigger);
  }
  observe(onTool: (name: string) => void) {
    this.#onTool = onTool;
  }
  override tool(name: string) {
    super.tool(name);
    try { this.#onTool?.(name); } catch { /* advisory */ }
  }
}
