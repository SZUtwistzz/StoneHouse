import { extname } from 'node:path';
import { z } from 'zod';
import { Errors } from '../../platform/errors.js';
import { allowedMaterialName } from './materials-policy.js';

const suffix = z
  .string()
  .regex(/^[a-z0-9]{1,10}$/)
  .refine((value) => allowedMaterialName('output.' + value));
const artifact = z
  .object({
    name: z.string().min(1).max(100).refine(allowedMaterialName).optional(),
    formats: z.array(suffix).max(8),
    count: z.int().min(1).max(16).optional(),
  })
  .strict();
const requirements = z
  .object({
    artifacts: z.array(artifact).max(16),
    decisions: z.array(z.string().trim().min(1).max(240)).max(8),
  })
  .strict();
export const DeliveryRequirements = requirements.refine(
  (value) =>
    value.artifacts.reduce((n, file) => n + (file.count ?? 1), 0) <= 16 &&
    value.artifacts.every(
      (file) =>
        !file.name ||
        ((file.count ?? 1) === 1 &&
          (!file.formats.length || file.formats.includes(extname(file.name).slice(1).toLowerCase()))),
    ) &&
    new Set(value.artifacts.flatMap((file) => (file.name ? [file.name] : []))).size ===
      value.artifacts.filter((file) => file.name).length,
  '最多可交付 16 份附件，每个指定文件名须唯一并符合要求的格式。',
);
export type Requirements = z.infer<typeof requirements>;
const unresolved = z.object({ artifact: z.int().nonnegative(), field: z.enum(['formats', 'count']) });
export const StoredRequirements = requirements.extend({ unresolved: z.array(unresolved).optional() });
export type StoredRequirements = z.infer<typeof StoredRequirements>;

const verbs =
  /提交|递交|交(?:付|回|给|出)?|附上|附带|导出|输出|生成|制作|写成|整理成|保存为|做成|改(?:为|成|交)|换(?:成|为)|增加|新增|再加|追加|补交|另附|要一份|要两份|需要(?:一份|两份|可下载)|发我|给我|提供(?!的)|可下载|\b(?:deliver|export|attach|return|downloadable|produce|generate|create|provide|save as|replace with)\b/i;
const fileWord = /可下载|附件|文件|格式|\b(?:downloadable|attachments?|files?|format)\b/i;
const inputVerb = /读取?|分析|核对|根据|参考|从|\b(?:read|using|review|analy[sz]e)\b/i;
const textOnly =
  /(?:无需|不必|不用|不要|不需要|取消|去掉|不附).{0,5}(?:附件|文件|下载)|(?:附件|文件).{0,3}(?:不要|不用|取消|不必)|(?:仅|只)(?:需|要|交|给|用).{0,4}(?:一句|正文|文字|文本)|(?:正文|文字)即可|no (?:files?|attachments?)|text.only|only (?:a |one )?(?:sentence|text)/i;
const ownerDecision =
  /(?:(?:让|由|等(?:待|到)?|待|经|问|向|请|需要?|要|须|找)(?:我|本人|主人|用户)|(?:我|本人|主人|用户)来).{0,18}(?:选|定|确认|拍板|批准|审批|同意|答复|回复)|ask me|my (?:choice|approval|confirmation)|I (?:will |must )?(?:choose|decide|approve)/i;
const permissionToAsk =
  /(?:可以|可|能(?:够)?|不妨|尽管|随时|允许(?:你)?|欢迎(?:你)?)(?:再|先|直接|随时|主动|来|向我|找我|跟我|与我|和我|请我|让我)*(?:问|询问|咨询|请教|确认|核实|沟通|联系)|(?:you (?:may|can)|feel free to)\s+(?:always |also )?(?:ask|check|consult|contact|confirm)\b/i;
const ifOwnerInputNeeded =
  /(?:如果?|若(?:是)?|假如|倘若)(?:确(?:实)?|真的|仍然|仍|还)?(?:需要?|要)(?:由|经|请|让)?我(?:来)?(?:确认|选择|决定|拍板|批准|答复|回复)(?:时|的话)?$|\bif (?:you (?:really )?need my (?:confirmation|input|approval)|(?:my (?:confirmation|input|approval) is )?(?:needed|necessary))$/i;
