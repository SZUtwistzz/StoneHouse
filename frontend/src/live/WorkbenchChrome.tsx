import React, { Suspense, lazy, useEffect, useState } from 'react';
import { type Get, useLive, useResource } from './api';
import { useAssistant } from '../components/assistant';
import { applyStoredTheme, rememberAppearance } from '../components/theme';

type WorkbenchChrome = Get<'/v1/workbench/chrome'>;

let resolvedAiPanel: React.ComponentType | null = null;
let aiPanelPromise: Promise<{ default: React.ComponentType }> | null = null;

function loadAiPanel() {
  if (!aiPanelPromise) {
    aiPanelPromise = import('./AiAssistant').then(mod => {
      resolvedAiPanel = mod.AiAssistant;
      return { default: mod.AiAssistant };
    });
  }
  return aiPanelPromise;
}

const LazyAiAssistantPanel = lazy(loadAiPanel);

export function Appearance() {
  const { data } = useResource<WorkbenchChrome>('/v1/workbench/chrome');
  useEffect(() => {
    if (!data) return;
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (data.appearance) rememberAppearance(data.appearance);
    function apply() {
      document.documentElement.dataset.theme =
        (data?.appearance === 'system' ? (media?.matches ? 'dark' : 'light') : data?.appearance) ?? 'light';
    }
    apply();
    media?.addEventListener('change', apply);
    // Leaving the workspace (sign-out, expiry) keeps the remembered theme instead of flashing to light.
    return () => {
      media?.removeEventListener('change', apply);
      applyStoredTheme();
    };
  }, [data?.appearance]);
  return null;
}

/** Keeps the assistant panel chunk off the initial bundle and warms it after mount so ⌘J opens instantaneously. */
export const LazyAiAssistant: React.FC = () => {
  const live = useLive();
  const shell = useAssistant();
  const chrome = useResource<WorkbenchChrome>(live ? '/v1/workbench/chrome' : null);
  const [activated, setActivated] = useState(false);

  const available = live && (chrome.data?.assistantEnabled ?? true);
  useEffect(() => {
    if (!activated) shell?.setAvailable(available);
  }, [activated, shell?.setAvailable, available]);
  useEffect(() => () => {
    if (!activated) shell?.setAvailable(false);
  }, [activated, shell?.setAvailable]);

  useEffect(() => {
    if (available && !resolvedAiPanel) void loadAiPanel();
  }, [available]);

  useEffect(() => {
    if (shell?.open && !activated) setActivated(true);
  }, [shell?.open, activated]);

  if (!activated && !shell?.open) return null;
  if (resolvedAiPanel) {
    const Panel = resolvedAiPanel;
    return <Panel />;
  }
  return (
    <Suspense fallback={null}>
      <LazyAiAssistantPanel />
    </Suspense>
  );
};
