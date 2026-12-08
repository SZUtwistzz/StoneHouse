export type ShowcaseCategory = 'course' | 'research' | 'personal' | 'other';

export interface ShowcaseProject {
  /** 唯一标识，同时对应 frontend/public/projects/<slug>/ 目录名 */
  slug: string;
  /** 作品标题 */
  title: string;
  /** 副标题或课程/项目来源说明 */
  subtitle?: string;
  /** 一句话核心成果说明 */
  summary: string;
  /** 作品分类（用于公开页筛选） */
  category: ShowcaseCategory;
  /** 完成时间，格式如 '2026-11' */
  date: string;
  /** 技术关键词标签 */
  tags: string[];
  /** 展示页入口地址：站内静态页使用 '/projects/<slug>/'，也可指向外部 URL */
  href: string;
  /** 封面图地址（建议 16:10，如 '/projects/<slug>/cover.jpg'） */
  cover?: string;
  /** 可选：源码仓库地址 */
  repoUrl?: string;
  /** 是否为外部链接（外部链接默认新标签页打开） */
  external?: boolean;
  /** 是否精选置顶 */
  featured?: boolean;
}

export const SHOWCASE_CATEGORY_LABEL: Record<ShowcaseCategory, string> = {
  course: '课程实验',
  research: '研究探索',
  personal: '个人项目',
  other: '其他作品',
};

export const SHOWCASE_OWNER = {
  name: 'SZUtwistzz',
  tagline: '深圳大学计算机专业 · 本科三年级',
  bio: '记录从底层实现、系统实验到个人工程项目的完整过程与可复核结果。',
  githubUrl: 'https://github.com/SZUtwistzz',
} as const;

/**
 * 公开作品集清单（按展示优先级排列，featured=true 会自动排在前面）。
 *
 * 新增静态作品步骤：
 * 1. 将静态站点放入 frontend/public/projects/<slug>/（含 index.html 和可选 cover.jpg）
 * 2. 在下方数组中追加一条记录，href 指向 '/projects/<slug>/'
 * 无需修改后端路由、Docker 白名单或 Caddy 配置。
 */
export const SHOWCASE_PROJECTS: readonly ShowcaseProject[] = [
  {
    slug: 'stonehouse-benchmarks',
    title: 'Stone House · 三大核心评测基准与 Trace 中心',
    subtitle: 'HouseBot 25 场景 · Hybrid Retrieval 30 查询 + 50k · Memory V2 20 场景',
    summary:
      '公开 75 题隔离任务集、独立判定器与真实模型实测 Trace：涵盖 DeepSeek + Kimi 五维 LLM-as-a-Judge 回归、Qwen3 混合检索消融与 50k 写入压测、以及分层记忆抗投毒与 Context Rot 评测。',
    category: 'personal',
    date: '2026-12',
    tags: ['HouseBot', 'LLM-as-a-Judge', 'Hybrid Search', 'Memory V2', 'Eval'],
    href: '/projects/stonehouse-benchmarks/',
    cover: '/projects/stonehouse-benchmarks/cover.svg',
    repoUrl: 'https://github.com/SZUtwistzz/StoneHouse',
    featured: true,
  },
  {
    slug: 'cs61a',
    title: 'CS61A · Ants 地下蚁巢',
    subtitle: 'UC Berkeley CS61A · The Structure and Interpretation of Computer Programs',
    summary: '接手一局像素塔防，给投掷蚁部署保镖，再逐步看我的 Python 怎样处理出手和承伤。收录 16 份 HW、Lab 和 Project。',
    category: 'course',
    date: '2026-11',
    tags: ['Python', '面向对象', '回合制游戏'],
    href: '/projects/cs61a/',
    cover: '/projects/cs61a/cover.webp',
    repoUrl: 'https://github.com/SZUtwistzz/UCB_cs61a',
    featured: true,
  },
  {
    slug: 'cs61b',
    title: 'CS61B · NGordnet 词频查询',
    subtitle: 'UC Berkeley CS61B · Data Structures',
    summary: '在课程原版界面比较英文词的历年频率，沿 Java 词义图找到下一个想比较的词。收录 21 份 HW、Lab 和 Project。',
    category: 'course',
    date: '2026-11',
    tags: ['Java', '时间序列', '图遍历'],
    href: '/projects/cs61b/',
    cover: '/projects/cs61b/cover.webp',
    repoUrl: 'https://github.com/SZUtwistzz/UCB_cs61b',
    featured: true,
  },
  {
    slug: 'cs336-assignment1',
    title: 'CS336 作业一：从零实现 Transformer 语言模型',
    subtitle: 'Stanford CS336 · Language Modeling from Scratch',
    summary:
      '手写字节级 BPE 分词器、Pre-Norm Transformer、RoPE、SwiGLU、AdamW 与训练循环，完成架构消融对比、资源估算及文本生成实验展示。',
    category: 'course',
    date: '2026-11',
    tags: ['Transformer', 'BPE', 'PyTorch', '消融实验', 'CS336'],
    href: '/projects/cs336-assignment1/',
    cover: '/projects/cs336-assignment1/cover.jpg',
    repoUrl: 'https://github.com/SZUtwistzz/cs336_assignment1',
    featured: true,
  },
];

export function getOrderedShowcaseProjects(): ShowcaseProject[] {
  return [...SHOWCASE_PROJECTS].sort((a, b) => {
    if (Boolean(a.featured) !== Boolean(b.featured)) return a.featured ? -1 : 1;
    return b.date.localeCompare(a.date);
  });
}
