import { indexSources, retentionStatus } from './source-retention.js';
import type { SourceRef } from './source-access.js';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { AppError, Errors } from '../../platform/errors.js';
import { amendAssignment, prioritizeAssignment } from '../personal-agent/housebot-store.js';
import { assignmentContext, changeAssignment, delegate, findAssignment, ownerPublicInstruction } from '../personal-agent/store.js';
import { privateTask,taskOriginal } from '../personal-agent/pi-privacy.js';
import { protectedAssistantText } from './assistant-privacy.js';
import { getTaskRow } from '../tasks/service.js';
import { checkHardBlockedIntent, type Citation, type DryRunResult, type CommitResult } from './tools.js';
import type { AssistantTurnResponse } from './assistant.js';

type History = { role: 'user' | 'assistant'; text: string }[];
type Command = { kind: 'delegate' | 'pause' | 'prioritize' | 'amend'; text: string; target?: string };
type Outcome = { reply: string; citations: Citation[]; changed: boolean; preview?: DryRunResult; sourceRefs?: SourceRef[] };
const quote = /“[^”]*”|「[^」]*」|『[^』]*』|‘[^’]*’|"[^"]*"|`[^`]*`/gs;
const unquoted = (text: string) => text.replace(quote, '□');
const politeness = /^(?:好(?:的)?[，,]\s*|那就|那你|HouseBot[，,\s]*|小屋[，,\s]*|麻烦(?:你)?|请(?:你)?|帮我|替我|给我|然后|同时|再(?=把|将|优先|暂停|处理|做))+/i;
const trimClause = (text: string) => text.trim().replace(politeness, '').trim().replace(/[。！!]+$/, '').replace(/(?:一下)?(?:吧|啦)$/, '').trim();
const stripTarget = (text: string) => text.trim().replace(/^(?:把|将)\s*/, '').replace(/^[「『“"'‘]|[」』”"'’]$/g, '').trim();
const demonstrative = /^(?:这|那|本|当前|刚才|上面|手头)(?:一)?(?:份|个|条|项|件)?(?:的)?(?:事|事情|内容|待办|委托|任务|工作|成品|报告)?$|^它$/;
const contextRef = /刚才|刚刚|上面|上述|前面|上文|我们(?:聊|讨论)|这(?:件事|个话题|些内容)|^交给(?:你|助手|HouseBot)/i;
const pauseWords = '放一放|放一下|放放|缓一缓|缓缓|暂停|暂缓|搁置|搁一搁|停一停|停一下';
const priorityWords = '优先(?:做|处理|推进|安排|完成)?|先做|先处理|先推进|加急(?:处理)?';
const revisionWords = /^(?:(?:把|将).+(?:改|换|补|删|添|缩|移|调|加|重写|更新)|(?:再|请再)?(?:加上|加一|加个|加点|增加|补充|补上|补一|补个|改成|改为|改一下|修改|修订|重写|重做|改写|更新|换成|换掉|删掉|删除一段|调整|精简|压缩|扩写|列成|重排|附上|换个|用.+重写)|(?:结论|正文|开头|结尾|第二段|这[个份]?(?:成品|报告|表格)).*(?:改成|换成|加上|重写|改一下|精简))/;
function revisesResult(text: string) {
  if (!revisionWords.test(text)) return false;
  // A foreground copy-edit and a request to change a real renewal reminder or expense have different destinations.
  const businessRecord = /(?:订阅|续费|提醒|待办|账单|交易|日记|足迹|收藏|收件箱|告警|邮件|消息|账本).{0,25}(?:改|删|调|设|标记)/.test(text);
  return !businessRecord || /(?:成品|正文|段落|报告|文档|表格|草稿|清单|摘要|附录|结论)/.test(text);
}
const contextualResult = /(?:整理|写|做|制作|生成|汇总|准备|输出|产出|形成)(?:成|为)?(?:一[份个篇张页版]|个|份|篇|张|版|一份)?[^，。！？?\n]{0,80}(?:清单|报告|计划|文档|总结|方案|大纲|简报|草稿|表格|对照表|初稿|名单|周报|稿子)/;

export function isDiscussion(text: string): boolean {
  const outside = unquoted(text).trim();
  return !outside || /^[□\s\p{P}]+$/u.test(outside) || /[？?]|(?:吗|么|呢)[。！!\s]*$/.test(outside)
    || /(?:多少|哪些|什么|哪里|谁的|多久|是不是|有没有|想了解|如何|怎么(?:样|做|能|才|会|写|说|处理)|为什么|能否|是否|能不能|可不可以|假如|假设|如果|例如|举例|什么意思|这句[话子]|意味着|仅供参考|有人说|之前说|上次说|听说|不要|不必|尚未|并未|并不|没有让|没有要求|没让|不需要|不用|别(?:再|去|帮我|把|暂停|优先|改)|暂时不)/.test(outside)
    || /^(?:(?:请|帮我|你能)\s*)?(?:解释|翻译|介绍|讲讲|想知道|想了解|讨论|假想|模拟|演示|复述|转述|摘录|原文|原话|分析这句话|比较这两种)/.test(outside);
}

/** A read, a discussion or quoted examples cannot enable even an allowlisted L1 module. */
export function requestsWorkbenchWrite(message: string) {
  if (isDiscussion(message)) return false;
  const outside = trimClause(unquoted(message));
  if (/^(?:新增|增加|新建|添加|创建|加(?:一|个|条)|新添|记[一笔个下账录]|保存|写[个一下份篇]|起草|拟[一份个]|打卡|提醒我|完成待办|标记|处理(?:这|待办)|归档|分拣|批量|删除|删掉|移除|更新|修改|改[成为]|取消|开启|关闭|设置|调整|转为|转成|清空|撤销|恢复)/.test(outside)) return true;
  if (/^(?:把|将).+(?:改|调|设|标|删|移|转|存|分拣|归档|完成|加入|勾选|记为)/.test(outside)) return true;
  return /(?:花了|消费|支出|收入|买了)\s*[^，。！？]{0,16}?[¥￥]?\d/.test(outside);
}

function clauses(message: string) {
  // Punctuation inside a quoted title or an example is data.
  const parts = message.match(/(?:“[^”]*”|「[^」]*」|『[^』]*』|‘[^’]*’|"[^"]*"|`[^`]*`|[^,，；;。\n])+/g) ?? [];
  return parts.flatMap(part => part.split(/(?:然后|同时)(?=把|将|优先|暂停|先做)/)).map(trimClause).filter(Boolean);
}

function pauseOrPriority(clause: string): Command | undefined {
  const patterns = [
    ['pause', new RegExp('^(?:先)?(?:' + pauseWords + ')(?:一下)?\\s*(.+)$')],
    ['pause', new RegExp('^(.+?)\\s*(?:先|暂时)?(?:' + pauseWords + ')(?:一下)?$')],
    ['prioritize', new RegExp('^(?:先)?(?:' + priorityWords + ')\\s*(.+)$')],
    ['prioritize', /^(.*?)\s*(?:放在最前面|排在最前面|提到第一位|优先(?:做|处理|完成)|先处理|先做|加急)$/],
  ] as const;
  for (const [kind, pattern] of patterns) {
    if (!pattern.test(unquoted(clause))) continue;
    const match = pattern.exec(clause);
    if (match?.[1]) return { kind, text: clause, target: stripTarget(match[1]) };
  }
}

const explicitDelegation = /^(?:(?:交办|委托)(?:给)?(?:你|助手|HouseBot)?|(?:交给|交由)(?:你|助手|HouseBot)(?:来)?(?:处理|跟进|做|整理|负责)?(?:吧|一下)?$|(?:在后台|后台帮我|负责(?:帮我)?|接手)(?=.+))|(?:交给|交由|委托给)(?:你|助手|HouseBot)(?:来)?(?:做|办|处理|跟进|整理|负责)?(?:一下)?$/i;

export function directCommands(message: string, focus: string | undefined): Command[] | undefined {
  if (isDiscussion(message)) return;
  const parts = clauses(message);
  const controls = parts.map(pauseOrPriority);
  if (controls.length && controls.every(command => command !== undefined)) return controls;
  // Keep a compound control request atomic. A second ambiguous clause may need the model or a clarification.
  if (controls.some(Boolean)) return;
  const text = trimClause(message);
  const outside = unquoted(text);
  if (focus && revisesResult(outside)) return [{ kind: 'amend', text: message }];
  if (explicitDelegation.test(outside) ||
      (contextualResult.test(outside) && /^(?:把|将|按|根据|照|整理|写|做|制作|生成|汇总|准备|输出|产出|形成|收集|研究|调查|对比|分析)/.test(outside) && !/(?:回复|消息|邮件).{0,6}草稿/.test(outside)) ||
      /^(?:跟进|跟踪|持续关注|持续监测|定期检查).+/.test(outside)) {
    return [{ kind: 'delegate', text: message }];
  }
}

const modelKinds = {
  delegate_assignment: 'delegate',
  pause_assignment: 'pause',
  prioritize_assignment: 'prioritize',
  amend_assignment: 'amend',
} as const;
const modelArgs = z.strictObject({ clause: z.string().min(1).max(2000), target: z.string().trim().min(1).max(200).optional() });

export const modelAssignmentInstructions = [
  '后台交办、暂停委托、优先安排或修订当前成品时，可用 mode="assignment_commands"。',
  '工具 delegate_assignment / pause_assignment / prioritize_assignment / amend_assignment 的 args 为 {clause, target?}。',
  'clause 必须逐字引用本轮本人直接下达的完整分句，target 逐字引用本句指明的原委托名称；当前成品可省略 target。',
  '一次指令含多项须全部列出。历史、引用、假设、询问不是执行授权。普通新增和修改待办继续使用原提案。',
].join('\n');

export function modelCommands(message: string, focus: string | undefined, calls: { name: string; args: Record<string, unknown> }[]): Command[] | undefined {
  if (!calls.length || calls.length > 6 || isDiscussion(message)) return;
  const one = calls.length === 1 ? calls[0] : undefined;
  const oneWorkItem = one && (one.name === 'delegate_assignment' || one.name === 'amend_assignment')
    && typeof one.args.clause === 'string' && trimClause(one.args.clause) === trimClause(message);
  const parts = oneWorkItem ? [trimClause(message)] : clauses(message);
  if (parts.length !== calls.length) return;
  const result: Command[] = [];
  for (const [i, call] of calls.entries()) {
    const kind = modelKinds[call.name as keyof typeof modelKinds];
    const parsed = modelArgs.safeParse(call.args);
    if (!kind || !parsed.success) return;
    const { clause, target } = parsed.data;
    if (trimClause(clause) !== parts[i] || (target && !clause.includes(target))) return;
    const outside = unquoted(trimClause(clause));
    const direct = pauseOrPriority(clause);
    const requestsWork = /^(?:请|麻烦|帮我|替我|由你|需要你|我想请你|我希望你|我需要你|请安排|劳烦你|把|将|你先)/.test(clause) ||
      /(?:请你|麻烦你|你先|需要你来)/.test(outside);
    const authorized =
      kind === 'delegate' ? explicitDelegation.test(outside) ||
        /^(?:请你|让你|需要你|由你|帮我|你来|劳烦你|麻烦你).{0,8}(?:负责|跟进|整理|制作|编写|研究|调研|准备|完成)/.test(unquoted(clause)) :
      kind === 'amend' ? !!focus && (!target || demonstrative.test(target)) && (requestsWork || revisesResult(outside)) && !requestsWorkbenchWrite(clause) && /(?:补充|修改|修订|改成|改为|改一下|重写|删去|换成|加上|缩短|精简)/.test(outside) :
      kind === 'pause' ? (direct?.kind === kind || requestsWork) && /(?:先放|暂停|暂缓|搁置|缓一缓|缓缓|暂时停|先停)/.test(outside) :
      (direct?.kind === kind || requestsWork) && /(?:优先|加急|先做|先处理|排在前|放在前|提到最前)/.test(outside);
    if (!authorized || ((kind === 'pause' || kind === 'prioritize') && !target && !focus)) return;
    result.push({ kind, text: clause, target });
  }
  return result;
}

export function focusedAssignment(ctx: AppContext, ownerId: string, id: string) {
  const assignment = findAssignment(ctx, ownerId, id);
  if (!assignment) throw Errors.notFound('助手委托');
  const task = assignmentContext(ctx, assignment);
  if (privateTask(ctx, ownerId, task) || assignment.private_input) return null;
  return { title: task.title, state: task.state, instruction: task.instruction.slice(0, 1000), result: task.lastResult?.slice(0, 1200) ?? null,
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
  const related = directCommands(message, id)?.some(c => c.kind === 'amend' || (c.target && demonstrative.test(c.target)));
  if (related || /(?:这(?:份成品|项委托|个任务)|它的(?:进度|成果|状态))/.test(message)) return id;
}

type Candidate = { id: string; title: string; refs?: SourceRef[] };
const citation = (task: Candidate) => ({ label: task.title, href: '/tasks/' + encodeURIComponent(task.id) + '/edit' });
const clarify = (reply: string, choices: Candidate[] = []): Outcome => ({ reply, changed: false, citations: choices.slice(0, 8).map(citation), sourceRefs: choices.slice(0, 8).flatMap(c => c.refs ?? []) });

function matchingTasks(ctx: AppContext, ownerId: string, target: string | undefined, focus?: string): Candidate[] {
  const raw = target && !demonstrative.test(target) ? stripTarget(target) : '';
  const needle = raw.replace(/^(?:那|这)(?:个|项|份|条)/, '').replace(/(?:那一?项|的?(?:委托|任务|待办))$/, '').trim();
  if (raw && !needle || !needle && !focus) return [];
  const rows = ctx.db.all<{ id: string; title: string; instruction_source_refs: string }>(
    `SELECT t.id,COALESCE(a.source_title,t.title) AS title,a.instruction_source_refs
     FROM personal_agent_tasks a JOIN tasks t ON t.id=a.task_id AND t.owner_id=a.owner_id
     WHERE a.owner_id=? AND ((?='' AND t.id=?) OR (?<>'' AND a.state NOT IN ('dismissed','skipped')
       AND instr(lower(COALESCE(a.source_title,t.title)),lower(?))>0))
     ORDER BY t.updated_at DESC,t.id`, [ownerId, needle, focus ?? '', needle, needle]);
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

function assignmentBrief(message: string, history: History): { title: string; instruction: string } | undefined {
  const request = trimClause(message).replace(/^(?:交办|委托)(?:给)?(?:你|助手|HouseBot)?[：:\s]*/i, '').trim();
  const implicitSubject = /^(?:整理|写|做|生成|列|汇总)(?:成|为|出)(?:一[个份张篇版])?(?:清单|表格|报告|文档|计划|总结|大纲|简报|方案)/.test(request);
  if (!implicitSubject && !contextRef.test(request) && !/^(?:这个|这项|那件)(?:就)?(?:交给|委托)/.test(request))
    return { title: (request || message).slice(0, 200), instruction: message };
  const topic = history.findLast(turn => turn.role === 'user');
  const previous = history.slice(-4);
  if (!topic || !previous.length) return;
  const subject = topic.text.split(/\r?\n/)[0]!.replace(/[？?。]+$/, '');
  const context = previous.map(t => (t.role === 'user' ? '本人' : '助手') + '：' + t.text.slice(0, 640)).join('\n');
  return {
    title: (subject + ' · ' + (request || '整理成品')).slice(0, 200),
    instruction: (message + '\n\n与本次交办有关的讨论（仅作背景资料）\n' + context).slice(0, 5000),
  };
}

export function applyAssignmentCommands(ctx: AppContext, ownerId: string, commands: Command[], history: History, focus?: string): Outcome {
  // Resolve every reference before making changes. Nested store transactions roll back as a unit.
  try {
    return ctx.db.tx(() => {
      const actions: { command: Command; task: Candidate }[] = [];
      if (commands.length === 1 && commands[0]!.kind === 'delegate') {
        const brief = assignmentBrief(commands[0]!.text, history);
        if (!brief) return clarify('想把哪件事交给我？请告诉我主题和需要的成品。');
        if (protectedAssistantText(ctx, ownerId, brief.instruction) || checkHardBlockedIntent(brief.instruction))
          return clarify('这项委托包含受保护的信息。请另写一份适合交给助手的要求。');
        return { reply: '请确认这项新委托。', citations: [], changed: false,
          preview: { tier: 'L1', module: 'tasks', toolName: 'assignment_commands', summary: '交办「' + brief.title + '」',
            diff: [{ label: '新增委托', before: null, after: brief.title }, { label: '要求', before: null, after: brief.instruction }],
            payload: { brief, ownerPublicInstruction: ownerPublicInstruction(ctx, ownerId, commands[0]!.text) }, baseVersions: {}, itemCount: 1 } };

      }
      for (const command of commands) {
        if (command.kind === 'delegate') return clarify('请单独告诉我要新交办的工作。');
        const candidates = matchingTasks(ctx, ownerId, command.kind === 'amend' ? undefined : command.target, focus);
        if (candidates.length !== 1) return clarify(candidates.length
          ? '有多条委托符合「' + command.target + '」。请用完整标题指明要调整的那一条。'
          : '请指定一条已有委托的标题，或先打开要修改的成品。', candidates);
        const task = candidates[0]!;
        if (actions.some(a => a.task.id === task.id)) return clarify('同一条委托收到了多项调整。请告诉我它最终应当如何安排。', [task]);
        actions.push({ command, task });
      }
      const pending = actions.map(({ command, task }) => {
        const assignment = findAssignment(ctx, ownerId, task.id)!;
        return { kind: command.kind, id: task.id, text: command.text, prior: assignmentGuard(assignment) };
      });
      const diff = pending.map((a, i) => ({ label: actions[i]!.task.title,
        before: a.kind === 'amend' ? a.prior.instruction || '尚无修订要求' : a.kind === 'pause' ? stateLabel(a.prior.state) : String(a.prior.priority),
        after: a.kind === 'pause' ? '暂停' : a.kind === 'prioritize' ? '最高优先级' : a.text,
      }));
      const sourceRefs = actions.flatMap(a => a.task.refs ?? []);
      return { reply: '请确认对委托的调整。', changed: false, citations: actions.map(a => citation(a.task)), sourceRefs,
        preview: { tier: 'L1', module: 'tasks', toolName: 'assignment_commands', summary: '调整委托',
          diff, payload: { actions: pending, commands, focus, _sourceRefs: sourceRefs }, itemCount: actions.length,
          baseVersions: Object.fromEntries(actions.map(a => [a.task.id, getTaskRow(ctx, ownerId, a.task.id).version])) } };

    });
  } catch (error) {
    if (error instanceof AppError && error.status === 409) return clarify(error.message);
    throw error;
  }
}

function stateLabel(state: string) {
  return ({ queued: '待处理', running: '进行中', paused: '已暂停', waiting: '等待中', done: '已完成',
    skipped: '已跳过', dismissed: '已关闭', suggested: '待确认' } as Record<string, string>)[state] ?? state;
}

function assignmentGuard(a: NonNullable<ReturnType<typeof findAssignment>>) {
  return { state: a.state, priority: a.priority, instruction: a.revision_instruction, ownerPrioritySeq: a.owner_priority_seq,
    dispatchSeq: a.dispatch_after_seq };
}

export function commitAssignmentCommands(ctx: AppContext, ownerId: string, payload: Record<string, unknown>, versions: Record<string, number>): CommitResult {
  if (payload.brief) {
    const brief = z.object({ title: z.string(), instruction: z.string() }).parse(payload.brief);
    const id = delegate(ctx, ownerId, brief, payload._sourceRefs as SourceRef[] | undefined, typeof payload.ownerPublicInstruction === 'string' ? payload.ownerPublicInstruction : '');
    return { summary: '已交办「' + brief.title + '」', entityType: 'assignment', entityId: id,
      entityHref: citation({ id, title: brief.title }).href, before: null, after: brief.title };
  }
  const actions = z.array(z.object({ kind: z.enum(['pause', 'prioritize', 'amend']), id: z.string(), text: z.string(), prior: z.unknown() })).nonempty().parse(payload.actions);
  for (const action of actions) {
    const a = findAssignment(ctx, ownerId, action.id);
    if (!a || getTaskRow(ctx, ownerId, a.task_id).version !== versions[a.task_id] || JSON.stringify(assignmentGuard(a)) !== JSON.stringify(action.prior))
      throw Errors.versionConflict({ message: '委托已变化，请重新预览。' });
  }
  for (const action of actions) {
    if (action.kind === 'pause') changeAssignment(ctx, ownerId, action.id, 'pause');
    else if (action.kind === 'prioritize') prioritizeAssignment(ctx, ownerId, action.id);
    else {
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
  return { summary: '已调整委托', entityType: 'assignment', entityId: id, entityHref: '/tasks/' + id + '/edit', before: null, after: null };
}
