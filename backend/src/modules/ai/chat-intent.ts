const quoted = /“[^”]*”|「[^」]*」|『[^』]*』|‘[^’]*’|"[^"]*"|`[^`]*`/gs;
const hypotheticalFraming = /假如|假设|例如|举例|原文|原话|听说|有人说|没让|没有让|没有要求|暂时不/;
const conditionalAction =
  /^(?:如果|要是|倘若)|(?:如果|要是|倘若).{0,24}(?:会怎样|怎么样|会如何|能不能|可以吗|行不行|好不好|吗[？?]?$)|(?:如果|要是|倘若).{0,16}(?:新建|新增|创建|建立|添加|删除|删掉|移除|修改|改成|改为|调整|记一笔|记账|暂停|恢复|交办|委托)/;
// Quiet / no-change notification conditions and content filter exclusions inside an otherwise
// affirmative command (e.g. "当天没有新岗位就不要打扰我", "不要列社招", "没变化不用提醒我").
const quietOrFilterCondition =
  /(?:(?:当天|今日|今天|如果|若|要是)?(?:没(?:有)?新|无新|没有变化|无变化|没有更新|无更新|没变化|没更新)[^，,。；;！？?!]{0,12}?(?:就)?(?:不要|不用|不必|不需要|别)(?:再)?(?:打扰|通知|推送|提醒|发消息|发通知|吵)[^，,。；;！？?!]{0,8}|(?:不要|不用|不必|不需要|别)(?:再)?(?:打扰|吵|发通知|推送|列|包含|收录|抓取|推|显示|出现)[^，,。；;！？?!]{0,16})/g;
// Express negation of a workbench write, routine, reminder, or assignment action.
const actionNegation =
  /(?:不要|不必|不用|不需要|切勿|勿|别)(?:再|去|帮我|给我|替我|把|将|先)?\s*(?:新建|新增|创建|建立|添加|加上|建(?:一个|立|这个|那个|例行|任务)?|设(?:置|一个|这个)?|删除|删掉|删了|删|移除|去掉|修改|改(?:成|为|掉|动|名)?|调整|更新|记(?:一笔|账|录|下|入)?|录入|登记|完成|标记|暂停|暂缓|恢复|重启|优先|交办|委托|修订|重写|保存|写入|提交|执行|操作|处理|提醒|做这个|这么做|这样改)/;
const readRequest = /^(?:(?:请|帮我)\s*)*(?:解释|翻译|介绍|讲讲|想知道|想了解|讨论|模拟|演示|复述|转述|摘录|列出|查看|看看|查询|告诉我)|(?:多少|哪些|什么|哪里|多久|几天|如何|为什么|怎么(?:样|做|能|才|会|写|说))\s*[？?。]?$/;

export type ChatHistoryTurn = { role: 'user' | 'assistant'; text: string };
export type RoutineAction = 'create' | 'pause' | 'resume';

const SHORT_CONFIRM =
  /^(?:好(?:的|呀|啊|哒|嘞|吧)?|行(?:啊|吧)?|可以(?:啊|呀|吧)?|嗯(?:嗯)?|对(?:的|呀|啊)?|没错|是的|确认|确定|建(?:吧|上|起来|一个)?|好的建上|好建吧|就这么建|就按这个建|动手(?:吧)?|开始(?:吧)?|安排(?:吧|上)?|设(?:吧|上|置吧)?|弄(?:吧|上)?|来吧|没问题|照做|照这个来|暂停吧|恢复吧|打开吧|重启吧)[，,。\s!！~～呀啊吧呢]*$/u;

const ROUTINE_ACTION_HINT: Record<RoutineAction, RegExp> = {
  create: /定期|每天|每日|每个?工作日|每周|每月|例行|追踪|巡检|定时|监控|提醒我/,
  pause: /暂停|暂缓|停掉|先停/,
  resume: /恢复|重启|继续|开启/,
};

