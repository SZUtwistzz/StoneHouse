import { z } from 'zod';
import { credentialUrl, redactValues } from '../ai/redact-secrets.js';

export const deliverableGuide =
  '简单短答只写 body。多源对比用 table + callout；账本、订阅、健康或设备趋势用 metrics + chart；实验准备或改期应急用 diff + checklist。块内只用纯文本和结构化引用，禁止 HTML、SVG、脚本、Markdown 链接和未查证的链接。保持同一核对事项的 itemId，不填写勾选状态。';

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
