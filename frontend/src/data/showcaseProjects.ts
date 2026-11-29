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
    slug: 'cs61a',
    title: 'CS61A · 用 Python 拆解程序',
    subtitle: 'UC Berkeley CS61A · The Structure and Interpretation of Computer Programs',
    summary: '从 Cats 的拼写纠错开始，修改输入、单步展开递归，逐行对照我的源码。目录涵盖 6 份 HW、7 份 Lab 和 3 个 Project。',
    category: 'course',
    date: '2026-11',
    tags: ['Python', '递归', '高阶函数', '数据抽象'],
    href: '/projects/cs61a/',
    cover: '/projects/cs61a/cover.webp',
    repoUrl: 'https://github.com/SZUtwistzz/UCB_cs61a',
    featured: true,
  },
  {
    slug: 'cs61b',
    title: 'CS61B · 用 Java 实现数据结构',
    subtitle: 'UC Berkeley CS61B · Data Structures',
    summary: '拨动吉他弦，听双端队列合成的声音，再跟着代码看一次采样如何出队、计算、入队。目录涵盖 3 份 HW、10 份 Lab 和 8 个 Project。',
    category: 'course',
    date: '2026-11',
    tags: ['Java', '双端队列', '图', '数据结构'],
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
