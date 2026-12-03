import type { AppContext } from '../../context.js';
import type { DryRunResult } from '../ai/tools.js';
import { ownerClause } from '../ai/chat-intent.js';
import { classify, matchKey } from '../ledger/classify.js';

const separator =
  /(?:(?<!\d)[，,]|[，,](?!\d{3})|[；;。])+(?:并且|顺便|然后|同时|并|再)?|并且|顺便|然后|同时|(?:并|再)(?=记|把|将|帮|改|删|加|建)/g;
const accounting = /(?:记|录入|登记).{0,30}(?:元|块|账|笔)|(?:元|块).{0,12}(?:记|入账)/;
const toolHints = [
  ['create_transaction', accounting],
  [
    'amend_assignment',
    /(?:表|成品|成果|清单|交付|原稿).{0,24}(?:修|改|删|移除|去掉)|(?:修|改|删|移除|去掉).{0,24}(?:表|第.{1,4}列|成品|成果|清单|交付|原稿)/,
  ],
  ['delete_assignment', /(?:删除|删掉|移除).{0,30}(?:委托|例行)|(?:委托|例行).{0,30}(?:删除|删掉|移除)/],
  ['delegate_assignment', /交办|委托.{0,12}(?:整理|准备|撰写)/],
  ['pause_assignment', /暂停|放一放/],
  ['prioritize_assignment', /优先做|最高优先级|优先处理/],
  ['create_task', /(?:新建|新增|添加|创建).{0,10}待办|(?:转|记)为待办/],
  ['delete_task', /(?:删除|删掉|移除|取消).{0,30}待办|待办.{0,30}(?:删除|删掉|移除)/],
  ['update_task', /待办.{0,30}(?:完成|未完成|截止|改为|改成|改名|备注)|(?:完成|改名|延期).{0,24}待办/],
  ['create_footprint', /(?:新增|添加|记下|记录).{0,12}足迹/],
  ['upsert_journal_draft', /(?:记入|写入|生成|补充|保存).{0,16}日记/],
  ['update_subscription_reminder', /(?:订阅|续费).{0,18}提醒|提醒.{0,18}(?:订阅|续费)/],
] as const;

/** Names the field that departs from the owner's clause, without repeating any value. */
function transactionProblem(text: string, args: Record<string, unknown>) {
  const type = /收入|工资|收款|退款|奖金|到账/.test(text) ? 'income' : 'expense';
  const title = typeof args.title === 'string' ? args.title.trim() : '';
  if (!title || !matchKey('', text).includes(matchKey('', title))) return 'title 须逐字取自该分句';
  if (args.type !== type) return 'type 与该分句的收支方向不符';
  const amounts = [
    ...text
      .replace(/(?<=\d)[,，](?=\d{3}(?:\D|$))/g, '')
      .matchAll(/(?:[¥￥]\s*(\d+(?:\.\d{1,2})?)|(\d+(?:\.\d{1,2})?)\s*(?:元|块))/g),
  ];
  if (amounts.length !== 1 || Number(amounts[0]![1] ?? amounts[0]![2]) !== args.amountYuan)
    return 'amountYuan 须等于该分句唯一的金额';
  if (
    typeof args.category === 'string' &&
    !text.includes(args.category) &&
    classify({ type, source: 'manual', title }).category !== args.category
  )
    return 'category 不在该分句里，请省略';
  const extra = (['account', 'note', 'occurredAt'] as const).filter((f) => {
    const value = args[f];
    return typeof value === 'string' && !text.includes(value);
  });
  return extra.length ? extra.join('、') + ' 不在该分句里，请省略' : undefined;
}
function targetProblem(name: string, text: string, args: Record<string, unknown>) {
  if (name === 'create_transaction') return transactionProblem(text, args);
  const field = name === 'create_task' ? 'title' : name === 'create_footprint' ? 'place' : 'target';
  const value = args[field];
  if (typeof value === 'string' ? text.includes(value) : field === 'target') return;
  return field === 'target' ? 'target 不在该分句里，当前委托请省略' : field + ' 须逐字取自该分句';
}

function offsetInClause(text: string): number | null | undefined {
  if (/(?:关闭|取消|关掉).{0,12}提醒|不提醒/.test(text)) return null;
  if (/当天提醒/.test(text)) return 0;
  const raw = /提前\s*(\d+|[零一二两三四五六七八九十]+)\s*天/.exec(text)?.[1];
  if (!raw) return;
  if (/^\d+$/.test(raw)) return Number(raw);
  const digits = '零一二三四五六七八九';
  const [tens, units] = raw.replace('两', '二').split('十');
  return units === undefined
    ? digits.indexOf(tens!)
    : 10 * (tens ? digits.indexOf(tens) : 1) + (units ? digits.indexOf(units) : 0);
}