const conditional = /如果|假如|倘若|假若|若(?!干)|要是|万一|一旦|如(?=有|遇|需)|^当|\b(?:if|when)\b/i;

const temporalNeed = /(?:需要?|要)我.{0,12}(?:确认|选择|决定|拍板|批准)(?:时|的话)$/;
// “的” closes the owner-controlled verb phrase. A subsequent approval predicate belongs
// to the main clause, even when there is no comma after the noun.
const existentialOwnerRelative =
  /(?:有|遇(?:到|上|见)?|碰[到上见]|存在|出现|发现|涉及)(?:(?:一|几|某|这|那|任何)[个项件些种类条处]?)?(?:确实|确)?(?:只[有能可]|仅有|唯有|非|必须|需要?|该|应(?:该|当)?|须|得)?(?:由|经|请|让)?(?:我|本人|主人|用户)[^的，,。；;]{1,40}的(.+)$/;
const ownerActionRelative =
  /(?:我|本人|主人|用户)[^的，,。；;]{0,16}(?:确认|选择|选定|决定|拍板|批准|同意|审批|审核|核准|签署|处置|处理)(?:过|完|好)?的(.+)$/;
const askForInput = /(?:询问|提问|咨询|来问|问我|请教|请问)|\bask\b/i;
const approvalGate =
  /(?:等(?:待|到)?|待)(?:我|本人|主人|用户)|(?:必须|务必|须)(?:先|经|由|让|请|等|获得|得到)*(?:我|本人|主人|用户)|(?:批准|确认|答复|回复).{0,3}(?:后再|后才|才能)|\b(?:until|must)\b/i;

function isConditionOnNeedingInput(clause: string) {
  if (ifOwnerInputNeeded.test(clause)) return true;
  const start = conditional.exec(clause);
  if (!start || ownerDecision.test(clause.slice(0, start.index))) return false;
  const subject = clause.slice(start.index + start[0].length);
  const afterRelative = existentialOwnerRelative.exec(subject)?.[1] ?? ownerActionRelative.exec(subject)?.[1];
  if (afterRelative) {
    return !approvalGate.test(afterRelative) && (!ownerDecision.test(afterRelative) || askForInput.test(afterRelative));
  }
  return temporalNeed.test(clause) && !approvalGate.test(clause);
}

function inferOwnerDecisions(text: string): string[] {
  const decisions: string[] = [];
  for (const sentence of text.split(/[。；;！!\n]|\.(?=\s|$)/u)) {
    let condition = '';
    // A permission and an independent instruction can share a sentence.
    for (const raw of sentence.split(/[,，]|但是|但|不过|同时|另外|并且|并(?=等|待|由|须|必)|\b(?:but|however)\b/iu)) {
      const clause = raw.trim();
      if (!clause) continue;
      const requiresOwner = ownerDecision.test(clause);
      if (isConditionOnNeedingInput(clause) || (conditional.test(clause) && !requiresOwner)) {
        condition = clause;
        continue;
      }
      const optionalInquiry =
        permissionToAsk.test(clause) ||
        (isConditionOnNeedingInput(condition) && askForInput.test(clause) && !approvalGate.test(clause));
      if (requiresOwner && !optionalInquiry && !/不[必用]|不需要|无需/.test(clause)) {
        decisions.push((condition ? condition + '，' + clause : clause).slice(0, 240));
      }
      condition = '';
    }
  }
  return [...new Set(decisions)];
}
const known =
  /\b(?:csv|tsv|json|yaml|yml|xml|html|md|markdown|txt|pdf|docx|xlsx|pptx|png|jpeg|jpg|webp|ipynb|css|jsx?|tsx?|py|java|cpp|hpp|rs|sql|tex|go|c|cc|h|Excel|Word|PowerPoint)\b|电子表格/gi;
