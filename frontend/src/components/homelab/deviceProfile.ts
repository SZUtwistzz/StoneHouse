import type { Get } from '../../live/api';

/** A device row from the overview list (includes the one-hour cpu sparkline). */
export type DeviceItem = Get<'/v1/homelab/devices'>['items'][number];
export type DeviceDetail = Get<'/v1/homelab/devices/{id}'>;
export type TailnetNode = Get<'/v1/homelab/tailnet'>['nodes'][number];
export type DeviceBase = Omit<DeviceItem, 'cpuSpark'>;
export type DiskItem = DeviceItem['disks'][number];
export type SeriesPoint = DeviceItem['cpuSpark'][number];

export type Level = 'ok' | 'warn' | 'danger';
export type Tier = 'cloud' | 'carry';
/**
 * How a device reaches the private network, as drawn on the schematic.
 * `report` = it reports in but no network path is observed; `none` = never connected.
 */
export type Connection = 'direct' | 'relay' | 'offline' | 'report' | 'none';

export interface Profile {
  /** Second line under the name, e.g. 「台式机 · RTX 4070」「手机 · A19 Pro 芯片」. */
  identity: string;
  /** Spec rows for the detail page. Model names only — never usage. */
  specs: Array<{ label: string; value: string }>;
  tier: Tier;
  ghost: boolean;
  connection: Connection;
  /** 「直连 11 ms」「中继 42 ms」「在线」… */
  linkLabel: string;
  latencyLabel: string | null;
  /** Sort key: devices with pending alerts first, then the rest in server order, never-connected last. */
  rank: number;
}

/** Usage thresholds for bars. Visual only: alerts and ordering always come from the server. */
export const WARN_AT = 85;
export const DANGER_AT = 95;
export function level(percent: number): Level {
  return percent >= DANGER_AT ? 'danger' : percent >= WARN_AT ? 'warn' : 'ok';
}
export function percentOf(used: number, total: number): number {
  return total > 0 ? Math.min(100, Math.max(0, (used / total) * 100)) : 0;
}

/** A series only reads as a trend with at least three samples; fewer is shown as a single reading. */
export const MIN_TREND_POINTS = 3;
export const isTrend = (points: readonly unknown[] | undefined) => (points?.length ?? 0) >= MIN_TREND_POINTS;