function matchesResolvedPreview(ctx: AppContext, owner: string, dry: DryRunResult, text: string, hinted: boolean) {
  if (dry.toolName === 'update_subscription_reminder') {
    const id = String(dry.payload.subscriptionId);
    const target = ctx.db.get<{ name: string }>('SELECT name FROM subscriptions WHERE owner_id=? AND id=?', [
      owner,
      id,
    ]);
    return (
      !!target && (text.includes(id) || text.includes(target.name)) && offsetInClause(text) === dry.payload.offsetDays
    );
  }
  if (dry.toolName === 'update_task' || dry.toolName === 'delete_task') {
    const id = String(dry.payload.taskId);
    const target = ctx.db.get<{ title: string }>('SELECT title FROM tasks WHERE owner_id=? AND id=?', [owner, id]);
    if (!target || (!text.includes(id) && !text.includes(target.title))) return false;
    if (dry.toolName === 'delete_task') return /删除|删掉|移除/.test(text);
    const patch = dry.payload.patch as Record<string, unknown>;
    return Object.entries(patch).every(([field, value]) => {
      if (field === 'completed') return /完成/.test(text) && value === !/(?:未完成|重新打开|取消完成)/.test(text);
      if (field === 'dueAt')
        return (
          /截止|改期|到期|延期/.test(text) &&
          (value === null ? /清除|取消|移除/.test(text) : text.includes(String(value).slice(0, 10)))
        );
      return typeof value === 'string' && value.length > 0 && text.includes(value);
    });
  }
  if (hinted) return true;
  // An unfamiliar wording may still identify a real target and its requested field changes
  // literally. A registered tool alone cannot establish that correspondence.
  const target = dry.summary.match(/「(.+)」/)?.[1];
  const fields = dry.diff.filter((f) => f.before !== f.after);
  return (
    !!target &&
    text.includes(target) &&
    fields.length > 0 &&
    fields.every((f) => !!f.after && text.includes(f.after) && text.includes(f.label))
  );
}

// Collect independent owner clauses even when their verbs have no tool hint. Hints constrain
// tool selection. The literal quote and the server's resolved preview bind a write to one clause.
export function chatPreviewScope(message: string) {
  const spans: { start: number; end: number; tool?: string }[] = [];
  let start = 0;
  let coordinated = false;
  for (const match of [...message.matchAll(separator), { index: message.length, 0: '' }]) {
    const end = match.index!;
    const part = message.slice(start, end).trim();
    const tool = toolHints.find(([, pattern]) => pattern.test(part))?.[0];
    const modifier = /^(?:保留|保持|沿用|附(?:上|带)|写明|注明|并?加上)/.test(part);
    const reading =
      /^(?:(?:先|请|帮我)\s*)*(?:若|如果|告诉我|核对|查询|读取|查看|检查|分析|看看|列出|(?:公开)?(?:搜索|检索|查证)|从.{0,30}找出)/.test(part);
    // A bare comma also introduces an assignment's evidence, watch condition, or timeout.
    // Only an independently directed change starts a second preview.
    const independent = !spans.length || tool || coordinated || /^(?:请|把|将|替我|帮我|给我)/.test(part);
    if (part && independent && !modifier && !reading && ownerClause(message, part)) spans.push({ start, end, tool });
    else if (spans.length && (modifier || (!reading && !independent))) spans[spans.length - 1]!.end = end;
    coordinated = /并|再|顺便|然后|同时|[；;。]/.test(match[0]);
    start = end + match[0].length;
  }
  const clauses = spans.map((span) => ({ tool: span.tool, text: message.slice(span.start, span.end).trim() }));
  const accepted = new Set<string>();
  return {
    get complete() {
      return accepted.size > 0 && (clauses.length < 2 || accepted.size === clauses.length);
    },
    /** Tools whose own clause the owner gave but which have no preview yet. */
    get uncovered() {
      return clauses.length < 2 ? [] : clauses.flatMap((c) => (c.tool && !accepted.has(c.text) && !/[吗？?]$/.test(c.text) ? [c.tool] : []));
    },
    prepare(name: string, quote: string, args: Record<string, unknown>) {
      let key: string,
        text = quote;
      let ownerSpan: (typeof clauses)[number] | undefined;
      if (clauses.length >= 2) {
        const quotedSpans = clauses.filter(
          (clause) =>
            (clause.tool === name || (!clause.tool && quote === clause.text)) &&
            (quote.includes(clause.text) || clause.text.includes(quote)) &&
            ownerClause(message, clause.text),
        );
        const matches = quotedSpans.filter((clause) => !targetProblem(name, clause.text, args));
        if (matches.length !== 1)
          return {
            problem:
              matches.length > 1 || quotedSpans.length > 1
                ? 'clause 同时覆盖了多个授权分句，请分别引用'
                : quotedSpans[0]
                  ? targetProblem(name, quotedSpans[0].text, args)!
                  : 'clause 须逐字引用与这个工具对应的那一个授权分句',
          };
        ownerSpan = matches[0]!;
        // Assignment and skill tools have their own preview path and no standard dry-run diff.
        if (!ownerSpan.tool && (name.endsWith('_assignment') || name === 'promote_to_skill'))
          return { problem: '该分句没有授权这类操作' };
        key = text = ownerSpan.text;
      } else key = JSON.stringify([name, name.endsWith('_assignment') ? quote : '', args]);
      if (accepted.has(key)) return;
      return {
        text,
        matches(ctx: AppContext, owner: string, dry: DryRunResult) {
          return !ownerSpan || matchesResolvedPreview(ctx, owner, dry, ownerSpan.text, !!ownerSpan.tool);
        },
        accept() {
          accepted.add(key);
        },
      };
    },
  };
}