const aliases: Record<string, string> = { excel: 'xlsx', word: 'docx', powerpoint: 'pptx', 电子表格: 'xlsx' };
const countPattern =
  /([0-9]+|[一二两三四五六七八九十]+)\s*(?:份|个|张|件)|\b(one|two|three|four|five|six|seven|eight|nine|ten|\d+)\b/i;
const numbers: Record<string, number> = {
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};
export function parseCount(text: string): number | undefined {
  if (/(?:\d+|[一二两三四五六七八九十]+)\s*(?:到|至|或|[-–~])\s*(?:\d+|[一二两三四五六七八九十]+)/.test(text)) return;
  const match = countPattern.exec(text);
  const word = (
    match?.[1] ??
    match?.[2] ??
    (/^[一二两三四五六七八九十]+$/.test(text.trim()) ? text.trim() : '')
  ).toLowerCase();
  const count = numbers[word] ?? (/^十[一二三四五六]$/.test(word) ? 10 + numbers[word[1]!]! : Number(word));
  return count >= 1 && count <= 16 ? count : undefined;
}
export function parseFormats(text: string) {
  return [...new Set([...text.matchAll(known)].map((m) => aliases[m[0].toLowerCase()] ?? m[0].toLowerCase()))];
}
function unknownFormat(text: string) {
  const named =
    /(?:格式(?:为|是)|可下载的|保存为)\s*([a-z][a-z0-9]{1,10})\b|\b([a-z][a-z0-9]{1,10})\s*(?:格式|附件|文件)/i.exec(
      text,
    );
  if (named && !parseFormats(named[1] ?? named[2]!).length) return true;
  return [...text.matchAll(/\b[A-Z]{2}[A-Z0-9]{0,8}\b|\.([a-z0-9]{1,10})\b/gi)].some(
    (m) =>
      (m[1] || m[0] === m[0].toUpperCase()) && !parseFormats(m[0]).length && !/^(?:A|B|OR|AND|ANY|TO)$/i.test(m[0]),
  );
}

