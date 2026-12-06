import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { clearResourceCache, LiveContext } from './api';
import { PersonalAssistantSettings } from './PersonalAssistantSettings';

afterEach(() => {
  cleanup();
  clearResourceCache();
  vi.unstubAllGlobals();
});
it('saves the owner schedule with its read version and forgets a single memory', async () => {
  vi.stubGlobal('PointerEvent', MouseEvent);
  let schedule = {
    version: 4,
    dreamAt: '04:00',
    dreamingEnabled: true,
    quietEnabled: true,
    quietStart: '23:00',
    quietEnd: '07:30',
  };
  let remembered = true;
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    if (path.endsWith('/day-settings')) {
      if (init.method === 'PATCH') {
        expect(new Headers(init.headers).get('if-match')).toBe('"4"');
        schedule = { ...schedule, ...JSON.parse(String(init.body)), version: 5 };
      }
      return Response.json(schedule);
    }
    if (path.endsWith('/memory/m_test') && init.method === 'DELETE') {
      remembered = false;
      return Response.json({ ok: true });
    }
    if (path.endsWith('/memory'))
      return Response.json({
        items: remembered
          ? [
              {
                id: 'm_test',
                kind: 'lesson',
                summary: '先核对实验地点',
                confidence: 0.9,
                sources: [{ label: '课程', href: '/campus' }],
                updatedAt: 1,
                lastUsedAt: null,
              },
            ]
          : [],
      });
    return Response.json({ enabled: true, state: 'ready', items: [] });
  });
  render(
    <LiveContext value={{ ownerId: 'own_test', localSimulation: true }}>
      <MemoryRouter>
        <PersonalAssistantSettings />
      </MemoryRouter>
    </LiveContext>,
  );
  // Turning the switch off saves at once, against the version that was read.
  fireEvent.click(await screen.findByRole('switch', { name: '每天整理一次' }));
  await waitFor(() => expect(schedule.dreamingEnabled).toBe(false));
  await waitFor(() => expect(screen.queryByRole('combobox', { name: '整理时间' })).not.toBeInTheDocument());
  fireEvent.click(await screen.findByRole('button', { name: '长期记忆' }));
  expect(await screen.findByText('先核对实验地点')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '删除这条记忆' }));
  await waitFor(() => expect(screen.queryByText('先核对实验地点')).not.toBeInTheDocument());
});