/** 「Intel(R) Core(TM) i7-13700 CPU @ 2.10GHz」→「Intel Core i7-13700」. */
export function shortCpu(model: string): string {
  return model
    .replace(/\((R|TM|C)\)/gi, '')
    .replace(/@.*$/, '')
    .replace(/\b(CPU|Processor)\b/gi, '')
    .replace(/\d+-Core/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const isCoreCount = (model: string) => /^\d+\s*核/.test(model);

const VIRTUAL_GPU_RE = /\b(Virtual|GameViewer|Parsec|Sunlogin|Oray|ToDesk|AnyDesk|TeamViewer|RustDesk|Spacedesk|IddSample|Indirect Display|Remote Display|Basic Display|Basic Render|Mirage|Citrix|VMware|VirtualBox|Hyper-V|QXL|VirtIO|Bochs|LuminonCore|Meta Virtual|Oculus Virtual)\b/i;
const DISCRETE_GPU_RE = /\b(NVIDIA|GeForce|RTX|GTX|Quadro|Tesla|Radeon\s+(?:RX|Pro|VII|R[579])|Intel.*\bArc\b)\b/i;

/** Prefer real discrete GPUs and hide remote/virtual display adapters such as GameViewer. */
export function shortGpu(model: string): string | null {
  const parts = [...new Set(model.split(/\s*\/\s*/).map(s => s.trim()).filter(Boolean))];
  if (!parts.length) return null;
  const real = parts.filter(p => !VIRTUAL_GPU_RE.test(p));
  const discrete = real.filter(p => DISCRETE_GPU_RE.test(p));
  const picked = discrete.length ? discrete : real.length ? real : parts;
  return picked.join(' / ');
}

export function formatStorageGb(gb: number): string {
  const safe = Math.max(0, gb);
  return safe >= 1024 ? `${Math.round((safe / 1024) * 10) / 10} TB` : `${Math.round(safe * 10) / 10} GB`;
}

/** Returns the single tightest disk when at least one volume reaches the warning threshold. */
export function criticalDisk(disks: readonly DiskItem[] | undefined): DiskItem | null {
  if (!disks?.length) return null;
  let worst: DiskItem | null = null;
  for (const d of disks) {
    if (d.usedPercent >= WARN_AT && (!worst || d.usedPercent > worst.usedPercent)) worst = d;
  }
  return worst;
}

/**
 * Apple silicon (every iPhone, Apple-chip Macs) is one system-on-chip: show it as 「芯片」 and never as a separate graphics card.
 * On an iPhone the CPU brand string is empty, so the chip name comes from the Metal device name (「Apple A19 Pro GPU」).
 */
export function chipName(d: Pick<DeviceBase, 'kind' | 'cpuModel' | 'gpuModel'>): string | null {
  const cpu = d.cpuModel?.trim() ?? '';
  if (/^apple\b/i.test(cpu)) return cpu.replace(/^apple\s+/i, '');
  if (d.kind !== 'phone') return null;
  const gpu = d.gpuModel?.trim() ?? '';
  if (gpu) return gpu.replace(/\s*GPU$/i, '').replace(/^apple\s+/i, '');
  return cpu && !isCoreCount(cpu) ? cpu : null;
}

const CONNECTION_LABEL = { direct: '直连', relay: '中继', offline: '离线' } as const;

export function profileOf(d: DeviceBase, node?: TailnetNode | null): Profile {
  const chip = chipName(d);
  const cpu = d.cpuModel && !isCoreCount(d.cpuModel) ? shortCpu(d.cpuModel) : null;
  const gpu = chip ? null : (d.gpuModel ? shortGpu(d.gpuModel) : null);
  const ghost = d.presenceSource == null && !node;

  const identityTail = chip ? `${chip} 芯片` : d.kind === 'server' ? cpu : gpu ?? cpu;
  const identity = [d.kindLabel, identityTail].filter(Boolean).join(' · ');

  const specs: Profile['specs'] = [];
  if (chip) specs.push({ label: '芯片', value: chip });
  else {
    if (cpu) specs.push({ label: '处理器', value: cpu });
    if (gpu) specs.push({ label: '图形', value: gpu });
  }
  if (d.memory) specs.push({ label: '内存', value: `${d.memory.totalGb} GB` });
  if (d.disk) {
    const cap = formatStorageGb(d.disk.totalGb);
    specs.push({ label: '存储', value: d.disks.length > 1 ? `${cap}（${d.disks.length} 个卷）` : cap });
  }

  let connection: Connection;
  let linkLabel: string;
  if (ghost) {
    connection = 'none';
    linkLabel = '还没接入';
  } else if (node && d.status !== 'offline') {
    connection = node.connection;
    linkLabel = CONNECTION_LABEL[node.connection];
  } else if (d.status === 'offline') {
    connection = 'offline';
    linkLabel = d.statusLabel;
  } else {
    connection = d.status === 'online' ? 'report' : 'offline';
    linkLabel = d.statusLabel;
  }
  const latencyLabel = connection === 'direct' || connection === 'relay' ? node?.latencyLabel ?? null : null;

  return {
    identity,
    specs,
    tier: d.kind === 'server' ? 'cloud' : 'carry',
    ghost,
    connection,
    linkLabel: latencyLabel ? `${linkLabel} ${latencyLabel}` : linkLabel,
    latencyLabel,
    rank: ghost ? 2 : d.pendingEvents > 0 ? 0 : 1,
  };
}

/** Index private-network nodes by the device they belong to. */
export function nodesByDevice(nodes: readonly TailnetNode[] | undefined): Map<string, TailnetNode> {
  const map = new Map<string, TailnetNode>();
  for (const n of nodes ?? []) if (n.device && !map.has(n.device.id)) map.set(n.device.id, n);
  return map;
}

/** Stable sort: alerts first, then server order, never-connected last. */
export function ordered<T extends DeviceBase>(items: readonly T[], nodes: Map<string, TailnetNode>): Array<{ device: T; profile: Profile }> {
  return items
    .map((device, i) => ({ device, profile: profileOf(device, nodes.get(device.id)), i }))
    .sort((a, b) => a.profile.rank - b.profile.rank || a.i - b.i)
    .map(({ device, profile }) => ({ device, profile }));
}

/** One factual sentence under the title: 「5 台在线，1 台还没接入」. */
export function summaryLine(rows: ReadonlyArray<{ device: DeviceBase; profile: Profile }>): string {
  const online = rows.filter(r => r.device.status === 'online').length;
  const ghosts = rows.filter(r => r.profile.ghost).length;
  const offline = rows.filter(r => !r.profile.ghost && r.device.status !== 'online').length;
  const parts = [`${online} 台在线`];
  if (offline) parts.push(`${offline} 台离线或待更新`);
  if (ghosts) parts.push(`${ghosts} 台还没接入`);
  return parts.join('，');
}

/** Spoken name for a schematic node or row. */
export function spokenLabel(d: DeviceBase, p: Profile): string {
  const parts = [d.name, p.ghost ? '还没接入' : d.statusLabel];
  if (!p.ghost && p.connection !== 'report' && p.connection !== 'offline') parts.push(p.linkLabel);
  if (d.pendingEvents > 0) parts.push(`${d.pendingEvents} 条待处理告警`);
  return parts.join('，');
}