export function inferRequirements(instruction: string): StoredRequirements {
  const artifacts: Requirements['artifacts'] = [];
  const unresolved: NonNullable<StoredRequirements['unresolved']> = [];
  const text = instruction.split('与本次交办有关的讨论（仅作背景资料）')[0]!;
  const decisions = inferOwnerDecisions(text);
  for (const raw of text.split(/[。；;！!\n，,]/u)) {
    const clause = raw.trim();
    const verb = verbs.exec(clause);
    if (!verb || textOnly.test(clause)) continue;
    const out = clause.slice(verb.index + verb[0].length);
    const before = clause.slice(0, verb.index);
    const target = /改为|改成|换成|换为/.test(verb[0]) ? out : verb[0] + out;
    const formatText = fileWord.test(target) && !inputVerb.test(before) ? before + ' ' + target : target;
    const formats = parseFormats(formatText);
    // A request to reformat existing prose as a table also has a valid inline representation.
    const table =
      /表(?:格|单)?(?:$|[\s、附件])|\bspreadsheet\b/i.test(target) &&
      (fileWord.test(target) ||
        /交|给我|导出|制作|生成|\b(?:deliver|export|create)\b/i.test(verb[0]) ||
        /[份张]/.test(target));
    const hasUnknown =
      unknownFormat(target) &&
      (fileWord.test(target) ||
        formats.length > 0 ||
        /交付|提交|生成|导出|输出|export|deliver|downloadable/i.test(verb[0]));
    if (!formats.length && !table && !fileWord.test(target) && !hasUnknown) continue;
    const names = [
      ...target.matchAll(
        /(?:^|[\s「“"'`《【、和与及]|命名为|文件名为|名为|叫作|叫做|保存为|输出为|交付|给我|导出|生成|附上)([\p{L}\p{N}_-][\p{L}\p{N}_.-]*\.[a-zA-Z0-9]{1,10})(?=$|[\s」”"'`》】、和与及])/gu,
      ),
    ]
      .map((m) => m[1]!)
      .filter(allowedMaterialName);
    const count = parseCount(target);
    const portions = target.split(/和|与|以及|及|、|\band\b/i);
    const countFor = (format: string) => {
      if (portions.length === 1 || /各.{0,3}[份个张件]|\beach\b/i.test(target)) return count;
      return parseCount(portions.find((part) => parseFormats(part).includes(format)) ?? '');
    };
    const ambiguousCount =
      !count &&
      (/几[份个张件]|多[份个张件]|若干|\b(?:multiple|several|some|files|attachments)\b/i.test(target) ||
        countPattern.test(target));
    const specs: Requirements['artifacts'] = names.map((name) => ({
      name,
      formats: [extname(name).slice(1).toLowerCase()],
    }));
    const unnamed = formats.filter((format) => !specs.some((spec) => spec.formats.includes(format)));
    if (unnamed.length) {
      if (/或|任选|\bor\b/i.test(target)) specs.push({ formats: unnamed });
      else specs.push(...unnamed.map((format) => ({ formats: [format] })));
    }
    if (!specs.length) specs.push({ formats: table ? ['csv', 'tsv', 'xlsx'] : [] });
    for (const file of specs) {
      const i = artifacts.length;
      const requested = file.formats.length === 1 ? countFor(file.formats[0]!) : count;
      if (!file.name && requested && requested > 1) file.count = requested;
      if (ambiguousCount || (file.name && count && count > specs.length))
        unresolved.push({ artifact: i, field: 'count' });
      if (hasUnknown || /格式(?:待定|未定|不清楚)|format (?:undecided|unknown)/i.test(target))
        unresolved.push({ artifact: i, field: 'formats' });
      artifacts.push(file);
    }
  }
  if (artifacts.reduce((s, f) => s + (f.count ?? 1), 0) > 16 || artifacts.length > 16 || decisions.length > 8)
    throw Errors.validation('一次委托最多可指定 16 个附件和 8 个待答决定，请拆分交付要求。');
  return { artifacts, decisions, ...(unresolved.length ? { unresolved } : {}) };
}

export function revisedRequirements(
  previous: StoredRequirements,
  instruction: string,
  explicit?: Requirements,
): StoredRequirements {
  if (explicit) return DeliveryRequirements.parse(explicit);
  const extra = inferRequirements(instruction);
  const replacement =
    /改交|换交|(?:附件|文件|格式|CSV|TSV|PDF|XLSX|DOCX).{0,20}(?:改成|改为|换成|换为)|改为只|instead|replace.+with/i.test(
      instruction,
    );
  const remove = textOnly.test(instruction);
  const files = replacement || remove ? [] : [...previous.artifacts];
  const open = replacement || remove ? [] : [...(previous.unresolved ?? [])];
  for (const [i, spec] of extra.artifacts.entries()) {
    let index = files.findIndex(
      (f) =>
        f.name === spec.name &&
        (f.count ?? 1) === (spec.count ?? 1) &&
        f.formats.length === spec.formats.length &&
        f.formats.every((format) => spec.formats.includes(format)),
    );
    if (index < 0 || /再加|另外|追加|再交|另附|additional/i.test(instruction)) {
      index = files.length;
      files.push(spec);
    }
    for (const issue of extra.unresolved ?? []) if (issue.artifact === i) open.push({ ...issue, artifact: index });
  }
  const waiveDecisions =
    /(?:不必|不用|无需|不需要)(?:再)?(?:等|问|向|由|让)?我.{0,8}(?:确认|选择|拍板|决定)|(?:全部|所有).{0,10}(?:由你|自行)(?:决定|选择)/.test(
      instruction,
    );
  const keep =
    waiveDecisions && (previous.decisions.length === 1 || /一律|所有|全部|后续/.test(instruction))
      ? []
      : previous.decisions;
  const decisions = [...new Set([...keep, ...extra.decisions])];
  const merged = { artifacts: files, decisions };
  if (!DeliveryRequirements.safeParse(merged).success)
    throw Errors.validation('请核对本版所需附件的数量、名称和格式。');
  return { ...merged, ...(open.length ? { unresolved: open } : {}) };
}
