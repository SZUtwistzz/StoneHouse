/**
 * Opt-in visual acceptance data for the collection overview (local simulation only).
 * Never part of seedDemo1119. Run with `npm --prefix backend run seed:collection-showcase`. Fictional and deterministic.
 */
import type { AppContext } from '../context.js';
import { newId } from '../platform/ids.js';
import { ensureDefaultCategories } from '../modules/collections/service.js';

export const COLLECTION_SHOWCASE_NOTE = '本机视觉验收数据';
const NEW_TOPICS = ['设计', '数据库', '健康', '产品'];

type Plat = 'web' | 'wechat_mp' | 'bilibili' | 'zhihu' | 'youtube' | 'x';
const SOURCE: Record<Plat, string> = { web: '个人博客', wechat_mp: '微信公众号', bilibili: '哔哩哔哩', zhihu: '知乎', youtube: 'YouTube', x: 'X' };
const HOST: Record<Plat, string> = {
  web: 'https://blog.example.org/', wechat_mp: 'https://mp.weixin.qq.com/s/showcase-', bilibili: 'https://www.bilibili.com/video/BV1showcase',
  zhihu: 'https://zhuanlan.zhihu.com/p/9000', youtube: 'https://www.youtube.com/watch?v=showcase', x: 'https://x.com/demo/status/1900',
};

/** [title, topics, platform] — bridges (two topics) are what make the star map interesting. */
const ITEMS: Array<[string, string[], Plat]> = [
  ['Transformer 注意力机制图解', ['AI', '技术'], 'bilibili'], ['从零训练一个小语言模型', ['AI', '技术'], 'youtube'], ['RAG 检索增强实践笔记', ['AI', '数据库'], 'web'],
  ['向量数据库选型对比', ['数据库', 'AI'], 'zhihu'], ['提示词工程的十个误区', ['AI'], 'wechat_mp'], ['扩散模型是怎么画画的', ['AI', '设计'], 'bilibili'],
  ['大模型评测方法综述', ['AI'], 'web'], ['Agent 工作流设计模式', ['AI', '产品'], 'x'], ['用 LoRA 微调中文模型', ['AI', '技术'], 'web'],
  ['MySQL 索引下推详解', ['数据库', '技术'], 'web'], ['B+ 树为什么适合磁盘', ['数据库'], 'zhihu'], ['事务隔离级别一张图', ['数据库'], 'wechat_mp'],
  ['PostgreSQL 执行计划怎么读', ['数据库', '技术'], 'youtube'], ['Redis 持久化的取舍', ['数据库'], 'web'], ['分库分表实战复盘', ['数据库', '产品'], 'wechat_mp'],
  ['TypeScript 类型体操入门', ['技术'], 'web'], ['React 19 新特性速览', ['技术'], 'bilibili'], ['Rust 所有权十分钟讲清', ['技术'], 'youtube'],
  ['Linux 性能排查清单', ['技术'], 'web'], ['计算机网络 TCP 拥塞控制', ['技术'], 'bilibili'], ['Git 分支策略怎么选', ['技术', '产品'], 'zhihu'],
  ['写给工程师的排版基础', ['设计', '技术'], 'web'], ['配色系统从零搭建', ['设计'], 'bilibili'], ['界面动效的节奏感', ['设计'], 'youtube'],
  ['中文字体与阅读体验', ['设计'], 'wechat_mp'], ['数据可视化的十条原则', ['设计', '数据库'], 'web'], ['Figma 自动布局技巧', ['设计'], 'bilibili'],
  ['好产品的第一屏', ['产品', '设计'], 'x'], ['用户访谈怎么问', ['产品'], 'zhihu'], ['需求文档模板', ['产品'], 'wechat_mp'],
  ['学生党的第一份记账表', ['理财'], 'zhihu'], ['指数基金定投的误区', ['理财'], 'wechat_mp'], ['信用卡免息期怎么用', ['理财'], 'web'],
  ['复利曲线可视化', ['理财', '设计'], 'bilibili'], ['理财 App 产品拆解', ['理财', '产品'], 'web'], ['保险基础知识', ['理财', '健康'], 'zhihu'],
  ['久坐族的拉伸指南', ['健康'], 'bilibili'], ['睡眠周期与午睡', ['健康'], 'youtube'], ['跑步入门十二周计划', ['健康'], 'web'],
  ['考试周怎么吃', ['健康'], 'wechat_mp'], ['护眼：屏幕使用的 20-20-20', ['健康', '技术'], 'zhihu'],
  ['周末电影推荐：科幻篇', ['娱乐'], 'bilibili'], ['独立游戏的叙事', ['娱乐', '设计'], 'youtube'], ['城市漫步路线', ['娱乐', '健康'], 'x'],
  ['播客推荐清单', ['娱乐'], 'web'], ['动画电影分镜赏析', ['娱乐', '设计'], 'bilibili'], ['桌游入门', ['娱乐'], 'zhihu'],
  ['毕业设计选题思路', [], 'web'], ['实习面试复盘', [], 'wechat_mp'], ['奖学金申请材料', [], 'zhihu'],
  ['开源项目怎么参与', ['技术', '产品'], 'x'], ['数据库课程期末复习', ['数据库'], 'bilibili'], ['机器学习课程笔记', ['AI'], 'web'],
  ['设计评审怎么开', ['设计', '产品'], 'web'], ['AI 生成图像的版权', ['AI', '产品'], 'zhihu'], ['GPU 显存是怎么被吃掉的', ['AI', '技术'], 'youtube'],
  ['日常饮水与专注力', ['健康'], 'web'], ['旅行预算表', ['理财', '娱乐'], 'web'], ['音乐理论入门', ['娱乐'], 'youtube'],
];