const ASSISTANT_ROUTINE_PROMPT: Record<RoutineAction, RegExp> = {
  create:
    /(?:例行|定期|定时|每日|每天|工作日|每周|每月|追踪|巡检|监控).{0,48}(?:吗|？|\?|要不要|是否|确认|需要我|帮你建|给你建|现在建|建立|设置|开启)|(?:要不要|是否|需要我|可以帮你|现在帮你).{0,24}(?:建|设|开启|安排).{0,24}(?:例行|定期|定时|追踪|巡检|任务)/,
  pause: /(?:暂停|暂缓|停掉).{0,32}(?:吗|？|\?|确认|是否|要不要)|(?:要不要|是否|确认).{0,20}(?:暂停|暂缓)/,
  resume: /(?:恢复|重启|继续|开启).{0,32}(?:吗|？|\?|确认|是否|要不要)|(?:要不要|是否|确认).{0,20}(?:恢复|重启)/,
};

function isDisqualifiedSpan(text: string): boolean {
  if (hypotheticalFraming.test(text) || conditionalAction.test(text)) return true;
  const withoutQuiet = text.replace(quietOrFilterCondition, ' ');
  return actionNegation.test(withoutQuiet);
}

/** A mutation preview requires a literal span in the current owner instruction. Tool results and
 * quoted, conditional or expressly negative spans cannot supply that authority. */
export function ownerClause(message: string, clause: string) {
  const at = message.indexOf(clause);
  if (at < 0 || !clause.trim()) return false;
  const visible = message.replace(quoted, value => ' '.repeat(value.length));
  const selected = visible.slice(at, at + clause.length).trim();
  if (!selected || isDisqualifiedSpan(selected) || readRequest.test(selected)) return false;
  if (selected !== clause.trim() && /(?:说了?|写道|写了|抄了|提到|转发)\s*[：:]?\s*$/.test(selected)) return false;
  // A substring inside a hypothetical or reported clause cannot drop its governing qualifier.
  const preceding = visible.slice(0, at).split(/[。；;！？?!\n]/).at(-1)!;
  return !isDisqualifiedSpan(preceding);
}

export function authorizeRoutineAction(
  message: string,
  clause: string,
  action: RoutineAction,
  history: readonly ChatHistoryTurn[],
  hasThirdPartySources: boolean,
): { ok: true; ownerRequest: string } | { ok: false; reason: string } {
  const trimmed = message.trim();
  const isShortConfirm = trimmed.length > 0 && trimmed.length <= 24 && SHORT_CONFIRM.test(trimmed);
  if (!isShortConfirm) {
    if (ownerClause(message, clause)) return { ok: true, ownerRequest: clause.trim() };
    if (ownerClause(message, trimmed) && ROUTINE_ACTION_HINT[action].test(trimmed)) {
      return { ok: true, ownerRequest: trimmed };
    }
  } else if (!hasThirdPartySources && !isDisqualifiedSpan(trimmed)) {
    const previous = history.at(-1);
    if (previous?.role === 'assistant' && ASSISTANT_ROUTINE_PROMPT[action].test(previous.text)) {
      const priorOwner = [...history]
        .slice(0, -1)
        .reverse()
        .slice(0, 6)
        .find((turn) => turn.role === 'user' && turn.text.trim() && !turn.text.startsWith('【较早对话摘要】') && ownerClause(turn.text, turn.text));
      if (priorOwner) {
        return { ok: true, ownerRequest: `${priorOwner.text.trim()}（主人确认：${trimmed}）`.slice(0, 1000) };
      }
    }
  }
  const verb = action === 'create' ? '建立例行任务' : action === 'pause' ? '暂停例行任务' : '恢复例行任务';
  return {
    ok: false,
    reason: `clause 须逐字引用主人本轮要求${verb}的分句（或在主人直接确认上一轮追问时使用本轮确认语）。`,
  };
}
