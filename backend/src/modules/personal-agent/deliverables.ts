import { z } from 'zod';
import { credentialUrl, redactValues } from '../ai/redact-secrets.js';

export const deliverableGuide =
  '简单短答或要求“简单交付一条结论”时只写 body，不传 blocks。多源对比用 table + callout；账本、订阅、健康或设备趋势用 metrics + chart；实验准备或改期应急用 diff + checklist。块内只用纯文本和结构化引用，禁止 HTML、SVG、脚本、Markdown 链接和未查证的链接。保持同一核对事项的 itemId，不填写勾选状态。';

// A block is a document data structure. Only the explicit citation fields can carry links.
const plain = (max: number) => z.string().trim().min(1).max(max)
  .regex(/^(?![\s\S]*(?:<\s*(?:[a-z/!?]|$)|&(?:lt|#0*60|#x0*3c);|(?:https?:\/\/|(?:javascript|data|vbscript|file):|\]\(|(?:^|\s)\/\/\S)))[\s\S]+$/i);
export const ChecklistItemId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/);
const title = plain(120).optional();
const citation = z.strictObject({
  label: plain(240),
  href: z.string().max(2048).regex(/^(?:\/(?!\/)|https:\/\/)[^\s<>\\\x00-\x1f\x7f]*$/i).refine(href => {
    try {
      const url = new URL(href, 'https://stonehousedesk.cn');
      if (credentialUrl(url)) return false;
      if (!href.startsWith('/')) return url.protocol === 'https:';
      const path = decodeURIComponent(url.pathname);
      return !/^\/(?:\/|v1(?:\/|$))/i.test(path) && !path.includes('\\');
    } catch {
      return false;
    }
  }).describe('逐字使用实际读取的站内或公开 HTTPS 来源链接。'),
}).optional();

const Metrics = z.strictObject({
  type: z.literal('metrics'),
  title,
  items: z.array(z.strictObject({
    label: plain(120),
    value: plain(120).describe('已核实的格式化数值，包含适用的单位。'),
    delta: plain(120).optional(),
    note: plain(400).optional(),
    citation,
  })).min(1).max(6),
});

const Table = z.strictObject({
  type: z.literal('table'),
  title,
  columns: z.array(z.strictObject({
    label: plain(120),
    align: z.enum(['left', 'center', 'right']).optional(),
  })).min(1).max(8),
  rows: z.array(z.array(z.union([plain(280), z.literal('')])).min(1).max(8)).min(1).max(24),
  highlightRows: z.array(z.int().min(0).max(23)).max(24).optional().describe('从 0 开始的行索引。'),
  citation,
}).refine(table => table.rows.every(row => row.length === table.columns.length) &&
  table.highlightRows?.some(i => i >= table.rows.length) !== true, '数据行与列头必须对应，高亮行须存在。');

const Checklist = z.strictObject({
  type: z.literal('checklist'),
  title,
  items: z.array(z.strictObject({
    itemId: ChecklistItemId.describe('在同一条委托内唯一。同一事项沿用旧版标识，新事项使用新标识。'),
    text: plain(400),
    dueAt: z.int().min(0).max(8_640_000_000_000_000).optional().describe('截止时刻的 Unix 毫秒。'),
    citation,
  })).min(1).max(24),
});

const Chart = z.strictObject({
  type: z.literal('chart'),
  title,
  chartType: z.enum(['bar', 'line']),
  unit: plain(32).optional(),
  points: z.array(z.strictObject({
    label: plain(120),
    value: z.number().min(-1e15).max(1e15),
  })).min(1).max(24),
  citation,
});

const Diff = z.strictObject({
  type: z.literal('diff'),
  title,
  before: plain(1000),
  after: plain(1000),
  citation,
});

const Callout = z.strictObject({
  type: z.literal('callout'),
  title,
  tone: z.enum(['info', 'warning', 'assumption']),
  text: plain(1000),
  citation,
});

export const DeliverableBlock = z.discriminatedUnion('type', [Metrics, Table, Checklist, Chart, Diff, Callout])
  .meta({ id: 'DeliverableBlock' });
export type DeliverableBlock = z.infer<typeof DeliverableBlock>;
export function deliverableSizeIsValid(blocks: unknown) {
  return Buffer.byteLength(JSON.stringify(blocks)) <= 32_000;
}

export const DeliverableBlocks = z.array(DeliverableBlock).min(1).max(12)
  .refine(blocks => {
    const ids = checklistItemIds(blocks);
    return new Set(ids).size === ids.length && deliverableSizeIsValid(blocks);
  }, '交付块过大或核对事项标识重复。')
  .describe(deliverableGuide);

/** Review rules shared by the writer, the independent critic and the repair pass. */
export const REVIEW_STANDARD =
  '只核对主人明确要求的交付，以及草稿实际作出的主张、数字、引用和附件。任务没有要求的背景、格式和措辞不算问题。主人在任务里口述的内容以任务原文为准，不需要另附来源。入口或列表链接可作导航，有直接证据的结论以该证据为准。列表只列部分记录时以回执里的总数字段为准。正文与块里的每个数值、时刻和推算都要能由所附来源直接得到，推算写明起止点，得不到就不写。';

// A revision can keep a stored block by position instead of rewriting it.
const KeepBlock = z.strictObject({
  type: z.literal('keep'),
  block: z.int().min(0).max(11).describe('lastBlocks 中从 0 开始的序号，原样沿用这个块。'),
  columns: z.array(z.int().min(0).max(7)).min(1).max(8).optional().describe('表格只保留这些从 0 开始的列，其余列删除。'),
});
export const RevisionBlocks = z.array(z.union([DeliverableBlock, KeepBlock])).min(1).max(12)
  .describe('没有改动的块逐个写成 {"type":"keep","block":序号}，删列写出保留的 columns。只重写真正改动的块。' + deliverableGuide);

/** Expand kept blocks from the stored revision. Throws when a reference does not exist. */
export function expandKeptBlocks(blocks: z.infer<typeof RevisionBlocks>, previous: readonly DeliverableBlock[]): DeliverableBlock[] {
  return blocks.map(block => {
    if (block.type !== 'keep') return block;
    const kept = previous[block.block];
    if (!kept) throw new Error('keep.block');
    if (!block.columns) return kept;
    const { columns } = block;
    if (kept.type !== 'table' || columns.some(i => i >= kept.columns.length)) throw new Error('keep.columns');
    return { ...kept, columns: columns.map(i => kept.columns[i]!), rows: kept.rows.map(row => columns.map(i => row[i]!)) };
  });
}

export function checklistItemIds(blocks?: DeliverableBlock[]) {
  return blocks?.flatMap(block => block.type === 'checklist' ? block.items.map(item => item.itemId) : []) ?? [];
}

export function hasDataBlocks(blocks?: DeliverableBlock[]) {
  return blocks?.some(block => block.type === 'metrics' || block.type === 'table' || block.type === 'chart') ?? false;
}

export function blockCitations(blocks?: DeliverableBlock[]) {
  return blocks?.flatMap(block => {
    if (block.type === 'metrics' || block.type === 'checklist')
      return block.items.flatMap(item => item.citation ? [item.citation] : []);
    return block.citation ? [block.citation] : [];
  }) ?? [];
}

// Trust only links attested by the current Pi run or retained with this exact source version.
export function verifyBlockSources(blocks: DeliverableBlock[], sources: ReadonlyMap<string, string>) {
  const normalize = (value: NonNullable<z.infer<typeof citation>>) => {
    const label = sources.get(value.href);
    if (!label) throw new Error('块内引用须来自已核实的原件。');
    const safeLabel = plain(240).safeParse(redactValues(label));
    return { label: safeLabel.success ? safeLabel.data : '查看原件', href: value.href };
  };
  return DeliverableBlocks.parse(redactValues(blocks.map(block => {
    if (block.type === 'metrics')
      return { ...block, items: block.items.map(item => item.citation ? { ...item, citation: normalize(item.citation) } : item) };
    if (block.type === 'checklist')
      return { ...block, items: block.items.map(item => item.citation ? { ...item, citation: normalize(item.citation) } : item) };
    return block.citation ? { ...block, citation: normalize(block.citation) } : block;
  })));
}

export function readBlocks(stored: string | null | undefined) {
  if (!stored) return undefined;
  const result = DeliverableBlocks.safeParse(JSON.parse(stored));
  return result.success ? result.data : undefined;
}

export function deliveryBodyIsSafe(body: string, observed: ReadonlyMap<string, string>) {
  if (/<(?:!|\/?[a-z][\w:-]*(?=[\s/>]))[^>]*>/i.test(body)) return false;
  const links = body.matchAll(/\]\(([^)]+)\)|https?:\/\/[^\s<>"）。，)\]]+/gi);
  return [...links].every(match => observed.has(match[1] || match[0]));
}
