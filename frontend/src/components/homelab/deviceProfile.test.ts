import { describe, expect, it } from 'vitest';
import { chipName, criticalDisk, isTrend, level, nodesByDevice, ordered, profileOf, shortCpu, shortGpu, summaryLine, type DeviceBase, type TailnetNode } from './deviceProfile';

const base: DeviceBase = {
  id: 'dev', name: '设备', kind: 'desktop', kindLabel: '台式机', status: 'online', statusLabel: '在线', presenceSource: 'agent',
  lastSeenAt: '2026-11-25T21:34:00+08:00', lastUpdatedLabel: '最近更新 21:34', cpuPercent: 41, cpuModel: null, gpuModel: null,
  memory: { usedGb: 15.1, totalGb: 31.2, label: '15.1 / 31.2 GB' }, disk: { usedGb: 274, totalGb: 283.1, label: '274 / 283.1 GB', freeLabel: '剩余 9.1 GB' },
  disks: [],
  pendingEvents: 0, sourceNote: '', demo: false, href: '/devices/dev',
};
const dev = (patch: Partial<DeviceBase>): DeviceBase => ({ ...base, ...patch });
const node = (patch: Partial<TailnetNode>): TailnetNode => ({
  key: 'n', name: 'n', device: { id: 'dev', name: '设备' }, connection: 'direct', connectionLabel: '直连', pathLabel: '直连点对点', lastHandshakeLabel: null, latencyLabel: '11 ms', ...patch,
});

describe('设备档案', () => {
  it('names Apple silicon as a chip and never shows a graphics card for an iPhone', () => {
    const iphone = dev({ kind: 'phone', kindLabel: '手机', cpuModel: '6 核 CPU', gpuModel: 'Apple A19 Pro GPU' });
    expect(chipName(iphone)).toBe('A19 Pro');
    const p = profileOf(iphone);
    expect(p.identity).toBe('手机 · A19 Pro 芯片');
    expect(p.specs.map(s => s.label)).toEqual(['芯片', '内存', '存储']);
    expect(p.specs.some(s => s.label === '图形')).toBe(false);

    const mac = dev({ kind: 'laptop', kindLabel: '笔记本', cpuModel: 'Apple M3', gpuModel: 'Apple M3' });
    expect(profileOf(mac).identity).toBe('笔记本 · M3 芯片');
    expect(profileOf(mac).specs[0]).toEqual({ label: '芯片', value: 'M3' });
  });

  it('shows a PC graphics model as a spec, and servers by their processor', () => {
    const win = profileOf(dev({ cpuModel: 'Intel(R) Core(TM) i7-13700 CPU @ 2.10GHz', gpuModel: 'NVIDIA GeForce RTX 4070' }));
    expect(win.identity).toBe('台式机 · NVIDIA GeForce RTX 4070');
    expect(win.specs.slice(0, 2)).toEqual([{ label: '处理器', value: 'Intel Core i7-13700' }, { label: '图形', value: 'NVIDIA GeForce RTX 4070' }]);
    const server = profileOf(dev({ kind: 'server', kindLabel: '服务器', cpuModel: 'AMD EPYC 7763 64-Core Processor' }));
    expect(server.identity).toBe('服务器 · AMD EPYC 7763');
    expect(server.tier).toBe('cloud');
    expect(shortCpu('Intel(R) Xeon(R) CPU E5-2680 v4 @ 2.40GHz')).toBe('Intel Xeon E5-2680 v4');
  });

  it('describes the network link from the private-network node, and never-connected devices as ghosts', () => {
    expect(profileOf(dev({}), node({})).linkLabel).toBe('直连 11 ms');
    expect(profileOf(dev({ presenceSource: 'network', statusLabel: '网络在线' }), node({ connection: 'relay', latencyLabel: '42 ms' }))).toMatchObject({ connection: 'relay', linkLabel: '中继 42 ms' });
    expect(profileOf(dev({}))).toMatchObject({ connection: 'report', linkLabel: '在线', latencyLabel: null });
    expect(profileOf(dev({ status: 'offline', statusLabel: '离线' }), node({}))).toMatchObject({ connection: 'offline', linkLabel: '离线' });
    const ghost = profileOf(dev({ kind: 'phone', kindLabel: '手机', status: 'unknown', statusLabel: '未接入', presenceSource: null, lastSeenAt: null }));
    expect(ghost).toMatchObject({ ghost: true, connection: 'none', linkLabel: '还没接入', rank: 2 });
  });

  it('puts devices with server alerts first and never-connected devices last, otherwise keeps server order', () => {
    const rows = ordered([
      dev({ id: 'a', name: 'A' }),
      dev({ id: 'ghost', name: 'G', presenceSource: null, status: 'unknown', statusLabel: '未接入' }),
      dev({ id: 'b', name: 'B', pendingEvents: 2 }),
      dev({ id: 'c', name: 'C' }),
    ], nodesByDevice([]));
    expect(rows.map(r => r.device.name)).toEqual(['B', 'A', 'C', 'G']);
    expect(summaryLine(rows)).toBe('3 台在线，1 台还没接入');
  });

  it('colours bars by usage band only', () => {
    expect([84.9, 85, 94.9, 95].map(level)).toEqual(['ok', 'warn', 'warn', 'danger']);
  });

  it('needs three samples before drawing a trend', () => {
    expect(isTrend([])).toBe(false);
    expect(isTrend([1, 2])).toBe(false);
    expect(isTrend([1, 2, 3])).toBe(true);
  });

  it('filters virtual display adapters and prefers discrete GPUs, and surfaces tightest critical disk', () => {
    expect(shortGpu('GameViewer Virtual Display Adapter / AMD Radeon(TM) Graphics / NVIDIA GeForce RTX 4060 Ti')).toBe('NVIDIA GeForce RTX 4060 Ti');
    const win = profileOf(dev({
      gpuModel: 'GameViewer Virtual Display Adapter / NVIDIA GeForce RTX 4060 Ti',
      disk: { usedGb: 942.3, totalGb: 2286, label: '942.3 GB / 2.2 TB', freeLabel: '总剩余 1.3 TB' },
      disks: [
        { id: 'c', name: 'C: 系统', usedGb: 230.3, totalGb: 238, freeGb: 7.7, usedPercent: 96.8, label: '230.3 / 238 GB', freeLabel: '剩余 7.7 GB' },
        { id: 'd', name: 'D: 数据', usedGb: 512, totalGb: 1024, freeGb: 512, usedPercent: 50, label: '512 GB / 1 TB', freeLabel: '剩余 512 GB' },
      ],
    }));
    expect(win.identity).toBe('台式机 · NVIDIA GeForce RTX 4060 Ti');
    expect(win.specs.find(s => s.label === '存储')).toEqual({ label: '存储', value: '2.2 TB（2 个卷）' });
    expect(criticalDisk([
      { id: 'c', name: 'C: 系统', usedGb: 230.3, totalGb: 238, freeGb: 7.7, usedPercent: 96.8, label: '230.3 / 238 GB', freeLabel: '剩余 7.7 GB' },
      { id: 'd', name: 'D: 数据', usedGb: 512, totalGb: 1024, freeGb: 512, usedPercent: 50, label: '512 GB / 1 TB', freeLabel: '剩余 512 GB' },
    ])?.id).toBe('c');
    expect(criticalDisk([
      { id: 'd', name: 'D: 数据', usedGb: 512, totalGb: 1024, freeGb: 512, usedPercent: 50, label: '512 GB / 1 TB', freeLabel: '剩余 512 GB' },
    ])).toBeNull();
  });
});