function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}

export function seedCollectionShowcase(ctx: AppContext, ownerId: string): { added: boolean; items: number } {
  if (ctx.db.get('SELECT 1 FROM collection_items WHERE owner_id = ? AND personal_note = ?', [ownerId, COLLECTION_SHOWCASE_NOTE])) return { added: false, items: 0 };
  ensureDefaultCategories(ctx, ownerId);
  const now = ctx.clock.now();
  const rand = rng(1119);
  ctx.db.tx(() => {
    NEW_TOPICS.forEach((name, i) => ctx.db.run(
      'INSERT INTO collection_categories (id, owner_id, name, sort_order, is_system) VALUES (?, ?, ?, ?, 0) ON CONFLICT(owner_id, name) DO NOTHING',
      [newId('cat'), ownerId, name, 50 + i],
    ));
    const catId = (name: string) => ctx.db.get<{ id: string }>('SELECT id FROM collection_categories WHERE owner_id = ? AND name = ?', [ownerId, name])?.id;
    const uncategorized = ctx.db.get<{ id: string }>('SELECT id FROM collection_categories WHERE owner_id = ? AND is_system = 1', [ownerId])!.id;
    ITEMS.forEach(([title, topics, platform], i) => {
      const id = newId('col');
      const url = `${HOST[platform]}${1000 + i}`;
      const video = platform === 'bilibili' || platform === 'youtube';
      const linkOnly = platform === 'wechat_mp' && rand() < 0.6;
      const format = video ? 'video' : platform === 'x' || linkOnly ? 'link' : platform === 'web' && rand() < 0.4 ? 'blog' : 'article';
      const extraction = video ? 'not_applicable' : format === 'link' ? 'restricted' : 'ok';
      // Busier around exam weeks (June, December) and the semester start (September).
      const daysAgo = Math.floor(Math.pow(rand(), 1.6) * 350) + (i % 7 === 0 ? 2 : 0);
      const savedAt = now - daysAgo * 86_400_000 - Math.floor(rand() * 10) * 3_600_000;
      const minutes = video ? null : 4 + Math.floor(rand() * 18);
      const duration = video ? 300 + Math.floor(rand() * 2400) : null;
      ctx.db.run(
        `INSERT INTO collection_items (id, owner_id, url, canonical_url, title, title_from_owner, format_from_owner, source_name, platform, format, extraction_status, extraction_error,
           author, site_summary, personal_note, description, duration_sec, read_minutes, content, extracted_at, saved_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, 1, ?, ?, ?, ?, ?, NULL, ?, ?, '', ?, ?, NULL, ?, ?, ?)`,
        [id, ownerId, url, url, title, SOURCE[platform], platform, format, extraction, extraction === 'restricted' ? '仅保存链接，正文受访问限制。' : null,
          `${title}：一份用于本机视觉验收的虚构摘要。`, COLLECTION_SHOWCASE_NOTE, duration, minutes, extraction === 'ok' ? savedAt : null, savedAt, now],
      );
      const ids = topics.map(catId).filter((x): x is string => !!x);
      for (const c of ids.length ? ids : [uncategorized]) ctx.db.run('INSERT INTO collection_item_categories (item_id, category_id) VALUES (?, ?)', [id, c]);
      ctx.search.upsert(ownerId, 'collection', id, title, topics.join(' '));
      if (extraction !== 'restricted') {
        const roll = rand();
        const progress = roll < 0.4 ? null : roll < 0.62 ? 0.1 + rand() * 0.8 : 1;
        if (progress !== null) {
          ctx.db.run('INSERT INTO reading_positions (item_id, owner_id, block_index, block_offset, progress, device_name, updated_at) VALUES (?, ?, 0, 0, ?, ?, ?)', [
            id, ownerId, Math.round(progress * 100) / 100, rand() < 0.5 ? 'MacBook Air' : 'iPhone', Math.min(now, savedAt + Math.floor(rand() * 20) * 86_400_000),
          ]);
        }
      }
    });
  });
  return { added: true, items: ITEMS.length };
}
