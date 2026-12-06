import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { PersonalAssistantSettings } from './PersonalAssistantSettings';
import { invalidate, type Get } from './api';

const path = '/v1/assistant/skills';
const sample = {
  id: 'skill_test', slug: 'course-scores', name: '课程成绩汇总', description: '按课程汇总实验分数。',
  script: 'const label = "<b>成绩</b>";\nreturn { label, count: inputs.length };',
  paramsSchema: { type: 'object' }, engine: 'quickjs', sourceRunId: 'run_test',
  verifiedInputSha256: 'a'.repeat(64), verifiedOutputSha256: 'b'.repeat(64),
  usageCount: 3, lastUsedAt: '2026-11-19T05:40:00Z', disabled: false, version: 4,
  createdAt: '2026-11-18T04:00:00Z', updatedAt: '2026-11-19T05:40:00Z',
} satisfies Get<'/v1/assistant/skills'>['items'][number];

function settings(handle: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const fetch = vi.fn((url: string, init: RequestInit) =>
    url.startsWith(path) ? handle(url, init) : Response.json({}));
  vi.stubGlobal('fetch', fetch);
  render(<MemoryRouter initialEntries={['/settings#memory']}><PersonalAssistantSettings /></MemoryRouter>);
  return fetch;
}

function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('仅在展开时读取个人技能，显示工作台时间并按原文展示只读脚本', async () => {
  const fetch = settings(() => Response.json({ items: [sample] }));
  expect(screen.getByRole('button', { name: '个人技能' })).toHaveAttribute('aria-expanded', 'false');
  expect(fetch.mock.calls.some(([url]) => url === path)).toBe(false);
  click('个人技能');
  expect(await screen.findByText(sample.name)).toBeVisible();
  expect(screen.getByText(sample.description)).toBeVisible();
  expect(screen.getByText(/调用 3 次/)).toHaveTextContent('上次使用 11 月 19 日 13:40');
  expect(document.querySelector('pre code')).toBeNull();
  click('查看脚本');
  const code = document.querySelector('pre code');
  expect(code?.textContent).toBe(sample.script);
  expect(code?.querySelector('b')).toBeNull();
  expect(screen.queryByRole('textbox')).toBeNull();
});

it('停用和启用传当前版本，等待回执期间重复点击只发出一次请求', async () => {
  let skill: Get<'/v1/assistant/skills'>['items'][number] = { ...sample };
  const bodies: unknown[] = [];
  let finishPatch: () => void = () => {};
  settings(async (url, init) => {
    if (url === path) return Response.json({ items: [skill] });
    expect(url).toBe(path + '/' + sample.slug);
    expect(init.method).toBe('PATCH');
    const body = JSON.parse(String(init.body));
    bodies.push(body);
    if (bodies.length === 1) await new Promise<void>(resolve => { finishPatch = resolve; });
    skill = { ...skill, disabled: body.disabled, version: skill.version + 1 };
    return Response.json(skill);
  });
  click('个人技能');
  const disable = await screen.findByRole('button', { name: '停用' });
  fireEvent.click(disable);
  fireEvent.click(disable);
  expect(disable).toBeDisabled();
  expect(bodies).toEqual([{ disabled: true, version: 4 }]);
  await act(async () => finishPatch());
  expect(await screen.findByText('已停用')).toBeVisible();
  click('启用');
  expect(await screen.findByText('已启用')).toBeVisible();
  expect(bodies).toEqual([{ disabled: true, version: 4 }, { disabled: false, version: 5 }]);
});

it('删除可取消；冲突后重新读取，主人确认新版本才删除', async () => {
  let version = 4;
  let deleted = false;
  const preconditions: (string | null)[] = [];
  settings((url, init) => {
    if (url === path) return Response.json({ items: deleted ? [] : [{ ...sample, version, usageCount: 0, lastUsedAt: null }] });
    expect(url).toBe(path + '/' + sample.slug);
    expect(init.method).toBe('DELETE');
    preconditions.push(new Headers(init.headers).get('If-Match'));
    if (version === 4) {
      version = 5;
      return Response.json({ error: { message: '此技能已在其他窗口更新。' } }, { status: 412 });
    }
    deleted = true;
    return Response.json({ deleted });
  });
  click('个人技能');
  expect(await screen.findByText(/尚未使用/)).toBeVisible();
  click('删除');
  expect(screen.getByText(/无法恢复/)).toHaveTextContent(sample.name);
  click('取消');
  expect(preconditions).toEqual([]);
  click('删除');
  click('确认删除');
  expect(await screen.findByRole('alert')).toHaveTextContent('此技能已在其他窗口更新。');
  expect(await screen.findByRole('button', { name: '删除' })).toBeVisible();
  expect(screen.queryByRole('button', { name: '确认删除' })).toBeNull();
  click('删除');
  click('确认删除');
  expect(await screen.findByText('还没有个人技能。')).toBeVisible();
  expect(preconditions).toEqual(['"4"', '"5"']);
});

it('资料权限更新后立即收起旧脚本，读取失败时可以重试', async () => {
  let allowed = true;
  settings(() => allowed ? Response.json({ items: [sample] }) :
    Response.json({ error: { message: '权限已更新。' } }, { status: 403 }));
  click('个人技能');
  fireEvent.click(await screen.findByRole('button', { name: '查看脚本' }));
  expect(document.querySelector('pre code')).toHaveTextContent('inputs.length');
  allowed = false;
  act(() => invalidate('assistant'));
  expect(document.querySelector('pre code')).toBeNull();
  expect(await screen.findByRole('alert')).toHaveTextContent('权限已更新。');
  allowed = true;
  click('重新读取');
  await waitFor(() => expect(screen.getByText(sample.name)).toBeVisible());
  expect(document.querySelector('pre code')).toBeNull();
});
