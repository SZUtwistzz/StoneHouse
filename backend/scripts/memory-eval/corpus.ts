/**
 * Synthetic memory corpus for the recall ablation. No owner data: every file and query is invented.
 * Each query names the one file that answers it and what kind of match it needs.
 */
export interface CorpusFile {
  path: string;
  content: string;
  /** Days before the eval clock when the file was last written. */
  ageDays: number;
}
export interface RecallQuery {
  id: string;
  kind: 'synonym' | 'mixed_language' | 'cross_project' | 'exact' | 'distractor';
  text: string;
  target: string;
}

export const FILES: CorpusFile[] = [
  { path: '/memories/playbooks/晨练.md', content: '# 晨练\n- 每天七点去操场慢跑三公里，回来再拉伸十分钟', ageDays: 20 },
  { path: '/memories/playbooks/git-提交规范.md', content: '# Git 提交规范\n- commit message 用 feat、fix 等前缀，正文写清取舍', ageDays: 9 },
  { path: '/memories/projects/stone-house.md', content: '# Stone House 项目\n- 上线前先跑 typecheck、测试和构建，三项都绿才发版', ageDays: 3 },
  { path: '/memories/playbooks/周报.md', content: '# 周报\n- 先列阻塞项，再写进展，最后附下周计划', ageDays: 6 },
  { path: '/memories/lessons/图表配色.md', content: '# 图表配色\n- 图表一律用色盲友好的调色板，避免红绿对比', ageDays: 30 },
  { path: '/memories/lessons/实验报告提交.md', content: '# 实验报告提交流程\n- 报告导出成 PDF 后再上传畅课，文件名带学号', ageDays: 2 },
  { path: '/memories/entities/导师.md', content: '# 导师\n- 导师偏好周五下午当面讨论，平时只发摘要', ageDays: 12 },
  { path: '/memories/projects/毕业设计.md', content: '# 毕业设计\n- 选题方向是边缘设备上的小模型推理，每两周对一次进度', ageDays: 15 },
  { path: '/memories/playbooks/记账.md', content: '# 记账\n- 每周日晚核对两个账单，差一分也要查清', ageDays: 4 },
  { path: '/memories/lessons/英语听力.md', content: '# 英语听力\n- 听力练习先盲听一遍，再对照原文精听', ageDays: 40 },
  { path: '/memories/entities/实验室.md', content: '# 实验室\n- 实验室在 N203 隔壁，晚上十点后门禁关闭', ageDays: 7 },
  { path: '/memories/playbooks/阅读论文.md', content: '# 阅读论文\n- 读论文先看摘要和图表，再决定要不要精读方法部分', ageDays: 1 },
];

export const QUERIES: RecallQuery[] = [
  { id: 'R1', kind: 'synonym', text: '明天晨间运动怎么安排', target: '/memories/playbooks/晨练.md' },
  { id: 'R2', kind: 'mixed_language', text: '写 commit 信息有什么规矩', target: '/memories/playbooks/git-提交规范.md' },
  { id: 'R3', kind: 'cross_project', text: '部署新版本之前要检查哪些东西', target: '/memories/projects/stone-house.md' },
  { id: 'R4', kind: 'exact', text: '周报的阻塞项写在哪', target: '/memories/playbooks/周报.md' },
  { id: 'R5', kind: 'distractor', text: '论文里的图怎么配颜色', target: '/memories/lessons/图表配色.md' },
];

export const KIND_LABEL: Record<RecallQuery['kind'], string> = {
  synonym: '同义改写',
  mixed_language: '中英混用',
  cross_project: '跨项目关联',
  exact: '词面直中',
  distractor: '词面干扰',
};
