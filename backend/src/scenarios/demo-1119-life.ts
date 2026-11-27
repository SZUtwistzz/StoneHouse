/**
 * Collections, portfolio, life, ledger and Homelab for the 2026-11-19 demo
 * (transcribed from frontend/src/data/seedData.ts; all data fictional).
 */
import type { AppContext } from '../context.js';
import { newId } from '../platform/ids.js';
import { ensureDefaultCategories } from '../modules/collections/service.js';
import type { ContentBlock } from '../modules/collections/extract.js';
import { insertFootprint, upsertHealthDay } from '../modules/life/routes.js';
import { insertTransaction } from '../modules/ledger/routes.js';
import { insertSubscription } from '../modules/ledger/subscriptions.js';
import { addSamples } from '../modules/homelab/service.js';
import { DEMO_IDS } from './ids.js';

const at = (iso: string) => Date.parse(iso);
const D = (hm: string) => at(`2026-11-19T${hm}:00+08:00`);

const BPE_BLOCKS: ContentBlock[] = [
  { type: 'heading', level: 2, text: '从字符开始' },
  { type: 'paragraph', text: 'BPE（Byte Pair Encoding）是一种简单而有效的子词分词算法，广泛用于现代大语言模型的词表构建。它从最小的单位——字符或字节开始，通过迭代地合并高频的相邻符号对，逐步得到一个更紧凑、覆盖更丰富的词表。' },
  { type: 'heading', level: 2, text: '第一步是统计相邻符号出现的次数。' },
  { type: 'paragraph', text: '我们先在语料中统计每个相邻字符对的频次，找出最常见的那一对。下面以一个最小的示例来说明流程：' },
  { type: 'code', lang: 'python', text: 'from collections import Counter\n\ndef pair_counts(tokens):\n    counts = Counter()\n    for i in range(len(tokens) - 1):\n        counts[(tokens[i], tokens[i + 1])] += 1\n    return counts' },
  { type: 'heading', level: 2, text: '合并最常见的符号对' },
  { type: 'paragraph', text: '选择频次最高的相邻符号对，将其合并成一个新的符号，并用该符号替换语料中所有出现的位置。然后重复「统计—合并」的过程，直到达到预设的词表大小。' },
  { type: 'paragraph', text: '推理阶段只需按训练时记录的合并顺序依次应用规则，即可将任意未见过的词稳定拆分为已知子词，兼顾词表大小与未登录词鲁棒性。' },
];

const FUND_BLOCKS: ContentBlock[] = [
  { type: 'heading', level: 2, text: '为什么先看费率与跟踪误差' },
  { type: 'paragraph', text: '长期来看，相同指数下的管理费与托管费差异会持续复利累积。阅读基金招募说明书时，应优先关注跟踪标的、费率结构与流动性指标。' },
];

