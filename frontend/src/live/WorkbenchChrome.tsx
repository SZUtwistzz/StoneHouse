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

function MountedChat() {
  // Keep the initially chosen component type. Swapping a resolved lazy component for its export
  // later would remount the chat and detach the pending reply from the visible conversation.
  const [Panel] = useState(() => resolvedAiPanel ?? LazyAiAssistantPanel);
  return <Suspense fallback={null}><Panel /></Suspense>;
}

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
  useEffect(() => () => shell?.setAvailable(false), [shell?.setAvailable]);

  useEffect(() => {
    if (available && !resolvedAiPanel) void loadAiPanel();
  }, [available]);

  const requested = Boolean(shell?.open || shell?.homeSlot);
  useEffect(() => { if (requested) setActivated(true); }, [requested]);

  return activated || requested ? <MountedChat /> : null;
};
