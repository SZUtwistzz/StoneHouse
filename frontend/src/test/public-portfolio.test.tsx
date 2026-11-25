import { render, screen } from '@testing-library/react';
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
    expect(screen.getByText('CS336 作业一：从零实现 Transformer 语言模型')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /查看展示页/ })).toHaveAttribute('href', '/projects/cs336-assignment1/');
    expect(screen.getByRole('link', { name: /GitHub 源码/ })).toHaveAttribute(
      'href',
      'https://github.com/SZUtwistzz/cs336_assignment1',
    );
    expect(screen.queryByText('登录个人工作台')).not.toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