export async function seedLife(ctx: AppContext, ownerId: string): Promise<void> {
  ctx.db.tx(() => {
    const now = Date.now();
    ensureDefaultCategories(ctx, ownerId);
    const cat = (name: string) => ctx.db.get<{ id: string }>('SELECT id FROM collection_categories WHERE owner_id = ? AND name = ?', [ownerId, name])!.id;

    // ---------------- 18–23 收藏 ----------------
    const items = [
      { id: 'col_bpe', url: 'https://example.org/bpe', title: '从零实现 BPE', source: '技术博客', platform: 'web', format: 'blog', status: 'ok', author: '张亦舟', saved: '2026-11-18T21:30:00+08:00',
        summary: '从原理出发，一步步实现字节对编码（BPE）算法，包含数据处理、词表构建、合并策略与编码解码，并配有关键步骤的代码示例。',
        note: '词表合并的复杂度分析写得很清晰，适合结合 NLP 课程复习。', desc: '', duration: null, minutes: 8, blocks: BPE_BLOCKS, cats: ['技术', 'AI'], reason: null, pos: { block: 2, progress: 0.34 } },
      { id: 'col_tokenizer_video', url: 'https://www.bilibili.com/video/BV1demo411Tk01', title: '分词器可视化讲解', source: '哔哩哔哩', platform: 'bilibili', format: 'video', status: 'not_applicable', author: null, saved: '2026-11-16T20:00:00+08:00',
        summary: '通过动画直观展示文本如何切分为 Token，以及 BPE 合并顺序对中文与代码长度的影响。', note: '', desc: '从 08:20 开始讲分词合并。', duration: 1117, minutes: null, blocks: null, cats: ['技术', 'AI'], reason: null, pos: null },
      { id: 'col_db_index', url: 'https://mp.weixin.qq.com/s/demo-db-index', title: '数据库索引笔记', source: '微信公众号', platform: 'wechat_mp', format: 'link', status: 'restricted', author: null, saved: '2026-11-19T10:24:00+08:00',
        summary: '围绕聚簇索引、覆盖索引与最左前缀原则整理的实战排查记录。', note: '做数据库实验三时重点对照回表成本与 EXPLAIN 执行计划。', desc: '', duration: null, minutes: null, blocks: null, cats: ['技术'],
        reason: '仅保存链接，文章内容受访问限制，无法在此查看正文。', pos: null },
      { id: 'col_index_fund', url: 'https://example.org/index-fund', title: '指数基金投资入门', source: '个人网站', platform: 'web', format: 'article', status: 'ok', author: '林澈', saved: '2026-11-07T22:00:00+08:00',
        summary: '用通俗语言介绍宽基指数、费率结构与定投纪律，不含具体投资建议。', note: '记录一下费率对比思路，方便以后查。', desc: '', duration: null, minutes: 6, blocks: FUND_BLOCKS, cats: ['理财'], reason: null, pos: { block: 0, progress: 0.12 } },
      { id: 'col_weekend_film', url: 'https://www.bilibili.com/video/BV1demo411Fm02', title: '周末电影混剪与影评', source: '哔哩哔哩', platform: 'bilibili', format: 'video', status: 'not_applicable', author: null, saved: '2026-11-03T21:00:00+08:00',
        summary: '几部经典科幻片的镜头语言拆解。', note: '周末放松看。', desc: '', duration: 735, minutes: null, blocks: null, cats: ['娱乐'], reason: null, pos: null },
    ] as const;
    for (const it of items) {
      ctx.db.run(
        `INSERT INTO collection_items (id, owner_id, url, canonical_url, title, title_from_owner, format_from_owner, source_name, platform, format, extraction_status, extraction_error,
           author, site_summary, personal_note, description, duration_sec, read_minutes, content, extracted_at, saved_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [it.id, ownerId, it.url, it.url, it.title, it.source, it.platform, it.format, it.status, it.reason, it.author, it.summary, it.note, it.desc, it.duration, it.minutes,
          it.blocks ? JSON.stringify(it.blocks) : null, at(it.saved), at(it.saved), now],
      );
      for (const c of it.cats) ctx.db.run('INSERT INTO collection_item_categories (item_id, category_id) VALUES (?, ?)', [it.id, cat(c)]);
      if (it.pos) {
        ctx.db.run('INSERT INTO reading_positions (item_id, owner_id, block_index, block_offset, progress, device_name, updated_at) VALUES (?, ?, ?, 0, ?, ?, ?)', [
          it.id, ownerId, it.pos.block, it.pos.progress, 'MacBook Air', at(it.saved) + 3_600_000,
        ]);
      }
      const text = (it.blocks ?? []).map((b) => ('text' in b ? b.text : '')).join(' ');
      ctx.search.upsert(ownerId, 'collection', it.id, it.title, `${it.summary} ${it.note} ${it.desc} ${text}`);
    }

    // ---------------- 24 作品集：初始为空；GitHub 未连接，但模拟账号已备好仓库 ----------------
    ctx.db.run('UPDATE connections SET config = ? WHERE id = ?', [
      JSON.stringify({
        profile: { login: 'demo-student', name: '演示同学', avatarUrl: null, bio: '深圳大学 · 计算机科学与技术', htmlUrl: 'https://github.com/demo-student' },
        repos: [
          { externalId: '1001', fullName: 'demo-student/biotac-tactile-classification', name: 'biotac-tactile-classification', description: 'BioTac 触觉信号的材质分类实验', htmlUrl: 'https://github.com/demo-student/biotac-tactile-classification', language: 'Python', stars: 12, pushedAt: at('2026-11-10T20:00:00+08:00'), isFork: false, archived: false },
          { externalId: '1002', fullName: 'demo-student/transformer-from-scratch', name: 'transformer-from-scratch', description: '从零实现 Transformer（课程大作业）', htmlUrl: 'https://github.com/demo-student/transformer-from-scratch', language: 'Python', stars: 31, pushedAt: at('2026-10-28T23:10:00+08:00'), isFork: false, archived: false },
          { externalId: '1003', fullName: 'demo-student/dotfiles', name: 'dotfiles', description: '个人开发环境配置', htmlUrl: 'https://github.com/demo-student/dotfiles', language: 'Shell', stars: 0, pushedAt: at('2026-09-01T10:00:00+08:00'), isFork: false, archived: false },
        ],
      }),
      DEMO_IDS.conn.github,
    ]);

    // ---------------- 26–29 生活 ----------------
    ctx.db.run(`INSERT INTO journal_entries (id, owner_id, entry_date, title, body, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [
      'jrn_1119', ownerId, '2026-11-19', '给实验留下一点记录',
      '下午把实验过程重新梳理了一遍。数据库实验三里 B+ 树索引在百万级数据下的查询提升很明显，记得晚上提交前再复查一次截图和 SQL 脚本。', 'draft', D('13:20'), D('13:35'),
    ]);
    ctx.db.run(`INSERT INTO journal_entries (id, owner_id, entry_date, title, body, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [
      'jrn_1118', ownerId, '2026-11-18', '海边散步', '傍晚去深圳湾公园吹了会儿风，把这一周零散的想法理清了不少，回来早早睡了一觉。', 'final',
      at('2026-11-18T21:40:00+08:00'), at('2026-11-18T22:10:00+08:00'),
    ]);
    for (const j of ['jrn_1119', 'jrn_1118']) {
      const row = ctx.db.get<{ title: string; body: string }>('SELECT title, body FROM journal_entries WHERE id = ?', [j])!;
      ctx.search.upsert(ownerId, 'journal', j, row.title, row.body);
    }
    insertFootprint(ctx, ownerId, { date: '2026-11-19', place: '深圳大学粤海校区', detail: '图书馆 · 致理楼 N203', source: 'manual' });
    insertFootprint(ctx, ownerId, { date: '2026-11-18', place: '深圳湾公园', detail: '日落海滨栈道散步', source: 'manual' });
    // Only days up to today can have data (Mon–Thu of week 12).
    for (const [day, steps, mins] of [['2026-11-16', 7120, 38], ['2026-11-17', 5480, 26], ['2026-11-18', 8350, 45], ['2026-11-19', 6240, 32]] as const) {
      upsertHealthDay(ctx, ownerId, day, 'manual', steps, mins);
    }

    // ---------------- 30–35 账本与订阅 ----------------
    const tx = [
      ['expense', 1800, '餐饮', '午餐', '2026-11-19T12:10', '校园卡', '南区食堂套餐'],
      ['expense', 400, '交通', '地铁', '2026-11-19T08:25', '交通卡', '深大站往返'],
      ['expense', 2800, '餐饮', '晚餐', '2026-11-18T19:12', '微信支付', '快餐与饮品'],
      ['expense', 2000, '交通', '通勤交通卡充值', '2026-11-16T08:30', '微信支付', '公交与地铁月内通勤'],
      ['expense', 5000, '餐饮', '食堂餐费', '2026-11-14T12:20', '校园卡', '本周校园餐饮汇总'],
      ['expense', 1200, '订阅', '云存储月费', '2026-11-05T09:00', '个人记录', '手工登记的月度订阅支出'],
      ['expense', 1000, '订阅', '音乐会员月费', '2026-11-05T09:05', '个人记录', '手工登记的月度订阅支出'],
      // Previous month — must not leak into November's ¥142.00.
      ['expense', 1000, '学习', '文具', '2026-10-30T16:00', '微信支付', '笔记本与笔'],
    ] as const;
    for (const [type, cents, category, title, time, account, note] of tx) {
      insertTransaction(ctx, ownerId, { type, amount_cents: cents, category, title, occurred_at: at(`${time}:00+08:00`), account, note, source: 'manual', external_ref: null });
    }
    insertSubscription(ctx, ownerId, { name: '云存储', amountCents: 1200, cycle: 'monthly', nextRenewalDate: '2026-11-25', category: '云存储', note: '', reminderDays: 3 });
    insertSubscription(ctx, ownerId, { name: '音乐会员', amountCents: 1000, cycle: 'monthly', nextRenewalDate: '2026-12-05', category: '影音会员', note: '', reminderDays: 3 });

    // ---------------- 36–43 Homelab（设计稿时间约为 14:30） ----------------
    const devices = [
      ['dev_win', 'demo-win', 'Windows 主机', 'desktop', 18, 8.2, 32, null, null, [14, 19, 22, 17, 25, 21, 18, 16, 18], '演示采集数据（真实节点需接入本机 Agent 后替换）'],
      ['dev_mac', 'demo-mac', 'MacBook Air', 'laptop', 12, 9.4, 16, null, null, [10, 12, 15, 11, 14, 13, 12, 11, 12], '演示采集数据（真实节点需接入本机 Agent 后替换）'],
      ['dev_iphone', 'demo-iphone', 'iPhone', 'phone', 7, 3.1, 8, null, null, [6, 8, 7, 9, 6, 7, 8, 7, 7], '演示采集数据（移动端仅展示上报摘要）'],
      ['dev_nas', 'demo-nas', '存储服务器', 'server', 24, 6.8, 16, 115.2, 120, [20, 22, 26, 28, 25, 24, 23, 25, 24], '演示采集数据（含磁盘容量监控示例）'],
    ] as const;
    for (const [id, key, name, kind, cpu, mem, memTotal, disk, diskTotal, cpuSeries, note] of devices) {
      const seen = id === 'dev_iphone' ? D('14:28') : D('14:30');
      ctx.db.run(
        `INSERT INTO hl_devices (id, owner_id, agent_key, name, kind, last_seen_at, cpu_percent, mem_used_gb, mem_total_gb, disk_used_gb, disk_total_gb, source_note, is_demo, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
        [id, ownerId, key, name, kind, seen, cpu, mem, memTotal, disk, diskTotal, note, now],
      );
      addSamples(ctx, ownerId, `device:${id}:cpu`, cpuSeries.map((v, i) => ({ at: seen - (cpuSeries.length - 1 - i) * 5 * 60_000, value: v })));
    }
    const apps = [
      ['app_notes', 'demo-notes', '笔记服务', 'dev_mac', 'up', '内网 HTTPS', '个人 Markdown 知识库与同步节点。', 14 * 24 + 6, 42],
      ['app_files', 'demo-files', '文件服务', 'dev_nas', 'degraded', '内网 SMB / WebDAV', '课程资料、实验备份与照片归档。', 32 * 24 + 2, 380],
      ['app_media', 'demo-media', '媒体库', 'dev_win', 'up', '内网流媒体', '本地视频与播客整理服务。', 9 * 24 + 11, 55],
      ['app_gateway', 'demo-gateway', 'api-gateway', 'dev_win', 'up', '反向代理入口', '聚合内网 API 入口与健康检查。', 21 * 24 + 4, 146],
    ] as const;
    for (const [id, key, name, host, status, port, desc, upHours, latency] of apps) {
      ctx.db.run(
        `INSERT INTO hl_apps (id, owner_id, agent_key, name, host_device_id, status, port_label, description, latency_ms, up_since, last_check_at, is_demo)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
        [id, ownerId, key, name, host, status, port, desc, latency, D('14:30') - upHours * 3_600_000, D('14:30')],
      );
      addSamples(
        ctx,
        ownerId,
        `app:${id}:latency_ms`,
        Array.from({ length: 12 }, (_, i) => ({
          at: D('14:30') - (11 - i) * 5 * 60_000,
          value: i === 11 ? latency : Math.max(8, Math.round(latency + (((i * 11) % 7) - 3) * (latency > 200 ? 18 : 4))),
        })),
      );
    }
    const events = [
      { id: 'evt_storage_low', title: '存储空间不足', service: 'storage', metric: '剩余容量', unit: '', series: null, device: 'dev_nas', app: 'app_files', status: 'firing', summary: '存储服务器剩余 4.8 GB（4%），低于阈值 10%',
        peak: '已用 96%', current: '剩余 4.8 GB / 120 GB', start: '10:03', end: null,
        tl: [['10:03', 'triggered', '剩余 8.9 GB（7%），接近阈值'], ['11:12', 'updated', '剩余 6.1 GB（5%）'], ['12:28', 'updated', '剩余 4.8 GB（4%），低于阈值 10%']] },
      { id: 'evt_sync_lag', title: '同步延迟', service: 'sync-worker', metric: '同步延迟', unit: '', series: null, device: 'dev_nas', app: null, status: 'firing', summary: '文件同步延迟超过 10 分钟',
        peak: '14 分钟', current: '11 分钟', start: '13:20', end: null,
        tl: [['13:20', 'triggered', '备份任务队列积压，同步延迟 8 分钟'], ['13:35', 'updated', '文件同步延迟超过 10 分钟（仍在处理中）']] },
      { id: 'evt_api_gateway', title: 'api-gateway 延迟', service: 'api-gateway', metric: 'p99 延迟', unit: 's', series: 'app:app_gateway:p99_s', device: 'dev_win', app: 'app_gateway', status: 'resolved',
        summary: '延迟由峰值 1.82 s 恢复至 146 ms，服务正常', peak: '1.82 s', current: '146 ms', start: '14:08', end: '14:20',
        tl: [['14:08', 'triggered', 'API 网关接口 p99 延迟升高，峰值 1.82 s'], ['14:16', 'updated', '上游连接池自动回收，延迟回落至 420 ms'], ['14:20', 'resolved', '延迟恢复至 146 ms，持续 12 分钟恢复正常']] },
      { id: 'evt_db_pool', title: '数据库主库连接已恢复', service: 'mysql', metric: '主库连接占用率', unit: '%', series: 'app:app_gateway:db_pool_pct', device: 'dev_win', app: null, status: 'resolved',
        summary: '连接数峰值回落至正常区间', peak: '94%', current: '32%', start: '13:40', end: '13:52',
        tl: [['13:40', 'triggered', '实验压测导致连接数逼近上限'], ['13:52', 'resolved', '连接数回落至 32%']] },
    ] as const;
    for (const e of events) {
      ctx.db.run(
        `INSERT INTO hl_events (id, owner_id, fingerprint, source, title, service, metric, unit, series, device_id, app_id, status, summary, peak_label, current_label, started_at, resolved_at, updated_at)
         VALUES (?, ?, ?, 'demo', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [e.id, ownerId, `demo:${e.id}`, e.title, e.service, e.metric, e.unit, e.series, e.device, e.app, e.status, e.summary, e.peak, e.current, D(e.start), e.end ? D(e.end) : null,
          D(e.tl.at(-1)![0])],
      );
      for (const [time, kind, detail] of e.tl) {
        ctx.db.run('INSERT INTO hl_event_transitions (id, event_id, at, kind, detail) VALUES (?, ?, ?, ?, ?)', [newId('evtt'), e.id, D(time), kind, detail]);
      }
    }
    addSamples(ctx, ownerId, 'app:app_gateway:p99_s', ([['13:55', 0.14], ['14:02', 0.16], ['14:08', 1.45], ['14:11', 1.82], ['14:16', 0.42], ['14:20', 0.15], ['14:30', 0.14]] as const).map(([t, v]) => ({ at: D(t), value: v })));
    addSamples(ctx, ownerId, 'app:app_gateway:db_pool_pct', ([['13:30', 28], ['13:40', 94], ['13:46', 66], ['13:52', 32]] as const).map(([t, v]) => ({ at: D(t), value: v })));

    for (const [key, name, role, exit, latency] of [['main', '主路由', '家庭出口网关', 0, 12], ['proxy', '代理服务', '分流策略通道（只读）', 1, 38], ['campus', '校园网回程', '学术资源通道', 0, 21]] as const) {
      ctx.db.run(`INSERT INTO hl_network_paths (owner_id, path_key, name, role, is_exit, status, latency_ms, updated_at, is_demo) VALUES (?, ?, ?, ?, ?, 'ok', ?, ?, 1)`, [
        ownerId, key, name, role, exit, latency, D('14:30'),
      ]);
      addSamples(ctx, ownerId, `path:${key}:latency_ms`, Array.from({ length: 12 }, (_, i) => ({ at: D('14:30') - (11 - i) * 5 * 60_000, value: latency + ((i * 7) % 5) - 2 })));
    }
    for (const [key, name, device, conn, region, path, ago, latency] of [
      ['ts-mac', 'MacBook Air', 'dev_mac', 'direct', null, '直连点对点', 18, 9],
      ['ts-win', 'Windows 主机', 'dev_win', 'direct', null, '直连点对点', 24, 11],
      ['ts-iphone', 'iPhone', 'dev_iphone', 'relay', '华南', 'DERP 华南节点', 60, 42],
      ['ts-nas', '存储服务器', 'dev_nas', 'direct', null, '局域网直连', 12, 4],
    ] as const) {
      ctx.db.run(
        `INSERT INTO hl_tailnet_nodes (owner_id, node_key, name, device_id, connection, relay_region, path_label, last_handshake_at, latency_ms, updated_at, is_demo) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
        [ownerId, key, name, device, conn, region, path, ctx.clock.now() - ago * 1000, latency, ctx.clock.now()],
      );
    }
    seedProxy(ctx, ownerId);
  });
}

/**
 * 路由与代理（39）demo: two airports, one LA VPS, two LA residential IPs and five chains,
 * covering normal, slow and down. Demo rows open no events, so 41 and the sidebar stay as designed.
 */
function seedProxy(ctx: AppContext, ownerId: string): void {
  const now = ctx.clock.now();
  const GB = 1024 ** 3;
  const services = [
    ['air-a', 'airport', '机场甲', '', 62 * GB, 200 * GB, '2026-12-01T00:00:00+08:00'],
    ['air-b', 'airport', '机场乙', '', 184 * GB, 200 * GB, '2026-12-08T00:00:00+08:00'],
    ['vps-lax', 'vps', 'VPS · 洛杉矶', '洛杉矶', null, null, null],
    ['res-1', 'residential', '住宅 IP-1', '洛杉矶', null, null, null],
    ['res-2', 'residential', '住宅 IP-2', '洛杉矶', null, null, null],
  ] as const;
  for (const [key, kind, name, region, used, total, resets] of services) {
    ctx.db.run(
      `INSERT INTO hl_proxy_services (owner_id, service_key, kind, name, region_label, traffic_used_bytes, traffic_total_bytes, traffic_resets_at, updated_at, is_demo) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      [ownerId, key, kind, name, region, used, total, resets ? at(resets) : null, now],
    );
  }
  type N = readonly [key: string, svc: string, name: string, region: string, pinned: 0 | 1, status: 'ok' | 'degraded' | 'down', ms: number | null, loss: number];
  const nodes: N[] = [
    ['a-hk1', 'air-a', '香港 01', 'HK', 1, 'ok', 46, 0], ['a-hk2', 'air-a', '香港 02', 'HK', 0, 'ok', 52, 0], ['a-hk3', 'air-a', '香港 03', 'HK', 0, 'degraded', 168, 4],
    ['a-jp1', 'air-a', '东京 01', 'JP-TYO', 1, 'ok', 64, 0], ['a-jp2', 'air-a', '东京 02', 'JP-TYO', 0, 'ok', 71, 0], ['a-jp3', 'air-a', '大阪 01', 'JP-OSA', 0, 'ok', 78, 0],
    ['a-sg1', 'air-a', '新加坡 01', 'SG', 0, 'ok', 88, 0], ['a-sg2', 'air-a', '新加坡 02', 'SG', 0, 'down', null, 100],
    ['a-tw1', 'air-a', '台湾 01', 'TW', 0, 'ok', 58, 0], ['a-tw2', 'air-a', '台湾 02', 'TW', 0, 'ok', 61, 0],
    ['a-us1', 'air-a', '洛杉矶 01', 'US-LAX', 0, 'ok', 172, 0], ['a-us2', 'air-a', '圣何塞 01', 'US-SJC', 0, 'degraded', 236, 3],
    ['b-hk1', 'air-b', '香港 01', 'HK', 0, 'ok', 49, 0], ['b-hk2', 'air-b', '香港 02', 'HK', 1, 'degraded', 141, 6], ['b-hk3', 'air-b', '香港 03', 'HK', 0, 'ok', 55, 0], ['b-hk4', 'air-b', '香港 04', 'HK', 0, 'ok', 57, 0],
    ['b-jp1', 'air-b', '日本 01', 'JP', 1, 'down', null, 100], ['b-jp2', 'air-b', '日本 02', 'JP', 0, 'ok', 74, 0], ['b-jp3', 'air-b', '日本 03', 'JP', 0, 'ok', 69, 0],
    ['b-sg1', 'air-b', '新加坡 01', 'SG', 0, 'ok', 92, 0], ['b-sg2', 'air-b', '新加坡 02', 'SG', 0, 'ok', 95, 0],
    ['b-us1', 'air-b', '美国 01', 'US', 0, 'ok', 181, 0], ['b-us2', 'air-b', '美国 02', 'US', 0, 'ok', 188, 0], ['b-kr1', 'air-b', '韩国 01', 'KR', 0, 'ok', 83, 0],
    ['vps-1', 'vps-lax', 'VPS · 洛杉矶', 'US-LAX', 1, 'ok', 165, 0],
    ['res-1-exit', 'res-1', '住宅 IP-1', 'US-LAX', 1, 'ok', null, 0],
    ['res-2-exit', 'res-2', '住宅 IP-2', 'US-LAX', 1, 'ok', null, 0],
  ];
  for (const [key, svc, name, region, pinned, status, ms, loss] of nodes) {
    ctx.db.run(
      `INSERT INTO hl_proxy_nodes (owner_id, node_key, service_key, name, region_code, pinned, status, latency_ms, loss_pct, jitter_ms, updated_at, is_demo) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      [ownerId, key, svc, name, region, pinned, status, ms, loss, ms == null ? null : Math.round(ms / 20), now],
    );
  }
  const egress = (city: string, org: string, asn: number, kind: string, riskScore: number) => JSON.stringify({ countryCode: 'US', city, org, asn, kind, riskScore });
  type R = readonly [key: string, name: string, hops: string[], target: string, status: 'ok' | 'degraded' | 'down', ms: number | null, hopMs: Array<number | null>, loss: number, jitter: number | null, egress: string | null, unlock: Record<string, string>];
  const routes: R[] = [
    ['a-jp-res1', '机场甲·东京 → 住宅 IP-1', ['a-jp1', 'res-1-exit'], 'claude', 'ok', 182, [64, 118], 0, 6, egress('洛杉矶', 'AT&T', 7018, 'residential', 41), { claude: 'ok', chatgpt: 'ok', gemini: 'ok', netflix: 'ok' }],
    ['vps-res2', 'VPS → 住宅 IP-2', ['vps-1', 'res-2-exit'], 'claude', 'ok', 168, [165, 3], 0, 3, egress('洛杉矶', 'Spectrum', 20001, 'residential', 8), { claude: 'ok', chatgpt: 'ok', gemini: 'ok', netflix: 'ok' }],
    ['vps-direct', 'VPS 直出', ['vps-1'], 'chatgpt', 'ok', 162, [162], 0, 4, egress('洛杉矶', 'DMIT', 906, 'datacenter', 58), { claude: 'blocked', chatgpt: 'ok', gemini: 'ok', netflix: 'blocked' }],
    ['b-hk-res1', '机场乙·香港 → 住宅 IP-1', ['b-hk2', 'res-1-exit'], 'claude', 'degraded', 312, [141, 171], 8, 41, egress('洛杉矶', 'AT&T', 7018, 'residential', 41), { claude: 'ok', chatgpt: 'ok' }],
    ['b-jp', '机场乙·日本', ['b-jp1'], 'chatgpt', 'down', null, [null], 100, null, null, {}],
  ];
  const LA_TZ = 'America/Los_Angeles';
  const checks: Record<string, object> = {
    'a-jp-res1': {
      ipapi: { hosting: false, proxy: false, mobile: false, timezone: LA_TZ }, netcoffee: { trustScore: 64, vpn: false, proxy: false, tor: false, abuser: false },
      abuseipdb: { confidence: 6, reports: 2 }, claude: { reachable: true, regionBlocked: false, countryCode: 'US', latencyMs: 238 },
      anthropicApi: { reachable: true, latencyMs: 251 }, chatgpt: { reachable: true, countryCode: 'US', latencyMs: 201 },
    },
    'vps-res2': {
      ipapi: { hosting: false, proxy: false, mobile: false, timezone: LA_TZ }, netcoffee: { trustScore: 93, vpn: false, proxy: false, tor: false, abuser: false },
      ipqs: { fraudScore: 12, vpn: false, proxy: false, tor: false, recentAbuse: false }, abuseipdb: { confidence: 0, reports: 0 },
      claude: { reachable: true, regionBlocked: false, countryCode: 'US', latencyMs: 213 }, anthropicApi: { reachable: true, latencyMs: 230 },
      chatgpt: { reachable: true, countryCode: 'US', latencyMs: 188 },
    },
    'vps-direct': {
      ipapi: { hosting: true, proxy: false, mobile: false, timezone: LA_TZ }, netcoffee: { trustScore: 71, vpn: false, proxy: false, tor: false, abuser: false, datacenter: true },
      claude: { reachable: true, regionBlocked: true, countryCode: 'US' }, chatgpt: { reachable: true, countryCode: 'US', latencyMs: 176 },
    },
    'b-hk-res1': {
      ipapi: { hosting: false, proxy: false, mobile: false, timezone: LA_TZ }, netcoffee: { trustScore: 64, vpn: false, proxy: false, tor: false, abuser: false },
      claude: { reachable: true, regionBlocked: false, countryCode: 'US', latencyMs: 341 }, chatgpt: { reachable: true, countryCode: 'US', latencyMs: 322 },
    },
  };
  for (const [key, name, hops, target, status, ms, hopMs, loss, jitter, eg, unlock] of routes) {
    ctx.db.run(
      `INSERT INTO hl_proxy_routes (owner_id, route_key, name, hops_json, target, status, latency_ms, hop_latency_json, loss_pct, jitter_ms, egress_json, unlock_json, checks_json, checked_at, updated_at, is_demo)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      [ownerId, key, name, JSON.stringify(hops), target, status, ms, JSON.stringify(hopMs), loss, jitter, eg, JSON.stringify(unlock), checks[key] ? JSON.stringify(checks[key]) : null, now - 2 * 60 * 60_000, now],
    );
    if (ms == null) continue;
    // 24 hours every 10 minutes, a gentle wave plus one bump in the evening.
    addSamples(ctx, ownerId, `route:${key}:latency_ms`, Array.from({ length: 144 }, (_, i) => ({
      at: now - (143 - i) * 10 * 60_000,
      value: Math.round(ms * (0.92 + 0.08 * Math.sin(i / 7)) + (i > 60 && i < 70 ? ms * 0.4 : 0) + ((i * 7) % 5)),
    })));
    addSamples(ctx, ownerId, `route:${key}:loss_pct`, Array.from({ length: 144 }, (_, i) => ({ at: now - (143 - i) * 10 * 60_000, value: i > 60 && i < 70 ? loss + 4 : loss })));
  }
  // The Mac is on VPS → 住宅 IP-2 right now.
  ctx.db.run(
    `INSERT INTO hl_proxy_current (owner_id, route_key, env_json, checked_at, updated_at, is_demo) VALUES (?, 'vps-res2', ?, ?, ?, 1)`,
    [ownerId, JSON.stringify({ timezone: 'Asia/Shanghai', locale: 'zh-CN' }), now - 2 * 60 * 60_000, now],
  );
}
