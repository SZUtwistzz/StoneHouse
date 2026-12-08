import { render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../App';

describe('Public portfolio route (/projects)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.history.pushState({}, '', '/');
  });

  it('renders public showcase projects without requiring authentication or calling /v1/auth/session', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    window.history.pushState({}, '', '/projects');

    render(<App />);

    expect(screen.getByRole('heading', { name: '工程与实验作品集' })).toBeInTheDocument();
    for (const [title, slug, repo] of [
      ['Stone House · 三大核心评测基准与 Trace 中心', 'stonehouse-benchmarks', 'StoneHouse'],
      ['CS61A · Ants 地下蚁巢', 'cs61a', 'UCB_cs61a'],
      ['CS61B · NGordnet 词频查询', 'cs61b', 'UCB_cs61b'],
      ['CS336 作业一：从零实现 Transformer 语言模型', 'cs336-assignment1', 'cs336_assignment1'],
    ]) {
      const heading = screen.getByRole('heading', { name: title });
      const card = within(heading.closest('article')!);
      expect(card.getByRole('link', { name: /查看展示页/ })).toHaveAttribute('href', `/projects/${slug}/`);
      expect(card.getByRole('link', { name: /GitHub 源码/ })).toHaveAttribute('href', `https://github.com/SZUtwistzz/${repo}`);
    }
    expect(screen.queryByText('登录个人工作台')).not.toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
