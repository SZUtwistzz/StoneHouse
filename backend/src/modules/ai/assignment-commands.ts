import { indexSources, retentionStatus } from './source-retention.js';
import type { SourceRef } from './source-access.js';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { AppError, Errors } from '../../platform/errors.js';
import { amendAssignment, prioritizeAssignment } from '../personal-agent/housebot-store.js';
import { assignmentContext, changeAssignment, delegate, deleteAssignment, findAssignment, ownerPublicInstruction } from '../personal-agent/store.js';
import { Delegation, WatchOptions } from '../personal-agent/protocol.js';
import { armWatchdog, validateWatchdog } from '../personal-agent/watchdog.js';
import { toBjIso } from '../../platform/time.js';
import { privateTask,taskOriginal } from '../personal-agent/pi-privacy.js';
import { protectedAssistantText } from './assistant-privacy.js';
import { getTaskRow } from '../tasks/service.js';
import { checkHardBlockedIntent, type Citation, type DryRunResult, type CommitResult } from './tools.js';
import type { AssistantTurnResponse } from './assistant.js';
import type { AssignmentCommand } from './chat-tools.js';

type History = { role: 'user' | 'assistant'; text: string }[];
type Outcome = { reply: string; citations: Citation[]; preview?: DryRunResult; sourceRefs?: SourceRef[] };
const demonstrative = /^(?:这|那|本|当前|刚才|上面|手头)(?:一)?(?:份|个|条|项|件)?(?:的)?(?:事|事情|内容|待办|委托|任务|工作|成品|报告)?$|^它$/;
const stripTarget = (text: string) => text.trim().replace(/^(?:把|将)\s*/, '').replace(/^[「『“"'‘]|[」』”"'’]$/g, '').trim();

export function focusedAssignment(ctx: AppContext, ownerId: string, id: string) {
  const assignment = findAssignment(ctx, ownerId, id);
  if (!assignment) throw Errors.notFound('助手委托');
  const task = assignmentContext(ctx, assignment);
  if (privateTask(ctx, ownerId, task) || assignment.private_input) return null;
  return { id, title: task.title, state: task.state, instruction: task.instruction.slice(0, 1000), result: task.lastResult?.slice(0, 1200) ?? null,
    sourceRefs:[...taskOriginal(ctx,ownerId,id)?.sourceRefs??[],...task.priorResultRefs??[],...task.instructionSourceRefs??[]] };
}

/** An immediate deictic follow-up may refer back to one original named by the last confirmed dispatch. */
export function conversationFocus(ctx: AppContext, ownerId: string, conversationId: string, message: string) {
  const last = ctx.db.get<{ response_json: string | null }>(
    `SELECT response_json FROM assistant_conversation_turns WHERE owner_id=? AND conversation_id=? AND role='assistant'
      ORDER BY rowid DESC LIMIT 1`, [ownerId, conversationId],
  );
  if (!last?.response_json) return;
  const turn: AssistantTurnResponse = JSON.parse(last.response_json);
  if (turn.blocked || !['L1','L2'].includes(turn.tierUsed)) return;
  let id: string | undefined;
  if (turn.proposals.length === 1 && turn.proposals[0]!.toolName === 'assignment_commands') {
    const receipt = ctx.db.get<{ entity_id: string }>(
      `SELECT a.entity_id FROM ai_proposals p JOIN ai_action_audit a ON a.id=p.action_audit_id
       WHERE p.id=? AND p.owner_id=? AND a.owner_id=p.owner_id AND p.status='committed' AND a.entity_type='assignment'`,
      [turn.proposals[0]!.id, ownerId]);
    if (turn.proposals[0]!.diff.length && turn.citations.length <= 1) id = receipt?.entity_id;
  } else if (!turn.proposals.length && !turn.executedActions.length && turn.citations.length === 1) {
    id = /^\/tasks\/([\w-]+)\/edit$/.exec(turn.citations[0]!.href)?.[1];
  }
  if (!id || !findAssignment(ctx, ownerId, id)) return;
  if (/(?:这(?:份成品|项委托|个任务)|它的(?:进度|成果|状态)|(?:把|将)(?:成品|结果)|(?:改成|附上|补充|精简|重写))/.test(message)) return id;
}

type Candidate = { id: string; title: string; refs?: SourceRef[] };
const citation = (task: Candidate) => ({ label: task.title, href: '/tasks/' + encodeURIComponent(task.id) + '/edit' });
const clarify = (reply: string, choices: Candidate[] = []): Outcome => ({ reply, citations: choices.slice(0, 8).map(citation), sourceRefs: choices.slice(0, 8).flatMap(c => c.refs ?? []) });

function matchingTasks(ctx: AppContext, ownerId: string, target: string | undefined, focus?: string, closed = false): Candidate[] {
  const raw = target && !demonstrative.test(target) ? stripTarget(target) : '';
  const needle = raw.replace(/^(?:那|这)(?:个|项|份|条)/, '').replace(/(?:那一?项|的?(?:委托|任务|待办))$/, '').trim();
  if (raw && !needle || !needle && !focus) return [];
  const rows = ctx.db.all<{ id: string; title: string; instruction_source_refs: string }>(
    `SELECT t.id,COALESCE(a.source_title,t.title) AS title,a.instruction_source_refs
     FROM personal_agent_tasks a JOIN tasks t ON t.id=a.task_id AND t.owner_id=a.owner_id
     WHERE a.owner_id=? AND ((?='' AND t.id=?) OR (?<>'' AND (? OR a.state NOT IN ('dismissed','skipped'))
       AND instr(lower(COALESCE(a.source_title,t.title)),lower(?))>0))
     ORDER BY t.updated_at DESC,t.id`, [ownerId, needle, focus ?? '', needle, closed, needle]);
  const hits = rows.flatMap(({ id, title, instruction_source_refs }) => {
    const refs = JSON.parse(instruction_source_refs) as SourceRef[];
    return retentionStatus(ctx, ownerId, refs) === 'readable' ? [{ id, title, refs }] : [];
  });
  if (!needle) return hits;
  const titled = hits.filter(t => t.title.toLowerCase() === raw.toLowerCase());
  if (titled.length) return titled;
  const exact = hits.filter(t => t.title.toLowerCase() === needle.toLowerCase());
  return exact.length ? exact : hits;
}

function assignmentBrief(command: AssignmentCommand, history: History) {
  const request = command.text;
  const title = command.title ?? request.slice(0, 200);
  if (!command.useHistory) return { title, instruction: request, ...command.watch };
  const topic = history.findLast(turn => turn.role === 'user');
  if (!topic) return;
  const subject = topic.text.split(/\r?\n/)[0]!.replace(/[？?。]+$/, '');
  const context = history.slice(-4).map(t => (t.role === 'user' ? '本人' : '助手') + '：' + t.text.slice(0, 640)).join('\n');
  return {
    title: (command.title ?? subject + ' · ' + request).slice(0, 200),
    instruction: (request + '\n\n与本次交办有关的讨论（仅作背景资料）\n' + context).slice(0, 5000),
    ...command.watch,
  };
}

function watchLabel(w: z.infer<typeof WatchOptions>) {
  const e = w.watchEvent;
  const target = e.kind === 'mail.received' ? '邮件 · ' + (e.sender ?? e.threadId)
    : e.kind === 'message.received' ? '会话 · ' + (e.sender ?? e.conversationId)
    : e.kind === 'assignment.updated' ? '作业改期 · ' + e.assignmentId
    : e.kind === 'timetable.imported' ? '课表变动 · ' + e.courseId
    : e.kind === 'assistant.material.ready' ? '材料就绪' : '设备告警 · ' + e.fingerprint;
  return w.timeoutAt === undefined ? target : target + '，等到 ' + toBjIso(w.timeoutAt) +
    (w.timeoutAction === 'draft_followup' ? '（届时拟跟进稿）' : '（届时提醒）');
}

export function applyAssignmentCommands(ctx: AppContext, ownerId: string, commands: AssignmentCommand[], history: History, focus?: string): Outcome {
  // Resolve every reference before making changes. Nested store transactions roll back as a unit.
  try {
    return ctx.db.tx(() => {
      const actions: { command: AssignmentCommand; task: Candidate }[] = [];
      if (commands.length === 1 && commands[0]!.kind === 'delegate') {
        const command = commands[0]!;
        const brief = assignmentBrief(command, history);
        if (!brief) return clarify('想把哪件事交给我？请告诉我主题和需要的成品。');
        if (protectedAssistantText(ctx, ownerId, brief.instruction) || checkHardBlockedIntent(brief.instruction))
          return clarify('这项委托包含受保护的信息。请另写一份适合交给助手的要求。');
        if (command.watch) validateWatchdog(ctx, ownerId, command.watch.watchEvent, command.watch.timeoutAt);
        return { reply: '请确认这项新委托。', citations: [],
          preview: { tier: 'L1', module: 'tasks', toolName: 'assignment_commands', summary: '交办「' + brief.title + '」',
            diff: [{ label: '新增委托', before: null, after: brief.title }, { label: '要求', before: null, after: brief.instruction },
              ...(command.watch ? [{ label: '守候', before: null, after: watchLabel(command.watch) }] : [])],
            payload: { brief, ownerPublicInstruction: ownerPublicInstruction(ctx, ownerId, commands[0]!.text) }, baseVersions: {}, itemCount: 1 } };

      }
      for (const command of commands) {
        if (command.kind === 'delegate') return clarify('请单独告诉我要新交办的工作。');
        const candidates = matchingTasks(ctx, ownerId, command.target, focus, command.kind === 'delete');
        if (candidates.length !== 1) return clarify(candidates.length
          ? '有多条委托符合「' + command.target + '」。请用完整标题指明要调整的那一条。'
          : '请指定一条已有委托的标题，或先打开要修改的成品。', candidates);
        const task = candidates[0]!;
        if (actions.some(a => a.task.id === task.id)) return clarify('同一条委托收到了多项调整。请告诉我它最终应当如何安排。', [task]);
        if (command.watch) validateWatchdog(ctx, ownerId, command.watch.watchEvent, command.watch.timeoutAt);
        actions.push({ command, task });
      }
      const pending = actions.map(({ command, task }) => {
        const assignment = findAssignment(ctx, ownerId, task.id)!;
        return { kind: command.kind, id: task.id, text: command.text,
          ...(command.watch && { watch: command.watch }), prior: assignmentGuard(assignment, command.kind === 'watch') };
      });
      const diff = pending.map((a, i) => ({ label: actions[i]!.task.title,
        before: a.kind === 'amend' ? a.prior.instruction || '尚无修订要求' : a.kind === 'prioritize' ? String(a.prior.priority) : stateLabel(a.prior.state),
        after: a.kind === 'delete' ? '删除委托，原待办保留' : a.kind === 'pause' ? '暂停' : a.kind === 'prioritize' ? '最高优先级' : a.watch ? watchLabel(a.watch) : a.text,
      }));
      const sourceRefs = actions.flatMap(a => a.task.refs ?? []);
      const deleting = pending.some(a => a.kind === 'delete');
      return { reply: deleting ? '请确认要删除的委托。原待办和已保存的改动会保留。' : '请确认对委托的调整。', citations: actions.map(a => citation(a.task)), sourceRefs,
        preview: { tier: deleting ? 'L2' : 'L1', module: 'tasks', toolName: 'assignment_commands', summary: deleting ? '删除委托' : '调整委托',
          diff, payload: { actions: pending, commands, focus, _sourceRefs: sourceRefs }, itemCount: actions.length,
          baseVersions: Object.fromEntries(actions.map(a => [a.task.id, getTaskRow(ctx, ownerId, a.task.id).version])) } };

    });
  } catch (error) {
    if (error instanceof AppError && error.status < 500) return clarify(error.message);
    throw error;
  }
}

function stateLabel(state: string) {
  return ({ queued: '待处理', running: '进行中', paused: '已暂停', waiting: '等待中', done: '已完成',
    skipped: '已跳过', dismissed: '已关闭', suggested: '待确认' } as Record<string, string>)[state] ?? state;
}

function assignmentGuard(a: NonNullable<ReturnType<typeof findAssignment>>, watch = false) {
  return { state: a.state, priority: a.priority, instruction: a.revision_instruction, ownerPrioritySeq: a.owner_priority_seq,
    dispatchSeq: a.dispatch_after_seq, ...(watch && { watch: a.watch_event, started: a.watch_started_at }) };
}

export function commitAssignmentCommands(ctx: AppContext, ownerId: string, payload: Record<string, unknown>, versions: Record<string, number>): CommitResult {
  if (payload.brief) {
    const brief = Delegation.parse(payload.brief);
    const id = delegate(ctx, ownerId, brief, payload._sourceRefs as SourceRef[] | undefined, typeof payload.ownerPublicInstruction === 'string' ? payload.ownerPublicInstruction : '');
    return { summary: '已交办「' + brief.title + '」', entityType: 'assignment', entityId: id,
      entityHref: citation({ id, title: brief.title }).href, before: null, after: brief.title };
  }
  const actions = z.array(z.object({ kind: z.enum(['pause', 'prioritize', 'amend', 'watch', 'delete']), id: z.string(), text: z.string(), prior: z.unknown(), watch: WatchOptions.optional() })).nonempty().parse(payload.actions);
  for (const action of actions) {
    const a = findAssignment(ctx, ownerId, action.id);
    if (!a || getTaskRow(ctx, ownerId, a.task_id).version !== versions[a.task_id] || JSON.stringify(assignmentGuard(a, action.kind === 'watch')) !== JSON.stringify(action.prior))
      throw Errors.versionConflict({ message: '委托已变化，请重新预览。' });
  }
  for (const action of actions) {
    if (action.kind === 'delete') deleteAssignment(ctx, ownerId, action.id);
    else if (action.kind === 'pause') changeAssignment(ctx, ownerId, action.id, 'pause');
    else if (action.kind === 'prioritize') prioritizeAssignment(ctx, ownerId, action.id);
    else if (action.kind === 'watch' && action.watch) {
      const { watchEvent, timeoutAt, timeoutAction } = action.watch;
      armWatchdog(ctx, ownerId, action.id, watchEvent, timeoutAt, timeoutAction, ctx.events.latestSeq(ownerId), ctx.clock.now(), true);
      ctx.db.run(`UPDATE personal_agent_tasks SET state='waiting',next_at=NULL,lease_id=NULL,lease_until=NULL,
        reason='等待指定来源的变化。' WHERE owner_id=? AND task_id=?`, [ownerId, action.id]);
      ctx.events.record(ownerId, 'assistant.updated', 'task', action.id);
    } else {
      amendAssignment(ctx, ownerId, action.id, action.text);
      if (Array.isArray(payload._sourceRefs) && payload._sourceRefs.length) {
        const a = findAssignment(ctx, ownerId, action.id)!;
        const refs = [...new Map<string, SourceRef>([...JSON.parse(a.instruction_source_refs), ...payload._sourceRefs].map(ref => [JSON.stringify(ref), ref])).values()];
        ctx.db.run('UPDATE personal_agent_tasks SET instruction_source_refs=? WHERE owner_id=? AND task_id=?', [JSON.stringify(refs), ownerId, action.id]);
        indexSources(ctx, ownerId, 'assignment', action.id, refs);
      }
    }
  }
  const id = actions[0]!.id;
  return { summary: actions.some(a => a.kind === 'delete') ? '已删除委托' : '已调整委托', entityType: 'assignment', entityId: id, entityHref: '/tasks/' + id + '/edit', before: null, after: null };
}
